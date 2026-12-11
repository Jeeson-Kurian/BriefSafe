import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { callCloudWithContract } from '../src/core/cloud-contract.ts';
import { CloudUnavailableError, planExplainRoute, requireAppCheckToken } from '../src/core/cloud-guard.ts';
import { PrivacyLedger } from '../src/core/ledger.ts';
import { residualHighRisk } from '../src/core/redactor.ts';

const refuse = (): Promise<void> => requireAppCheckToken(null);

describe('App Check fail-closed guard', () => {
  it('rejects when no provider is configured', async () => {
    await assert.rejects(refuse, CloudUnavailableError);
  });
  it('rejects when the token call throws, errors, is empty or hangs', async () => {
    await assert.rejects(() => requireAppCheckToken(() => Promise.reject(new Error('attestation failed'))), CloudUnavailableError);
    await assert.rejects(() => requireAppCheckToken(() => Promise.resolve({ token: 'x', error: new Error('throttled') })), CloudUnavailableError);
    await assert.rejects(() => requireAppCheckToken(() => Promise.resolve({ token: '' })), CloudUnavailableError);
    await assert.rejects(() => requireAppCheckToken(() => new Promise(() => {}), 20), CloudUnavailableError);
  });
  it('passes with a token', async () => {
    await requireAppCheckToken(() => Promise.resolve({ token: 'abc' }));
  });
});

describe('cloud call aborts before sending', () => {
  it('does not generate or record a payload when the preflight fails', async () => {
    const ledger = new PrivacyLedger();
    let sent = 0;
    await assert.rejects(
      callCloudWithContract({
        step: 'Explain', payload: 'redacted', modelLabel: 'm', mapping: {}, ledger,
        normalise: (p) => p,
        generate: async () => { sent++; return '{}'; },
        preflight: refuse,
      }),
      CloudUnavailableError,
    );
    assert.equal(sent, 0);
    assert.equal(ledger.entries.length, 0);
  });
});

describe('route planning', () => {
  it('uses the cloud only when the check passes', async () => {
    assert.deepEqual(await planExplainRoute({ offline: false }, async () => {}), { route: 'cloud' });
  });
  it('falls back to on-device when the check fails, never to an unprotected cloud call', async () => {
    const plan = await planExplainRoute({ offline: false }, refuse);
    assert.equal(plan.route, 'on-device');
  });
  it('stays on-device offline without checking the cloud', async () => {
    let checked = false;
    const plan = await planExplainRoute({ offline: true }, async () => { checked = true; });
    assert.equal(plan.route, 'on-device');
    assert.equal(checked, false);
  });
  it('does not swallow unexpected errors', async () => {
    await assert.rejects(() => planExplainRoute({ offline: false }, () => Promise.reject(new Error('bug'))), /bug/);
  });
});

describe('residual person names (optional gate)', () => {
  const text = 'Sehr geehrter Herr Muster,\nbitte antworten Sie bis 10.12.2026.';
  it('does not gate names by default', () => {
    assert.equal(residualHighRisk(text).length, 0);
  });
  it('gates a visible name when enabled', () => {
    assert.ok(residualHighRisk(text, { blockNames: true }).some((d) => d.kind === 'PERSON'));
  });
  it('does not gate placeholders', () => {
    assert.equal(residualHighRisk('Sehr geehrter Herr [PERSON_1],\nbitte antworten Sie.', { blockNames: true }).length, 0);
  });
});
