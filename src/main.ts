import './styles.css';
import { getDeviceAvailability, downloadDeviceModel, type DeviceAvailability } from './ai/device-model.ts';
import { isCloudConfigured } from './ai/firebase.ts';
import { detectWithDeviceModel, draftReply, explainLetter, quickGist, readLetter, SendGateError, type ExplainRoute } from './ai/pipeline.ts';
import { readDocumentFile } from './ai/documents.ts';
import { recogniseText, type OcrEngine } from './ai/ocr.ts';
import { daysUntil, deadlineGrounding, extractDeadlines, type DeadlineGrounding } from './core/deadlines.ts';
import { HIDDEN_LABEL, reportSummary, type DocumentReport, type HiddenKind } from './core/documents.ts';
import { HIGH_RISK_KINDS } from './core/detectors.ts';
import { buildCloudPrompt, isLessCommonLanguage, isRtlLanguage, OUTPUT_LANGUAGES } from './core/explanation.ts';
import type { Country, HelpService } from './core/help.ts';
import { letterSafety } from './core/safety.ts';
import { buildIcs, type CalendarEvent } from './core/ics.ts';
import { PrivacyLedger } from './core/ledger.ts';
import { VERIFY_ADVICE, type ScamSignal } from './core/scam.ts';
import { config } from './config.ts';
import { redact, residualHighRisk, spanKey } from './core/redactor.ts';
import { formatReply, guessRecipientName, REPLY_KINDS, SIGNATURE_PLACEHOLDER, type ReplyKind } from './core/reply.ts';
import { triageLetter } from './core/triage.ts';
import type { DeadlineCandidate, Detection, LetterExplanation, RedactionResult } from './core/types.ts';
import { SAMPLE_LETTERS } from './samples/letters.ts';
import { append, byId, download, h, replaceChildren } from './ui/dom.ts';
import { KIND_LABEL, ROUTE_LABEL, SOURCE_LABEL } from './ui/labels.ts';
import { findLocalVoice, speak, speechLang, stopSpeaking } from './ui/speech.ts';

/* ------------------------------------------------------------------ state */

interface State {
  text: string;
  modelDetections: Detection[];
  customTerms: string[];
  keep: Set<string>;
  redaction: (RedactionResult & { detections: Detection[] }) | null;
  deadlines: DeadlineCandidate[];
  device: DeviceAvailability;
  busy: boolean;
  /** True while Gemini Nano is still looking for names. Sending is locked until it finishes. */
  checkingNames: boolean;
}

const state: State = {
  text: '',
  modelDetections: [],
  customTerms: [],
  keep: new Set(),
  redaction: null,
  deadlines: [],
  device: 'unsupported',
  busy: false,
  checkingNames: false,
};

