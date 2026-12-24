/**
 * Where to get free or low-cost human help with a letter, in Austria and
 * Germany. Runs on the device from the letter text; nothing is sent.
 *
 * Every entry links to the service's own page or an official government page,
 * and every cost statement comes from an official or the service's own source
 * (listed in docs/HELP_SOURCES.md). Entries name organisations, never
 * individual people, and give no phone numbers or opening hours, which change.
 */
import type { LetterCategory } from './triage.ts';

export type Country = 'AT' | 'DE';

export type HelpTopic = 'legal' | 'debt' | 'collection' | 'work' | 'consumer' | 'integration' | 'fraud';

export interface HelpService {
  readonly id: string;
  readonly country: Country;
  readonly name: string;
  readonly url: string;
  /** What the service helps with, in plain English. */
  readonly helpsWith: string;
  /** Cost, only as far as the source states it. */
  readonly cost: string;
  readonly topics: readonly HelpTopic[];
}

export const HELP_SERVICES: readonly HelpService[] = [
  {
    id: 'at-legal-info',
    country: 'AT',
    name: 'Free legal information (Amtstag and others)',
    url: 'https://www.oesterreich.gv.at/de/themen/gesetze_und_recht/buergerservice_rechtsauskuenfte/Seite.980300',
    helpsWith: 'Court letters, official decisions and other legal questions. District courts hold an Amtstag with general legal information, usually on Tuesdays and by appointment; the official page lists all free options.',
    cost: 'Free general information',
    topics: ['legal'],
  },
  {
    id: 'at-schuldenberatung',
    country: 'AT',
    name: 'Staatlich anerkannte Schuldenberatung',
    url: 'https://www.schuldenberatung.at',
    helpsWith: 'Debts, payment reminders, debt collection letters, wage garnishment and private bankruptcy. There is a state-recognised service in every federal state.',
    cost: 'Free',
    topics: ['debt', 'collection'],
  },
  {
    id: 'at-arbeiterkammer',
    country: 'AT',
    name: 'Arbeiterkammer (AK)',
    url: 'https://www.arbeiterkammer.at',
    helpsWith: 'Work, consumer, tax and social-security questions for employees in Austria.',
    cost: 'Free for members (employees)',
    topics: ['work', 'consumer'],
  },
  {
    id: 'at-oeif',
    country: 'AT',
    name: 'ÖIF Integrationszentrum',
    url: 'https://www.integrationsfonds.at/beratung',
    helpsWith: 'Integration counselling: where to learn German, values and orientation courses, finding work. Centres in every federal capital, including Klagenfurt.',
    cost: 'Free',
    topics: ['integration'],
  },
  {
    id: 'at-gisa',
    country: 'AT',
    name: 'GISA trade register',
    url: 'https://www.gisa.gv.at/abfrage',
    helpsWith: 'Check that a debt collection agency (Inkassoinstitut) holds an Austrian trade licence before you pay it.',
    cost: 'Public register',
    topics: ['collection'],
  },
  {
    id: 'at-watchlist',
    country: 'AT',
    name: 'Watchlist Internet',
    url: 'https://www.watchlist-internet.at',
    helpsWith: 'Independent platform that warns about current scams, including fake invoices, phishing and fake messages from authorities.',
    cost: 'Free to read',
    topics: ['fraud'],
  },
  {
    id: 'de-mbe',
    country: 'DE',
    name: 'Migrationsberatung für erwachsene Zugewanderte (MBE)',
    url: 'https://www.migrationsberatung.org',
    helpsWith: 'Counselling for immigrants over 27 on everyday life in Germany: residence, work, housing, German courses.',
    cost: 'Free and confidential',
    topics: ['integration', 'work'],
  },
  {
    id: 'de-mbeon',
    country: 'DE',
    name: 'mbeon (MBE chat app)',
    url: 'https://www.mbeon.de',
    helpsWith: 'The same migration counselling by chat in over 20 languages, with an answer within 48 hours.',
    cost: 'Free and anonymous',
    topics: ['integration'],
  },
  {
    id: 'de-jmd',
    country: 'DE',
    name: 'Jugendmigrationsdienste (jmd4you)',
    url: 'https://www.jmd4you.de',
    helpsWith: 'Counselling for young immigrants aged 12 to 27, also online.',
    cost: 'Free',
    topics: ['integration'],
  },
  {
    id: 'de-schuldnerberatung',
    country: 'DE',
    name: 'Schuldner- und Insolvenzberatung',
    url: 'https://www.vz-schuldnerberatung.de',
    helpsWith: 'Find a recognised debt counselling centre near you, for debts, reminders and debt collection.',
    cost: 'Free and confidential',
    topics: ['debt', 'collection'],
  },
  {
    id: 'de-inkasso-check',
    country: 'DE',
    name: 'Verbraucherzentrale Inkasso-Check',
    url: 'https://www.verbraucherzentrale.de/wissen/geld-versicherungen/kredit-schulden-insolvenz/inkasso-so-erkennen-sie-unserioese-forderungen-10871',
    helpsWith: 'Check whether you have to pay a debt collection letter and whether its fees are justified.',
    cost: 'The online check is free',
    topics: ['collection'],
  },
  {
    id: 'de-rdg-register',
    country: 'DE',
    name: 'Rechtsdienstleistungsregister',
    url: 'https://www.rechtsdienstleistungsregister.de',
    helpsWith: 'Check that a debt collection company is registered, as German law requires. Call the number from the register, not the one in the letter.',
    cost: 'Free search',
    topics: ['collection'],
  },
  {
    id: 'de-beratungshilfe',
    country: 'DE',
    name: 'Beratungshilfe',
    url: 'https://service.justiz.de/beratungshilfe',
    helpsWith: 'People with a low income can get advice from a lawyer on any legal matter; apply at your local Amtsgericht. The page has an online pre-check.',
    cost: 'Small own contribution',
    topics: ['legal'],
  },
  {
    id: 'de-polizei-beratung',
    country: 'DE',
    name: 'Polizeiliche Kriminalprävention',
    url: 'https://www.polizei-beratung.de',
    helpsWith: 'Police advice on scams, such as demands for gift-card codes or calls from fake authorities.',
    cost: 'Free to read',
    topics: ['fraud'],
  },
];

