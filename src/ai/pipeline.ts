/**
 * The BriefSafe processing pipeline. Every step that touches the letter is
 * recorded in the privacy ledger with where it ran.
 *
 *   1. read      photo -> text                       local / on-device
 *   2. detect    rules + Gemini Nano entity hints    local / on-device
 *   3. redact    placeholders, send gate             local
 *   4. explain   redacted text -> explanation        cloud (online) / on-device (offline)
 *   5. rehydrate placeholders -> original values     local
 */
import type { GenerativeModel } from 'firebase/ai';
import {
  buildCloudPrompt,
  buildEntityPrompt,
  buildOnDeviceExplainPrompt,
  chunkText,
  entitiesToDetections,
  languagePromptName,
  normaliseExplanation,
  rehydrateExplanation,
} from '../core/explanation.ts';
import { callCloudWithContract } from '../core/cloud-contract.ts';
import { CloudUnavailableError, planExplainRoute } from '../core/cloud-guard.ts';
import { enforceIntegrity, mapStrings, neutraliseUnknown } from '../core/integrity.ts';
import { extractJson } from '../core/json.ts';
import type { PrivacyLedger } from '../core/ledger.ts';
import { config } from '../config.ts';
import { redact, rehydrate, residualHighRisk, type RedactOptions } from '../core/redactor.ts';
import { buildReplyPrompt, normaliseReply, type ReplyDraft, type ReplyKind } from '../core/reply.ts';
import { buildGistPrompt, cleanGist } from '../core/triage.ts';
import type { Detection, LetterExplanation, RedactionResult } from '../core/types.ts';
import { assertDeviceModelReady } from './device-model.ts';
import { assertCloudReady, getModels } from './firebase.ts';
import { recogniseText, type OcrEngine } from './ocr.ts';

export class SendGateError extends Error {
  readonly residual: Detection[];
  constructor(residual: Detection[]) {
    super(`Blocked: ${residual.length} high-risk item(s) would have left the device.`);
    this.name = 'SendGateError';
    this.residual = residual;
  }
}

export async function readLetter(file: Blob, engine: OcrEngine, ledger: PrivacyLedger, onProgress?: (f: number) => void): Promise<string> {
  const text = await recogniseText(file, engine, onProgress);
  await ledger.record({
    step: 'Read photo',
    route: engine === 'nano' ? 'on-device' : 'local',
    ...(engine === 'nano' ? { model: 'Gemini Nano (ONLY_ON_DEVICE)' } : { model: 'Tesseract.js (WASM)' }),
    note: `${text.length} characters recognised. Image re-encoded without metadata.`,
  });
  return text;
}

/** Asks Gemini Nano for names/addresses the rules may have missed. */
export async function detectWithDeviceModel(text: string, ledger: PrivacyLedger): Promise<Detection[]> {
  // Raw text: fail closed unless Gemini Nano is present and ready.
  await assertDeviceModelReady();
  const { onDeviceEntities } = getModels();
  const detections: Detection[] = [];
  const chunks = chunkText(text);
  for (const chunk of chunks) {
    const result = await onDeviceEntities.generateContent(buildEntityPrompt(chunk));
    try {
      detections.push(...entitiesToDetections(text, extractJson(result.response.text())));
    } catch {
      // A malformed answer for one chunk must not block redaction; rules still apply.
    }
  }
  await ledger.record({
    step: 'Find names (AI)',
    route: 'on-device',
    model: 'Gemini Nano (ONLY_ON_DEVICE)',
    note: `${chunks.length} chunk(s), ${detections.length} hint(s) verified against the text.`,
  });
  return detections;
}

export async function buildRedaction(text: string, options: RedactOptions, ledger: PrivacyLedger): Promise<RedactionResult & { detections: Detection[] }> {
  const result = redact(text, options);
  await ledger.record({
    step: 'Redact',
    route: 'local',
    note: `${result.applied.length} span(s) replaced by ${Object.keys(result.mapping).length} placeholder(s).`,
  });
  return result;
}

export type ExplainRoute = 'cloud' | 'on-device';

export interface ExplainResult {
  route: ExplainRoute;
  explanation: LetterExplanation;
}

/** Calls a cloud model through the shared placeholder contract (src/core/cloud-contract.ts). */
function cloudJson<T>(
  step: string,
  payload: string,
  model: GenerativeModel,
  modelName: string,
  mapping: Readonly<Record<string, string>>,
  normalise: (parsed: unknown) => T,
  ledger: PrivacyLedger,
): Promise<{ value: T; note: string }> {
  return callCloudWithContract({
    step,
    payload,
    modelLabel: `${modelName} (ONLY_IN_CLOUD)`,
    mapping,
    normalise,
    ledger,
    preflight: assertCloudReady,
    generate: async (p) => (await model.generateContent(p)).response.text(),
  });
}