/** Upper bound for the on-device checks, so a stuck model can never lock the app. */
const ON_DEVICE_TIMEOUT_MS = 60_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${Math.round(ms / 1000)} s`)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err: unknown) => { clearTimeout(timer); reject(err); },
    );
  });
}

const ledger = new PrivacyLedger();
const LANGUAGE_KEY = 'briefsafe.language';
const TEXT_SIZE_KEY = 'briefsafe.textSize';

/* -------------------------------------------------------------- elements */

const el = {
  fileInput: byId<HTMLInputElement>('file-input'),
  docInput: byId<HTMLInputElement>('doc-input'),
  docReport: byId('doc-report'),
  dropzone: byId<HTMLLabelElement>('dropzone'),
  ocrEngine: byId<HTMLSelectElement>('ocr-engine'),
  ocrProgress: byId<HTMLProgressElement>('ocr-progress'),
  pasteInput: byId<HTMLTextAreaElement>('paste-input'),
  usePaste: byId<HTMLButtonElement>('btn-use-paste'),
  samples: byId('sample-buttons'),
  triage: byId('triage'),
  triageBody: byId('triage-body'),
  viewHighlightBtn: byId<HTMLButtonElement>('btn-view-highlight'),
  viewSplitBtn: byId<HTMLButtonElement>('btn-view-split'),
  viewHighlight: byId('view-highlight'),
  viewSplit: byId('view-split'),
  splitOriginal: byId('split-original'),
  splitRedacted: byId('split-redacted'),
  stepReview: byId('step-review'),
  reviewSummary: byId('review-summary'),
  letterPreview: byId('letter-preview'),
  detectionList: byId('detection-list'),
  customForm: byId<HTMLFormElement>('custom-term-form'),
  customTerm: byId<HTMLInputElement>('custom-term'),
  stepExplain: byId('step-explain'),
  language: byId<HTMLSelectElement>('language'),
  languageNote: byId('language-note'),
  textSize: byId<HTMLButtonElement>('btn-text-size'),
  forceOffline: byId<HTMLInputElement>('force-offline'),
  payloadPreview: byId('payload-preview'),
  gate: byId('gate-message'),
  explain: byId<HTMLButtonElement>('btn-explain'),
  stepResult: byId('step-result'),
  result: byId('result'),
  error: byId('error'),
  ledgerTotal: byId('ledger-total'),
  ledgerList: byId('ledger-list'),
  exportLedger: byId<HTMLButtonElement>('btn-export-ledger'),
  reset: byId<HTMLButtonElement>('btn-reset'),
  deviceStatus: byId('status-device'),
  deviceDot: byId('status-device-dot'),
  downloadModel: byId<HTMLButtonElement>('btn-download-model'),
  networkStatus: byId('status-network'),
  networkDot: byId('status-network-dot'),
  cloudStatus: byId('status-cloud'),
  cloudDot: byId('status-cloud-dot'),
};

/* ---------------------------------------------------------------- helpers */

function showError(message: string | null): void {
  el.error.hidden = message === null;
  el.error.textContent = message ?? '';
}

function errorMessage(err: unknown): string {
  if (err instanceof SendGateError) {
    return `${err.message} Nothing was sent. Make sure these items are redacted: ${err.residual.map((d) => KIND_LABEL[d.kind]).join(', ')}.`;
  }
  const text = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error ? err.name : '';
  if (name === 'PasswordException') return 'This PDF is password-protected. Open it, save a copy without a password and try again.';
  if (name === 'InvalidPDFException') return 'The PDF file is damaged or is not a PDF.';
  if (/app.?check/i.test(text)) return 'The cloud request was rejected by App Check. See "Firebase setup" in the README.';
  if (/on-device|LanguageModel|not available/i.test(text)) return `On-device AI is not available: ${text}`;
  return text;
}

function setBusy(busy: boolean, label?: string): void {
  state.busy = busy;
  document.body.toggleAttribute('aria-busy', busy);
  el.explain.disabled = busy || !canExplain();
  if (label) el.explain.textContent = label;
  else updateExplainButton();
}

function setDot(dot: HTMLElement, tone: 'ok' | 'warn' | 'off'): void {
  dot.dataset.tone = tone;
}

function currentLanguage(): string {
  return el.language.value || 'en';
}

function isOffline(): boolean {
  return el.forceOffline.checked || !navigator.onLine;
}

function canExplain(): boolean {
  if (!state.redaction || !isCloudConfigured()) return false;
  if (state.checkingNames) return false;
  if (residualHighRisk(state.redaction.redactedText, { blockNames: config.blockResidualNames }).length > 0) return false;
  if (isOffline() && state.device !== 'available') return false;
  return true;
}

/* ------------------------------------------------------------------ status */

async function refreshDeviceStatus(): Promise<void> {
  state.device = await getDeviceAvailability();
  const text: Record<DeviceAvailability, string> = {
    available: 'On-device AI: ready',
    downloadable: 'On-device AI: not downloaded',
    downloading: 'On-device AI: downloading…',
    unavailable: 'On-device AI: not available on this device',
    unsupported: 'On-device AI: needs Chrome 139+ (desktop)',
  };
  el.deviceStatus.textContent = text[state.device];
  // Gemini Nano text recognition only where the model can actually run.
  const nanoOcr = el.ocrEngine.querySelector<HTMLOptionElement>('option[value="nano"]');
  if (nanoOcr) {
    nanoOcr.disabled = state.device !== 'available';
    nanoOcr.textContent = state.device === 'available' ? 'Gemini Nano (on-device, experimental)' : 'Gemini Nano (needs on-device AI in desktop Chrome)';
    if (nanoOcr.disabled && el.ocrEngine.value === 'nano') el.ocrEngine.value = 'tesseract';
  }
  setDot(el.deviceDot, state.device === 'available' ? 'ok' : state.device === 'downloadable' || state.device === 'downloading' ? 'warn' : 'off');
  el.downloadModel.hidden = state.device !== 'downloadable';
  updateExplainButton();
}

function refreshNetworkStatus(): void {
  const offline = isOffline();
  el.networkStatus.textContent = el.forceOffline.checked ? 'Network: offline (simulated)' : offline ? 'Network: offline' : 'Network: online';
  setDot(el.networkDot, offline ? 'warn' : 'ok');
  updateExplainButton();
}

function refreshCloudStatus(): void {
  const ok = isCloudConfigured();
  el.cloudStatus.textContent = ok ? 'Cloud AI: configured' : 'Cloud AI: not configured (local mode)';
  setDot(el.cloudDot, ok ? 'ok' : 'off');
}

/* ------------------------------------------------------------------ input */

/** Incremented per loaded letter, so slow on-device results for an old letter are discarded. */
let loadGeneration = 0;

async function loadText(text: string): Promise<void> {
  const generation = ++loadGeneration;
  const clean = text.trim();
  if (!clean) {
    showError('No text found. Try a sharper photo or paste the text.');
    return;
  }
  showError(null);
  Object.assign(state, { text: clean, modelDetections: [], customTerms: [], keep: new Set<string>(), redaction: null, checkingNames: false });
  state.deadlines = extractDeadlines(clean);
  el.stepResult.hidden = true;

  recompute();
  renderTriage(null);
  await ledger.record({ step: 'Redact (rules)', route: 'local', note: `${state.redaction?.applied.length ?? 0} span(s) found by rules.` });

  if (state.device === 'available' && isCloudConfigured()) {
    // Lock sending first: a name only Gemini Nano would catch must never
    // reach the cloud because the user clicked before the check finished.
    state.checkingNames = true;
    renderExplainStep();
    try {
      // The name check is the privacy-critical step, so it runs before the
      // optional one-line gist.
      el.reviewSummary.textContent = 'Checking for names with on-device AI…';
      try {
        const hints = await withTimeout(detectWithDeviceModel(clean, ledger), ON_DEVICE_TIMEOUT_MS);
        if (generation !== loadGeneration) return;
        state.modelDetections = hints;
      } catch (err) {
        if (generation !== loadGeneration) return;
        state.checkingNames = false;
        recompute();
        el.reviewSummary.textContent = `On-device name check skipped (${errorMessage(err)}). Rules are still applied; check the list below.`;
        return;
      }
      state.checkingNames = false;
      recompute();
    } finally {
      if (generation === loadGeneration && state.checkingNames) {
        state.checkingNames = false;
        recompute();
      }
    }

    try {
      const gist = await withTimeout(quickGist(clean, ledger), ON_DEVICE_TIMEOUT_MS);
      if (generation !== loadGeneration) return;
      renderTriage(gist);
    } catch {
      // The rule-based quick look is already shown; the AI sentence is optional.
    }
  }
}

async function handleFile(file: File): Promise<void> {
  showError(null);
  renderDocumentReport(null);
  el.ocrProgress.hidden = false;
  el.ocrProgress.value = 0;
  try {
    const engine = el.ocrEngine.value as OcrEngine;
    const onProgress = (f: number): void => {
      el.ocrProgress.value = f;
    };
    // PDF and Word files are read here; scanned PDF pages go through the same
    // text recognition as photos. Images return null and take the photo path.
    const report = await readDocumentFile(file, (image) => recogniseText(image, engine, onProgress));
    let text: string;
    if (report) {
      await ledger.record({
        step: report.format === 'pdf' ? 'Read PDF' : 'Read Word file',
        route: report.ocrPages && engine === 'nano' ? 'on-device' : 'local',
        model: report.format === 'pdf' ? `pdf.js${report.ocrPages ? (engine === 'nano' ? ' + Gemini Nano (ONLY_ON_DEVICE)' : ' + Tesseract.js') : ''}` : 'Built-in .docx reader',
        note: reportSummary(report),
      });
      renderDocumentReport(report);
      text = report.text;
    } else {
      text = await readLetter(file, engine, ledger, onProgress);
    }
    el.pasteInput.value = text;
    await loadText(text);
  } catch (err) {
    showError(`Could not read the file: ${errorMessage(err)}`);
  } finally {
    el.ocrProgress.hidden = true;
    el.fileInput.value = '';
    el.docInput.value = '';
  }
}

/** What the PDF or Word file carries that the printed page does not show. Shown on the device only. */
function renderDocumentReport(report: DocumentReport | null): void {
  el.docReport.hidden = report === null;
  if (!report) {
    el.docReport.replaceChildren();
    return;
  }
  const title =
    report.format === 'pdf'
      ? `PDF read on this device: ${report.pages ?? 0} page(s)${report.ocrPages ? `, ${report.ocrPages} scanned page(s) read with text recognition` : ''}.`
      : 'Word file read on this device.';
  const shown = report.hidden.slice(0, 12);
  const kinds = new Set<HiddenKind>(report.hidden.map((i) => i.kind));
  const anything = report.hidden.length > 0 || report.metadata.length > 0 || report.hasJavaScript === true;
  replaceChildren(
    el.docReport,
    h('p', {}, h('strong', {}, title), ' The file was not uploaded.'),
    anything
      ? h(
          'div',
          { class: 'doc-hidden', role: 'note' },
          h('p', {}, h('strong', {}, 'Found in the file but not on the printed page.'), ' Left out of the letter text and never sent:'),
          shown.length
            ? h(
                'ul',
                { class: 'plain' },
                ...shown.map((i) => h('li', { class: 'small' }, h('strong', {}, HIDDEN_LABEL[i.kind]), ': ', h('span', { lang: 'de' }, i.text.length > 200 ? `${i.text.slice(0, 200)}…` : i.text))),
              )
            : null,
          report.hidden.length > shown.length ? h('p', { class: 'muted small' }, `…and ${report.hidden.length - shown.length} more.`) : null,
          kinds.has('white-text') || kinds.has('tiny-text') || kinds.has('hidden-text')
            ? h('p', { class: 'small' }, 'Hidden text can contain personal data or instructions aimed at an AI. If any of it is part of the real letter, paste it into the text box yourself.')
            : null,
          report.metadata.length
            ? h(
                'details',
                {},
                h('summary', {}, `Document properties (${report.metadata.length}), e.g. who wrote the file`),
                h('dl', {}, ...report.metadata.flatMap((m) => [h('dt', {}, m.label), h('dd', {}, m.value)])),
              )
            : null,
          report.hasJavaScript ? h('p', { class: 'small' }, 'This PDF contains JavaScript. BriefSafe never runs it.') : null,
        )
      : h('p', { class: 'muted small' }, 'No hidden text, comments, tracked changes or document properties found.'),
    ...report.notes.map((n) => h('p', { class: 'muted small' }, n)),
  );
}

/* ----------------------------------------------------------------- triage */

function renderTriage(gist: string | null): void {
  const t = triageLetter(state.text);
  const { signals, country, services } = letterSafety(state.text);
  el.triage.hidden = false;
  const deadline =
    t.nextDeadline && t.daysLeft !== null
      ? `Next deadline in the letter: ${t.nextDeadline} (${t.daysLeft === 0 ? 'today' : `in ${t.daysLeft} day(s)`})`
      : 'No upcoming deadline found in the letter.';
  replaceChildren(
    el.triageBody,
    h('div', { class: 'triage-row' }, h('span', { class: `urgency urgency-${t.urgency}` }, urgencyLabel(t.urgency)), h('strong', {}, t.label)),
    h('p', {}, deadline),
    gist ? h('p', { class: 'gist' }, h('span', { class: 'pill device' }, 'On-device AI'), ' ', gist) : null,
    t.evidence.length ? h('p', { class: 'muted small' }, 'Recognised from: ', ...t.evidence.flatMap((e, i) => [i ? ', ' : '', h('span', { lang: 'de' }, `„${e}“`)])) : null,
    scamPanel(signals),
    services.length
      ? h(
          'details',
          { class: 'help' },
          h('summary', {}, `Free help for this kind of letter (${services.length})`),
          helpList(services, country),
        )
      : null,
  );
}

/* ------------------------------------------------------------ safety help */

function scamPanel(signals: readonly ScamSignal[]): HTMLElement | null {
  const warnings = signals.filter((s) => s.severity === 'warning');
  const checks = signals.filter((s) => s.severity === 'check');
  if (warnings.length === 0 && checks.length === 0) return null;
  const item = (s: ScamSignal) =>
    h('li', {}, h('strong', {}, s.title), h('p', { class: 'small' }, s.detail), h('p', { class: 'muted small' }, 'In the letter: ', h('span', { lang: 'de' }, s.evidence)));
  return h(
    'div',
    { class: warnings.length ? 'scam scam-warning' : 'scam scam-check', role: warnings.length ? 'alert' : 'note' },
    warnings.length ? h('p', {}, h('strong', {}, `Warning signs of a scam (${warnings.length})`)) : h('p', {}, h('strong', {}, 'Before you pay')),
    warnings.length ? h('ul', { class: 'plain' }, ...warnings.map(item)) : null,
    checks.length ? h('ul', { class: 'plain' }, ...checks.map(item)) : null,
    warnings.length ? h('p', { class: 'small' }, VERIFY_ADVICE) : null,
  );
}

function helpList(services: readonly HelpService[], country: Country | null): HTMLElement {
  return h(
    'div',
    {},
    h(
      'ul',
      { class: 'help-list' },
      ...services.map((s) =>
        h(
          'li',
          {},
          h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, s.name),
          country === null ? h('span', { class: 'pill' }, s.country === 'AT' ? 'Austria' : 'Germany') : null,
          h('p', { class: 'small' }, s.helpsWith),
          h('p', { class: 'muted small' }, s.cost),
        ),
      ),
    ),
    h('p', { class: 'muted small' }, 'Links open the service\'s own website. BriefSafe sends nothing to these services.'),
  );
}

/* ----------------------------------------------------------------- review */

function setView(split: boolean): void {
  el.viewSplit.hidden = !split;
  el.viewHighlight.hidden = split;
  el.viewSplitBtn.setAttribute('aria-pressed', String(split));
  el.viewHighlightBtn.setAttribute('aria-pressed', String(!split));
}

/** Highlights every element linked to the same placeholder in both panes. */
function linkPlaceholders(event: Event): void {
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-ph]');
  for (const node of document.querySelectorAll('.linked')) node.classList.remove('linked');
  if (!target || event.type === 'mouseout') return;
  for (const node of document.querySelectorAll<HTMLElement>('[data-ph]')) {
    if (node.dataset.ph === target.dataset.ph) node.classList.add('linked');
  }
}

function renderSplit(r: RedactionResult): void {
  const original = document.createDocumentFragment();
  let cursor = 0;
  for (const span of r.applied) {
    append(original, state.text.slice(cursor, span.start));
    append(original, h('mark', { class: 'redacted', 'data-ph': span.placeholder }, state.text.slice(span.start, span.end)));
    cursor = span.end;
  }
  append(original, state.text.slice(cursor));
  el.splitOriginal.replaceChildren(original);

  const redacted = document.createDocumentFragment();
  let last = 0;
  for (const m of r.redactedText.matchAll(/\[[A-Z_]+_\d+\]/g)) {
    append(redacted, r.redactedText.slice(last, m.index));
    append(redacted, h('span', { class: 'ph', 'data-ph': m[0] }, m[0]));
    last = m.index + m[0].length;
  }
  append(redacted, r.redactedText.slice(last));
  el.splitRedacted.replaceChildren(redacted);
}


function recompute(): void {
  state.redaction = redact(state.text, {
    modelDetections: state.modelDetections,
    customTerms: state.customTerms,
    keep: state.keep,
  });
  renderReview();
  renderExplainStep();
}

function renderReview(): void {
  const r = state.redaction;
  if (!r) return;
  el.stepReview.hidden = false;

  // Preview: original text with redacted spans highlighted. Built from text
  // nodes only, so letter content can never inject markup.
  const fragment = document.createDocumentFragment();
  let cursor = 0;
  for (const span of r.applied) {
    append(fragment, state.text.slice(cursor, span.start));
    append(fragment, h('mark', { class: 'redacted', title: `${KIND_LABEL[span.kind]} → ${span.placeholder}` }, state.text.slice(span.start, span.end)));
    cursor = span.end;
  }
  append(fragment, state.text.slice(cursor));
  el.letterPreview.replaceChildren(fragment);
  renderSplit(r);

  // One row per placeholder, plus rows for spans the user chose to keep.
  const allSpans = redact(state.text, { modelDetections: state.modelDetections, customTerms: state.customTerms }).detections;
  const groups = new Map<string, { kind: Detection['kind']; text: string; sources: Set<string>; spans: Detection[] }>();
  for (const d of allSpans) {
    const key = `${d.kind}:${d.text.toLowerCase()}`;
    const group = groups.get(key) ?? { kind: d.kind, text: d.text, sources: new Set<string>(), spans: [] };
    group.sources.add(SOURCE_LABEL[d.source]);
    group.spans.push(d);
    groups.set(key, group);
  }

  const rows = [...groups.values()].map((g) => {
    const locked = HIGH_RISK_KINDS.has(g.kind);
    const redacted = locked || g.spans.some((s) => !state.keep.has(spanKey(s)));
    const checkbox = h('input', {
      type: 'checkbox',
      checked: redacted,
      disabled: locked,
      'aria-label': `Hide ${KIND_LABEL[g.kind]} ${g.text}`,
      onChange: (event: Event) => {
        const hide = (event.target as HTMLInputElement).checked;
        for (const s of g.spans) {
          if (hide) state.keep.delete(spanKey(s));
          else state.keep.add(spanKey(s));
        }
        recompute();
      },
    });
    return h(
      'li',
      { class: redacted ? 'is-redacted' : 'is-kept' },
      h('label', {}, checkbox, h('span', { class: 'value' }, g.text)),
      h('span', { class: 'kind' }, KIND_LABEL[g.kind]),
      h('span', { class: 'source' }, [...g.sources].join(' + ')),
      g.spans.length > 1 ? h('span', { class: 'count' }, `×${g.spans.length}`) : null,
    );
  });
  replaceChildren(el.detectionList, ...(rows.length ? rows : [h('li', { class: 'muted' }, 'Nothing detected. Add terms below if needed.')]));

  // Count what Gemini Nano added beyond the rules, not its raw hints: most
  // hints confirm items the rules already caught.
  const modelOnly = [...groups.values()].filter((g) => g.sources.size === 1 && g.sources.has(SOURCE_LABEL['on-device-model'])).length;
  const confirmed = [...groups.values()].filter((g) => g.sources.has(SOURCE_LABEL['on-device-model'])).length - modelOnly;
  const total = `${Object.keys(r.mapping).length} item(s) will be replaced before anything leaves this device`;
  let detail = '.';
  if (state.checkingNames) detail = '. Checking for names with on-device AI…';
  else if (modelOnly > 0) detail = ` (${modelOnly} found only by on-device AI).`;
  else if (confirmed > 0 || state.modelDetections.length > 0) detail = '. On-device AI found no names the rules missed.';
  el.reviewSummary.textContent = total + detail;
}

/* ---------------------------------------------------------------- explain */

function updateExplainButton(): void {
  if (state.busy) return;
  const offline = isOffline();
  el.explain.textContent = offline ? 'Explain on this device (offline)' : 'Send redacted text to Gemini';
  el.explain.disabled = !canExplain();
}

function renderExplainStep(): void {
  const r = state.redaction;
  if (!r) return;
  el.stepExplain.hidden = false;
  const today = new Date().toISOString().slice(0, 10);
  el.payloadPreview.textContent = buildCloudPrompt(r.redactedText, currentLanguage(), today);
  el.languageNote.hidden = !isLessCommonLanguage(currentLanguage());
  el.languageNote.textContent = 'AI translations in this language can be less reliable. Check important points, such as dates and amounts, with the original letter or a counselling service.';

  const residual = residualHighRisk(r.redactedText, { blockNames: config.blockResidualNames });
  if (!isCloudConfigured()) {
    el.gate.textContent = 'Cloud AI is not configured, so BriefSafe runs in local mode. Redaction and deadline detection still work. See the README to connect Firebase.';
    el.gate.dataset.tone = 'warn';
  } else if (residual.length > 0) {
    el.gate.textContent = `Send blocked: ${residual.length} high-risk item(s) are still visible.`;
    el.gate.dataset.tone = 'error';
  } else if (state.checkingNames) {
    el.gate.textContent = 'Waiting for the on-device name check to finish. Nothing can be sent until then.';
    el.gate.dataset.tone = 'warn';
  } else if (isOffline() && state.device !== 'available') {
    el.gate.textContent = 'You are offline and on-device AI is not ready, so the letter cannot be explained right now.';
    el.gate.dataset.tone = 'warn';
  } else {
    el.gate.textContent = isOffline()
      ? `Offline: a short explanation will be generated on this device${currentLanguage() === 'en' ? '' : ' (in English: on-device AI supports fewer languages)'}. Nothing is sent.`
      : `Send gate passed: no IBANs, IDs, phone numbers, e-mails or birth dates in the redacted letter (${r.redactedText.length.toLocaleString()} characters; sent together with the instructions shown above).`;
    el.gate.dataset.tone = 'ok';
  }
  updateExplainButton();
}

async function runExplain(): Promise<void> {
  if (!state.redaction || state.busy) return;
  showError(null);
  setBusy(true, isOffline() ? 'Explaining on this device…' : 'Asking Gemini…');
  try {
    const { route, explanation } = await explainLetter(state.redaction, currentLanguage(), ledger, { forceOffline: el.forceOffline.checked });
    renderResult(explanation, route);
  } catch (err) {
    showError(errorMessage(err));
  } finally {
    setBusy(false);
  }
}

/* ----------------------------------------------------------------- result */

function urgencyLabel(u: LetterExplanation['urgency']): string {
  return u === 'high' ? 'Act soon' : u === 'medium' ? 'Action needed' : 'For your information';
}

const GROUNDING_BADGE: Readonly<Record<DeadlineGrounding, string>> = {
  letter: 'Found in letter',
  calculated: 'Calculated from the letter',
  inferred: 'Inferred by AI, check it',
};

function calculatedNote(letterDate: string): string {
  return `Counted from the letter date ${letterDate}. The legal start may be the delivery date, so check it.`;
}

function countdown(date: string): string {
  const days = daysUntil(date);
  if (days < 0) return `${-days} day(s) ago`;
  if (days === 0) return 'today';
  return `in ${days} day(s)`;
}

function renderResult(e: LetterExplanation, route: ExplainRoute): void {
  el.stepResult.hidden = false;
  const outputLang = route === 'cloud' ? currentLanguage() : 'en';
  el.result.setAttribute('dir', isRtlLanguage(outputLang) ? 'rtl' : 'ltr');
  el.result.setAttribute('lang', speechLang(outputLang));

  const events: CalendarEvent[] = [];
  const deadlineRows = e.deadlines
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => {
      const grounding = deadlineGrounding(d.date, state.text, state.deadlines);
      const basis = state.deadlines.find((c) => c.date === d.date && c.basis)?.basis;
      events.push({ date: d.date, title: d.description || 'Deadline', description: `${d.consequence}\n\nAI-generated by BriefSafe. Check the original letter.` });
      return h(
        'li',
        { class: `deadline ${grounding}` },
        h('div', { class: 'deadline-date' }, h('strong', {}, d.date), h('span', {}, countdown(d.date))),
        h(
          'div',
          {},
          h('p', {}, d.description),
          d.consequence ? h('p', { class: 'muted small' }, `If missed: ${d.consequence}`) : null,
          grounding === 'calculated' && basis ? h('p', { class: 'muted small' }, calculatedNote(basis)) : null,
        ),
        h('span', { class: 'badge' }, GROUNDING_BADGE[grounding]),
      );
    });

  // Dates our parser found that the model did not mention.
  const mentioned = new Set(e.deadlines.map((d) => d.date));
  const extra = state.deadlines.filter((c) => !mentioned.has(c.date));
  for (const c of extra) {
    const grounding = deadlineGrounding(c.date, state.text, state.deadlines);
    events.push({ date: c.date, title: 'Possible deadline', description: `${c.evidence}\n\nFound by BriefSafe's date check in the letter. Check the original letter.` });
    deadlineRows.push(
      h(
        'li',
        { class: `deadline ${grounding}` },
        h('div', { class: 'deadline-date' }, h('strong', {}, c.date), h('span', {}, countdown(c.date))),
        h('div', {}, h('p', {}, c.evidence), c.basis ? h('p', { class: 'muted small' }, calculatedNote(c.basis)) : null),
        h('span', { class: 'badge' }, GROUNDING_BADGE[grounding]),
      ),
    );
  }

  // Gemini Nano's short offline answer has no sender or letter type; the
  // rule-based triage already knows the letter type.
  const triage = triageLetter(state.text);
  const help = letterSafety(state.text);
  const sender = e.sender && e.sender !== 'Unknown sender' ? e.sender : null;
  const documentType = e.documentType && e.documentType !== 'Letter' ? e.documentType : triage.category !== 'information' ? triage.label : 'Letter';

  // User testing: "It would be better if the deadline stood out a bit more."
  // The nearest upcoming deadline is repeated at the top, with its source.
  const allDates = [...new Set([...e.deadlines.map((d) => d.date), ...extra.map((c) => c.date)])].sort();
  const nextDate = allDates.find((d) => daysUntil(d) >= 0) ?? null;
  const nextDeadline = nextDate
    ? h(
        'div',
        { class: `next-deadline ${deadlineGrounding(nextDate, state.text, state.deadlines)}`, role: 'note' },
        h('span', { class: 'next-deadline-label' }, 'Next deadline'),
        h('strong', { class: 'next-deadline-date' }, nextDate),
        h('span', {}, countdown(nextDate)),
        h('span', { class: 'badge' }, GROUNDING_BADGE[deadlineGrounding(nextDate, state.text, state.deadlines)]),
      )
    : null;

  replaceChildren(
    el.result,
    h('div', { class: 'result-head' }, h('span', { class: `urgency urgency-${e.urgency}` }, urgencyLabel(e.urgency)), readAloudButton(e, outputLang)),
    h(
      'p',
      { class: 'ai-notice', role: 'note' },
      h('span', { class: 'badge ai' }, 'AI-generated'),
      ' General information, not legal advice. Check dates and amounts against the original letter.',
    ),
    nextDeadline,
    h('p', { class: 'meta' }, sender ? `${sender} · ${documentType}` : documentType),
    h('p', { class: 'summary' }, e.summary),
    deadlineRows.length
      ? h(
          'section',
          {},
          h('h3', {}, 'Deadlines'),
          h('ul', { class: 'deadlines' }, ...deadlineRows),
          h('button', { type: 'button', class: 'secondary', onClick: () => download('briefsafe-deadlines.ics', buildIcs(events), 'text/calendar') }, 'Add to calendar (.ics)'),
        )
      : null,
    e.actions.length
      ? h(
          'section',
          {},
          h('h3', {}, 'What to do'),
          h(
            'ol',
            { class: 'actions' },
            ...e.actions.map((a) =>
              h('li', {}, h('label', {}, h('input', { type: 'checkbox' }), h('strong', {}, a.title)), h('p', {}, a.detail), a.dueDate ? h('p', { class: 'muted small' }, `By ${a.dueDate}`) : null),
            ),
          ),
        )
      : null,
    e.amounts.length
      ? h('section', {}, h('h3', {}, 'Amounts'), h('ul', { class: 'plain' }, ...e.amounts.map((a) => h('li', {}, h('strong', {}, a.amount), ` – ${a.purpose}`))))
      : null,
    e.glossary.length
      ? h('section', {}, h('h3', {}, 'Official terms'), h('dl', { class: 'glossary' }, ...e.glossary.flatMap((g) => [h('dt', { lang: 'de' }, g.term), h('dd', {}, g.explanation)])))
      : null,
    e.caveats.length ? h('section', {}, h('h3', {}, 'Please note'), h('ul', { class: 'plain caveats' }, ...e.caveats.map((c) => h('li', {}, c)))) : null,
    help.services.length ? h('section', { class: 'help' }, h('h3', {}, 'Get free help'), helpList(help.services, help.country)) : null,
    route === 'cloud' && isCloudConfigured() ? replySection() : null,
    h(
      'p',
      { class: 'muted small route-note' },
      route === 'cloud'
        ? 'Explained by Gemini in the cloud from the redacted text. Your personal data was put back in on this device.'
        : 'Explained by Gemini Nano on this device. Nothing was sent.',
    ),
  );
  el.stepResult.scrollIntoView({ behavior: 'smooth', block: 'start' });
  byId('h-result').focus({ preventScroll: true });
}

