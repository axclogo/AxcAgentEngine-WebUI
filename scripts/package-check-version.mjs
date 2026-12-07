import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const readManifest = (path) => JSON.parse(readFileSync(path, 'utf8'));

export function readDefaultUIKitSpec(root) {
  const spec = readManifest(join(root, 'package.json')).devDependencies['@axclogo/uikit'];
  assert.equal(typeof spec, 'string');
  assert.ok(spec);
  return spec;
}

export function readInstalledUIKitVersion(consumerDir) {
  const version = readManifest(
    join(consumerDir, 'node_modules', '@axclogo', 'uikit', 'package.json'),
  ).version;
  assert.equal(typeof version, 'string');
  assert.ok(version);
  return version;
}
