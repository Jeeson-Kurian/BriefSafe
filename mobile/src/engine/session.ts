/**
 * One counselling session: a client's letter, from photo to explanation.
 *
 * Everything lives in memory and is gone after `wipe()`. The order of steps
 * mirrors the web app (src/main.ts, src/ai/pipeline.ts):
 *
 *   1. read       photo -> text                        on-device (ML Kit)
 *   2. detect     rules + optional on-device PII model  on-device
 *   3. review     counsellor adds terms / keeps spans   on-device
 *   4. explain    redacted text -> cloud explanation    cloud, behind the send gate
 *                 or a short English one from Gemini Nano  on-device, nothing sent
 *   5. rehydrate  placeholders -> real values           on-device
 *
 * The UI reads immutable snapshots (useSyncExternalStore) and calls the
 * methods below; no method throws to the UI, failures land in the snapshot.
 */
import { callCloudWithContract } from '../../../src/core/cloud-contract.ts';
import { deadlineGrounding, extractDeadlines, type DeadlineGrounding } from '../../../src/core/deadlines.ts';
import { HIGH_RISK_KINDS } from '../../../src/core/detectors.ts';
import {
  buildCloudPrompt,
  buildEntityPrompt,
  buildOnDeviceExplainPrompt,
  chunkText,
  entitiesToDetections,
  normaliseExplanation,
  rehydrateExplanation,
} from '../../../src/core/explanation.ts';
import { enforceIntegrity, mapStrings, neutraliseUnknown } from '../../../src/core/integrity.ts';
import { extractJson } from '../../../src/core/json.ts';
import { PrivacyLedger } from '../../../src/core/ledger.ts';
import { redact, residualHighRisk, spanKey } from '../../../src/core/redactor.ts';
import { triageLetter, type Triage } from '../../../src/core/triage.ts';
import type { DeadlineCandidate, Detection, LedgerEntry, LetterExplanation, RedactionResult } from '../../../src/core/types.ts';
import type { DeviceModel, EnginePorts, PiiDetector } from './ports.ts';
import { privacyFilterToDetections } from './privacy-filter.ts';

export type LetterSource = 'photo' | 'typed';
export type NameCheck = 'idle' | 'running' | 'done' | 'skipped' | 'failed';

export interface GroundedDeadline {
  date: string;
  description: string;
  consequence: string;
  grounding: DeadlineGrounding;
}

export type ExplanationState =
  | { readonly status: 'loading' }
  | {
      readonly status: 'done';
      readonly explanation: LetterExplanation;
      readonly deadlines: readonly GroundedDeadline[];
      readonly note: string;
      /** Where the explanation was written: by the cloud model, or by Gemini Nano on this phone. */
      readonly route: 'cloud' | 'on-device';
    }
  | { readonly status: 'failed'; readonly message: string };

export interface SessionSnapshot {
  /** 'empty' until a letter is loaded; 'reading' while OCR runs. */
  readonly phase: 'empty' | 'reading' | 'ready';
  readonly source: LetterSource | null;
  readonly text: string;
  /** The client agreed that a redacted copy may be sent to the cloud model. */
  readonly consent: boolean;
  readonly nameCheck: NameCheck;
  readonly nameCheckNote: string;
  readonly customTerms: readonly string[];
  /** `start:end` keys of spans the counsellor chose to keep. */
  readonly keep: ReadonlySet<string>;
  readonly redaction: (RedactionResult & { detections: Detection[] }) | null;
  /** High-risk items still present after redaction. Non-empty blocks sending. */
  readonly residual: readonly Detection[];
  readonly deadlines: readonly DeadlineCandidate[];
  readonly triage: Triage | null;
  /** Keyed by output language code. Cleared whenever the redacted text changes. */
  readonly explanations: Readonly<Record<string, ExplanationState>>;
  readonly ledger: readonly LedgerEntry[];
  readonly charsSent: number;
  readonly error: string | null;
  /** Gemini Nano is ready on this phone (second name check, offline explanation). */
  readonly onDeviceAi: boolean;
}

/** The explanation key used for Gemini Nano's answer, which is always in English. */
export const ON_DEVICE_LANGUAGE = 'en';

