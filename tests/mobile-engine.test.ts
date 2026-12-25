/**
 * The mobile counsellor engine (mobile/src/engine) with fake ports: no phone,
 * no network. Checks the privacy guarantees end to end: what reaches the
 * "cloud", what the ledger records, and what stays behind after a wipe.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { sha256Hex } from '../src/core/ledger.ts';
import { SAMPLE_LETTERS } from '../src/samples/letters.ts';
import type { DeviceModel, EnginePorts, PiiDetector, PiiSpan } from '../mobile/src/engine/ports.ts';
import { normaliseLabel, privacyFilterToDetections } from '../mobile/src/engine/privacy-filter.ts';
import { highlightSegments, keptSpans } from '../mobile/src/engine/highlight.ts';
import { buildReceipt } from '../mobile/src/engine/receipt.ts';
import { CounsellorSession, deviceBlocker, friendlyCloudError, ON_DEVICE_LANGUAGE, sendBlocker } from '../mobile/src/engine/session.ts';

const FINE = SAMPLE_LETTERS.find((l) => l.id === 'fine-at')!.text;
const TODAY = new Date('2026-11-20T10:00:00Z');

const EXPLANATION = {
  sender: 'Municipality',
  documentType: 'Parking fine',
  summary: '[PERSON_1] must pay a parking fine.',
  urgency: 'high',
  actions: [{ title: 'Pay', detail: 'Transfer the amount to [IBAN_1].', dueDate: null }],
  deadlines: [
    { date: '2026-12-02', description: 'Pay the fine', consequence: 'Higher penalty' },
    { date: '2027-03-01', description: 'Invented date', consequence: 'none' },
  ],
  amounts: [{ amount: 'EUR 90,00', purpose: 'Fine' }],
  glossary: [],
  caveats: [],
};

function fakePorts(overrides: Partial<EnginePorts> & { answers?: string[]; payloads?: string[] } = {}): EnginePorts & { payloads: string[] } {
  const payloads = overrides.payloads ?? [];
  const answers = overrides.answers ?? [JSON.stringify(EXPLANATION)];
  return {
    recognizer: { label: 'Fake OCR (on-device)', recognise: async () => FINE },
    cloud: {
      label: 'fake-model (cloud)',
      generate: async (payload) => {
        payloads.push(payload);
        return answers.shift() ?? JSON.stringify(EXPLANATION);
      },
    },
    hash: sha256Hex,
    now: () => TODAY,
    ...overrides,
    payloads,
  };
}

function detector(spans: PiiSpan[], label = 'Fake PII model'): PiiDetector & { calls: number } {
  const d = {
    label,
    calls: 0,
    detect: async () => {
      d.calls++;
      return spans;
    },
  };
  return d;
}

describe('privacyFilterToDetections', () => {
  it('maps names and addresses, accepts BIOES tags, ignores dates and URLs', () => {
    const text = 'Ihre Betreuerin Sabine Moser ist am 03.12.2026 unter www.example.at erreichbar. Sabine Moser hilft.';
    const out = privacyFilterToDetections(text, [
      { label: 'S-private_person', text: 'Sabine Moser' },
      { label: 'private_date', text: '03.12.2026' },
      { label: 'private_url', text: 'www.example.at' },
    ]);
    assert.equal(out.length, 2, 'both occurrences of the name, nothing else');
    assert.ok(out.every((d) => d.kind === 'PERSON' && d.source === 'on-device-model' && d.text === 'Sabine Moser'));
    assert.equal(text.slice(out[0]!.start, out[0]!.end), 'Sabine Moser');
  });

  it('drops spans that are not literally in the text, too short, or numbers tagged as names', () => {
    const text = 'Kundennummer 4711, Herr Huber.';
    const out = privacyFilterToDetections(text, [
      { label: 'private_person', text: 'Hubert' },
      { label: 'private_person', text: 'H' },
      { label: 'private_person', text: '4711' },
      { label: 'account_number', text: '4711' },
    ]);
    assert.deepEqual(
      out.map((d) => [d.kind, d.text]),
      [['REFERENCE', '4711']],
    );
  });

  it('normalises labels', () => {
    assert.equal(normaliseLabel(' B-Private_Person '), 'private_person');
    assert.equal(normaliseLabel('secret'), 'secret');
  });
});

describe('CounsellorSession', () => {
  it('locks sending until the name check ran and the client consented', async () => {
    const session = new CounsellorSession(fakePorts());
    assert.equal(sendBlocker(session.getSnapshot()), 'Load a letter first.');
    await session.loadTypedText(FINE);
    const s = session.getSnapshot();
    assert.equal(s.phase, 'ready');
    assert.equal(s.nameCheck, 'skipped', 'no model loaded');
    assert.equal(s.residual.length, 0);
    assert.match(sendBlocker(s) ?? '', /consent/);

    await session.explain('en');
    const state = session.getSnapshot().explanations.en;
    assert.equal(state?.status, 'failed');
    session.setConsent(true);
    assert.equal(sendBlocker(session.getSnapshot()), null);
  });

  it('sends only redacted text, records its fingerprint and rehydrates locally', async () => {
    const ports = fakePorts();
    const session = new CounsellorSession(ports);
    await session.loadPhoto('file:///fake.jpg');
    session.setConsent(true);
    await session.explain('ar');

    assert.equal(ports.payloads.length, 1);
    const payload = ports.payloads[0]!;
    for (const secret of ['Ayşe', 'Yılmaz', 'AT61 1904 3002 3457 3201', 'Heiglhofstraße']) {
      assert.ok(!payload.includes(secret), `payload leaks ${secret}`);
    }
    assert.match(payload, /\[PERSON_1\]/);
    assert.match(payload, /Write every human-readable field in Arabic\./);

    const s = session.getSnapshot();
    const cloud = s.ledger.filter((e) => e.route === 'cloud');
    assert.equal(cloud.length, 1);
    assert.equal(cloud[0]!.payloadSha256, createHash('sha256').update(payload, 'utf8').digest('hex'));
    assert.equal(cloud[0]!.charsSentOffDevice, payload.length);
    assert.equal(s.charsSent, payload.length);
    assert.deepEqual(
      s.ledger.map((e) => [e.step, e.route]),
      [
        ['Read photo', 'on-device'],
        ['Redact (rules)', 'local'],
        ['Redact', 'local'],
        ['Explain', 'cloud'],
        ['Rehydrate', 'local'],
      ],
    );

    const done = s.explanations.ar;
    assert.equal(done?.status, 'done');
    if (done?.status !== 'done') return;
    assert.equal(done.route, 'cloud');
    assert.match(done.explanation.summary, /Ayşe Yılmaz/, 'rehydrated on the device');
    assert.match(done.explanation.actions[0]!.detail, /AT61 1904 3002 3457 3201/);
    assert.deepEqual(
      done.deadlines.map((d) => d.grounding),
      ['calculated', 'inferred'],
      '"binnen zwei Wochen" from 18.11.2026 is calculated; the invented date is flagged',
    );
  });

  it('retries once on invented placeholders and neutralises what is still unknown', async () => {
    const bad = JSON.stringify({ ...EXPLANATION, summary: 'Ask [PERSON_7] for help.' });
    const ports = fakePorts({ answers: [bad, bad] });
    const session = new CounsellorSession(ports);
    await session.loadTypedText(FINE);
    session.setConsent(true);
    await session.explain('en');
    assert.equal(ports.payloads.length, 2);
    assert.match(ports.payloads[1]!, /PERSON_7/, 'the retry names the invented token');
    const done = session.getSnapshot().explanations.en;
    assert.equal(done?.status, 'done');
    if (done?.status === 'done') assert.ok(!done.explanation.summary.includes('[PERSON_7]'));
  });

  it('uses the on-device model for names the rules miss, and locks sending while it runs', async () => {
    const letter = `${FINE}\n\nIhre Betreuerin Sabine Moser begleitet Sie gerne.`;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow: PiiDetector = {
      label: 'Fake PII model',
      detect: async () => {
        await gate;
        return [{ label: 'private_person', text: 'Sabine Moser' }];
      },
    };
    const ports = fakePorts();
    const session = new CounsellorSession(ports);
    session.setDetector(slow);
    session.setConsent(true);
    const loading = session.loadTypedText(letter);
    await new Promise((r) => setImmediate(r));
    assert.equal(session.getSnapshot().nameCheck, 'running');
    assert.match(sendBlocker(session.getSnapshot()) ?? '', /name check/);
    await session.explain('en');
    assert.equal(ports.payloads.length, 0, 'nothing sent while the check runs');

    release();
    await loading;
    const s = session.getSnapshot();
    assert.equal(s.nameCheck, 'done');
    assert.match(s.nameCheckNote, /found 1 item/);
    assert.ok(!s.redaction!.redactedText.includes('Sabine Moser'));
    assert.ok(s.ledger.some((e) => e.step === 'Find names (AI)' && e.route === 'on-device'));
  });

  it('runs the check when the model arrives after the letter', async () => {
    const session = new CounsellorSession(fakePorts());
    await session.loadTypedText(FINE);
    assert.equal(session.getSnapshot().nameCheck, 'skipped');
    const d = detector([]);
    session.setDetector(d);
    await new Promise((r) => setImmediate(r));
    assert.equal(d.calls, 1);
    assert.equal(session.getSnapshot().nameCheck, 'done');
  });

  it('keeps working with rules when the on-device model fails', async () => {
    const session = new CounsellorSession(fakePorts());
    session.setDetector({ label: 'broken', detect: async () => Promise.reject(new Error('RESOURCE_BUSY')) });
    await session.loadTypedText(FINE);
    const s = session.getSnapshot();
    assert.equal(s.nameCheck, 'failed');
    assert.match(s.nameCheckNote, /RESOURCE_BUSY/);
    session.setConsent(true);
    assert.equal(sendBlocker(session.getSnapshot()), null, 'rules and review still protect the letter');
  });

  it('never lets the counsellor keep a high-risk item, and drops stale explanations on change', async () => {
    const session = new CounsellorSession(fakePorts());
    await session.loadTypedText(FINE);
    session.setConsent(true);
    const s = session.getSnapshot();
    const iban = s.redaction!.applied.find((d) => d.kind === 'IBAN')!;
    session.toggleKeep(iban);
    assert.ok(!session.getSnapshot().redaction!.redactedText.includes('AT61'));

    await session.explain('en');
    assert.equal(session.getSnapshot().explanations.en?.status, 'done');
    const city = session.getSnapshot().redaction!.applied.find((d) => d.kind === 'POSTCODE_CITY')!;
    session.toggleKeep(city);
    assert.equal(session.getSnapshot().explanations.en, undefined, 'explanation was for a different payload');
    session.addCustomTerm('Strafamt');
    assert.ok(!session.getSnapshot().redaction!.redactedText.includes('Strafamt'));
  });

  it('discards a slow photo after a wipe and leaves nothing behind', async () => {
    let finish!: (text: string) => void;
    const ports = fakePorts({
      recognizer: { label: 'slow OCR', recognise: () => new Promise<string>((resolve) => (finish = resolve)) },
    });
    const session = new CounsellorSession(ports);
    const reading = session.loadPhoto('file:///fake.jpg');
    assert.equal(session.getSnapshot().phase, 'reading');
    session.wipe();
    finish(FINE);
    await reading;
    const s = session.getSnapshot();
    assert.equal(s.phase, 'empty');
    assert.equal(s.text, '');
    assert.equal(s.ledger.length, 0);
    assert.equal(s.consent, false);
  });

  it('reports an empty OCR result instead of loading nothing', async () => {
    const session = new CounsellorSession(fakePorts({ recognizer: { label: 'ocr', recognise: async () => '   ' } }));
    await session.loadPhoto('file:///blank.jpg');
    const s = session.getSnapshot();
    assert.equal(s.phase, 'empty');
    assert.match(s.error ?? '', /No text found/);
  });

  it('turns cloud failures into a message without throwing', async () => {
    const session = new CounsellorSession(
      fakePorts({ cloud: { label: 'down', generate: async () => Promise.reject(new TypeError('Network request failed')) } }),
    );
    await session.loadTypedText(FINE);
    session.setConsent(true);
    await session.explain('en');
    const state = session.getSnapshot().explanations.en;
    assert.equal(state?.status, 'failed');
    if (state?.status === 'failed') assert.match(state.message, /No connection/);
    assert.equal(session.getSnapshot().ledger.filter((e) => e.route === 'cloud').length, 1, 'the attempt is still on record');
  });
});

describe('receipt', () => {
  it('lists fingerprints and never the letter or the mapping', async () => {
    const session = new CounsellorSession(fakePorts());
    await session.loadTypedText(FINE);
    session.setConsent(true);
    await session.explain('en');
    const s = session.getSnapshot();
    const receipt = buildReceipt(s.ledger, TODAY);
    const sha = s.ledger.find((e) => e.route === 'cloud')!.payloadSha256!;
    assert.match(receipt, new RegExp(sha));
    assert.match(receipt, /1 request\(s\)/);
    for (const secret of ['Ayşe', 'Yılmaz', 'AT61', 'Heiglhofstraße', 'Strafamt']) {
      assert.ok(!receipt.includes(secret), `receipt leaks ${secret}`);
    }
  });
});

describe('friendlyCloudError', () => {
  it('explains App Check, quota and network failures', () => {
    assert.match(friendlyCloudError(new Error('AppCheck token fetch failed')), /App Check/);
    assert.match(friendlyCloudError(new Error('[429] RESOURCE_EXHAUSTED')), /quota/);
    assert.match(friendlyCloudError(new TypeError('Network request failed')), /No connection/);
    assert.match(friendlyCloudError('weird'), /The explanation failed: weird/);
  });
});

describe('review helpers', () => {
  it('highlightSegments rebuilds the letter exactly and labels every removed span', async () => {
    const session = new CounsellorSession(fakePorts());
    await session.loadTypedText(FINE);
    const { text, redaction } = session.getSnapshot();
    const segments = highlightSegments(text, redaction!.applied);
    assert.equal(segments.map((s) => s.text).join(''), text);
    const marked = segments.filter((s) => s.placeholder);
    assert.equal(marked.length, redaction!.applied.length);
    assert.ok(marked.some((s) => s.text === 'Ayşe Yılmaz' && /^\[PERSON_\d+\]$/.test(s.placeholder!)));
  });

  it('a kept span can be removed again', async () => {
    const session = new CounsellorSession(fakePorts());
    await session.loadTypedText(FINE);
    const city = session.getSnapshot().redaction!.applied.find((d) => d.kind === 'POSTCODE_CITY')!;
    session.toggleKeep(city);
    const kept = keptSpans(session.getSnapshot().text, session.getSnapshot().keep);
    assert.deepEqual(kept.map((k) => k.text), [city.text]);
    session.unkeep(kept[0]!.key);
    assert.equal(session.getSnapshot().keep.size, 0);
    assert.ok(!session.getSnapshot().redaction!.redactedText.includes(city.text));
  });

  it('keptSpans ignores malformed keys', () => {
    assert.deepEqual(keptSpans('abc', new Set(['x:y', '2:9', '1:1', '0:2'])), [{ key: '0:2', text: 'ab' }]);
  });
});

describe('emulator smoke test', () => {
  it('expects the same number of removed items as the rules produce in Node', async () => {
    const { readFileSync } = await import('node:fs');
    const script = readFileSync(new URL('../mobile/scripts/smoke_android.py', import.meta.url), 'utf8');
    const title = /^SAMPLE_TITLE = "(.+)"$/m.exec(script)?.[1];
    const expected = Number(/^EXPECTED_ITEMS = (\d+)$/m.exec(script)?.[1]);
    const sample = SAMPLE_LETTERS.find((l) => l.title === title);
    assert.ok(sample, `no sample letter titled ${title}`);
    const session = new CounsellorSession(fakePorts());
    await session.loadTypedText(sample.text);
    assert.equal(session.getSnapshot().redaction!.applied.length, expected);
  });
});

/** A fake Gemini Nano: answers entity prompts and explain prompts with fixed JSON. */
function nano(entities: { text: string; type: string }[], explanation: object = EXPLANATION): DeviceModel & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    label: 'Fake Gemini Nano (on-device)',
    prompts,
    generate: async (prompt: string) => {
      prompts.push(prompt);
      return prompt.startsWith('Find personal data') ? JSON.stringify({ entities }) : JSON.stringify(explanation);
    },
  };
}

