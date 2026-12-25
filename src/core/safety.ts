/**
 * Scam warning signs and matching help services for one letter. Shared by the
 * web app and the counsellor app; runs on the device, nothing is sent.
 */
import { detectCountry, helpFor, mentionsCollection, type Country, type HelpService } from './help.ts';
import { scamSignals, type ScamSignal } from './scam.ts';
import { triageLetter } from './triage.ts';

export interface LetterSafety {
  signals: ScamSignal[];
  country: Country | null;
  services: HelpService[];
}

export function letterSafety(text: string): LetterSafety {
  const signals = scamSignals(text);
  const country = detectCountry(text);
  const services = helpFor(country, {
    category: triageLetter(text).category,
    collection: mentionsCollection(text),
    fraud: signals.some((s) => s.severity === 'warning'),
  });
  return { signals, country, services };
}
