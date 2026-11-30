// Real browser against the host and engine with deterministic faults. / 真实浏览器联调宿主、引擎及确定性故障。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
const temp = mkdtempSync(join(tmpdir(), 'axc-a2a-browser-'));
const output = process.env.AXC_SHOTS ?? '/tmp/a2a-browser-evidence';
mkdirSync(output, { recursive: true });
writeFileSync(join(output, 'result.json'), JSON.stringify({ passed: false, status: 'running' }));
let logs = '',
  browser;
const processes = [];
function start(command, args, env = {}) {
  const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (data) => (logs += data));
  child.stderr.on('data', (data) => (logs += data));
  processes.push(child);
  return child;
}
async function ready(url) {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error('服务未就绪：' + url);
}
try {
  for (const port of [5173, 8765]) {
    const busy = await fetch(`http://127.0.0.1:${port}`).then(
      () => true,
      () => false,
    );
    assert.equal(busy, false, `端口 ${port} 已占用`);
  }
  const backendArgs = [
    '-m',
    'uvicorn',
    '--app-dir',
    'tests',
    'a2a_browser_host:app',
    '--host',
    '127.0.0.1',
    '--port',
    '8765',
  ];
  const backendEnv = { AXC_DATA: join(temp, 'data'), AXC_SECRET_KEY: '', PYTHONPATH: process.cwd() };
  let backend = start('.venv/bin/python', backendArgs, backendEnv);
  start(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--strictPort']);
  await ready('http://127.0.0.1:8765/api/agents');
  await ready('http://127.0.0.1:5173');
  browser = await chromium.launch({ headless: true, executablePath: process.env.AXC_BROWSER_PATH });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const nav = () =>
    page
      .getByRole('navigation', { name: '工坊导航' })
      .getByRole('button', { name: '工程任务', exact: true })
      .click();
  const rows = page.getByRole('list', { name: '任务树' });
  await page.goto('http://127.0.0.1:5173');
  await nav();
  await expect(page.getByText('暂无工程任务。普通聊天不会创建任务。')).toBeVisible();
  async function fill(objective) {
    await page.getByRole('combobox', { name: '执行 Agent', exact: true }).selectOption('agent-general');
    await page.getByRole('textbox', { name: '原始需求', exact: true }).fill('返回四十二；结果必须经过独立比较');
    await page.getByRole('textbox', { name: '任务目标', exact: true }).fill(objective);
  }
  await fill('正常业务结果');
  await page.getByRole('button', { name: '提交工程任务', exact: true }).dblclick();
  await expect(rows.getByText('独立验收中', { exact: true })).toBeVisible();
  await page.screenshot({ path: join(output, '01-verifying.png') });
  await expect(rows.getByText('已配置验收通过', { exact: true })).toBeVisible();
  assert.equal(await rows.getByRole('listitem').count(), 1);
  await page.reload();
  await nav();
  await expect(rows.getByRole('listitem')).toHaveCount(1);
  await page.getByRole('button', { name: '核对 / 重发同一提交', exact: true }).click();
  await expect(rows.getByRole('listitem')).toHaveCount(1);
  await rows.getByRole('button').first().click();
  await page.getByRole('textbox', { name: '发布新版本需求', exact: true }).fill('新版仍需要四十二，并保留需求版本');
  await page.getByRole('button', { name: '发布需求新版本', exact: true }).click();
  await expect(rows.getByText('历史版本已验收 · 不代表当前交付', { exact: true })).toBeVisible();
  await page.screenshot({ path: join(output, '02-history.png') });
  await page.getByRole('button', { name: '为新版需求创建交付任务', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '任务目标', exact: true })).toHaveValue('');
  await expect(page.getByRole('textbox', { name: '原始需求', exact: true })).toHaveJSProperty('readOnly', true);
  await page.getByRole('textbox', { name: '任务目标', exact: true }).fill('新版本业务结果');
  await page.getByRole('textbox', { name: '验收规则 JSON', exact: true }).fill('{"expected":42}');
  await page.getByRole('button', { name: '提交工程任务', exact: true }).click();
  await expect(rows.getByRole('button').filter({ hasText: '新版本业务结果' })).toContainText('验收通过');
  await expect(rows.getByRole('button').filter({ hasText: '新版本业务结果' })).toContainText('需求 2');
  await page.locator('summary').filter({ hasText: '创建工程任务' }).click();
  await page.getByRole('button', { name: '新建另一任务', exact: true }).click();
  await fill('函数工程协作');
  await page.getByRole('combobox', { name: '执行 Agent', exact: true }).selectOption('lead');
  await page.getByLabel('协作 Agent ID（逗号分隔）', { exact: true }).fill('coder');
  await page.getByRole('textbox', { name: '原始需求', exact: true }).fill('实现 add(a,b) 纯函数，独立检查源产物与子任务结果');
  await page.getByRole('combobox', { name: '独立验收器', exact: true }).selectOption('python_function');
  await page.getByRole('textbox', { name: '验收规则 JSON', exact: true }).fill(JSON.stringify({ function: 'add', cases: [{ args: [2,3], expected: 5 }, { args: [-2,3], expected: 1 }] }));
  await page.getByRole('button', { name: '提交工程任务', exact: true }).click();
  await expect(rows.getByRole('button').filter({ hasText: '函数工程协作' })).toContainText('验收通过');
  await expect(rows.getByRole('button').filter({ hasText: '实现纯函数 add(a,b)' })).toContainText('验收通过');
  await page.getByRole('button', { name: /查看产物/ }).click();
  await expect(page.getByLabel('产物预览')).toContainText('return a + b');
  await expect(page.getByLabel('候选需求交代')).toContainText('Agent 声称完成');
  await expect(page.getByText('通过范围以已配置检查为准；未覆盖的原始要求、协作过程和报告真实性仍需独立核验。')).toBeVisible();
  await page.getByText('完整候选、产物来源与验收证据', { exact: true }).click();
  await expect(page.locator('details').filter({ hasText: '完整候选、产物来源与验收证据' })).toContainText('producer_attempt_id');
  await page.screenshot({ path: join(output, '04-collaboration.png'), fullPage: true });
  await page.locator('summary').filter({ hasText: '创建工程任务' }).click();
  await page.getByRole('button', { name: '新建另一任务', exact: true }).click();
  await fill('错误结果');
  await page.getByRole('button', { name: '提交工程任务', exact: true }).click();
  await expect(rows.getByText('失败', { exact: true })).toBeVisible();
  await expect(page.getByText('拒绝：实际业务结果不符合预期值')).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByRole('status').filter({ hasText: '正在重连' })).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByRole('status').filter({ hasText: '已连接' })).toBeVisible();
  await backend.kill('SIGTERM');
  await new Promise((resolve) => backend.once('exit', resolve));
  backend = start('.venv/bin/python', backendArgs, backendEnv);
  await ready('http://127.0.0.1:8765/api/agents');
  await expect(page.getByRole('status').filter({ hasText: '已连接' })).toBeVisible();
  await expect
    .poll(() => page.evaluate(async () => (await fetch('/api/tasks/health')).status), { timeout: 10000 })
    .toBe(200);
  await expect(rows.getByRole('listitem')).toHaveCount(5);
  await page.locator('summary').filter({ hasText: '创建工程任务' }).click();
  await page.getByRole('button', { name: '新建另一任务', exact: true }).click();
  await fill('等待取消');
  await page.getByRole('button', { name: '提交工程任务', exact: true }).click();
  await expect(rows.getByText('执行中', { exact: true })).toBeVisible();
  const frozen = await page.evaluate(async () => (await fetch('/api/tasks')).json());
  const other = await context.newPage();
  await other.route('**/api/tasks', (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: frozen }) : route.continue(),
  );
  await other.goto('http://127.0.0.1:5173');
  await other
    .getByRole('navigation', { name: '工坊导航' })
    .getByRole('button', { name: '工程任务', exact: true })
    .click();
  await other
    .getByRole('list', { name: '任务树' })
    .getByRole('button')
    .filter({ hasText: '等待取消' })
    .click();
  await page.bringToFront();
  const currentVersion = await page.evaluate(
    async () =>
      (await (await fetch('/api/tasks')).json()).find((t) => t.contract.objective === '等待取消')
        .state_version,
  );
  await expect(rows.getByRole('button').filter({ hasText: '等待取消' })).toContainText(`v${currentVersion}`);
  // Each conflict requires another explicit click after the UI has refreshed. / 冲突后等界面刷新，再模拟用户重新点击。
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = page.waitForResponse(
      (r) => r.url().endsWith('/cancel') && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: '请求取消', exact: true }).click();
    const result = await response;
    if (result.ok()) break;
    assert.equal((await result.json()).code, 'revision_conflict');
    await expect(page.getByRole('button', { name: '请求取消', exact: true })).toBeEnabled();
  }
  await expect(rows.getByText('需要核对', { exact: true })).toBeVisible();
  await other.getByRole('button', { name: '请求取消', exact: true }).click();
  await expect(other.getByRole('alert').filter({ hasText: 'revision_conflict' })).toBeVisible();
  await other.unroute('**/api/tasks');
  await expect(
    other.getByRole('list', { name: '任务树' }).getByText('需要核对', { exact: true }),
  ).toBeVisible();
  await other.close();
  await expect(rows.getByText('需要核对', { exact: true })).toBeVisible();
  await expect(page.getByText(/需要核对实际效果；禁止直接重跑/)).toBeVisible();
  assert.equal(await page.getByRole('button', { name: '继续', exact: true }).count(), 0);
  await page.screenshot({ path: join(output, '03-blocked.png') });
  assert.deepEqual(errors, []);
  writeFileSync(
    join(output, 'result.json'),
    JSON.stringify(
      {
        passed: true,
        tests: [
          'empty',
          'pending verification',
          'acceptance',
          'double submit',
          'refresh/retry idempotency',
          'history',
          'new delivery bound to published revision',
          'parent-child integration and artifact preview',
          'business rejection',
          'offline reconnect',
          'host restart',
          'two-page stale state conflict and refresh',
          'cancel to actual blocked state',
        ],
        pageErrors: errors,
      },
      null,
      2,
    ),
  );
  console.log('A2A browser checks passed');
} finally {
  if (browser) await browser.close();
  for (const p of processes) if (p.exitCode === null && p.signalCode === null) p.kill('SIGTERM');
  await Promise.all(
    processes.map((p) =>
      p.exitCode !== null || p.signalCode !== null
        ? Promise.resolve()
        : new Promise((resolve) => p.once('exit', resolve)),
    ),
  );
  writeFileSync(join(output, 'host.log'), logs);
  rmSync(temp, { recursive: true, force: true });
}