describe('Gemini Nano on the phone', () => {
  it('runs a second name check; hints count only if they are in the letter', async () => {
    const ports = fakePorts();
    const session = new CounsellorSession(ports);
    const model = nano([{ text: 'Mirela Popescu', type: 'PERSON' }, { text: 'Hubert Invented', type: 'PERSON' }]);
    session.setDeviceModel(model);
    const letter = `${FINE}\nIhre Ansprechpartnerin ist Mirela Popescu.`;
    await session.loadTypedText(letter);
    const s = session.getSnapshot();
    assert.equal(s.nameCheck, 'done');
    assert.equal(s.onDeviceAi, true);
    assert.ok(s.redaction?.redactedText.includes('Mirela Popescu') === false, 'the name found only by Gemini Nano is redacted');
    assert.equal(s.redaction?.applied.some((d) => d.text === 'Hubert Invented'), false, 'an invented hint is ignored');
    const entry = s.ledger.find((e) => e.step === 'Find names (AI)');
    assert.equal(entry?.route, 'on-device');
    assert.match(entry?.model ?? '', /Gemini Nano/);
    assert.equal(ports.payloads.length, 0, 'nothing reached the cloud');
  });

  it('explains on the phone without consent and without sending anything', async () => {
    const ports = fakePorts();
    const session = new CounsellorSession(ports);
    const model = nano([]);
    session.setDeviceModel(model);
    await session.loadTypedText(FINE);
    assert.equal(deviceBlocker(session.getSnapshot()), null, 'no consent needed: nothing leaves the phone');
    assert.match(sendBlocker(session.getSnapshot()) ?? '', /consent/, 'the cloud still needs consent');

    await session.explainOnDevice();
    const s = session.getSnapshot();
    const state = s.explanations[ON_DEVICE_LANGUAGE];
    assert.equal(state?.status, 'done');
    if (state?.status !== 'done') return;
    assert.equal(ports.payloads.length, 0);
    assert.equal(s.charsSent, 0);
    assert.match(state.note, /Nothing was sent/);
    assert.equal(state.route, 'on-device');
    const explainPrompt = model.prompts.find((p) => p.startsWith('Summarise'));
    assert.ok(explainPrompt);
    assert.equal(explainPrompt.includes('AT61'), false, 'Gemini Nano sees the redacted letter only');
    assert.equal(state.explanation.summary.includes('[PERSON_1]'), false, 'placeholders are filled back in on the phone');
    assert.equal(state.deadlines.find((d) => d.date === '2027-03-01')?.grounding, 'inferred');
    assert.equal(s.ledger.at(-1)?.step, 'Explain (on this phone)');
  });

  it('neutralises placeholders Gemini Nano invents', async () => {
    const session = new CounsellorSession(fakePorts());
    session.setDeviceModel(nano([], { ...EXPLANATION, summary: 'Pay [IBAN_9] for [PERSON_1].' }));
    await session.loadTypedText(FINE);
    await session.explainOnDevice();
    const state = session.getSnapshot().explanations[ON_DEVICE_LANGUAGE];
    assert.equal(state?.status, 'done');
    if (state?.status === 'done') assert.equal(state.explanation.summary.includes('[IBAN_9]'), false);
  });

  it('reports Gemini Nano failures without throwing', async () => {
    const session = new CounsellorSession(fakePorts());
    session.setDeviceModel({ label: 'Broken Nano', generate: async (p) => (p.startsWith('Find personal data') ? '{"entities": []}' : Promise.reject(new Error('quota exceeded'))) });
    await session.loadTypedText(FINE);
    await session.explainOnDevice();
    const state = session.getSnapshot().explanations[ON_DEVICE_LANGUAGE];
    assert.equal(state?.status, 'failed');
    if (state?.status === 'failed') assert.match(state.message, /quota exceeded/);
  });

  it('is off without a model, and stays known after a wipe', async () => {
    const session = new CounsellorSession(fakePorts());
    assert.match(deviceBlocker(session.getSnapshot()) ?? '', /not available/);
    session.setDeviceModel(nano([]));
    session.wipe();
    assert.equal(session.getSnapshot().onDeviceAi, true);
    session.setDeviceModel(null);
    assert.equal(session.getSnapshot().onDeviceAi, false);
  });
});
