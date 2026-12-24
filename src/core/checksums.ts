/**
 * Check-digit validators for identifiers we redact.
 *
 * A pure regex for "11 digits" or "10 digits" fires on every reference number
 * in a letter. Validating the check digit keeps the false-positive rate low
 * without letting real identifiers slip through.
 */

/**
 * IBAN lengths from the SWIFT IBAN registry (ISO 13616). Every country is
 * listed, not just DACH: a scam letter or a foreign employer can print a
 * Lithuanian, Maltese or Turkish IBAN, and an IBAN the detector does not know
 * is neither redacted nor stopped by the send gate. The mod-97 check below
 * keeps the longer list from matching ordinary reference numbers.
 */
export const IBAN_LENGTHS: Readonly<Record<string, number>> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29,
  BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DK: 18, DO: 28, EE: 20, EG: 29,
  ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28,
  HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20,
  LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MD: 24, ME: 22, MK: 19,
  MR: 27, MT: 31, MU: 30, NL: 18, NO: 15, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29,
  RO: 24, RS: 22, SA: 24, SC: 31, SE: 24, SI: 19, SK: 24, SM: 27, ST: 25, SV: 28,
  TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20,
};

/** ISO 13616 mod-97 check. Expects the IBAN without spaces. */
export function isValidIban(raw: string): boolean {
  const iban = raw.toUpperCase();
  const expected = IBAN_LENGTHS[iban.slice(0, 2)];
  if (expected === undefined || iban.length !== expected) return false;
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(iban)) return false;

  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const value = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of value) {
      remainder = (remainder * 10 + Number(digit)) % 97;
    }
  }
  return remainder === 1;
}

/**
 * Austrian social security number (Sozialversicherungsnummer), 10 digits:
 * NNN C DDMMYY. The 4th digit is a weighted mod-11 check digit.
 */
export function isValidAustrianSvnr(raw: string): boolean {
  const digits = raw.replace(/\s/g, '');
  if (!/^\d{10}$/.test(digits)) return false;
  if (digits[0] === '0') return false;

  const weights = [3, 7, 9, 0, 5, 8, 4, 2, 1, 6];
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += Number(digits[i]) * (weights[i] ?? 0);
  const check = sum % 11;
  return check !== 10 && check === Number(digits[3]);
}

/**
 * German tax identification number (Steuer-ID), 11 digits,
 * check digit per ISO 7064 MOD 11,10.
 */
export function isValidGermanTaxId(raw: string): boolean {
  const digits = raw.replace(/\s/g, '');
  if (!/^\d{11}$/.test(digits)) return false;
  if (digits[0] === '0') return false;
  return germanTaxIdCheckDigit(digits.slice(0, 10)) === Number(digits[10]);
}

/** Exposed for tests and for generating sample data. */
export function germanTaxIdCheckDigit(firstTen: string): number {
  let product = 10;
  for (const ch of firstTen) {
    let sum = (Number(ch) + product) % 10;
    if (sum === 0) sum = 10;
    product = (sum * 2) % 11;
  }
  const check = 11 - product;
  return check === 10 ? 0 : check;
}
