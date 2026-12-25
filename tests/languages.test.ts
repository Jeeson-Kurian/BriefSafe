import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isValidIban } from '../src/core/checksums.ts';
import { detectIbans } from '../src/core/detectors.ts';
import {
  buildCloudPrompt,
  isLessCommonLanguage,
  isRtlLanguage,
  languageLabel,
  languagePromptName,
  OUTPUT_LANGUAGES,
} from '../src/core/explanation.ts';
import { redact, residualHighRisk } from '../src/core/redactor.ts';
import { speechLang } from '../src/ui/speech.ts';

describe('explanation languages', () => {
  it('has more than thirty languages with unique codes', () => {
    const codes = OUTPUT_LANGUAGES.map((l) => l.code);
    assert.equal(new Set(codes).size, codes.length);
    assert.ok(codes.length > 30);
  });

  it('gives the model an English, unambiguous language name', () => {
    assert.equal(languagePromptName('prs'), 'Dari (Afghan Persian)');
    assert.equal(languagePromptName('ku'), 'Kurmanji Kurdish (Latin script)');
    assert.match(languagePromptName('de-simple'), /Einfache Sprache/);
    assert.equal(languagePromptName('xx'), 'English');
    assert.match(buildCloudPrompt('Text', 'ps', '2026-12-24'), /Write every human-readable field in Pashto\./);
  });

  it('marks right-to-left scripts', () => {
    for (const code of ['ar', 'fa', 'prs', 'ps', 'ur', 'ckb']) assert.equal(isRtlLanguage(code), true, code);
    for (const code of ['en', 'ku', 'tr', 'ti']) assert.equal(isRtlLanguage(code), false, code);
  });

  it('flags languages where the wording may be less reliable', () => {
    assert.equal(isLessCommonLanguage('ti'), true);
    assert.equal(isLessCommonLanguage('de-simple'), false);
  });

  it('keeps the original labels and falls back to English', () => {
    assert.equal(languageLabel('tr'), 'Türkçe');
    assert.equal(languageLabel('xx'), 'English');
  });

  it('maps every language to its own speech tag', () => {
    for (const { code } of OUTPUT_LANGUAGES) {
      if (code !== 'en') assert.notEqual(speechLang(code), 'en', code);
    }
  });
});

describe('IBANs from every registry country', () => {
  // Published example IBANs (SWIFT registry and banks' public examples).
  const examples = [
    'LT121000011101001000',
    'MT84MALT011000012345MTLCAST001S',
    'UA213223130000026007233566001',
    'XK051212012345678906',
    'TR330006100519786457841326',
    'SC18SSCB11010000000000001497USD',
  ];

  it('validates them', () => {
    for (const iban of examples) assert.equal(isValidIban(iban), true, iban);
  });

  it('redacts a Lithuanian IBAN and the send gate sees it', () => {
    const text = 'Bitte überweisen Sie auf IBAN LT12 1000 0111 0100 1000 bis Freitag.';
    assert.equal(detectIbans(text).length, 1);
    const r = redact(text);
    assert.equal(r.redactedText.includes('LT12'), false);
    assert.equal(residualHighRisk(text).length > 0, true);
  });
});
