import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { generateLetters } from '../eval/generate.ts';
import { claimsAuthority, scamSignals } from '../src/core/scam.ts';
import { SAMPLE_LETTERS } from '../src/samples/letters.ts';

/** All letters here are invented. */
const ids = (text: string): string[] => scamSignals(text).map((s) => s.id);
const warnings = (text: string): string[] => scamSignals(text).filter((s) => s.severity === 'warning').map((s) => s.id);

describe('scam warning signs: scam examples', () => {
  it('flags payment with gift-card codes', () => {
    const letter = 'Finanzamt Österreich\nIhre Steuerschuld von 480 Euro ist sofort zu begleichen. Kaufen Sie Paysafecard-Karten im Wert von 480 Euro und senden Sie uns die Codes per E-Mail.';
    assert.ok(ids(letter).includes('voucher-payment'));
  });

  it('flags generic voucher cards only together with buying them and passing on the code', () => {
    const scam = 'Zur Freigabe Ihres Pakets erwerben Sie bitte eine Guthabenkarte über 150 Euro und übermitteln Sie uns den Code.';
    assert.ok(ids(scam).includes('voucher-payment'));
  });

  it('flags payment in cryptocurrency and a 24-hour threat', () => {
    const letter = 'Landespolizeidirektion Wien\nGegen Sie liegt ein Haftbefehl vor. Zahlen Sie innerhalb von 24 Stunden 1.200 Euro in Bitcoin an folgende Wallet-Adresse.';
    const found = ids(letter);
    assert.ok(found.includes('crypto-payment'));
    assert.ok(found.includes('pressure'));
  });

  it('flags a request to send a TAN or login data', () => {
    const letter = 'Sicherheitsprüfung Ihres Kontos: Bitte senden Sie uns Ihre Zugangsdaten und die aktuelle TAN per E-Mail an sicherheit@example.com.';
    assert.ok(ids(letter).includes('secret-request'));
  });

  it('flags payment to a foreign account in a letter from an "authority"', () => {
    const letter = 'Magistrat der Stadt Wien\nBitte überweisen Sie den offenen Betrag auf folgendes Konto: IBAN LT12 1000 0111 0100 1000.';
    const signal = scamSignals(letter).find((s) => s.id === 'foreign-account');
    assert.ok(signal);
    assert.match(signal.title, /\(LT\)/);
    assert.equal(signal.evidence.includes('0111'), false, 'evidence shows only the country and check digits');
  });

  it('flags contact through a messenger app', () => {
    const letter = 'Finanzamt Österreich\nBei Fragen schreiben Sie uns auf WhatsApp unter der Nummer +43 660 1234567.';
    assert.ok(ids(letter).includes('messenger-contact'));
  });

  it('flags links outside .at, .de and .eu and link shorteners in a letter from an "authority"', () => {
    assert.ok(ids('Finanzamt Österreich\nZahlen Sie online unter https://finanzamt-zahlung.com/bezahlen').includes('unusual-link'));
    assert.ok(ids('Zollamt Österreich\nIhr Paket: www.bit.ly/3xYz').includes('unusual-link'));
  });

  it('flags premium-rate numbers in Austria and Germany', () => {
    assert.ok(ids('Rufen Sie uns an: 0900 123 456').includes('premium-number'));
    assert.ok(ids('Hotline: +49 900 1234 5678').includes('premium-number'));
  });

  it('adds checks for debt collectors and QR codes', () => {
    const found = ids('Inkassobüro Muster GmbH\nOffene Forderung 89 Euro. Bezahlen Sie bequem über den QR-Code.');
    assert.ok(found.includes('check-collector'));
    assert.ok(found.includes('check-qr'));
    assert.deepEqual(warnings('Inkassobüro Muster GmbH\nOffene Forderung 89 Euro. Bezahlen Sie bequem über den QR-Code.'), []);
  });
});

describe('scam warning signs: genuine letters stay quiet', () => {
  it('raises no warning on the sample letters', () => {
    for (const sample of SAMPLE_LETTERS) assert.deepEqual(warnings(sample.text), [], sample.id);
  });

  it('raises no warning on any of the 400 evaluation letters', () => {
    for (const letter of generateLetters(400)) assert.deepEqual(warnings(letter.text), [], letter.id);
  });

  it('does not treat a safety warning about a PIN as a request for it', () => {
    const letter = 'Finanzamt Österreich\nIhre Zugangscodes für FinanzOnline: Teilnehmer-Identifikation, Benutzer-Identifikation und PIN. Geben Sie den PIN auf finanzonline.bmf.gv.at ein. Teilen Sie Ihren PIN niemandem mit.';
    assert.deepEqual(warnings(letter), []);
  });

  it('does not flag a municipal energy voucher or a reward code', () => {
    assert.deepEqual(warnings('Marktgemeinde Musterdorf\nSie erhalten einen Energiekostengutschein über 150 Euro. Sie können den Gutschein bei Ihrem Stromlieferanten einlösen.'), []);
    assert.deepEqual(warnings('Als Dankeschön erhalten Sie einen Amazon-Gutschein im Wert von 10 Euro. Ihr Gutscheincode: ABCD-EFGH.'), []);
  });

  it('does not flag a tax letter about cryptocurrency income', () => {
    const letter = 'Finanzamt Österreich\nEinkünfte aus Kryptowährungen sind steuerpflichtig. Gewinne mit Kryptowährungen wurden berücksichtigt. Die Nachzahlung von 320 Euro ist bis 15.02.2027 zu zahlen.';
    assert.deepEqual(warnings(letter), []);
  });

  it('does not flag a refund to the reader\'s own foreign account', () => {
    const letter = 'Finanzamt Österreich\nDie Gutschrift von 230 Euro wird auf Ihr Konto IBAN RO49 AAAA 1B31 0075 9384 0000 überwiesen.';
    assert.deepEqual(warnings(letter), []);
  });

  it('does not flag a municipality\'s WhatsApp channel, official links or opening hours', () => {
    const letter = 'Stadtgemeinde Musterstadt\nFolgen Sie uns auf WhatsApp für aktuelle Informationen. Mehr unter https://www.oesterreich.gv.at und www.musterstadt.at. Parteienverkehr: Mo bis Fr 0900-1200 Uhr, Tel. 0463 537 1234.';
    assert.deepEqual(warnings(letter), []);
  });

  it('does not read text run together by OCR as a web address', () => {
    const letter = 'Finanzamt Österreich\nBitte zahlen Sie bis 15.02.2027.Danach fallen Säumniszuschläge an.Bescheid.Sie können Beschwerde erheben.';
    assert.deepEqual(warnings(letter), []);
  });

  it('does not treat a real deadline of two weeks as pressure', () => {
    const letter = 'Bezirkshauptmannschaft Villach-Land\nStrafverfügung. Sie können binnen zwei Wochen Einspruch erheben. Ersatzfreiheitsstrafe: 12 Stunden.';
    assert.deepEqual(warnings(letter), []);
  });
});

describe('authority cues', () => {
  it('recognises Austrian and German authorities', () => {
    assert.equal(claimsAuthority('Österreichische Gesundheitskasse (ÖGK)'), true);
    assert.equal(claimsAuthority('Jobcenter Berlin Mitte'), true);
    assert.equal(claimsAuthority('Stadtwerke Musterstadt GmbH'), false);
  });
});
