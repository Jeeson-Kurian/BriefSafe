import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { detectCountry, HELP_SERVICES, helpFor, mentionsCollection } from '../src/core/help.ts';
import { SAMPLE_LETTERS } from '../src/samples/letters.ts';

describe('help directory', () => {
  it('has complete entries with unique ids and https links', () => {
    const ids = new Set<string>();
    for (const s of HELP_SERVICES) {
      assert.ok(!ids.has(s.id), `duplicate id ${s.id}`);
      ids.add(s.id);
      assert.match(s.url, /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/|$)/, s.id);
      for (const field of [s.name, s.helpsWith, s.cost]) assert.ok(field.trim().length > 0, s.id);
      assert.ok(s.topics.length > 0, s.id);
      assert.equal(/\+?\d[\d ]{6,}/.test(s.helpsWith), false, `${s.id}: no phone numbers, they change`);
    }
  });

  it('covers every topic in both countries', () => {
    for (const country of ['AT', 'DE'] as const) {
      for (const topic of ['legal', 'debt', 'collection', 'integration', 'fraud'] as const) {
        assert.ok(HELP_SERVICES.some((s) => s.country === country && s.topics.includes(topic)), `${country} ${topic}`);
      }
    }
  });
});

describe('country detection', () => {
  it('detects Austrian and German letters', () => {
    assert.equal(detectCountry('Bezirkshauptmannschaft Klagenfurt-Land\n9020 Klagenfurt'), 'AT');
    assert.equal(detectCountry('Österreichische Gesundheitskasse (ÖGK)'), 'AT');
    assert.equal(detectCountry('Jobcenter Berlin Mitte\n10115 Berlin'), 'DE');
    assert.equal(detectCountry('Sehr geehrte Damen und Herren'), null);
  });

  it('matches the sample letters', () => {
    for (const sample of SAMPLE_LETTERS) {
      const expected = sample.id.endsWith('-at') ? 'AT' : sample.id.endsWith('-de') ? 'DE' : null;
      if (expected) assert.equal(detectCountry(sample.text), expected, sample.id);
    }
  });
});

describe('choosing help for a letter', () => {
  it('puts debt collection checks first for an Austrian Inkasso letter', () => {
    const picked = helpFor('AT', { category: 'payment', collection: true, fraud: false });
    assert.deepEqual(picked.slice(0, 2).map((s) => s.id), ['at-schuldenberatung', 'at-gisa']);
    assert.ok(picked.every((s) => s.country === 'AT'));
  });

  it('puts fraud help first when warning signs were found', () => {
    assert.equal(helpFor('DE', { category: 'payment', collection: false, fraud: true })[0]?.id, 'de-polizei-beratung');
  });

  it('offers both countries when the country is unknown', () => {
    const countries = new Set(helpFor(null, { category: 'court', collection: false, fraud: false }).map((s) => s.country));
    assert.deepEqual([...countries].sort(), ['AT', 'DE']);
  });

  it('never lists a service twice', () => {
    const picked = helpFor(null, { category: 'payment', collection: true, fraud: true });
    assert.equal(new Set(picked.map((s) => s.id)).size, picked.length);
  });

  it('recognises debt collection letters', () => {
    assert.equal(mentionsCollection('Inkassobüro Muster GmbH'), true);
    assert.equal(mentionsCollection('Stadtwerke Musterstadt'), false);
  });
});