const AT_CUES: readonly RegExp[] = [
  /österreich/i,
  /ÖGK/,
  /gesundheitskasse/i,
  /bezirkshauptmannschaft/i,
  /\bmagistrat\b/i,
  /\bAMS\b/,
  /arbeitsmarktservice/i,
  /\bPVA\b/,
  /pensionsversicherungsanstalt/i,
  /finanzonline/i,
  /landespolizeidirektion/i,
  /strafverfügung/i,
  /anonymverfügung/i,
  /bezirksgericht/i,
  /\.gv\.at\b/i,
  /\bIBAN:?\s*AT\d{2}/i,
  /\bSVNR\b|sozialversicherungsnummer/i,
  /\bFN\s?\d{3,6}\s?[a-z]\b/,
];

const DE_CUES: readonly RegExp[] = [
  /deutschland/i,
  /jobcenter/i,
  /agentur für arbeit/i,
  /bundesagentur/i,
  /familienkasse/i,
  /rentenversicherung/i,
  /bürgeramt/i,
  /landratsamt/i,
  /amtsgericht/i,
  /bußgeldbescheid/i,
  /steuer-?identifikationsnummer|steuer-?id\b/i,
  /\bIBAN:?\s*DE\d{2}/i,
  /\bHRB\s?\d{3,6}\b/,
];

/** Austrian postcodes have four digits, German ones five: "9020 Klagenfurt" vs "10115 Berlin". */
const AT_POSTCODE = /(?:^|\n|,\s*)[1-9]\d{3}\s+[A-ZÄÖÜ][a-zäöüß]+/;
const DE_POSTCODE = /(?:^|\n|,\s*)\d{5}\s+[A-ZÄÖÜ][a-zäöüß]+/;

/** Best guess of the country a letter comes from, or null when the cues disagree or are missing. */
export function detectCountry(text: string): Country | null {
  let at = AT_CUES.filter((cue) => cue.test(text)).length;
  let de = DE_CUES.filter((cue) => cue.test(text)).length;
  if (AT_POSTCODE.test(text)) at += 1;
  if (DE_POSTCODE.test(text)) de += 1;
  if (at === de) return null;
  return at > de ? 'AT' : 'DE';
}

const TOPICS_BY_CATEGORY: Readonly<Record<LetterCategory, readonly HelpTopic[]>> = {
  court: ['legal', 'debt'],
  fine: ['legal'],
  payment: ['debt', 'consumer'],
  documents: ['integration', 'work'],
  decision: ['legal', 'integration'],
  appointment: ['integration'],
  information: ['integration'],
};

export interface HelpContext {
  category: LetterCategory;
  /** The letter mentions debt collection (Inkasso). */
  collection: boolean;
  /** Warning signs of a scam were found. */
  fraud: boolean;
}

/**
 * Services for this letter, most relevant first. When the country is unknown,
 * services from both countries are returned.
 */
export function helpFor(country: Country | null, context: HelpContext): HelpService[] {
  const topics: HelpTopic[] = [];
  if (context.fraud) topics.push('fraud');
  if (context.collection) topics.push('collection');
  topics.push(...TOPICS_BY_CATEGORY[context.category]);

  const countries: readonly Country[] = country ? [country] : ['AT', 'DE'];
  const picked: HelpService[] = [];
  for (const topic of topics) {
    for (const service of HELP_SERVICES) {
      if (countries.includes(service.country) && service.topics.includes(topic) && !picked.includes(service)) {
        picked.push(service);
      }
    }
  }
  return picked;
}

/** True when the letter is about debt collection. */
export function mentionsCollection(text: string): boolean {
  return /inkasso/i.test(text);
}
