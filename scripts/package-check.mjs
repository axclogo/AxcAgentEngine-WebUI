import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, copyFileSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { build, createServer } from 'vite';
import { chromium } from '@playwright/test';
import { readDefaultUIKitSpec, readInstalledUIKitVersion } from './package-check-version.mjs';
const root = process.cwd();
const defaultUIKitSpec = readDefaultUIKitSpec(root);
const dir = mkdtempSync(join(tmpdir(), 'axc-pack-'));
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });
let server;
let browser;
try {
  run('npm', ['pack', '--pack-destination', dir]);
  const tar = join(
    dir,
    readdirSync(dir).find((x) => x.endsWith('.tgz')),
  );
  const cwd = join(dir, 'consumer');
  mkdirSync(cwd);
  writeFileSync(
    join(cwd, 'package.json'),
    JSON.stringify({
      private: true,
      type: 'module',
      dependencies: {
        '@axclogo/agent-workbench': `file:${tar}`,
        '@axclogo/uikit': process.env.AXC_UIKIT_PACKAGE ?? defaultUIKitSpec,
        '@douyinfe/semi-ui': '2.79.0',
        '@douyinfe/semi-icons': '2.79.0',
        '@antv/g6': '5.1.1',
        react: '18.3.1',
        'react-dom': '18.3.1',
        '@types/react': '18.3.32',
        '@types/react-dom': '18.3.7',
      },
    }),
  );
  run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], cwd);
  const require = createRequire(join(cwd, 'package.json'));
  const packageDir = join(cwd, 'node_modules/@axclogo/agent-workbench');
  const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  const packageRequire = createRequire(resolve(packageDir, manifest.exports['.'].import));
  const uikitRequire = createRequire(require.resolve('@axclogo/uikit/chat'));
  for (const peer of ['react', 'react-dom', '@douyinfe/semi-ui']) {
    assert.equal(packageRequire.resolve(peer), require.resolve(peer));
    assert.equal(uikitRequire.resolve(peer), require.resolve(peer));
  }
  for (const unused of ['@xyflow/react', '@dagrejs/dagre']) assert.throws(() => require.resolve(unused));
  const lock = JSON.parse(readFileSync(join(cwd, 'package-lock.json'), 'utf8'));
  const uikitVersion = readInstalledUIKitVersion(cwd);
  assert.equal(lock.packages['node_modules/@axclogo/uikit'].version, uikitVersion);
  copyFileSync(resolve('scripts/installed-smoke.mjs'), join(cwd, 'smoke.mjs'));
  writeFileSync(
    join(cwd, 'consumer.tsx'),
    `import {AgentStudio, StudioProvider, Workbench, SimulationDetail, createHttpClient} from '@axclogo/agent-workbench';import '@axclogo/agent-workbench/styles.css';const client=createHttpClient({base:'/api'});export const a=<AgentStudio client={client} sections={['chat','agents']}/>;export const b=<StudioProvider client={client}><Workbench scope={{key:'local'}}/><SimulationDetail scope={{key:'local'}} taskId="1"/></StudioProvider>;`,
  );
  run(
    resolve('node_modules/.bin/tsc'),
    [
      '--noEmit',
      '--strict',
      '--skipLibCheck',
      '--jsx',
      'react-jsx',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      '--moduleResolution',
      'nodenext',
      'consumer.tsx',
    ],
    cwd,
  );
  writeFileSync(
    join(cwd, 'index.html'),
    '<meta charset="utf-8"><div id="root"></div><script type="module" src="/smoke.mjs"></script>',
  );
  server = await createServer({
    root: cwd,
    configFile: false,
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  browser = await chromium.launch({ headless: true, executablePath: process.env.AXC_BROWSER_PATH });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0]);
  const result = await page.evaluate(async () => (await import('/smoke.mjs')).run());
  assert.deepEqual(errors, []);
  console.log(`Installed UIKit ${uikitVersion} / React 18.3 / Semi 2.79 browser smoke passed:`, result);
  writeFileSync(
    join(cwd, 'relation.mjs'),
    "export { RelationGraph } from '@axclogo/uikit/graph/relation'; import '@axclogo/uikit/graph/styles.css';",
  );
  await build({
    root: cwd,
    configFile: false,
    logLevel: 'error',
    build: {
      outDir: join(dir, 'relation-dist'),
      lib: { entry: join(cwd, 'relation.mjs'), formats: ['es'], fileName: 'relation' },
    },
  });
  console.log('RelationGraph + styles: Vite production build passed without React Flow/Dagre');
} finally {
  await browser?.close();
  await server?.close();
  console.log('Retained package acceptance directory:', dir);
}
