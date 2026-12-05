// Real HTTP host, BGE and local embedding provider; isolated data survives one restart.
// 真实 HTTP 宿主、BGE 与本地向量服务；隔离数据跨一次重启保留。
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { build, preview } from 'vite';
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';

const root = mkdtempSync(join(tmpdir(), 'axc-knowledge-'));
const evidence = process.env.AXC_SHOTS ?? 'docs/evidence/knowledge-modes';
mkdirSync(evidence, { recursive: true });
const python = process.env.AXC_PYTHON ?? '.venv/bin/python';
const api = 'http://127.0.0.1:8767';
const embedding = 'http://127.0.0.1:8768/v1';
const children = [];
let logs = '',
  browser,
  web;
function start(args) {
  const child = spawn(python, args, {
    env: { ...process.env, AXC_DATA: root, AXC_SEED: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (b) => (logs += b));
  child.stderr.on('data', (b) => (logs += b));
  children.push(child);
  return child;
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const done = once(child, 'exit');
  child.kill('SIGTERM');
  await done;
}
async function ready(url) {
  for (let n = 0; n < 100; n++) {
    if (
      await fetch(url).then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('服务未启动：' + url + logs);
}
async function request(path, body, method = 'POST') {
  const r = await fetch(
    api + path,
    body === undefined
      ? undefined
      : {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
  );
  const value = await r.json();
  assert.ok(r.ok, JSON.stringify(value));
  return value;
}
async function run(agent) {
  const c = await request('/api/conversation', { scope: { key: 'local' }, agentId: agent });
  const path = '/api/conversation/' + c.id + '?scope=' + encodeURIComponent('{"key":"local"}');
  await request(path, {
    type: 'send',
    requestId: 'probe-' + c.id,
    text: '查询备份口令并核对原文',
    attachments: [],
    mode: 'send',
  });
  for (let n = 0; n < 200; n++) {
    const state = await request(path);
    if (state.meta.status !== 'running') {
      assert.equal(state.meta.status, 'completed', JSON.stringify(state.messages));
      return state.messages.flatMap((m) => m.parts ?? []).filter((p) => p.kind === 'tool');
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('对话未结束');
}
const hostArgs = [
  '-m',
  'uvicorn',
  'knowledge_host_app:app',
  '--app-dir',
  'tests',
  '--host',
  '127.0.0.1',
  '--port',
  '8767',
];
try {
  for (const port of [5173, 8767, 8768]) {
    assert.equal(
      await fetch(`http://127.0.0.1:${port}`).then(
        () => true,
        () => false,
      ),
      false,
      `端口 ${port} 已占用`,
    );
  }
  start(['tests/embedding_server.py', '--port', '8768']);
  let host = start(hostArgs);
  await Promise.all([ready(api + '/api/agents'), ready(embedding + '/calls')]);
  const kb = await request('/api/knowledge', { name: '双模式验收' });
  await request(`/api/knowledge/${kb.id}/documents`, {
    title: '备份手册',
    content: '# 备份\n备份口令是 ORCHID-77，请先导出配置，再核对校验和。',
  });
  const agent = await request('/api/agents', {
    name: '验收读者',
    runtime: {},
    models: {},
    plugins: {},
    bindings: { knowledge: [kb.id] },
  });
  const bge = await run(agent.id);
  assert.deepEqual(
    bge.map((p) => p.title),
    ['knowledge_search', 'knowledge_read'],
  );
  assert.ok(bge.every((p) => p.status === 'completed' && p.text.includes('ORCHID-77')));
  const provider = await request('/api/providers', {
    name: '本地真实 BGE',
    baseUrl: embedding,
    models: [
      { id: 'bge-a', type: 'embedding' },
      { id: 'bge-b', type: 'embedding' },
    ],
  });

  await build({ logLevel: 'error' });
  web = await preview({
    preview: { host: '127.0.0.1', port: 5173, strictPort: true, proxy: { '/api': api } },
  });
  browser = await chromium.launch({ headless: true, executablePath: process.env.AXC_BROWSER_PATH });
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  await page.goto('http://127.0.0.1:5173');
  await page.getByRole('menuitem', { name: '知识库', exact: true }).click();
  await page.getByRole('button', { name: '新建知识库' }).click();
  const dialog = page.getByRole('dialog', { name: '新建知识库', exact: true });
  await dialog.getByRole('textbox').first().fill('页面创建');
  assert.equal(await dialog.getByRole('combobox', { name: '向量模型' }).count(), 0);
  await page.mouse.move(1350, 890);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(evidence, 'knowledge-bge-light.png') });
  await dialog.getByRole('combobox', { name: '检索模式' }).click();
  await page.getByText('External-Embedding', { exact: true }).click();
  await dialog.getByRole('combobox', { name: '向量模型' }).waitFor();
  await dialog.getByRole('button', { name: 'confirm', exact: true }).click();
  assert.equal(await dialog.count(), 1);
  await dialog.getByRole('combobox', { name: '向量模型' }).click();
  await page.getByRole('option', { name: /bge-b/ }).click();
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.body.setAttribute('theme-mode', t), theme);
    for (const width of [1360, 390]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await dialog.evaluate((el) => el.scrollWidth > el.clientWidth + 1), false);
      await page.mouse.move(width - 2, 890);
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(evidence, `knowledge-external-${theme}-${width}.png`) });
    }
  }
  await dialog.getByRole('button', { name: 'confirm', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(
    (await request('/api/knowledge')).some(
      (k) => k.name === '页面创建' && k.embeddingModel === `${provider.id}:bge-b`,
    ),
  );
  const externalBody = { name: kb.name, mode: 'External-Embedding', embeddingModel: `${provider.id}:bge-a` };
  await request('/api/knowledge/' + kb.id, externalBody, 'PUT');
  const external = await run(agent.id);
  assert.deepEqual(
    external.map((p) => p.title),
    ['knowledge_search'],
  );
  assert.ok(external[0].text.includes('ORCHID-77'));
  await request(
    '/api/knowledge/' + kb.id,
    { ...externalBody, embeddingModel: `${provider.id}:bge-b` },
    'PUT',
  );
  await run(agent.id);
  const before = (await (await fetch(embedding + '/calls')).json()).length;
  await stop(host);
  host = start(hostArgs);
  await ready(api + '/api/agents');
  const restarted = await run(agent.id);
  const calls = await (await fetch(embedding + '/calls')).json();
  assert.ok(
    calls.slice(before).some((c) => c.model === 'bge-b' && c.input.some((t) => t.includes('ORCHID-77'))),
  );
  assert.ok(calls.slice(before).some((c) => c.model === 'bge-b' && c.input.includes('备份口令')));
  assert.ok(restarted[0].text.includes('ORCHID-77'));
  await stop(host);
  writeFileSync(
    join(evidence, 'acceptance.json'),
    JSON.stringify({ bge, external, restarted, embeddingCalls: calls }, null, 2),
  );
  console.log(
    'PASS: real HTTP BGE search/read, external document/query embeddings, model rebuild, shutdown/restart, light/dark 1360/390 UI',
  );
} finally {
  await browser?.close();
  if (web) await new Promise((resolve, reject) => web.httpServer.close((e) => (e ? reject(e) : resolve())));
  for (const child of children) await stop(child);
  writeFileSync(join(evidence, 'host.log'), logs);
  writeFileSync(join(evidence, 'data-directory.txt'), root + '\n');
}