function readAloudButton(e: LetterExplanation, langCode: string): HTMLButtonElement {
  const button = h('button', { type: 'button', class: 'secondary small-button', disabled: true }, 'Read aloud');
  const text = [e.summary, ...e.actions.map((a) => `${a.title}. ${a.detail}`)].join('\n');
  let speaking = false;
  void findLocalVoice(langCode).then((voice) => {
    if (!voice) {
      button.title = 'No on-device voice for this language is installed, so read-aloud is off (cloud voices are never used).';
      button.textContent = 'Read aloud unavailable';
      return;
    }
    button.disabled = false;
    button.title = `On-device voice: ${voice.name}`;
    button.addEventListener('click', () => {
      if (speaking) {
        stopSpeaking();
        return;
      }
      speaking = true;
      button.textContent = 'Stop';
      speak(text, voice, () => {
        speaking = false;
        button.textContent = 'Read aloud';
      });
    });
  });
  return button;
}

function replySection(): HTMLElement {
  const kind = h('select', { id: 'reply-kind' }, ...REPLY_KINDS.map((k) => h('option', { value: k.id }, k.label)));
  const note = h('textarea', { id: 'reply-note', rows: 3, placeholder: 'Optional: your reason, e.g. "I am waiting for a document from my employer." Personal data is removed before sending.' });
  const output = h('div', { class: 'reply-output', 'aria-live': 'polite' });
  // Filled in on this device only; never part of the cloud request.
  const signature = h('input', {
    id: 'reply-name',
    type: 'text',
    autocomplete: 'name',
    value: guessRecipientName(state.text, state.redaction?.detections ?? []),
    placeholder: 'Your full name',
  });
  const button = h('button', { type: 'button', class: 'secondary' }, 'Draft reply');
  button.addEventListener('click', async () => {
    if (state.busy || !state.redaction) return;
    showError(null);
    button.disabled = true;
    button.textContent = 'Drafting…';
    try {
      const draft = await draftReply(
        state.text,
        note.value,
        kind.value as ReplyKind,
        currentLanguage(),
        { modelDetections: state.modelDetections, customTerms: state.customTerms, keep: state.keep },
        ledger,
      );
      const letter = formatReply(draft, signature.value);
      replaceChildren(
        output,
        h(
          'p',
          { class: 'ai-notice', role: 'note' },
          h('span', { class: 'badge ai' }, 'AI-generated draft'),
          ' Read every sentence and correct it before you send it. Not legal advice.',
        ),
        h(
          'p',
          { class: 'muted small' },
          letter.includes(SIGNATURE_PLACEHOLDER)
            ? `Replace ${SIGNATURE_PLACEHOLDER} with your name, add your address, and read it carefully before sending.`
            : 'Your name was added on this device. Add your address and read the letter carefully before sending.',
        ),
        h('pre', { class: 'letter', lang: 'de' }, letter),
        draft.translation ? h('details', {}, h('summary', {}, 'Translation'), h('p', { lang: speechLang(currentLanguage()) }, draft.translation)) : null,
        h(
          'div',
          { class: 'row' },
          h('button', { type: 'button', class: 'secondary', onClick: () => void navigator.clipboard.writeText(letter) }, 'Copy'),
          h('button', { type: 'button', class: 'secondary', onClick: () => download('briefsafe-reply.txt', letter, 'text/plain;charset=utf-8') }, 'Download .txt'),
        ),
      );
    } catch (err) {
      showError(errorMessage(err));
    } finally {
      button.disabled = false;
      button.textContent = 'Draft reply';
    }
  });
  return h(
    'section',
    { class: 'reply' },
    h('h3', {}, 'Reply to this letter'),
    h('p', { class: 'muted small' }, 'Procedural replies only. For objections or appeals, get advice from a counselling service.'),
    h('div', { class: 'row' }, h('label', { for: 'reply-kind' }, 'I want to'), kind),
    h('label', { for: 'reply-note', class: 'small' }, 'Your note (optional)'),
    note,
    h('label', { for: 'reply-name', class: 'small' }, 'Your name for the signature (stays on this device)'),
    signature,
    button,
    output,
  );
}

