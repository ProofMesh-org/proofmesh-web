import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { test } from 'node:test';

function validate(origin) {
  return spawnSync(process.execPath, ['scripts/validate_production_origin.mjs'], {
    env: { ...process.env, PROOFMESH_PRODUCTION_ORIGIN: origin },
    encoding: 'utf8',
  });
}

test('production workflow accepts only explicit HTTPS DNS origins', () => {
  for (const origin of ['https://production-fixture.example', 'https://host.example:8443', 'https://EXAMPLE.COM:443', 'https://127.0.0.1', `https://${'a'.repeat(63)}.example`]) {
    assert.equal(validate(origin).status, 0, origin);
  }
  for (const origin of ['', 'http://host.example', 'https://host.example/', 'https://host.example/team',
    'https://host.example?x=y', 'https://host.example#frag', 'https://u:p@host.example',
    'https://host.example/..', 'https://host.example:0', 'https://host.example:65536',
    'https://localhost', 'https://.example', 'https://host..example', 'https://host.example.',
    'https://-host.example', 'https://host-.example', 'https://host_name.example',
    `https://${'a'.repeat(64)}.example`, 'https://host.example\n', ' https://host.example', 'not an origin']) {
    const result = validate(origin);
    assert.notEqual(result.status, 0, origin);
    assert.match(result.stderr, /PROOFMESH_PRODUCTION_ORIGIN/);
  }
});
