import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const origin = 'https://production-fixture.example';
const pin = '0123456789abcdef0123456789abcdef01234567';
const run = (...args) => spawnSync(process.execPath, ['scripts/published_client.mjs', ...args], {
  env: { ...process.env, PROOFMESH_PRODUCTION_ORIGIN: origin }, encoding: 'utf8',
});

test('manual Web deploy only takes the latest joint release pin for this origin', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-release-'));
  try {
    const receipt = join(dir, 'release.json');
    const version = { engine: pin, version: '4.5.0' };
    writeFileSync(receipt, JSON.stringify({ ...version, client: pin, production_origin: origin }));
    const valid = run('pin', receipt);
    assert.equal(valid.status, 0);
    assert.equal(valid.stdout.trim(), pin);
    for (const invalid of [{ client: pin }, { client: pin, production_origin: 'https://other.example' },
      { client: 'dev', production_origin: origin }, { client: pin + '\n', production_origin: origin },
      { client: pin, production_origin: origin, engine: '' }, { client: pin, production_origin: origin, version: '' }]) {
      writeFileSync(receipt, JSON.stringify({ ...version, ...invalid }));
      assert.notEqual(run('pin', receipt).status, 0);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function makeBundle(dir, payload, fields = {}) {
  const bytes = Buffer.from(payload);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  writeFileSync(join(dir, 'client.pyz'), bytes);
  writeFileSync(join(dir, 'client.pyz.sha256'), sha256 + '\n');
  writeFileSync(join(dir, 'client-bundle.json'), JSON.stringify({
    schema: 1, client_version: '4.2.1', contract: { min: 1, max: 1 },
    files: { 'client.pyz': { sha256, size: bytes.length } }, ...fields,
  }));
}

test('manual Web deploy refuses different or invalid stable archives before upload', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-client-'));
  try {
    const hosted = join(dir, 'hosted'), raw = join(dir, 'raw');
    mkdirSync(hosted); mkdirSync(raw);
    const receipt = join(dir, 'release.json');
    const release = { engine: pin, client: pin, version: '4.5.0', production_origin: origin, client_version: '4.2.1' };
    writeFileSync(receipt, JSON.stringify(release));
    makeBundle(hosted, 'already released');
    makeBundle(raw, 'already released');
    assert.equal(run('verify', hosted, raw, receipt).status, 0);
    writeFileSync(receipt, JSON.stringify({ ...release, client_version: '4.3.0' }));
    assert.notEqual(run('verify', hosted, raw, receipt).status, 0);
    writeFileSync(receipt, JSON.stringify(release));
    makeBundle(raw, 'not yet released');
    assert.notEqual(run('verify', hosted, raw, receipt).status, 0);
    makeBundle(raw, 'already released', { client_version: '4.3.0' });
    assert.notEqual(run('verify', hosted, raw, receipt).status, 0);
    makeBundle(raw, 'already released', { channel: 'dev' });
    assert.notEqual(run('verify', hosted, raw, receipt).status, 0);
    makeBundle(raw, 'already released');
    writeFileSync(join(raw, 'client.pyz'), 'corrupted');
    assert.notEqual(run('verify', hosted, raw, receipt).status, 0);
    makeBundle(raw, 'already released');
    writeFileSync(join(raw, 'client.pyz.sha256'), '0'.repeat(64));
    assert.notEqual(run('verify', hosted, raw, receipt).status, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