/** Why an explanation on the phone is not possible right now, or null when it is. Nothing is sent, so no consent is needed. */
export function deviceBlocker(s: SessionSnapshot): string | null {
  if (!s.onDeviceAi) return 'Gemini Nano is not available on this phone.';
  if (s.phase !== 'ready' || !s.redaction) return 'Load a letter first.';
  if (s.nameCheck === 'running' || s.nameCheck === 'idle') return 'Waiting for the on-device name check to finish…';
  if (s.residual.length > 0) return `Blocked: ${s.residual.length} high-risk item(s) are still visible. Add them above.`;
  return null;
}

/** Why sending is not possible right now, or null when it is. */
export function sendBlocker(s: SessionSnapshot): string | null {
  if (s.phase !== 'ready' || !s.redaction) return 'Load a letter first.';
  if (s.nameCheck === 'running' || s.nameCheck === 'idle') return 'Waiting for the on-device name check to finish…';
  if (s.residual.length > 0) return `Blocked: ${s.residual.length} high-risk item(s) would leave the phone.`;
  if (!s.consent) return 'Ask the client first, then tick the consent box.';
  return null;
}

const EMPTY_KEEP: ReadonlySet<string> = new Set();

function initialSnapshot(ledger: readonly LedgerEntry[] = []): SessionSnapshot {
  return {
    phase: 'empty',
    source: null,
    text: '',
    consent: false,
    nameCheck: 'idle',
    nameCheckNote: '',
    customTerms: [],
    keep: EMPTY_KEEP,
    redaction: null,
    residual: [],
    deadlines: [],
    triage: null,
    explanations: {},
    ledger,
    charsSent: 0,
    error: null,
    onDeviceAi: false,
  };
}

