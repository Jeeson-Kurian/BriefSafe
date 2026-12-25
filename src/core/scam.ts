/**
 * Warning signs that a letter may be a scam. Runs on the device on the raw
 * text before anything is sent; nothing here needs the network or a model.
 *
 * The rules are deliberately narrow, because a false alarm on a genuine fine
 * or tax letter can make someone ignore a real deadline. Every rule needs a
 * specific combination (gift-card codes *and* a payment demand, a PIN *and* a
 * request to send it, a foreign account *and* a payment instruction from an
 * "authority"), and the result is phrased as a sign to check, never as a
 * verdict. tests/scam.test.ts runs every rule against genuine-looking letters
 * as well as scam examples.
 */
import { detectIbans } from './detectors.ts';

export type SignalSeverity = 'warning' | 'check';

export interface ScamSignal {
  readonly id: string;
  /** "warning": a typical scam pattern. "check": worth verifying before paying. */
  readonly severity: SignalSeverity;
  readonly title: string;
  readonly detail: string;
  /** The words in the letter that triggered the rule; shown on the device only. */
  readonly evidence: string;
}

/** Words that show the letter presents itself as coming from a public authority. */
const AUTHORITY_CUES: readonly RegExp[] = [
  /finanzamt/i,
  /finanzonline/i,
  /zollamt/i,
  /\bmagistrat\b/i,
  /bezirkshauptmannschaft/i,
  /gemeindeamt|stadtamt|stadtverwaltung|marktgemeinde|stadtgemeinde/i,
  /bezirksgericht|amtsgericht|landesgericht|landgericht|staatsanwaltschaft/i,
  /landespolizeidirektion|polizeiinspektion|polizeipräsidium|bundespolizei|bundeskriminalamt/i,
  /ÖGK|gesundheitskasse|sozialversicherung|pensionsversicherung|rentenversicherung|krankenkasse/i,
  /arbeitsmarktservice|\bAMS\b|jobcenter|agentur für arbeit|familienkasse/i,
  /bundesministerium|ministerium für/i,
  /bundeszentralamt|bundesamt für/i,
  /ausländerbehörde|fremdenpolizei/i,
];

export function claimsAuthority(text: string): boolean {
  return AUTHORITY_CUES.some((cue) => cue.test(text));
}

/** Countries whose bank accounts Austrian and German authorities normally use. */
const DOMESTIC_IBAN_COUNTRIES: ReadonlySet<string> = new Set(['AT', 'DE']);

/** A demand for money, as opposed to a mention of a voucher, refund or tax topic. */
const DEMAND = /(zahlen sie|zu zahlen|zu bezahlen|bezahlen sie|begleichen|überweisen sie|zu überweisen|einzuzahlen|gebühr|forderung|offene[nrs]? betrag|kaufen sie|zu kaufen|erwerben sie|zu erwerben)/i;

/** Voucher and gift-card brands that scammers ask for; no authority takes them. */
const BRAND_VOUCHER =
  /\b(paysafe\s?card\w*|google[\s-]?play[\s-]?(?:karte|guthaben|gutschein)\w*|itunes[\s-]?(?:karte|gutschein)\w*|apple[\s-]?(?:gift|geschenk)\w*|amazon[\s-]?(?:gutschein|geschenkkarte)\w*|steam[\s-]?(?:karte|guthaben)\w*|neosurf|cashlib|transcash|ukash)\b/i;
/** Generic vouchers are only flagged when the letter also asks to buy one and pass on its code. */
const GENERIC_VOUCHER = /\b(gutscheinkarte\w*|gutscheincode\w*|geschenkkarte\w*|guthabenkarte\w*|prepaid[\s-]?karte\w*)\b/i;
const BUY = /(kaufen|erwerben|besorgen)/i;
const PASS_CODE = /(code|nummer|pin)\w*\s+(?:\S+\s+){0,6}?(übermitteln|mitteilen|senden|schicken|nennen|durchgeben|fotografieren)|(übermitteln|mitteilen|senden|schicken|nennen|durchgeben|fotografieren)\s+(?:\S+\s+){0,6}?(code|nummer|pin)/i;

