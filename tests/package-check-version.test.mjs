import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readDefaultUIKitSpec, readInstalledUIKitVersion } from '../scripts/package-check-version.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'axc-uikit-version-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('reads the default UIKit spec from package.json', (t) => {
  const root = fixture(t);
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ devDependencies: { '@axclogo/uikit': '0.10.0-candidate.1' } }),
  );
  assert.equal(readDefaultUIKitSpec(root), '0.10.0-candidate.1');
});

test('reads the installed UIKit version from the consumer manifest', (t) => {
  const consumerDir = fixture(t);
  const packageDir = join(consumerDir, 'node_modules', '@axclogo', 'uikit');
  mkdirSync(packageDir, { recursive: true });
  writeFileSync(
    join(packageDir, 'package.json'),
    JSON.stringify({ name: '@axclogo/uikit', version: '0.10.0-candidate.1' }),
  );
  assert.equal(readInstalledUIKitVersion(consumerDir), '0.10.0-candidate.1');
});
