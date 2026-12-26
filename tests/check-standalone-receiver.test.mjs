import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readlinkSync, writeFileSync, symlinkSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const engine = '0'.repeat(40), client = '1'.repeat(40), web = '2'.repeat(40);
const receipt = { engine, client, version: '4.5.0', client_version: '4.2.1', production_origin: 'https://prod.example' };
const write = (path, data) => writeFileSync(path, JSON.stringify(data));

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'pm-web-receiver-'));
  const prod = join(dir, 'production');
  mkdirSync(join(prod, 'host'), { recursive: true });
  mkdirSync(join(prod, 'assets', 'client'), { recursive: true });
  mkdirSync(join(prod, 'old-web'));
  symlinkSync(join(prod, 'old-web'), join(prod, 'web'));
  write(join(prod, 'host', 'release.json'), receipt);
  write(join(prod, 'assets', 'release.json'), receipt);
  writeFileSync(join(prod, 'assets', 'client', 'client.pyz'), 'published stable bytes');
  const stage = join(dir, 'candidate');
  mkdirSync(join(stage, 'assets'), { recursive: true });
  mkdirSync(join(stage, 'client', 'v3'), { recursive: true });
  writeFileSync(join(stage, 'index.html'), '<div id="root"></div>\n<script src="/assets/index-test.js"></script>\n<link href="/assets/index-test.css">');
  writeFileSync(join(stage, 'assets', 'index-test.js'), 'console.log(1)');
  writeFileSync(join(stage, 'assets', 'index-test.css'), 'body {}');
  writeFileSync(join(stage, 'client', 'v3', 'client.pyz'), 'published stable bytes');
  write(join(stage, '.proofmesh-client-release.json'), receipt);
  const receiver = join(dir, 'receiver.sh');
  // Replace only the fixed production directory and disk-space requirement in
  // this disposable copy, never in the real receiver. All locks/cutover/parity checks run.
  writeFileSync(receiver, readFileSync('deploy/proofmesh-prod-web-deploy.sh', 'utf8')
    .replace('PROD_DIR="/opt/proofmesh/production"', 'PROD_DIR="' + prod + '"')
    .replace('MIN_FREE_KB=$((4 * 1024 * 1024))', 'MIN_FREE_KB=0'));
  return { dir, prod, stage, receiver, send() {
    const archive = spawnSync('tar', ['-czf', '-', '-C', stage, '.']);
    assert.equal(archive.status, 0);
    return spawnSync('bash', [receiver, web], { input: archive.stdout, encoding: 'utf8' });
  }, cleanup() { rmSync(dir, { recursive: true, force: true }); } };
}

test('upgraded standalone receiver advertises capability and accepts matching active joint release', () => {
  const f = fixture();
  try {
    const cap = spawnSync('bash', [f.receiver, 'stable-parity-v1'], { encoding: 'utf8' });
    assert.equal(cap.status, 0);
    assert.equal(cap.stdout.trim(), 'stable-parity-v1');
    assert.notEqual(spawnSync('bash', [f.receiver, 'stable-parity-v1 extra']).status, 0);
    const result = f.send();
    assert.equal(result.status, 0, result.stderr);
    const currentWeb = readlinkSync(join(f.prod, 'web'));
    assert.notEqual(currentWeb, join(f.prod, 'old-web'));
    assert.equal(readFileSync(join(currentWeb, 'client', 'v3', 'client.pyz'), 'utf8'), 'published stable bytes');
    assert.equal(existsSync(join(currentWeb, '.proofmesh-client-release.json')), false);
  } finally { f.cleanup(); }
});

test('receiver refuses partial joint cutover, obsolete receipt, missing receipt or mismatched stable bytes', () => {
  for (const mutate of [
    (f) => write(join(f.prod, 'host', 'release.json'), { ...receipt, engine: 'a'.repeat(40) }),
    (f) => { for (const component of ['host', 'assets']) write(join(f.prod, component, 'release.json'), { ...receipt, engine: 'a'.repeat(40) }); },
    (f) => rmSync(join(f.prod, 'assets', 'release.json')),
    (f) => rmSync(join(f.stage, '.proofmesh-client-release.json')),
    (f) => writeFileSync(join(f.stage, 'client', 'v3', 'client.pyz'), 'obsolete bytes'),
    (f) => write(join(f.prod, 'assets', 'release.json'), { ...receipt, production_origin: 'https://new-prod.example' }),
  ]) {
    const f = fixture();
    try {
      mutate(f);
      const result = f.send();
      assert.notEqual(result.status, 0, result.stdout);
      assert.equal(readlinkSync(join(f.prod, 'web')), join(f.prod, 'old-web'));
    } finally { f.cleanup(); }
  }
});