/**
 * Paying *in* cryptocurrency: a payment verb right next to "in Bitcoin", or a
 * wallet address or Bitcoin ATM. A tax letter about crypto income ("Gewinne
 * mit Kryptowährungen") does not match.
 */
const CRYPTO_COIN = String.raw`(?:bitcoin|btc|kryptow[äa]hrung(?:en)?|krypto|usdt|tether|ethereum)`;
const PAY_VERB = String.raw`(?:zahl\w*|bezahl\w*|überweis\w*|einzahl\w*)`;
const CRYPTO_PAYMENT = new RegExp(
  [
    String.raw`${PAY_VERB}\s+(?:\S+\s+){0,8}?(?:in|mit|per|via)\s+${CRYPTO_COIN}\b`,
    String.raw`\b(?:in|mit|per|via)\s+${CRYPTO_COIN}\s+(?:\S+\s+){0,4}?${PAY_VERB}`,
    String.raw`\b(?:bitcoin|btc|usdt|tether|ethereum|krypto)[\s-]?(?:adresse|wallet|automat\w*)\b`,
    String.raw`\bwallet[\s-]?adresse\b`,
  ].join('|'),
  'i',
);

/** A request to hand over secrets. Entering codes on an official website ("geben Sie … ein") is not flagged. */
const SECRET = /\b(pin|tan|passwort|kennwort|zugangsdaten|login[\s-]?daten|online[\s-]?banking[\s-]?daten|kartennummer|cvv|cvc)\b/i;
const SEND_SECRET = /(teilen sie uns\b|teilen sie (?:diese|diesen|dieses|ihr|ihre|ihren)\b|senden sie|übermitteln sie|schicken sie|zurücksenden|per e-?mail an|per whatsapp|nennen sie|bestätigen sie (?:ihr|ihre|ihren))/i;
/** "Teilen Sie Ihren PIN niemandem mit" is a genuine safety warning, not a request. */
const NEGATION = /(niemals|niemandem|keinesfalls|auf keinen fall|\bnie\b|nicht weiter|nicht mit)/i;

const MESSENGER = /\b(whatsapp|telegram|viber)\b/i;
const MESSENGER_CONTACT = /(kontaktieren sie|melden sie sich|schreiben sie|senden sie|schicken sie|nachricht an|unter der nummer|zahlung|bezahl|überweis)/i;
const FOLLOW_US = /(folgen sie uns|kanal|channel|newsletter)/i;

/** Austrian 0900/0901/0930/0939 and German 0900/0137/0138 numbers. */
const PREMIUM_NUMBER = /(?:^|[\s(:])((?:\+43\s?(?:\(0\)\s?)?|0043\s?|0)(?:900|901|930|939)|(?:\+49\s?(?:\(0\)\s?)?|0049\s?|0)(?:900|137|138))[\s/-]?\d{2,}(?:[\s/-]?\d{2,})+/;

const SHORT_DEADLINE = /(innerhalb|binnen)\s+(?:von\s+)?(?:24|48|72)\s+stunden|\bheute noch\b|\bsofort\s+(?:zu\s+)?(?:überweisen|zahlen|bezahlen)/i;
const THREAT = /(haftbefehl|verhaftung|festnahme|festgenommen|strafanzeige|kontosperr|konto\s+(?:wird|werden)\s+gesperrt|abschiebung)/i;

/** Only explicit web addresses: OCR often drops the space after a full stop ("zahlen.Bitte"). */
const URL = /\b(?:https?:\/\/(?:www\.)?|www\.)((?:[a-z0-9-]+\.)+[a-z]{2,})/gi;
const URL_SHORTENERS = /^(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|is\.gd|cutt\.ly|rb\.gy|ow\.ly|shorturl\.at|t\.ly)$/i;
/** Endings an Austrian or German authority's website normally has. */
const OFFICIAL_ENDINGS = /\.(?:at|de|eu)$/i;

/** Payment instruction near a bank account, as opposed to a refund to the reader's own account. */
const PAY_TO = /(zahlen sie|überweisen sie|einzahlen|zu überweisen|zu zahlen|zahlungsempfänger|empfänger:|auf (?:das|folgendes) konto|zahlbar)/i;
const REFUND = /(ihr(?:e|em)? konto|ihre bankverbindung|erstatt|gutschrift|auszahl|rückzahlung an sie)/i;

/** Sentences with their offset; a full stop, question mark, exclamation mark or line break ends one. */
function sentences(text: string): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = [];
  for (const m of text.matchAll(/[^.!?\n]+/g)) out.push({ text: m[0], start: m.index });
  return out;
}

