import { after, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/check_public_rankings.mjs', import.meta.url));
const servers = [];
after(() => Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve)))));

async function runGate(handler) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const child = spawn(process.execPath, [script, `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const code = await new Promise((resolve) => child.once('close', resolve));
  return { code, stdout, stderr };
}

it('passes only when both public snapshot variants have scrubbed rows and aggregate arrays', async () => {
  let count = 0;
  const result = await runGate((_request, response) => {
    count += 1;
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ leaderboards: { members: [], verifiers: [], models: [], harnesses: [] } }));
  });
  assert.equal(count, 2);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /passed/);
});

it('fails closed on exposed rows without printing the response body', async () => {
  const secret = 'sensitive-member-response';
  const result = await runGate((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ leaderboards: { members: [{ member: secret }], verifiers: [], models: [], harnesses: [] } }));
  });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /failed/);
  assert.ok(!result.stderr.includes(secret));
});

it('rejects redirects without following them', async () => {
  let requests = 0;
  const result = await runGate((_request, response) => {
    requests += 1;
    response.writeHead(302, { Location: '/safe' }).end('redirect-body-secret');
  });
  assert.equal(requests, 1);
  assert.notEqual(result.code, 0);
  assert.ok(!result.stderr.includes('redirect-body-secret'));
});
