/**
 * Turns detections into a redacted text plus a local placeholder mapping.
 *
 * - Overlapping detections are merged; the wider span wins, so a name inside
 *   an address line never leaves half the address behind.
 * - Equal values get equal placeholders ([PERSON_1] everywhere), which lets
 *   the cloud model reason about "the same person" without knowing who it is.
 * - Every name found once is propagated to all its other occurrences.
 */
import { detectWithRules, HIGH_RISK_KINDS } from './detectors.ts';
import type { Detection, EntityKind, RedactionResult } from './types.ts';
import { LETTER_OR_DIGIT_CHARS } from './unicode.ts';

/** Priority when two detections cover exactly the same span. */
const KIND_PRIORITY: Readonly<Record<EntityKind, number>> = {
  IBAN: 10, SOCIAL_SECURITY: 9, TAX_ID: 9, DATE_OF_BIRTH: 8, EMAIL: 8, PHONE: 7,
  BIC: 7, PERSON: 6, ADDRESS: 5, POSTCODE_CITY: 5, REFERENCE: 4, CUSTOM: 3,
};

const MIN_PROPAGATED_TOKEN = 3;

/** Words that look like names in salutations but are not personal data. */
const NOT_A_NAME = new Set(['Sie', 'Ihr', 'Ihre', 'Damen', 'Herren', 'Kunde', 'Kundin', 'Team']);

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Finds every occurrence of `needle` as a whole word. Used for names and for
 * user-added custom terms.
 */
export function findAllOccurrences(text: string, needle: string, kind: EntityKind, source: Detection['source']): Detection[] {
  const trimmed = needle.trim();
  if (trimmed.length < 2) return [];
  const re = new RegExp(`(?<![${LETTER_OR_DIGIT_CHARS}])${escapeRegex(trimmed)}(?![${LETTER_OR_DIGIT_CHARS}])`, 'gu');
  return [...text.matchAll(re)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    kind,
    text: m[0],
    source,
  }));
}

/** Adds every other occurrence of each detected name and of its surname. */
export function propagateNames(text: string, detections: readonly Detection[]): Detection[] {
  const names = new Set<string>();
  for (const d of detections) {
    if (d.kind !== 'PERSON') continue;
    names.add(d.text.trim());
    for (const token of d.text.split(/[\s]+/)) {
      if (token.length >= MIN_PROPAGATED_TOKEN && !NOT_A_NAME.has(token)) names.add(token);
    }
  }
  const extra: Detection[] = [];
  for (const name of names) {
    extra.push(...findAllOccurrences(text, name, 'PERSON', 'rule'));
  }
  return [...detections, ...extra];
}

/** Sorts and merges overlapping spans into a non-overlapping list. */
export function mergeDetections(text: string, detections: readonly Detection[]): Detection[] {
  const valid = detections
    .filter((d) => d.start >= 0 && d.end <= text.length && d.end > d.start)
    .filter((d) => !(d.kind === 'PERSON' && NOT_A_NAME.has(d.text.trim())));

  const sorted = [...valid].sort(
    (a, b) => a.start - b.start || b.end - a.end || KIND_PRIORITY[b.kind] - KIND_PRIORITY[a.kind],
  );

  const merged: Detection[] = [];
  for (const d of sorted) {
    const last = merged[merged.length - 1];
    if (last && d.start < last.end) {
      if (d.end > last.end) {
        // Partial overlap: extend the current span, keep the higher-risk kind.
        const kind = KIND_PRIORITY[d.kind] > KIND_PRIORITY[last.kind] ? d.kind : last.kind;
        merged[merged.length - 1] = { ...last, end: d.end, kind, text: text.slice(last.start, d.end) };
      }
      continue;
    }
    merged.push({ ...d, text: text.slice(d.start, d.end) });
  }
  return merged;
}

/** Replaces merged spans with stable, numbered placeholders. */
export function applyRedactions(text: string, merged: readonly Detection[]): RedactionResult {
  const counters = new Map<EntityKind, number>();
  const byValue = new Map<string, string>();
  const mapping: Record<string, string> = {};
  const applied: RedactionResult['applied'] = [];

  let out = '';
  let cursor = 0;
  for (const d of merged) {
    const key = `${d.kind}:${d.text.replace(/\s+/g, ' ').trim().toLowerCase()}`;
    let placeholder = byValue.get(key);
    if (!placeholder) {
      const n = (counters.get(d.kind) ?? 0) + 1;
      counters.set(d.kind, n);
      placeholder = `[${d.kind}_${n}]`;
      byValue.set(key, placeholder);
      mapping[placeholder] = d.text;
    }
    out += text.slice(cursor, d.start) + placeholder;
    cursor = d.end;
    applied.push({ ...d, placeholder });
  }
  out += text.slice(cursor);

  return { redactedText: out, mapping, applied };
}

export interface RedactOptions {
  /** Detections from the on-device model, already validated against the text. */
  modelDetections?: readonly Detection[];
  /** Terms the user added by hand in the review step. */
  customTerms?: readonly string[];
  /** Spans the user explicitly chose to keep (by `start:end`). */
  keep?: ReadonlySet<string>;
}

export function spanKey(d: Pick<Detection, 'start' | 'end'>): string {
  return `${d.start}:${d.end}`;
}

/** Full local pipeline: rules + model hints + user terms -> redacted text. */
export function redact(text: string, options: RedactOptions = {}): RedactionResult & { detections: Detection[] } {
  const custom = (options.customTerms ?? []).flatMap((t) => findAllOccurrences(text, t, 'CUSTOM', 'user'));
  const all = propagateNames(text, [...detectWithRules(text), ...(options.modelDetections ?? []), ...custom]);
  const merged = mergeDetections(text, all).filter((d) => !options.keep?.has(spanKey(d)) || HIGH_RISK_KINDS.has(d.kind));
  return { ...applyRedactions(text, merged), detections: merged };
}

/**
 * Send gate: re-runs the high-risk rule detectors on the *redacted* text.
 * Anything found here means a span was un-ticked or slipped through, and the
 * cloud call must not happen.
 *
 * With `blockNames`, a private person's name that the rules still find also
 * blocks the send. Off by default: officials' names the user chose to keep
 * (e.g. a named case worker) would otherwise block every send.
 */
export function residualHighRisk(redactedText: string, options: { blockNames?: boolean } = {}): Detection[] {
  return detectWithRules(redactedText).filter((d) => HIGH_RISK_KINDS.has(d.kind) || (options.blockNames === true && d.kind === 'PERSON'));
}

/** Puts original values back into model output. Runs only in the browser. */
export function rehydrate(text: string, mapping: Readonly<Record<string, string>>): string {
  return text.replace(/\[([A-Z_]+_\d+)\]/g, (whole: string) => mapping[whole] ?? whole);
}