export async function explainLetter(
  redaction: RedactionResult,
  languageCode: string,
  ledger: PrivacyLedger,
  options: { forceOffline: boolean },
): Promise<ExplainResult> {
  const residual = residualHighRisk(redaction.redactedText, { blockNames: config.blockResidualNames });
  if (residual.length > 0) throw new SendGateError(residual);

  const models = getModels();
  const today = new Date().toISOString().slice(0, 10);
  const plan = await planExplainRoute({ offline: options.forceOffline || !navigator.onLine }, assertCloudReady);
  if (plan.route === 'on-device' && !options.forceOffline && navigator.onLine) {
    await ledger.record({ step: 'Cloud check failed', route: 'local', note: `${plan.reason} Falling back to the on-device model; nothing was sent.` });
  }

  if (plan.route === 'cloud') {
    const payload = buildCloudPrompt(redaction.redactedText, languageCode, today);
    const { value, note } = await cloudJson('Explain', payload, models.cloud, models.cloudModelName, redaction.mapping, normaliseExplanation, ledger);
    await ledger.record({ step: 'Rehydrate', route: 'local', note });
    return { route: 'cloud', explanation: rehydrateExplanation(value, redaction.mapping) };
  }

  let result;
  try {
    await assertDeviceModelReady();
    result = await models.onDevice.generateContent(buildOnDeviceExplainPrompt(redaction.redactedText));
  } catch (error) {
    // Cloud was refused and the device model is not there either: say so plainly.
    if (plan.route === 'on-device' && !options.forceOffline && navigator.onLine) {
      throw new CloudUnavailableError(`${plan.reason} The on-device model is not available either.`, { cause: error });
    }
    throw error;
  }
  await ledger.record({
    step: 'Explain (offline)',
    route: 'on-device',
    model: 'Gemini Nano (ONLY_ON_DEVICE)',
    note: 'No network: short English summary generated on this device.',
  });
  const checked = enforceIntegrity(normaliseExplanation(extractJson(result.response.text())), redaction.mapping);
  const explanation = mapStrings(checked.value, (s) => neutraliseUnknown(s, checked.unknown));
  return { route: 'on-device', explanation: rehydrateExplanation(explanation, redaction.mapping) };
}

/** One-sentence gist from Gemini Nano. Raw text stays on the device. */
export async function quickGist(text: string, ledger: PrivacyLedger): Promise<string> {
  // Raw text: fail closed unless Gemini Nano is present and ready.
  await assertDeviceModelReady();
  const { onDevice } = getModels();
  const result = await onDevice.generateContent(buildGistPrompt(text));
  await ledger.record({ step: 'Quick look (AI)', route: 'on-device', model: 'Gemini Nano (ONLY_ON_DEVICE)' });
  return cleanGist(result.response.text());
}

const NOTE_SEPARATOR = '\n\n<<<BRIEFSAFE_USER_NOTE>>>\n\n';

/**
 * Drafts a German reply. The user's note is redacted together with the letter,
 * so a name typed into the note gets the same placeholder as in the letter.
 */
export async function draftReply(
  letter: string,
  note: string,
  kind: ReplyKind,
  languageCode: string,
  redactOptions: RedactOptions,
  ledger: PrivacyLedger,
): Promise<ReplyDraft> {
  const combined = redact(letter + NOTE_SEPARATOR + note.trim(), redactOptions);
  const [redactedLetter = '', redactedNote = ''] = combined.redactedText.split(NOTE_SEPARATOR);
  const residual = residualHighRisk(combined.redactedText, { blockNames: config.blockResidualNames });
  if (residual.length > 0) throw new SendGateError(residual);

  const models = getModels();
  const payload = buildReplyPrompt(redactedLetter, kind, redactedNote, languagePromptName(languageCode));
  const { value, note: integrityNote } = await cloudJson('Draft reply', payload, models.cloudReply, models.cloudModelName, combined.mapping, normaliseReply, ledger);
  await ledger.record({ step: 'Rehydrate reply', route: 'local', note: integrityNote });
  return {
    subject: rehydrate(value.subject, combined.mapping),
    german: rehydrate(value.german, combined.mapping),
    translation: rehydrate(value.translation, combined.mapping),
  };
}