/* ----------------------------------------------------------------- ledger */

ledger.subscribe((entries) => {
  const sent = ledger.totalCharsSent;
  el.ledgerTotal.textContent =
    sent === 0 ? 'Nothing has left this device.' : `${sent.toLocaleString()} characters sent to the cloud (redacted letter plus instructions).`;
  el.ledgerTotal.dataset.tone = sent === 0 ? 'ok' : 'info';
  replaceChildren(
    el.ledgerList,
    ...entries
      .slice()
      .reverse()
      .map((e) =>
        h(
          'li',
          { class: `route-${e.route}` },
          h('div', { class: 'ledger-head' }, h('span', { class: 'route' }, ROUTE_LABEL[e.route]), h('strong', {}, e.step), h('time', { datetime: e.at }, new Date(e.at).toLocaleTimeString())),
          e.model ? h('p', { class: 'small' }, e.model) : null,
          e.note ? h('p', { class: 'small muted' }, e.note) : null,
          e.route === 'cloud'
            ? h(
                'details',
                {},
                h('summary', {}, `${e.charsSentOffDevice.toLocaleString()} chars sent · SHA-256 ${e.payloadSha256?.slice(0, 12) ?? ''}…`),
                h('pre', { class: 'payload' }, e.payloadPreview ?? ''),
              )
            : h('p', { class: 'small ok' }, '0 characters left the device'),
        ),
      ),
  );
});