/** Up to `radius` characters around a match, on one line, for showing as evidence. */
function excerpt(text: string, index: number, length: number, radius = 40): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + length + radius);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`;
}

/** The text within `radius` characters around a match. */
function around(text: string, index: number, length: number, radius: number): string {
  return text.slice(Math.max(0, index - radius), Math.min(text.length, index + length + radius));
}

export function scamSignals(text: string): ScamSignal[] {
  const signals: ScamSignal[] = [];
  const authority = claimsAuthority(text);

  const brand = BRAND_VOUCHER.exec(text);
  const generic = GENERIC_VOUCHER.exec(text);
  const brandDemand = brand !== null && DEMAND.test(around(text, brand.index, brand[0].length, 200));
  const genericDemand =
    generic !== null &&
    BUY.test(around(text, generic.index, generic[0].length, 200)) &&
    PASS_CODE.test(around(text, generic.index, generic[0].length, 300));
  if (brandDemand || genericDemand) {
    const hit = (brandDemand ? brand : generic) as RegExpExecArray;
    signals.push({
      id: 'voucher-payment',
      severity: 'warning',
      title: 'Payment with gift-card or voucher codes',
      detail: 'Authorities, courts and real debt collectors do not ask to be paid with gift-card or voucher codes. Whoever has the code has the money, and it cannot be traced or refunded.',
      evidence: excerpt(text, hit.index, hit[0].length),
    });
  }

  const crypto = CRYPTO_PAYMENT.exec(text);
  if (crypto) {
    signals.push({
      id: 'crypto-payment',
      severity: 'warning',
      title: 'Payment in cryptocurrency',
      detail: 'Austrian and German authorities do not take payment in Bitcoin or other cryptocurrencies.',
      evidence: excerpt(text, crypto.index, crypto[0].length),
    });
  }

  // Judged per sentence, so a genuine warning ("Teilen Sie Ihren PIN niemandem
  // mit") next to an instruction to enter the PIN online is not read as a request.
  for (const sentence of sentences(text)) {
    const secret = SECRET.exec(sentence.text);
    if (!secret || !SEND_SECRET.test(sentence.text) || NEGATION.test(sentence.text)) continue;
    signals.push({
      id: 'secret-request',
      severity: 'warning',
      title: 'Asks you to send a PIN, TAN or password',
      detail: 'No authority or bank asks you to tell or send them your PIN, TAN, password or card security code. Never send these.',
      evidence: excerpt(text, sentence.start + secret.index, secret[0].length),
    });
    break;
  }

  if (authority) {
    for (const iban of detectIbans(text)) {
      const compact = iban.text.replace(/\s+/g, '').toUpperCase();
      const country = compact.slice(0, 2);
      if (DOMESTIC_IBAN_COUNTRIES.has(country)) continue;
      const context = around(text, iban.start, iban.end - iban.start, 150);
      if (!PAY_TO.test(context) || REFUND.test(context)) continue;
      signals.push({
        id: 'foreign-account',
        severity: 'warning',
        title: `Payment to a bank account outside Austria and Germany (${country})`,
        detail: 'The letter presents itself as coming from an authority, but asks for payment to a foreign bank account. Austrian and German authorities normally use accounts in their own country. Check the bank details with the authority before paying.',
        evidence: `IBAN starting with ${compact.slice(0, 4)}…`,
      });
      break;
    }

    for (const messenger of text.matchAll(new RegExp(MESSENGER.source, 'gi'))) {
      const context = around(text, messenger.index, messenger[0].length, 80);
      if (!MESSENGER_CONTACT.test(context) || FOLLOW_US.test(context)) continue;
      signals.push({
        id: 'messenger-contact',
        severity: 'warning',
        title: `Asks you to get in touch through ${messenger[0]}`,
        detail: 'Authorities do not handle cases or payments through messenger apps. Contact the authority through its official website or a phone number you look up yourself.',
        evidence: excerpt(text, messenger.index, messenger[0].length),
      });
      break;
    }

    for (const m of text.matchAll(URL)) {
      const host = (m[1] ?? '').toLowerCase();
      if (URL_SHORTENERS.test(host) || !OFFICIAL_ENDINGS.test(host)) {
        signals.push({
          id: 'unusual-link',
          severity: 'warning',
          title: `Unusual website: ${host}`,
          detail: 'The letter presents itself as coming from an authority, but links to a website that does not end in .at, .de or .eu, or hides its address behind a link shortener. Type the authority\'s address yourself instead of following this link.',
          evidence: excerpt(text, m.index, m[0].length),
        });
        break;
      }
    }
  }

  for (const premium of text.matchAll(new RegExp(PREMIUM_NUMBER.source, 'g'))) {
    const after = text.slice(premium.index + premium[0].length, premium.index + premium[0].length + 12);
    if (/^\s*uhr/i.test(after)) continue; // "0900-1200 Uhr" is an opening time
    signals.push({
      id: 'premium-number',
      severity: 'warning',
      title: 'Premium-rate phone number',
      detail: 'Calling this number can be expensive. Official bodies do not ask you to call premium-rate numbers.',
      evidence: excerpt(text, premium.index, premium[0].length),
    });
    break;
  }

  const deadline = SHORT_DEADLINE.exec(text);
  if (deadline && THREAT.test(around(text, deadline.index, deadline[0].length, 300))) {
    signals.push({
      id: 'pressure',
      severity: 'warning',
      title: 'Very short deadline with a threat',
      detail: 'A deadline of hours, combined with threats of arrest, account blocking or deportation, is a typical pressure tactic. Real authorities give you time and explain how to object.',
      evidence: excerpt(text, deadline.index, deadline[0].length),
    });
  }

  const inkasso = /inkasso/i.exec(text);
  if (inkasso) {
    signals.push({
      id: 'check-collector',
      severity: 'check',
      title: 'Check the debt collector before paying',
      detail: 'Debt collectors must be registered: in Germany in the Rechtsdienstleistungsregister, in Austria with a trade licence (GISA). Check the company there and use the contact details from the register, not from the letter.',
      evidence: excerpt(text, inkasso.index, inkasso[0].length),
    });
  }

  const qr = /\bQR[\s-]?code/i.exec(text);
  if (qr) {
    signals.push({
      id: 'check-qr',
      severity: 'check',
      title: 'QR code in the letter',
      detail: 'Before you pay through a QR code, check that the recipient and amount shown in your banking app match the letter.',
      evidence: excerpt(text, qr.index, qr[0].length),
    });
  }

  return signals;
}

/** Shown with every result, whatever the signals. */
export const VERIFY_ADVICE =
  'These are warning signs, not a verdict. If you are unsure whether a letter is real, contact the sender using contact details you find yourself, such as the official website, not the ones printed in the letter.';
