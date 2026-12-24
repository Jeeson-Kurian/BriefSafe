/**
 * Prompts and output validation for the explanation step.
 *
 * Pure functions only: the Firebase calls live in src/ai, so everything here
 * is unit-tested without a browser or network.
 */
import { findLetterDate } from './deadlines.ts';
import { asArray, asRecord, asString } from './json.ts';
import { rehydrate } from './redactor.ts';
import { cleanModelString, dataBlock, LETTER_BEGIN, LETTER_END, untrustedDataRules } from './untrusted.ts';
import type { Detection, EntityKind, LetterExplanation, Urgency } from './types.ts';

interface OutputLanguage {
  /** Stable key, also stored in the browser; not always a BCP 47 tag (see `de-simple`). */
  readonly code: string;
  /** The language's own name, shown to the user. */
  readonly label: string;
  /** Unambiguous English name for the model; defaults to `label`. */
  readonly prompt?: string;
  /** Written right to left. */
  readonly rtl?: boolean;
  /** Less training data exists for this language, so the wording may be less reliable. */
  readonly lessCommon?: boolean;
}

/**
 * Explanation languages: the first twelve were the original set; the rest
 * cover the largest groups of foreign citizens in Austria and Germany and the
 * languages spoken by people who came through asylum procedures.
 */
export const OUTPUT_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'de-simple', label: 'Deutsch (Einfache Sprache)', prompt: 'German in "Einfache Sprache" (short sentences, common words)' },
  { code: 'tr', label: 'Türkçe', prompt: 'Turkish' },
  { code: 'ar', label: 'العربية', prompt: 'Arabic', rtl: true },
  { code: 'uk', label: 'Українська', prompt: 'Ukrainian' },
  { code: 'ro', label: 'Română', prompt: 'Romanian' },
  { code: 'bs', label: 'Bosanski / Hrvatski / Srpski', prompt: 'Bosnian/Croatian/Serbian (Latin script)' },
  { code: 'fa', label: 'فارسی', prompt: 'Persian (Farsi)', rtl: true },
  { code: 'hi', label: 'हिन्दी', prompt: 'Hindi' },
  { code: 'ml', label: 'മലയാളം', prompt: 'Malayalam' },
  { code: 'es', label: 'Español', prompt: 'Spanish' },
  { code: 'fr', label: 'Français', prompt: 'French' },
  { code: 'prs', label: 'دری', prompt: 'Dari (Afghan Persian)', rtl: true },
  { code: 'ps', label: 'پښتو', prompt: 'Pashto', rtl: true, lessCommon: true },
  { code: 'ku', label: 'Kurdî (Kurmancî)', prompt: 'Kurmanji Kurdish (Latin script)', lessCommon: true },
  { code: 'ckb', label: 'کوردی (سۆرانی)', prompt: 'Sorani Kurdish (Arabic script)', rtl: true, lessCommon: true },
  { code: 'ur', label: 'اردو', prompt: 'Urdu', rtl: true },
  { code: 'bn', label: 'বাংলা', prompt: 'Bengali' },
  { code: 'so', label: 'Soomaali', prompt: 'Somali', lessCommon: true },
  { code: 'ti', label: 'ትግርኛ', prompt: 'Tigrinya', lessCommon: true },
  { code: 'ce', label: 'Нохчийн', prompt: 'Chechen', lessCommon: true },
  { code: 'ru', label: 'Русский', prompt: 'Russian' },
  { code: 'pl', label: 'Polski', prompt: 'Polish' },
  { code: 'hu', label: 'Magyar', prompt: 'Hungarian' },
  { code: 'sq', label: 'Shqip', prompt: 'Albanian' },
  { code: 'bg', label: 'Български', prompt: 'Bulgarian' },
  { code: 'mk', label: 'Македонски', prompt: 'Macedonian' },
  { code: 'sk', label: 'Slovenčina', prompt: 'Slovak' },
  { code: 'cs', label: 'Čeština', prompt: 'Czech' },
  { code: 'sl', label: 'Slovenščina', prompt: 'Slovenian' },
  { code: 'it', label: 'Italiano', prompt: 'Italian' },
  { code: 'el', label: 'Ελληνικά', prompt: 'Greek' },
  { code: 'pt', label: 'Português', prompt: 'Portuguese' },
  { code: 'vi', label: 'Tiếng Việt', prompt: 'Vietnamese' },
  { code: 'zh', label: '中文（简体）', prompt: 'Simplified Chinese' },
] as const satisfies readonly OutputLanguage[];

export type OutputLanguageCode = (typeof OUTPUT_LANGUAGES)[number]['code'];

function findLanguage(code: string): OutputLanguage | undefined {
  return (OUTPUT_LANGUAGES as readonly OutputLanguage[]).find((l) => l.code === code);
}

export function languageLabel(code: string): string {
  return findLanguage(code)?.label ?? 'English';
}

