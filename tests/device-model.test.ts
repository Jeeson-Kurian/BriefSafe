/**
 * The fail-closed check in front of every ONLY_ON_DEVICE call.
 *
 * Firebase AI Logic 12 creates no on-device adapter when the browser has no
 * LanguageModel API and then sends ONLY_ON_DEVICE requests to the cloud
 * (fixed upstream in @firebase/ai 3.2.0). BriefSafe therefore checks the
 * model itself; these tests pin that check and make sure no on-device call
 * in src/ai can skip it.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import { assertDeviceModelReady, DeviceModelUnavailableError, getDeviceAvailability } from '../src/ai/device-model.ts';

const globals = globalThis as { LanguageModel?: unknown };

function installModel(availability: () => Promise<string>): void {
  globals.LanguageModel = { availability, create: async () => ({ destroy() {} }) };
}

afterEach(() => {
  delete globals.LanguageModel;
});

describe('assertDeviceModelReady', () => {
  it('refuses when the browser has no LanguageModel API, the case Firebase 12 sends to the cloud', async () => {
    assert.equal(await getDeviceAvailability(), 'unsupported');
    await assert.rejects(assertDeviceModelReady(), (error: unknown) => {
      assert.ok(error instanceof DeviceModelUnavailableError);
      assert.equal(error.availability, 'unsupported');
      assert.match(error.message, /nothing was sent/i);
      return true;
    });
  });

  for (const state of ['downloadable', 'downloading', 'unavailable']) {
    it(`refuses while Gemini Nano is ${state}`, async () => {
      installModel(async () => state);
      await assert.rejects(assertDeviceModelReady(), (error: unknown) => error instanceof DeviceModelUnavailableError && error.availability === state);
    });
  }

  it('refuses when the availability check itself fails', async () => {
    installModel(async () => {
      throw new Error('broken');
    });
    await assert.rejects(assertDeviceModelReady(), (error: unknown) => error instanceof DeviceModelUnavailableError && error.availability === 'unavailable');
  });

  it('lets the call through only when Gemini Nano is available', async () => {
    installModel(async () => 'available');
    await assertDeviceModelReady();
  });
});

describe('every on-device call in src/ai is guarded', () => {
  it('checks the model before each onDevice / onDeviceEntities call', () => {
    const dir = new URL('../src/ai/', import.meta.url);
    let calls = 0;
    for (const name of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      const source = readFileSync(new URL(name, dir), 'utf8');
      const starts = [...source.matchAll(/^(?:export )?(?:async )?function \w+/gm)].map((m) => m.index ?? 0);
      for (const call of source.matchAll(/\b(?:onDevice|onDeviceEntities)\.generateContent\(/g)) {
        calls++;
        const at = call.index ?? 0;
        const start = Math.max(0, ...starts.filter((i) => i < at));
        assert.match(source.slice(start, at), /await assertDeviceModelReady\(\);/, `${name}: an on-device call at offset ${at} runs without the fail-closed check`);
      }
    }
    // OCR, name check, offline explanation and quick look.
    assert.ok(calls >= 4, `expected at least 4 on-device calls, found ${calls}`);
  });
});