function message(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

export class CounsellorSession {
  readonly #ports: EnginePorts;
  readonly #ledger: PrivacyLedger;
  readonly #listeners = new Set<() => void>();
  #state: SessionSnapshot;
  #modelDetections: readonly Detection[] = [];
  #detector: PiiDetector | null = null;
  #deviceModel: DeviceModel | null = null;
  /** Incremented per letter and on wipe; late results for an old letter are dropped. */
  #generation = 0;

  constructor(ports: EnginePorts) {
    this.#ports = ports;
    this.#ledger = new PrivacyLedger({ hash: ports.hash });
    this.#state = initialSnapshot();
    this.#ledger.subscribe((entries) => {
      this.#set({ ledger: [...entries], charsSent: this.#ledger.totalCharsSent });
    });
  }

  /* --------------------------------------------------------- store API */

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): SessionSnapshot => this.#state;

  #set(patch: Partial<SessionSnapshot>): void {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }

  #now(): Date {
    return this.#ports.now ? this.#ports.now() : new Date();
  }

  /* ------------------------------------------------------------- input */

  /** Runs on-device OCR on a photo. The image itself is never uploaded. */
  async loadPhoto(imageUri: string): Promise<void> {
    const generation = ++this.#generation;
    this.#set({ phase: 'reading', error: null });
    let text: string;
    try {
      text = await this.#ports.recognizer.recognise(imageUri);
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#set({ phase: this.#state.text ? 'ready' : 'empty', error: `Could not read the photo: ${message(error)}` });
      return;
    }
    if (generation !== this.#generation) return;
    await this.#ledger.record({
      step: 'Read photo',
      route: 'on-device',
      model: this.#ports.recognizer.label,
      note: `${text.trim().length} characters recognised. The photo is not uploaded.`,
    });
    await this.#loadText(text, 'photo', generation);
  }

  async loadTypedText(text: string): Promise<void> {
    const generation = ++this.#generation;
    await this.#loadText(text, 'typed', generation);
  }

  async #loadText(raw: string, source: LetterSource, generation: number): Promise<void> {
    if (generation !== this.#generation) return;
    const text = raw.trim();
    if (!text) {
      this.#set({ phase: this.#state.text ? 'ready' : 'empty', error: 'No text found. Try a sharper photo with the whole page in view, or type the text.' });
      return;
    }
    this.#modelDetections = [];
    this.#set({
      phase: 'ready',
      source,
      text,
      // Set together with the text: sending stays locked from the first frame
      // until the on-device check has run.
      ...this.#nameCheckStart(),
      customTerms: [],
      keep: EMPTY_KEEP,
      explanations: {},
      deadlines: extractDeadlines(text),
      triage: triageLetter(text, this.#now()),
      error: null,
    });
    this.#recompute();
    await this.#ledger.record({
      step: 'Redact (rules)',
      route: 'local',
      note: `${this.#state.redaction?.applied.length ?? 0} span(s) found by rules.`,
    });
    await this.#runNameCheck(generation);
  }

  /* --------------------------------------------------- on-device model */

  /**
   * Sets (or removes) the on-device PII model. When a model becomes ready
   * while a letter is open and the check was skipped, the check runs now.
   */
  setDetector(detector: PiiDetector | null): void {
    this.#detector = detector;
    if (detector && this.#state.phase === 'ready' && this.#state.nameCheck === 'skipped') {
      void this.retryNameCheck();
    }
  }

  /**
   * Sets (or removes) Gemini Nano. Like the PII model, it joins the name check
   * of an open letter whose check was skipped.
   */
  setDeviceModel(model: DeviceModel | null): void {
    this.#deviceModel = model;
    this.#set({ onDeviceAi: model !== null });
    if (model && this.#state.phase === 'ready' && this.#state.nameCheck === 'skipped') {
      void this.retryNameCheck();
    }
  }

  /** Runs the on-device name check again, e.g. after a failure. */
  async retryNameCheck(): Promise<void> {
    if (this.#state.phase !== 'ready' || this.#state.nameCheck === 'running') return;
    this.#set(this.#nameCheckStart());
    await this.#runNameCheck(this.#generation);
  }

  #nameCheckStart(): Pick<SessionSnapshot, 'nameCheck' | 'nameCheckNote'> {
    return this.#detector || this.#deviceModel
      ? { nameCheck: 'running', nameCheckNote: 'Checking for names with the on-device model…' }
      : { nameCheck: 'skipped', nameCheckNote: 'On-device name model not loaded: rules and your review only.' };
  }

  /**
   * Asks the on-device PII model for names and addresses the rules missed.
   * Sending is locked while this runs. Without a model the session continues
   * with rules plus the counsellor's review, and says so.
   */
  async #runNameCheck(generation: number): Promise<void> {
    const detector = this.#detector;
    const deviceModel = this.#deviceModel;
    const { text } = this.#state;
    if (generation !== this.#generation || !text) return;
    if (!detector && !deviceModel) {
      // The models were unloaded between scheduling and running the check.
      this.#set(this.#nameCheckStart());
      return;
    }
    const chunks = chunkText(text);
    const found: Detection[] = [];
    let nanoHints = 0;
    try {
      if (detector) {
        for (const chunk of chunks) {
          const spans = await detector.detect(chunk);
          if (generation !== this.#generation) return;
          // Spans are matched against the whole letter, so a name found in one
          // chunk is redacted wherever it appears.
          found.push(...privacyFilterToDetections(text, spans));
        }
      }
      if (deviceModel) {
        for (const chunk of chunks) {
          const answer = await deviceModel.generate(buildEntityPrompt(chunk));
          if (generation !== this.#generation) return;
          try {
            // Same rule as on the web: a hint only counts if it literally occurs in the letter.
            const hints = entitiesToDetections(text, extractJson(answer));
            nanoHints += hints.length;
            found.push(...hints);
          } catch {
            // A malformed answer for one chunk must not block the check; rules still apply.
          }
        }
      }
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#set({ nameCheck: 'failed', nameCheckNote: `On-device name check failed (${message(error)}). Rules still apply; review the text carefully.` });
      return;
    }
    if (generation !== this.#generation) return;
    this.#modelDetections = found;
    this.#recompute();
    const added = this.#countModelOnly();
    this.#set({
      nameCheck: 'done',
      nameCheckNote: added === 0 ? 'On-device model found nothing the rules missed.' : `On-device model found ${added} item(s) the rules missed.`,
    });
    await this.#ledger.record({
      step: 'Find names (AI)',
      route: 'on-device',
      model: [detector?.label, deviceModel?.label].filter(Boolean).join(' + '),
      note: `${chunks.length} chunk(s), ${found.length} hint(s) verified against the text${deviceModel ? ` (${nanoHints} from Gemini Nano)` : ''}, ${added} new.`,
    });
  }

  #countModelOnly(): number {
    const applied = this.#state.redaction?.applied ?? [];
    return applied.filter((d) => d.source === 'on-device-model').length;
  }

  /* ------------------------------------------------------------ review */

  setConsent(consent: boolean): void {
    this.#set({ consent });
  }

  addCustomTerm(term: string): void {
    const trimmed = term.trim();
    if (trimmed.length < 2 || this.#state.customTerms.includes(trimmed)) return;
    this.#set({ customTerms: [...this.#state.customTerms, trimmed] });
    this.#recompute();
  }

  removeCustomTerm(term: string): void {
    this.#set({ customTerms: this.#state.customTerms.filter((t) => t !== term) });
    this.#recompute();
  }

  /** Keep a span unredacted. High-risk kinds (IBAN, phone, …) can never be kept. */
  toggleKeep(detection: Pick<Detection, 'start' | 'end' | 'kind'>): void {
    if (HIGH_RISK_KINDS.has(detection.kind)) return;
    const key = spanKey(detection);
    const keep = new Set(this.#state.keep);
    if (keep.has(key)) keep.delete(key);
    else keep.add(key);
    this.#set({ keep });
    this.#recompute();
  }

  /** Removes a span again that the counsellor had chosen to keep (`start:end` key). */
  unkeep(key: string): void {
    if (!this.#state.keep.has(key)) return;
    const keep = new Set(this.#state.keep);
    keep.delete(key);
    this.#set({ keep });
    this.#recompute();
  }

  /** Recomputes the redaction; explanations are dropped if the redacted text changed. */
  #recompute(): void {
    const { text, customTerms, keep } = this.#state;
    if (!text) return;
    const before = this.#state.redaction?.redactedText;
    const redaction = redact(text, { modelDetections: this.#modelDetections, customTerms, keep });
    const changed = before !== undefined && before !== redaction.redactedText;
    this.#set({
      redaction,
      residual: residualHighRisk(redaction.redactedText),
      ...(changed ? { explanations: {} } : {}),
    });
  }

  /* ----------------------------------------------------------- explain */

  /** Explains the letter in `languageCode`. The cloud sees only the redacted text. */
  async explain(languageCode: string): Promise<void> {
    const blocked = sendBlocker(this.#state);
    const current = this.#state.explanations[languageCode];
    if (current?.status === 'loading') return;
    if (blocked) {
      this.#setExplanation(languageCode, { status: 'failed', message: blocked });
      return;
    }
    const generation = this.#generation;
    const redaction = this.#state.redaction as RedactionResult;
    const { text, deadlines } = this.#state;
    this.#setExplanation(languageCode, { status: 'loading' });

    try {
      // Second, independent check right before the payload is built.
      const residual = residualHighRisk(redaction.redactedText);
      if (residual.length > 0) throw new Error(`Blocked: ${residual.length} high-risk item(s) would leave the phone.`);

      await this.#ledger.record({
        step: 'Redact',
        route: 'local',
        note: `${redaction.applied.length} span(s) replaced by ${Object.keys(redaction.mapping).length} placeholder(s).`,
      });
      const today = this.#now().toISOString().slice(0, 10);
      const { value, note } = await callCloudWithContract({
        step: 'Explain',
        payload: buildCloudPrompt(redaction.redactedText, languageCode, today),
        modelLabel: this.#ports.cloud.label,
        mapping: redaction.mapping,
        normalise: normaliseExplanation,
        generate: this.#ports.cloud.generate,
        ledger: this.#ledger,
      });
      if (generation !== this.#generation || this.#state.redaction?.redactedText !== redaction.redactedText) return;
      await this.#ledger.record({ step: 'Rehydrate', route: 'local', note });
      const explanation = rehydrateExplanation(value, redaction.mapping);
      const grounded = explanation.deadlines.map((d) => ({ ...d, grounding: deadlineGrounding(d.date, text, deadlines) }));
      this.#setExplanation(languageCode, { status: 'done', explanation, deadlines: grounded, note, route: 'cloud' });
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#setExplanation(languageCode, { status: 'failed', message: friendlyCloudError(error) });
    }
  }

  /**
   * A short English explanation from Gemini Nano on the phone: works offline,
   * and nothing is sent anywhere, so the client's consent is not needed. The
   * model still sees only the redacted text, as on the web.
   */
  async explainOnDevice(): Promise<void> {
    const key = ON_DEVICE_LANGUAGE;
    const blocked = deviceBlocker(this.#state);
    if (this.#state.explanations[key]?.status === 'loading') return;
    const model = this.#deviceModel;
    if (blocked || !model) {
      this.#setExplanation(key, { status: 'failed', message: blocked ?? 'Gemini Nano is not available on this phone.' });
      return;
    }
    const generation = this.#generation;
    const redaction = this.#state.redaction as RedactionResult;
    const { text, deadlines } = this.#state;
    this.#setExplanation(key, { status: 'loading' });
    try {
      const answer = await model.generate(buildOnDeviceExplainPrompt(redaction.redactedText));
      if (generation !== this.#generation || this.#state.redaction?.redactedText !== redaction.redactedText) return;
      await this.#ledger.record({
        step: 'Explain (on this phone)',
        route: 'on-device',
        model: model.label,
        note: 'Short English explanation generated on this phone. Nothing was sent.',
      });
      // The placeholder contract applies here too: invented placeholders are neutralised.
      const checked = enforceIntegrity(normaliseExplanation(extractJson(answer)), redaction.mapping);
      const explanation = rehydrateExplanation(mapStrings(checked.value, (s) => neutraliseUnknown(s, checked.unknown)), redaction.mapping);
      const grounded = explanation.deadlines.map((d) => ({ ...d, grounding: deadlineGrounding(d.date, text, deadlines) }));
      this.#setExplanation(key, {
        status: 'done',
        explanation,
        deadlines: grounded,
        note: 'Explained on this phone by Gemini Nano, in English. Nothing was sent.',
        route: 'on-device',
      });
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#setExplanation(key, { status: 'failed', message: `Gemini Nano could not explain the letter: ${message(error)}` });
    }
  }

  #setExplanation(languageCode: string, state: ExplanationState): void {
    this.#set({ explanations: { ...this.#state.explanations, [languageCode]: state } });
  }

  /* ------------------------------------------------------------ export */

  ledgerJson(): string {
    return this.#ledger.toJson();
  }

  /* -------------------------------------------------------------- wipe */

  /** Ends the session: letter, mapping, explanations and ledger are dropped. */
  wipe(): void {
    this.#generation++;
    this.#modelDetections = [];
    this.#ledger.clear();
    this.#state = { ...initialSnapshot(), onDeviceAi: this.#deviceModel !== null };
    for (const listener of this.#listeners) listener();
  }

  clearError(): void {
    if (this.#state.error) this.#set({ error: null });
  }
}

/** Turns SDK and network errors into something a counsellor can act on. */
export function friendlyCloudError(error: unknown): string {
  const text = message(error);
  const lower = text.toLowerCase();
  if (lower.startsWith('blocked:')) return text;
  if (lower.includes('app-check') || lower.includes('appcheck') || lower.includes('app check')) {
    return 'The app could not prove it is genuine (App Check). In a test build, register the debug token in the Firebase console.';
  }
  if (lower.includes('network') || lower.includes('fetch') || lower.includes('offline') || lower.includes('timed out') || lower.includes('timeout')) {
    return 'No connection to the cloud model. Check the internet connection and try again. Nothing was lost.';
  }
  if (lower.includes('quota') || lower.includes('429') || lower.includes('resource_exhausted')) {
    return 'The cloud model is busy (quota reached). Wait a minute and try again.';
  }
  if (lower.includes('json')) return 'The cloud model returned an unreadable answer. Try again.';
  return `The explanation failed: ${text}`;
}