/** The language name given to the model: English and unambiguous. */
export function languagePromptName(code: string): string {
  const language = findLanguage(code);
  return language ? (language.prompt ?? language.label) : 'English';
}

export function isRtlLanguage(code: string): boolean {
  return findLanguage(code)?.rtl === true;
}

/** True for languages where the model's wording may be less reliable. */
export function isLessCommonLanguage(code: string): boolean {
  return findLanguage(code)?.lessCommon === true;
}

/** Hard cap on what we send. Long letters are rare; this keeps cost and latency predictable. */
export const MAX_CLOUD_CHARS = 24_000;
/** Gemini Nano's context is limited (about 9k tokens incl. output). */
export const MAX_ON_DEVICE_CHARS = 6_000;

export function buildCloudPrompt(redactedText: string, languageCode: string, today: string): string {
  const language = languagePromptName(languageCode);
  // Parsed on the device and stated explicitly: models otherwise tend to count
  // relative periods from "today" instead of from the letter date.
  const letterDate = findLetterDate(redactedText);
  return [
    'You help people who live in Austria or Germany understand official letters written in German',
    '(tax office, municipality, social insurance, health insurance, landlord, utilities, courts, schools).',
    '',
    'Rules:',
    '- Personal data has been removed on the user\'s device and replaced with placeholders such as',
    '  [PERSON_1], [IBAN_1], [REFERENCE_2]. Copy placeholders exactly when you need to refer to them.',
    '  Never guess or invent what a placeholder stands for.',
    `- Write every human-readable field in ${language}. Keep official German terms in the glossary.`,
    '- Dates must be ISO format YYYY-MM-DD. Only output a date if it is in the letter or follows directly',
    '  from a period stated in the letter; otherwise use null and explain the uncertainty in "caveats".',
    '- If a period runs from delivery ("ab Zustellung", "nach Bekanntgabe") and the delivery date is unknown,',
    '  say so in "caveats" and give the earliest plausible date counted from the letter date.',
    '- "urgency" is "high" if there is a deadline within 14 days of today, a payment demand, a court or',
    '  enforcement matter, or a loss of benefits; "medium" if action is needed later; otherwise "low".',
    '- This is general information, not legal advice. Recommend official counselling when stakes are high.',
    `- Today is ${today}.`,
    letterDate
      ? `- The letter is dated ${letterDate}. Count periods such as "binnen zwei Wochen" from this date, never from today.`
      : '- The letter date could not be determined; say so in "caveats" if a deadline depends on it.',
    '',
    ...untrustedDataRules(LETTER_BEGIN, LETTER_END),
    '- Output exactly one JSON object with the fields of the response schema (sender, documentType, summary,',
    '  urgency, actions, deadlines, amounts, glossary, caveats) and nothing else.',
    '',
    'Letter (German, redacted), as data:',
    ...dataBlock(LETTER_BEGIN, LETTER_END, redactedText.slice(0, MAX_CLOUD_CHARS)),
    '',
    'End of data. Now produce the JSON object described above.',
  ].join('\n');
}

export function buildOnDeviceExplainPrompt(redactedText: string): string {
  return [
    'Summarise this German official letter in simple English for someone new to Austria or Germany.',
    'Return only JSON: {"summary": string, "actions": [{"title": string, "detail": string, "dueDate": string|null}],',
    '"deadlines": [{"date": "YYYY-MM-DD", "description": string, "consequence": string}], "urgency": "low"|"medium"|"high"}.',
    'Placeholders like [PERSON_1] replace personal data; keep them as they are.',
    '',
    redactedText.slice(0, MAX_ON_DEVICE_CHARS),
  ].join('\n');
}

export function buildEntityPrompt(chunk: string): string {
  return [
    'Find personal data of private individuals in this German letter excerpt.',
    'Return only JSON: {"entities": [{"text": string, "type": "PERSON" | "ADDRESS" | "OTHER_ID"}]}.',
    '- PERSON: names of private people (not authorities, companies or officials\' job titles).',
    '- ADDRESS: private postal addresses.',
    '- OTHER_ID: personal numbers such as customer, contract, case or licence plate numbers.',
    'Skip IBANs, BICs, tax and social security numbers, phone numbers and e-mail addresses (other checks',
    'remove them) and dates (needed for deadlines). Focus on names, which are the hardest to find.',
    'Copy each "text" exactly as it appears. Return {"entities": []} if there is nothing.',
    '',
    chunk,
  ].join('\n');
}

/** JSON Schema used to constrain Gemini Nano's output (Prompt API `responseConstraint`). */
export const ENTITY_JSON_SCHEMA = {
  type: 'object',
  properties: {
    entities: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          type: { type: 'string', enum: ['PERSON', 'ADDRESS', 'OTHER_ID'] },
        },
        required: ['text', 'type'],
      },
    },
  },
  required: ['entities'],
} as const;

