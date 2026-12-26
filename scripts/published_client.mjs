// Independent Web redeploys may only mirror a Client already jointly released.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const isSha256 = (value) => typeof value === 'string' && value.length === 64 && /^[0-9a-f]{64}$/.test(value);
const isCommit = (value) => typeof value === 'string' && value.length === 40 && /^[0-9a-f]{40}$/.test(value);

function releasePin(receiptPath) {
  const receipt = readJson(receiptPath);
  const configuredOrigin = process.env.PROOFMESH_PRODUCTION_ORIGIN;
  if (!configuredOrigin || receipt.production_origin !== configuredOrigin ||
    !isCommit(receipt.client) || !isCommit(receipt.engine) || typeof receipt.version !== 'string' || !receipt.version) {
    throw new Error('The published joint release does not identify a stable Client for the configured production origin. Complete the joint production release first.');
  }
  return receipt.client;
}

function verifyArchive(dir) {
  const manifest = readJson(join(dir, 'client-bundle.json'));
  const entry = manifest.files?.['client.pyz'];
  const bytes = readFileSync(join(dir, 'client.pyz'));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const digestFile = readFileSync(join(dir, 'client.pyz.sha256'), 'utf8').trim();
  if (manifest.schema !== 1 || typeof manifest.client_version !== 'string' ||
    'channel' in manifest || 'engine_commit' in manifest ||
    manifest.contract?.min !== 1 || manifest.contract?.max !== 1 ||
    !isSha256(entry?.sha256) || entry.sha256 !== sha256 || entry.size !== bytes.length || digestFile !== sha256) {
    throw new Error('Invalid stable Client archive in ' + dir);
  }
  return { version: manifest.client_version, sha256, size: bytes.length };
}

function verifyMirror(hostedDir, publishedDir, receiptPath) {
  releasePin(receiptPath);
  const receipt = readJson(receiptPath);
  const hosted = verifyArchive(hostedDir);
  const published = verifyArchive(publishedDir);
  if ('client_version' in receipt && receipt.client_version !== hosted.version) {
    throw new Error('Hosted Client version does not match the published release receipt.');
  }
  if (hosted.version !== published.version || hosted.sha256 !== published.sha256 || hosted.size !== published.size) {
    throw new Error('Hosted Client does not match the published stable Client. Complete the joint production release first.');
  }
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'pin' && args.length === 1) {
    console.log(releasePin(args[0]));
  } else if (command === 'verify' && args.length === 3) {
    verifyMirror(...args);
    console.log('Hosted Client archive matches the published stable Client.');
  } else {
    throw new Error('Usage: published_client.mjs pin RECEIPT | verify HOSTED_DIR PUBLISHED_DIR RECEIPT');
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
