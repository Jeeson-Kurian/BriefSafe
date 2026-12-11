/**
 * The placeholder contract for every cloud call, shared by the web app and the
 * mobile app.
 *
 * - The exact payload is written to the ledger *before* the request, so the
 *   ledger shows what was sent even when the request fails.
 * - Harmless placeholder variants in the answer are repaired.
 * - Invented placeholders trigger one retry with a stricter note; anything
 *   still unknown after that is neutralised, never rehydrated.
 *
 * The SDK call itself is injected, so this module has no platform imports.
 */
import { enforceIntegrity, integrityRetryNote, mapStrings, neutraliseUnknown } from './integrity.ts';
import { extractJson } from './json.ts';
import type { PrivacyLedger } from './ledger.ts';

/** Sends a payload to a cloud model and returns the raw text answer. */
export type GenerateText = (payload: string) => Promise<string>;

export interface CloudCallInput<T> {
  step: string;
  payload: string;
  /** Shown in the ledger, e.g. "gemini-3.5-flash-lite (ONLY_IN_CLOUD)". */
  modelLabel: string;
  mapping: Readonly<Record<string, string>>;
  normalise: (parsed: unknown) => T;
  generate: GenerateText;
  ledger: PrivacyLedger;
  /** Runs before anything is recorded or sent; a rejection aborts the call (fail closed). */
  preflight?: () => Promise<void>;
}

export async function callCloudWithContract<T>(input: CloudCallInput<T>): Promise<{ value: T; note: string }> {
  await input.preflight?.();
  let attemptPayload = input.payload;
  for (let attempt = 1; attempt <= 2; attempt++) {
    await input.ledger.record({
      step: attempt === 1 ? input.step : `${input.step} (retry)`,
      route: 'cloud',
      model: input.modelLabel,
      payload: attemptPayload,
    });
    const raw = await input.generate(attemptPayload);
    const checked = enforceIntegrity(input.normalise(extractJson(raw)), input.mapping);
    if (checked.unknown.length === 0) {
      return { value: checked.value, note: `Placeholder check passed (${checked.repairs} repaired).` };
    }
    if (attempt === 2) {
      return {
        value: mapStrings(checked.value, (s) => neutraliseUnknown(s, checked.unknown)),
        note: `Placeholder check: ${checked.unknown.length} unknown token(s) removed after retry.`,
      };
    }
    attemptPayload = input.payload + integrityRetryNote(checked.unknown, input.mapping);
  }
  throw new Error('unreachable');
}