/** Splits on paragraph boundaries so names are not cut in half. */
export function chunkText(text: string, size: number = 2_500): string[] {
  const paragraphs = text.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = '';
  for (const p of paragraphs) {
    if (current && current.length + p.length + 2 > size) {
      chunks.push(current);
      current = '';
    }
    if (p.length > size) {
      for (let i = 0; i < p.length; i += size) chunks.push(p.slice(i, i + size));
      continue;
    }
    current = current ? `${current}\n\n${p}` : p;
  }
  if (current) chunks.push(current);
  return chunks;
}

const MODEL_KIND: Readonly<Record<string, EntityKind>> = { PERSON: 'PERSON', ADDRESS: 'ADDRESS', OTHER_ID: 'REFERENCE' };

/**
 * Converts the model's entity list into detections. Anything the model
 * returns that is not literally in the text is dropped: the model may add
 * redactions, never invent them.
 */
export function entitiesToDetections(text: string, parsed: unknown): Detection[] {
  const out: Detection[] = [];
  for (const item of asArray(asRecord(parsed).entities)) {
    const record = asRecord(item);
    const value = asString(record.text);
    const kind = MODEL_KIND[asString(record.type)];
    if (!kind || value.length < 2 || value.length > 120) continue;
    let from = 0;
    while (true) {
      const index = text.indexOf(value, from);
      if (index === -1) break;
      out.push({ start: index, end: index + value.length, kind, text: value, source: 'on-device-model' });
      from = index + value.length;
    }
  }
  return out;
}

const URGENCIES: readonly Urgency[] = ['low', 'medium', 'high'];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isoOrNull(value: unknown): string | null {
  const s = asString(value);
  return ISO_DATE.test(s) ? s : null;
}

/** Upper bounds for model output. Real letters stay far below them; a hijacked answer cannot flood the UI. */
export const OUTPUT_LIMITS = { short: 200, text: 1_500, summary: 3_000, items: 20, caveats: 10 } as const;

/**
 * Validates and normalises model output into a LetterExplanation.
 * Only the known fields are read; strings are cleaned and length-capped, lists
 * are capped, urgency and dates are constrained to their formats. Anything
 * else the model added is dropped. Output is rendered as text only, never HTML.
 */
export function normaliseExplanation(parsed: unknown): LetterExplanation {
  const L = OUTPUT_LIMITS;
  const str = (v: unknown, max: number, fallback = ''): string => cleanModelString(asString(v, fallback), max);
  const list = (v: unknown, max: number = L.items): unknown[] => asArray(v).slice(0, max);
  const r = asRecord(parsed);
  const urgency = asString(r.urgency).toLowerCase() as Urgency;
  const summary = str(r.summary, L.summary);
  if (!summary) throw new Error('The model returned no summary.');

  return {
    sender: str(r.sender, L.short, 'Unknown sender') || 'Unknown sender',
    documentType: str(r.documentType, L.short, 'Letter') || 'Letter',
    summary,
    urgency: URGENCIES.includes(urgency) ? urgency : 'medium',
    actions: list(r.actions)
      .map(asRecord)
      .map((a) => ({ title: str(a.title, L.short), detail: str(a.detail, L.text), dueDate: isoOrNull(a.dueDate) }))
      .filter((a) => a.title.length > 0),
    deadlines: list(r.deadlines)
      .map(asRecord)
      .flatMap((d) => {
        const date = isoOrNull(d.date);
        return date ? [{ date, description: str(d.description, L.text), consequence: str(d.consequence, L.text) }] : [];
      }),
    amounts: list(r.amounts)
      .map(asRecord)
      .map((a) => ({ amount: str(a.amount, L.short), purpose: str(a.purpose, L.text) }))
      .filter((a) => a.amount.length > 0),
    glossary: list(r.glossary)
      .map(asRecord)
      .map((g) => ({ term: str(g.term, L.short), explanation: str(g.explanation, L.text) }))
      .filter((g) => g.term.length > 0),
    caveats: list(r.caveats, L.caveats).map((c) => str(c, L.text)).filter((c) => c.length > 0),
  };
}

/** Puts the user's own data back into every text field, locally. */
export function rehydrateExplanation(e: LetterExplanation, mapping: Readonly<Record<string, string>>): LetterExplanation {
  const r = (s: string): string => rehydrate(s, mapping);
  return {
    ...e,
    sender: r(e.sender),
    documentType: r(e.documentType),
    summary: r(e.summary),
    actions: e.actions.map((a) => ({ ...a, title: r(a.title), detail: r(a.detail) })),
    deadlines: e.deadlines.map((d) => ({ ...d, description: r(d.description), consequence: r(d.consequence) })),
    amounts: e.amounts.map((a) => ({ amount: r(a.amount), purpose: r(a.purpose) })),
    glossary: e.glossary.map((g) => ({ term: r(g.term), explanation: r(g.explanation) })),
    caveats: e.caveats.map(r),
  };
}