/* ----------------------------------------------------------------- wiring */

function init(): void {
  for (const sample of SAMPLE_LETTERS) {
    el.samples.appendChild(
      h('button', { type: 'button', class: 'chip', onClick: () => { el.pasteInput.value = sample.text; renderDocumentReport(null); void loadText(sample.text); } }, sample.title),
    );
  }

  let saved = 'en';
  try {
    saved = localStorage.getItem(LANGUAGE_KEY) ?? 'en';
  } catch {
    // Storage can be unavailable (private mode, embedded contexts); default is fine.
  }
  for (const lang of OUTPUT_LANGUAGES) {
    el.language.appendChild(h('option', { value: lang.code, selected: lang.code === saved }, lang.label));
  }
  el.language.addEventListener('change', () => {
    try {
      localStorage.setItem(LANGUAGE_KEY, el.language.value);
    } catch {
      // ignore
    }
    renderExplainStep();
  });

  for (const input of [el.fileInput, el.docInput]) {
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (file) void handleFile(file);
    });
  }
  el.dropzone.addEventListener('dragover', (event) => {
    event.preventDefault();
    el.dropzone.classList.add('dragging');
  });
  el.dropzone.addEventListener('dragleave', () => el.dropzone.classList.remove('dragging'));
  el.dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    el.dropzone.classList.remove('dragging');
    const file = event.dataTransfer?.files[0];
    if (file) void handleFile(file);
  });

  let largeText = false;
  try {
    largeText = localStorage.getItem(TEXT_SIZE_KEY) === 'large';
  } catch {
    // Storage can be unavailable; the default size is fine.
  }
  const applyTextSize = (): void => {
    document.documentElement.dataset.textSize = largeText ? 'large' : 'normal';
    el.textSize.setAttribute('aria-pressed', String(largeText));
  };
  applyTextSize();
  el.textSize.addEventListener('click', () => {
    largeText = !largeText;
    applyTextSize();
    try {
      localStorage.setItem(TEXT_SIZE_KEY, largeText ? 'large' : 'normal');
    } catch {
      // ignore
    }
  });

  el.usePaste.addEventListener('click', () => {
    renderDocumentReport(null);
    void loadText(el.pasteInput.value);
  });
  el.viewHighlightBtn.addEventListener('click', () => setView(false));
  el.viewSplitBtn.addEventListener('click', () => setView(true));
  for (const pane of [el.splitOriginal, el.splitRedacted]) {
    pane.addEventListener('mouseover', linkPlaceholders);
    pane.addEventListener('mouseout', linkPlaceholders);
  }
  el.customForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const term = el.customTerm.value.trim();
    if (term.length < 2) return;
    state.customTerms.push(term);
    el.customTerm.value = '';
    recompute();
  });

  el.forceOffline.addEventListener('change', () => {
    refreshNetworkStatus();
    renderExplainStep();
  });
  window.addEventListener('online', () => { refreshNetworkStatus(); renderExplainStep(); });
  window.addEventListener('offline', () => { refreshNetworkStatus(); renderExplainStep(); });

  el.explain.addEventListener('click', () => void runExplain());
  el.exportLedger.addEventListener('click', () => download('briefsafe-privacy-ledger.json', ledger.toJson(), 'application/json'));
  el.reset.addEventListener('click', () => {
    loadGeneration++;
    Object.assign(state, { text: '', modelDetections: [], customTerms: [], keep: new Set<string>(), redaction: null, deadlines: [], checkingNames: false });
    el.pasteInput.value = '';
    renderDocumentReport(null);
    el.triage.hidden = true;
    el.stepReview.hidden = true;
    el.stepExplain.hidden = true;
    stopSpeaking();
    el.stepResult.hidden = true;
    ledger.clear();
    showError(null);
  });

  el.downloadModel.addEventListener('click', async () => {
    el.downloadModel.disabled = true;
    try {
      await downloadDeviceModel((f) => {
        el.deviceStatus.textContent = `On-device AI: downloading ${Math.round(f * 100)}%`;
      });
    } catch (err) {
      showError(errorMessage(err));
    } finally {
      el.downloadModel.disabled = false;
      await refreshDeviceStatus();
    }
  });

  refreshCloudStatus();
  refreshNetworkStatus();
  void refreshDeviceStatus();

  // Installable, offline-capable app shell (production builds only).
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register('/sw.js').catch((err: unknown) => console.warn('[BriefSafe] Service worker not registered', err));
  }
}

init();
