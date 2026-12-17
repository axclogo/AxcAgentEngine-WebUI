// End-to-end check on the real engine (fixture model): every studio section, chat with attachment, fork tree,
// simulation/interview/report, evaluation, embedded drawer at 375px. Screenshots go to docs/evidence/.
// 真实引擎（夹具模型）端到端：各分区、附件对话、分支树、推演/采访/报告、评估、390px 抽屉。
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, createServer, preview } from 'vite';
import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';

const temp = mkdtempSync(join(tmpdir(), 'axc-browser-'));
const out = process.env.AXC_SHOTS ?? 'docs/evidence';
mkdirSync(out, { recursive: true });
const processes = [];
let closeServer;
const mode = process.env.AXC_TEST_MODE ?? 'production';
assert.ok(['production', 'development'].includes(mode), 'AXC_TEST_MODE must be production or development');
const webPort = Number(process.env.AXC_TEST_WEB_PORT ?? 5173);
const apiPort = Number(process.env.AXC_TEST_API_PORT ?? 8765);
const webUrl = `http://127.0.0.1:${webPort}`;
const apiUrl = `http://127.0.0.1:${apiPort}`;
let browser;
let page;
let logs = '';
const errors = [];
function start(cmd, args, env = {}) {
  const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => (logs += d));
  p.stderr.on('data', (d) => (logs += d));
  processes.push(p);
  return p;
}
async function ready(url) {
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // The server may not be listening yet while it starts. / 服务启动期间可能尚未监听。
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('服务未就绪 ' + url + '\n' + logs);
}
try {
  for (const port of [webPort, apiPort]) {
    const busy = await fetch(`http://127.0.0.1:${port}`).then(
      () => true,
      () => false,
    );
    if (busy) throw new Error(`端口 ${port} 已占用`);
  }
  const apiEnv = {
    AXC_MODEL_MODE: 'fixture',
    AXC_DATA: join(temp, 'data'),
    AXC_DB: join(temp, 'data', 'workbench.db'),
    AXC_SEED: '1',
    AXC_SECRET_KEY: '',
  };
  const startApi = () =>
    start(
      process.env.AXC_PYTHON || 'python3',
      ['-m', 'uvicorn', 'server.app:app', '--host', '127.0.0.1', '--port', String(apiPort)],
      apiEnv,
    );
  let apiProcess = startApi();
  const restartApi = async () => {
    if (apiProcess.exitCode === null) {
      apiProcess.kill('SIGTERM');
      await new Promise((resolve, reject) => {
        apiProcess.once('exit', resolve);
        apiProcess.once('error', reject);
      });
    }
    apiProcess = startApi();
    await ready(apiUrl + '/api/agents');
  };
  const serverOptions = { host: '127.0.0.1', port: webPort, strictPort: true, proxy: { '/api': apiUrl } };
  if (mode === 'production') {
    await build({ logLevel: 'error' });
    const server = await preview({ preview: serverOptions });
    closeServer = () =>
      new Promise((resolve, reject) =>
        server.httpServer.close((error) => (error ? reject(error) : resolve())),
      );
  } else {
    const server = await createServer({ server: serverOptions });
    await server.listen();
    closeServer = () => server.close();
  }
  await ready(apiUrl + '/api/agents');
  await ready(webUrl);
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.AXC_BROWSER_PATH,
    // Keep native scrollbars visible in visual checks. / 截图验收保留原生滚动条。
    ignoreDefaultArgs: ['--hide-scrollbars'],
  });
  page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.setDefaultTimeout(20000);
  page.on('pageerror', (e) => errors.push(e.message));
  const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) });
  const nav = (label) =>
    page
      .getByRole('navigation', { name: '工坊导航' })
      .getByRole('menuitem', { name: label, exact: true })
      .click();
  const dlg = () => page.getByRole('dialog').last();
  const setTheme = async (theme) => {
    const current = (await page.evaluate(() => document.body.getAttribute('theme-mode'))) ?? 'light';
    if (current !== theme)
      await page
        .getByRole('button', { name: theme === 'dark' ? '深色' : '浅色', exact: true })
        .evaluate((button) => button.click());
  };
  const reviewEditor = async (name, maxWidth) => {
    const initialTheme = await page.evaluate(() => document.body.getAttribute('theme-mode'));
    for (const theme of ['light', 'dark']) {
      await setTheme(theme);
      for (const width of [1360, 390, 375, 320]) {
        await page.setViewportSize({ width, height: 900 });
        await page.mouse.move(1, 1);
        const modal = page.locator('.semi-modal-content').last();
        assert.equal(
          await modal.locator('.semi-modal-body').evaluate((el) => getComputedStyle(el).colorScheme),
          theme,
          `${name} 原生滚动条跟随主题`,
        );
        const bounds = await modal.boundingBox();
        assert.ok(
          bounds.width <= maxWidth && bounds.x >= 15 && bounds.x + bounds.width <= width - 15,
          `${name} 弹窗有宽度限制与视口留白`,
        );
        assert.ok(bounds.y >= 15 && bounds.y + bounds.height <= 885, `${name} 弹窗高度`);
        assert.equal(
          await modal.evaluate((el) => el.scrollWidth > el.clientWidth + 1),
          false,
          `${name} 弹窗不能横向溢出`,
        );
        await shot(`editor-${name}-${theme}-${width}`);
      }
    }
    await page.setViewportSize({ width: 1360, height: 900 });
    await setTheme(initialTheme);
  };
  await page.goto(webUrl);

  // Production tree shaking must retain root geometry and theme styles. / 生产摇树后仍须保留根布局与主题样式。
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.getByRole('button', { name: '深色', exact: true }).click();
    for (const width of [1920, 1360, 768, 390, 375, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.getByRole('button', { name: '开始对话', exact: true }).waitFor();
      const layout = await page.locator('.axc-root').evaluate((root) => {
        const style = getComputedStyle(root);
        const probe = document.createElement('span');
        probe.style.color = 'var(--semi-color-text-0)';
        root.append(probe);
        const textColor = getComputedStyle(probe).color;
        probe.remove();
        return {
          height: root.getBoundingClientRect().height,
          fontSize: style.fontSize,
          color: style.color,
          textColor,
          overflow: document.documentElement.scrollWidth > innerWidth,
          navWidth: document.querySelector('.axc-shell-nav').getBoundingClientRect().width,
        };
      });
      assert.equal(layout.height, 900);
      assert.equal(layout.fontSize, '14px');
      assert.equal(layout.color, layout.textColor);
      assert.equal(layout.overflow, false);
      assert.ok(layout.navWidth <= 64);
      await page.mouse.move(width - 2, 2);
      await page.waitForTimeout(250);
      await shot(`home-${theme}-${width}`);
    }
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.getByRole('button', { name: '浅色', exact: true }).click();

  // ---- 模型：添加提供商，密钥只回显掩码 ----
  await nav('模型');
  await page.getByRole('button', { name: '添加提供商' }).click();
  await dlg().getByLabel('名称').fill('本地中转');
  await dlg().getByLabel('API 地址').fill('https://llm.example.com/v1');
  await dlg()
    .getByLabel(/API Key/)
    .fill('sk-test-1234567890abcd');
  await page.getByRole('button', { name: '添加模型' }).click();
  await dlg().getByLabel('模型 1 ID').fill('chat-pro');
  await page.getByRole('button', { name: '添加模型' }).click();
  await dlg().getByLabel('模型 2 ID').fill('vision-pro');
  await dlg().getByLabel('模型 2 支持视觉').press('Space');
  await shot('provider-editor');
  await reviewEditor('models', 800);
  await page
    .getByRole('button')
    .filter({ hasText: /^保存$/ })
    .click();
  await page.getByText('sk-••••abcd').waitFor();
  assert.equal(await page.getByText('sk-test-1234567890abcd').count(), 0, '明文密钥不得出现在页面');
  await shot('providers');

  // Create a graph explicitly so binding does not depend on seeded names. / 显式创建图谱，绑定不依赖预置名称。
  await nav('图谱');
  await page.getByRole('button', { name: '新建图谱' }).click();
  await dlg().getByLabel('名称').fill('网关知识图谱');
  await dlg()
    .getByRole('button')
    .filter({ hasText: /^保存$/ })
    .click();
  await page.getByRole('button', { name: '网关知识图谱 —', exact: true }).waitFor();
  await page.getByRole('button', { name: '新建图谱' }).click();
  await dlg().getByLabel('名称').fill('失败验收图谱');
  await page.route('**/api/graphs', async (route) => {
    if (route.request().method() === 'POST')
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ detail: '验收模拟保存失败' }),
      });
    else await route.continue();
  });
  await dlg().getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText('验收模拟保存失败').waitFor();
  await dlg().waitFor({ state: 'visible' });
  await shot('graph-dialog-failure');
  await page.unroute('**/api/graphs');
  await dlg().getByRole('button', { name: '取消', exact: true }).click();

  // ---- Agent：新建，级联选择模型，绑定资源，开启插件 ----
  await nav('Agent');
  await page.getByRole('button', { name: '新建 Agent' }).click();
  await dlg().getByLabel('名称').fill('情报分析助手');
  await dlg()
    .getByLabel('描述')
    .fill('基于知识库与关系图谱回答问题，保留引用来源并核对跨会话的上下文与操作权限。');
  await dlg().getByLabel('系统提示词').fill('你是情报分析助手，回答时引用来源。');
  await page.getByRole('tab', { name: '模型' }).click();
  await page.getByRole('combobox', { name: '主模型' }).click();
  await page.getByRole('option', { name: /chat-pro/ }).click();
  const vision = page.getByRole('combobox', { name: '视觉模型' });
  await vision.click();
  const visionOptions = page.locator(`[id="${await vision.getAttribute('aria-controls')}"]`);
  await visionOptions.getByRole('option', { name: /vision-pro/ }).waitFor();
  assert.equal(
    await visionOptions.getByRole('option', { name: /chat-pro/ }).count(),
    0,
    '视觉槽位只列视觉模型',
  );
  await visionOptions.getByRole('option', { name: /vision-pro/ }).click();
  await shot('agent-models');
  await page.getByRole('tab', { name: '知识与技能' }).click();
  await page.getByRole('combobox', { name: '知识库' }).click();
  await page.getByRole('option').first().click();
  await page.keyboard.press('Escape');
  await page.getByRole('combobox', { name: '图谱' }).click();
  await page.getByRole('option', { name: /网关知识图谱/ }).click();
  await page.getByRole('tab', { name: '插件' }).click();
  await page
    .getByRole('switch', { name: /启用插件 .*反思|启用插件 reflexion/ })
    .first()
    .click();
  await page.getByRole('switch', { name: '启用插件 内置工具', exact: true }).click();
  await page.getByRole('switch', { name: '启用交互自检', exact: true }).click();
  await page.getByLabel('询问准则', { exact: true }).fill('先自行核实来源，再决定是否需要询问。');
  await shot('agent-plugins');
  // Check every editor tab, including the long session settings that previously collapsed into columns.
  // 逐页检查编辑器，覆盖曾被网格挤成竖排的长会话设置。
  await page.getByRole('tab', { name: '运行参数', exact: true }).click();
  await page.getByRole('switch', { name: '允许操作其他会话', exact: true }).click();
  const editorTheme = await page.evaluate(() => document.body.getAttribute('theme-mode'));
  for (const theme of ['light', 'dark']) {
    await setTheme(theme);
    for (const width of [1920, 1360, 768, 390, 375, 320]) {
      await page.setViewportSize({ width, height: 900 });
      for (const tab of ['基础信息', '模型', '知识与技能', '运行参数', '插件']) {
        await page.getByRole('tab', { name: tab, exact: true }).click();
        await page.mouse.move(1, 1);
        const bounds = await page.locator('.semi-modal-content').boundingBox();
        assert.equal(
          await page.locator('.semi-modal-body').evaluate((el) => getComputedStyle(el).colorScheme),
          theme,
          `Agent ${tab} 原生滚动条跟随主题`,
        );
        assert.ok(
          bounds.width <= 800 && bounds.x >= 15 && bounds.x + bounds.width <= width - 15,
          `Agent ${tab} 弹窗限制宽度并保留视口边距`,
        );
        assert.ok(bounds.y >= 15 && bounds.y + bounds.height <= 885, `Agent ${tab} 弹窗高度`);
        const panel = page.getByRole('tabpanel', { name: tab, exact: true });
        assert.equal(
          await panel.evaluate((el) => el.scrollWidth > el.clientWidth + 1),
          false,
          `${tab} 内容不能横向溢出`,
        );
        if (tab === '运行参数') {
          const rows = await panel.locator('.axc-agents-setting').evaluateAll((rows) =>
            rows.map((row) => {
              const text = row.querySelector('.axc-agents-setting-text').getBoundingClientRect();
              const control = row.querySelector('.axc-agents-setting-control').getBoundingClientRect();
              const box = row.getBoundingClientRect();
              return { textWidth: text.width, height: box.height, fits: control.right <= box.right + 1 };
            }),
          );
          for (const row of rows) {
            assert.ok(row.textWidth >= (width >= 768 ? 400 : 120), '设置说明有足够的阅读宽度');
            assert.ok(row.height < 180 && row.fits, '设置行不能被拉成长卡片或控件溢出');
          }
          await page.getByRole('spinbutton', { name: '自动唤醒上限', exact: true }).scrollIntoViewIfNeeded();
          await shot(`agent-runtime-settings-${theme}-${width}`);
          await panel.getByRole('group', { name: '执行方式' }).scrollIntoViewIfNeeded();
        }
        if (tab === '插件') {
          assert.equal(
            await panel
              .locator('.axc-agents-plugin')
              .evaluateAll((rows) =>
                rows.some(
                  (row) =>
                    getComputedStyle(row).borderTopWidth !== '0px' ||
                    getComputedStyle(row).borderLeftWidth !== '0px',
                ),
              ),
            false,
            '插件启用不能给整行加主色边框',
          );
        }
        await shot(`agent-editor-${tab}-${theme}-${width}`);
        const save = await dlg().getByRole('button', { name: '保存', exact: true }).boundingBox();
        assert.ok(save.y >= 0 && save.y + save.height < 900, '保存按钮始终可见');
      }
    }
  }
  await setTheme(editorTheme);
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.getByRole('button', { name: '校验并预览 YAML' }).click();
  await page.getByRole('heading', { name: '校验通过' }).waitFor();
  await page.keyboard.press('Escape');
  await page
    .getByRole('button')
    .filter({ hasText: /^保存$/ })
    .click();
  await page.getByText('情报分析助手', { exact: true }).waitFor();
  await shot('agents');
  const agentSearch = page.getByRole('textbox', { name: '关键词', exact: true });
  await agentSearch.fill('情报分析助手');
  await page
    .getByRole('button', { name: /情报分析助手/ })
    .first()
    .waitFor();
  await agentSearch.fill('不存在的 Agent');
  await page.getByText('没有匹配的 Agent').waitFor();
  await agentSearch.fill('');
  await page.getByRole('combobox', { name: '启用状态' }).click();
  await page.getByRole('option', { name: /已停用/ }).evaluate((option) => option.click());
  await page.getByText('没有匹配的 Agent').waitFor();
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape');
  await page.getByRole('combobox', { name: '启用状态' }).click();
  await page.getByRole('option', { name: /全部状态/ }).evaluate((option) => option.click());
  await page
    .getByRole('button', { name: /情报分析助手/ })
    .first()
    .waitFor();
  await shot('agent-table-search-filter');

  // ---- 评估：建任务、加用例、运行 ----
  await nav('评估');
  await page.getByRole('button', { name: '新建评估' }).click();
  await dlg().getByLabel('名称').fill('冒烟评估');
  await dlg().getByRole('combobox', { name: 'Agent', exact: true }).click();
  await page.getByRole('option', { name: /通用助手/ }).click();
  await dlg()
    .getByRole('button')
    .filter({ hasText: /^确定$/ })
    .click();
  await page.getByRole('button', { name: '冒烟评估 —', exact: true }).click();
  await page.getByRole('button', { name: '添加用例' }).click();
  await dlg().getByLabel('输入').fill('你好');
  await dlg()
    .getByRole('button')
    .filter({ hasText: /^保存并继续$/ })
    .click();
  await dlg()
    .getByRole('button')
    .filter({ hasText: /^关闭$/ })
    .click();
  await page.getByRole('button', { name: '运行评估' }).click();
  await page.getByText(/平均 \d/).waitFor({ timeout: 40000 });
  await shot('evals');
  // An embedding host whose container ends below the trigger must not clip the drawer's dropdown. The mouse clicks
  // the option's on-screen centre without scrolling, as a user would. / 宿主容器截断时，按用户方式在选项中心点击，不滚动。
  const evalDrawer = page.getByRole('dialog', { name: '冒烟评估' });
  await evalDrawer.getByRole('tab', { name: /^结果/ }).click();
  await evalDrawer.locator('.semi-collapse-header').first().click();
  const verdict = evalDrawer.getByRole('combobox', { name: '人工判定' });
  const verdictBottom = await verdict.evaluate((el) => Math.ceil(el.getBoundingClientRect().bottom));
  const hostClip = await page.addStyleTag({
    content: `#root { height: ${verdictBottom + 4}px; overflow: hidden; }`,
  });
  await verdict.click();
  const failVerdict = page.locator('[role="option"]', { hasText: /^不通过$/ });
  await failVerdict.waitFor();
  await failVerdict.evaluate((el) =>
    Promise.all(
      el
        .closest('.semi-portal')
        .getAnimations({ subtree: true })
        .map((a) => a.finished),
    ),
  );
  const optionBox = await failVerdict.boundingBox();
  await page.mouse.click(optionBox.x + optionBox.width / 2, optionBox.y + optionBox.height / 2);
  await expect(verdict).toHaveText('不通过');
  await hostClip.evaluate((node) => node.remove());
  // Stop a real running evaluation from the drawer; the task ends interrupted and can run again.
  // 在抽屉里停止真实运行中的评估；任务以“被中断”结束，可再次运行。
  await evalDrawer.getByRole('tab', { name: /^用例/ }).click();
  await evalDrawer.getByRole('button', { name: '添加用例', exact: true }).click();
  await dlg().getByLabel('输入').fill('#hold 长时间运行');
  await dlg()
    .getByRole('button')
    .filter({ hasText: /^保存并继续$/ })
    .click();
  await dlg()
    .getByRole('button')
    .filter({ hasText: /^关闭$/ })
    .click();
  await evalDrawer.getByRole('button', { name: '运行评估', exact: true }).click();
  await evalDrawer.getByRole('button', { name: '停止运行', exact: true }).click();
  const stopConfirm = page.getByRole('dialog', { name: /停止评估/ });
  await stopConfirm.getByRole('button', { name: '停止', exact: true }).click();
  await evalDrawer.getByText('评估被中断').waitFor({ timeout: 15000 });
  await expect(evalDrawer.getByRole('button', { name: '运行评估', exact: true })).toBeEnabled();
  await page.keyboard.press('Escape');

  // ---- Skills / 知识库 / 图谱 / 工具目录 ----
  await nav('Skills');
  await page.getByRole('button', { name: '新建技能' }).click();
  await dlg().getByLabel('名称').fill('weekly-report');
  await dlg().getByLabel('描述', { exact: true }).fill('整理周报');
  await dlg().getByLabel('指令').fill('# 周报\n1. 汇总本周进展\n2. 列出风险');
  await reviewEditor('skills', 720);
  await page
    .getByRole('button')
    .filter({ hasText: /^保存$/ })
    .click();
  await page.getByText('weekly-report').waitFor();
  await shot('skills');
  await nav('MCP 服务');
  await page.getByRole('button', { name: '添加 MCP 服务', exact: true }).click();
  await reviewEditor('mcp', 640);
  await dlg().getByRole('button', { name: '取消', exact: true }).click();
  await nav('知识库');
  await page.getByRole('button', { name: '新建知识库' }).click();
  const knowledgeDialog = page.getByRole('dialog', { name: '新建知识库', exact: true });
  await knowledgeDialog.getByRole('textbox').first().fill('双模式验收');
  assert.equal(await knowledgeDialog.getByRole('combobox', { name: '向量模型' }).count(), 0);
  await shot('knowledge-bge');
  await knowledgeDialog.getByRole('combobox', { name: '检索模式' }).click();
  await page.getByText('External-Embedding', { exact: true }).click();
  await knowledgeDialog.getByRole('combobox', { name: '向量模型' }).waitFor();
  await shot('knowledge-external');
  await knowledgeDialog.getByRole('button', { name: '确定', exact: true }).click();
  assert.equal(await knowledgeDialog.count(), 1, '外部模式不能缺少模型提交');
  await knowledgeDialog.getByRole('combobox', { name: '检索模式' }).click();
  await page.getByText('WenSuo-BGE（默认）', { exact: true }).click();
  await knowledgeDialog.getByRole('combobox', { name: '向量模型' }).waitFor({ state: 'hidden' });
  await knowledgeDialog.getByRole('button', { name: '确定', exact: true }).click();
  await page.getByRole('button', { name: '双模式验收 —', exact: true }).waitFor();
  await page.getByRole('button', { name: '文档' }).first().click();
  await page.getByLabel('上传文档').setInputFiles({
    name: '说明.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# 说明\n网关切换阈值为 90 秒。'),
  });
  await page.getByText('说明.md').waitFor();
  await shot('knowledge');
  await page.keyboard.press('Escape');
  await nav('图谱');
  await page.getByRole('button', { name: '查看' }).first().click();
  await page.getByRole('button', { name: '添加实体' }).click();
  await dlg().getByLabel('名称').fill('网关');
  await page
    .getByRole('button')
    .filter({ hasText: /^保存$/ })
    .click();
  await page.getByRole('heading', { name: '网关' }).waitFor();
  await shot('graph');
  const graphRegion = page.getByRole('region', { name: '示例图谱', exact: true });
  const graphBack = page.getByRole('button', { name: '返回实体列表', exact: true });
  if (await graphBack.count()) await graphBack.click();
  await graphRegion.getByRole('button', { name: /^网关/ }).click();
  await page.getByRole('heading', { name: '网关' }).waitFor();
  await graphRegion.getByRole('button', { name: '放大', exact: true }).click();
  await graphRegion.getByRole('button', { name: '缩小', exact: true }).click();
  await graphRegion.getByRole('button', { name: '适配视图', exact: true }).click();
  await shot('graph-selection-zoom');
  // Relation fields are named by their FieldRow labels. / 关系字段由 FieldRow 标签命名。
  await page.getByRole('button', { name: '添加关系' }).click();
  for (const name of [/^起点/, /^终点/]) await dlg().getByRole('combobox', { name }).waitFor();
  await dlg().getByRole('textbox', { name: /^关系/ }).waitFor();
  await page.keyboard.press('Escape');
  await dlg().waitFor({ state: 'hidden' });
  await nav('工具目录');
  await page.getByText('plugins.graph').waitFor();
  await shot('tools');

  // ---- 工具调试：真实 Agent、参数、结果、审批、停止与重启后的持久化历史 ----
  const waitCall = async (ident, predicate, timeout = 10000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const response = await page.request.get(`${apiUrl}/api/plugins/tool-calls/${ident}`);
      assert.equal(response.ok(), true);
      const row = await response.json();
      if (predicate(row)) return row;
      await page.waitForTimeout(25);
    }
    throw new Error(`工具调用状态超时：${ident}`);
  };
  const toolOpener = page.getByRole('button', { name: /plugins\.builtin_tools/ });
  await toolOpener.click();
  const debugDrawer = page.getByRole('dialog', { name: '内置工具', exact: true });
  await debugDrawer.waitFor();
  assert.equal(
    await debugDrawer.evaluate((drawer) => drawer.contains(document.activeElement)),
    true,
    '抽屉打开后焦点进入内部',
  );
  assert.equal(
    await debugDrawer.locator('.axc-drawer-title-text').evaluate((title) => title === document.activeElement),
    true,
    '抽屉初始焦点在标题',
  );
  assert.equal(
    await debugDrawer.evaluate((drawer) => getComputedStyle(drawer).animationDuration),
    '0.2s',
    '抽屉使用显式滑入动画',
  );
  await debugDrawer.evaluate((drawer) => {
    const controls = [...drawer.querySelectorAll('button, input, select, textarea, [tabindex="0"]')].filter(
      (element) =>
        element.tabIndex >= 0 && !element.hasAttribute('disabled') && element.getClientRects().length > 0,
    );
    controls.at(-1).focus();
  });
  await page.keyboard.press('Tab');
  assert.equal(
    await debugDrawer.evaluate((drawer) => drawer.contains(document.activeElement)),
    true,
    'Tab 不离开抽屉',
  );
  // Capture the short exit animation in-page; a remote locator roundtrip can miss it.
  // 在页面内采样短暂退出动画；远程定位器往返可能错过动画窗口。
  await debugDrawer.evaluate((drawer) => {
    window.__uikitDrawerExit = null;
    const observer = new MutationObserver(() => {
      const panel = document.querySelector('[role="dialog"]');
      if (panel && getComputedStyle(panel).animationName.endsWith('-out')) {
        window.__uikitDrawerExit = getComputedStyle(panel).animationDuration;
        observer.disconnect();
      }
    });
    observer.observe(drawer.parentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class'],
    });
    window.__uikitDrawerObserver = observer;
  });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.__uikitDrawerExit !== null);
  assert.equal(await page.evaluate(() => window.__uikitDrawerExit), '0.16s', '抽屉使用显式退出动画');
  await page.evaluate(() => {
    window.__uikitDrawerObserver?.disconnect();
    delete window.__uikitDrawerObserver;
    delete window.__uikitDrawerExit;
  });
  await debugDrawer.waitFor({ state: 'hidden' });
  await expect(toolOpener).toBeFocused();
  await toolOpener.click();
  await debugDrawer.waitFor();
  await debugDrawer.getByText('JSON', { exact: true }).click();
  const jsonSource = debugDrawer.getByRole('textbox', { name: 'JSON', exact: true });
  await jsonSource.waitFor();
  await jsonSource.fill('{"timezone":"Asia/Shanghai"}');
  await debugDrawer
    .locator('.semi-radio-addon-buttonRadio')
    .filter({ hasText: /^参数$/ })
    .click();
  await expect(debugDrawer.getByRole('textbox', { name: 'timezone', exact: true })).toHaveValue(
    'Asia/Shanghai',
  );
  await shot('json-mode-roundtrip');
  await debugDrawer.locator('.axc-plugin-debug-grid [role="combobox"]').nth(0).click();
  await page.getByRole('option', { name: /情报分析助手/ }).click();
  await debugDrawer.locator('.axc-plugin-debug-grid [role="combobox"]').nth(1).click();
  await page.getByRole('option', { name: /获取时间/ }).click();
  await debugDrawer.getByRole('button', { name: '运行', exact: true }).click();
  const debugResult = debugDrawer.locator('[aria-label="调用结果"]');
  await debugResult.getByText('成功', { exact: true }).waitFor();
  await debugDrawer
    .locator('[aria-label="最近调用"]')
    .getByRole('button', { name: '回填参数' })
    .first()
    .waitFor();
  const calls = await page.request.get(`${apiUrl}/api/plugins/builtin_tools/tools/get_time/calls`);
  assert.equal(calls.ok(), true);
  const callRows = await calls.json();
  assert.equal(callRows.length, 1);
  assert.equal(callRows[0].status, 'succeeded');
  await shot('tool-debug');
  await page.keyboard.press('Escape');

  const shellResponse = await page.request.post(`${apiUrl}/api/plugins/tool-calls`, {
    data: {
      plugin: 'builtin_tools',
      tool: 'shell',
      agentId: null,
      arguments: { command: 'rm -rf ./missing; pwd > standalone.txt; sleep 30' },
      config: { load: ['shell'] },
    },
  });
  assert.equal(shellResponse.ok(), true);
  const shellCall = await shellResponse.json();
  await waitCall(shellCall.id, (row) => row.approval?.status === 'pending');
  const approval = await page.request.post(`${apiUrl}/api/plugins/tool-calls/${shellCall.id}/reply`, {
    data: { approved: true },
  });
  assert.equal(approval.ok(), true);
  const standaloneFile = join(temp, 'data', 'workspaces', '_tools', 'standalone.txt');
  const shellDeadline = Date.now() + 10000;
  while (!existsSync(standaloneFile) && Date.now() < shellDeadline) await page.waitForTimeout(25);
  assert.equal(existsSync(standaloneFile), true, 'standalone shell 写入 _tools 工作区');
  assert.match(readFileSync(standaloneFile, 'utf8'), /workspaces\/_tools/);
  const stoppedAt = Date.now();
  const stopped = await page.request.post(`${apiUrl}/api/plugins/tool-calls/${shellCall.id}/stop`);
  assert.equal(stopped.ok(), true);
  const stoppedCall = await stopped.json();
  assert.equal(stoppedCall.status, 'cancelled');
  assert.ok(Date.now() - stoppedAt < 5000, '手动 shell 调用在 5 秒内停止');

  await restartApi();
  const persisted = await page.request.get(`${apiUrl}/api/plugins/builtin_tools/tools/get_time/calls`);
  assert.equal(persisted.ok(), true);
  assert.equal((await persisted.json())[0].id, callRows[0].id);
  assert.equal((await page.request.get(`${apiUrl}/api/plugins/tool-calls/${shellCall.id}`)).ok(), true);
  assert.equal(
    (await (await page.request.get(`${apiUrl}/api/plugins/tool-calls/${shellCall.id}`)).json()).status,
    'cancelled',
  );
  const databaseRows = JSON.parse(
    execFileSync(
      process.env.AXC_PYTHON || 'python3',
      [
        '-c',
        'import json,sqlite3,sys; db=sqlite3.connect(sys.argv[1]); ' +
          'rows=[json.loads(db.execute("select value from records where bucket=? and key=?",' +
          '("tool_call",ident)).fetchone()[0]) for ident in sys.argv[2:]]; print(json.dumps(rows))',
        apiEnv.AXC_DB,
        callRows[0].id,
        shellCall.id,
      ],
      { encoding: 'utf8' },
    ),
  );
  assert.deepEqual(
    databaseRows.map((row) => row.status),
    ['succeeded', 'cancelled'],
  );
  await page.reload();
  await nav('工具目录');
  await page.getByText('plugins.builtin_tools', { exact: true }).click();
  const restoredDrawer = page.locator('.axc-drawer').last();
  await restoredDrawer.locator('.axc-plugin-debug-grid [role="combobox"]').nth(1).click();
  await page.getByRole('option', { name: /获取时间/ }).click();
  await restoredDrawer
    .locator('[aria-label="最近调用"]')
    .getByRole('button', { name: '回填参数' })
    .first()
    .waitFor();
  await shot('tool-debug-restarted');
  await page.keyboard.press('Escape');

  // ---- 对话：新会话、附件、发送、分叉树 ----
  await nav('对话');
  await page.getByRole('combobox', { name: 'Agent' }).click();
  await page.getByRole('option', { name: /情报分析助手/ }).click();
  await page.getByRole('button', { name: '新会话' }).click();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: '添加附件', exact: true }).click(),
  ]);
  await chooser.setFiles({
    name: '数据.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('本周流量上升 38%'),
  });
  await page.getByText('数据.txt').waitFor();
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('结合附件总结一下');
  assert.equal(await page.locator('.axc-wb-compact-only:visible').count(), 0, '桌面不显示窄屏会话开关');
  const originalTheme = await page.evaluate(() => document.body.getAttribute('theme-mode'));
  for (const theme of ['light', 'dark']) {
    await page.evaluate((theme) => document.body.setAttribute('theme-mode', theme), theme);
    for (const state of ['hover', 'click', 'tab']) {
      const input = page.getByLabel('消息', { exact: true });
      await input.evaluate((element) => element.blur());
      await input.hover();
      if (state !== 'hover') await input.click();
      if (state === 'tab') {
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Tab');
        assert.equal(await input.evaluate((el) => el === document.activeElement), true, 'Tab 进入消息输入框');
      }
      const style = await input.evaluate((element) => {
        const inner = getComputedStyle(element.parentElement);
        const outer = getComputedStyle(element.closest('.axc-chat-composer-body'));
        return {
          innerBorder: inner.borderTopWidth,
          innerBackground: inner.backgroundColor,
          outerBorder: outer.borderTopWidth,
          textareaOutline: getComputedStyle(element).outlineStyle,
        };
      });
      assert.equal(style.innerBorder, '0px');
      assert.equal(style.outerBorder, '1px');
      assert.equal(style.textareaOutline, 'none');
      await page
        .locator('.axc-chat-composer')
        .screenshot({ path: join(out, `composer-${theme}-${state}.png`), animations: 'disabled' });
      if (state === 'tab') {
        await page.keyboard.press('Tab');
        const toolbarFocus = await page.locator('.axc-chat-composer :focus-visible').evaluate((el) => ({
          outline: getComputedStyle(el).outlineStyle,
          width: getComputedStyle(el).outlineWidth,
        }));
        assert.notEqual(toolbarFocus.outline, 'none', '工具栏保留键盘焦点提示');
        assert.notEqual(toolbarFocus.width, '0px', '工具栏焦点提示有可见宽度');
        await page.locator('.axc-chat-composer').screenshot({
          path: join(out, `composer-${theme}-toolbar-tab.png`),
          animations: 'disabled',
        });
      }
    }
  }
  await page.evaluate((theme) => {
    if (theme === null) document.body.removeAttribute('theme-mode');
    else document.body.setAttribute('theme-mode', theme);
  }, originalTheme);

  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByRole('status').filter({ hasText: '已完成' }).waitFor();
  await page.locator('[data-message-id] a', { hasText: '数据.txt' }).waitFor();
  assert.equal(await page.getByRole('button', { name: '回到底部' }).count(), 0, '在底部时不显示回到底部');
  await page.locator('[data-message-id]').last().hover();
  await page.getByRole('button', { name: '创建分支', exact: true }).last().click();
  await page.getByRole('heading', { name: /· 分支$/ }).waitFor();
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('在分支里换个角度');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByRole('status').filter({ hasText: '已完成' }).waitFor();
  await page.locator('[data-message-id]').last().hover();
  await page.getByRole('button', { name: '创建分支', exact: true }).last().click();
  await page.getByRole('heading', { name: /· 分支 · 分支$/ }).waitFor();
  const tree = page.getByRole('tree', { name: '会话' });
  await tree.getByRole('treeitem', { selected: true }).filter({ hasText: '分支 · 分支' }).waitFor();
  assert.equal(await tree.getByRole('treeitem').count(), 3, '三层分支嵌套在同一棵树里');
  await shot('chat-fork-tree');
  await page.getByRole('button', { name: '会话操作' }).click();
  await page.getByRole('menuitem', { name: '归档会话' }).waitFor();
  assert.equal(await page.getByRole('menuitem', { name: '删除会话' }).count(), 0, '未归档会话不提供删除');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '深色' }).click();
  await page.waitForTimeout(300);
  await shot('chat-dark');
  await page.getByRole('button', { name: '浅色' }).click();

  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.getByRole('button', { name: '深色', exact: true }).click();
    for (const width of [1360, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await page.mouse.move(1, 1);
      await page.waitForTimeout(250);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
        `${theme} ${width}px 对话页不能横向溢出`,
      );
      const composer = await page.locator('.axc-chat-composer').boundingBox();
      assert.ok(composer.x >= 0 && composer.x + composer.width <= width + 1, '输入区保持在视口内');
      await shot(`chat-layout-${theme}-${width}`);
    }
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.getByRole('button', { name: '浅色', exact: true }).click();

  // A deterministic hold keeps the real engine running while the UI queues and reorders messages.
  // 确定性暂停让真实引擎保持运行，供界面排队并拖动排序。
  const messageInput = page.getByRole('textbox', { name: '消息', exact: true });
  await messageInput.fill('#hold');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByRole('status').filter({ hasText: '运行中' }).first().waitFor();
  await page.getByRole('button', { name: '切换为队列模式', exact: true }).click();
  const queuedIds = [];
  for (const text of ['队列一', '队列二', '队列三']) {
    await messageInput.fill(text);
    const [queuedResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().includes('/api/conversation/') && response.request().postData()?.includes('enqueue'),
      ),
      page.getByRole('button', { name: '排队到下一轮', exact: true }).click(),
    ]);
    queuedIds.push((await queuedResponse.request().postDataJSON()).requestId);
    await page.waitForFunction(() => document.querySelector('textarea[aria-label="消息"]')?.value === '');
  }
  await page.setViewportSize({ width: 375, height: 900 });
  await page.getByRole('button', { name: '展开队列', exact: true }).click();
  const queueGroup = page.getByRole('group', { name: '排队中', exact: true });
  await queueGroup.waitFor();
  const [reorderResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().postData()?.includes('reorderQueue')),
    page
      .getByRole('button', { name: '移动 队列一', exact: true })
      .dragTo(queueGroup.locator('.axc-sortable-item').nth(2)),
  ]);
  assert.equal(reorderResponse.ok(), true);
  assert.deepEqual((await reorderResponse.request().postDataJSON()).ids, [
    queuedIds[1],
    queuedIds[2],
    queuedIds[0],
  ]);
  await shot('queue-drag-reorder');
  await page.getByRole('button', { name: '收起队列', exact: true }).click();
  await page.getByRole('button', { name: '停止', exact: true }).click();
  await page.setViewportSize({ width: 1360, height: 900 });

  // ---- 推演：新建、启动、采访、报告 ----
  await nav('推演');
  const searchWidth = await page
    .getByRole('searchbox', { name: '搜索推演' })
    .evaluate((el) => el.parentElement.getBoundingClientRect().width);
  assert.equal(searchWidth, 256, '搜索栏按任务需要定宽，不拉伸挤走筛选');
  await page.getByRole('searchbox', { name: '搜索推演' }).fill('不存在的推演');
  await page.getByText('没有符合条件的推演').waitFor();
  await page.getByRole('button', { name: '清除筛选', exact: true }).click();
  await page.getByText('还没有推演任务').waitFor();
  await page.getByRole('combobox', { name: '类型筛选' }).click();
  await page.getByRole('option', { name: /群聊/ }).click();
  await page.getByText('没有符合条件的推演').waitFor();
  await page.getByRole('button', { name: '清除筛选', exact: true }).click();
  await page.getByRole('button', { name: '新建推演' }).click();
  await dlg().getByRole('textbox', { name: '任务名称' }).waitFor();
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') {
      await dlg()
        .getByRole('button')
        .filter({ hasText: /^取消$/ })
        .click();
      await page.getByRole('button', { name: '深色', exact: true }).click();
      await page.getByRole('button', { name: '新建推演' }).click();
    }
    for (const width of [1360, 768, 390, 375, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(250);
      const modal = page
        .locator('.semi-modal-content')
        .filter({ has: page.getByRole('form', { name: '推演任务表单' }) });
      const bounds = await modal.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
      assert.ok(Math.abs(bounds.x + bounds.width / 2 - width / 2) < 2);
      const nameBounds = await dlg().getByRole('textbox', { name: '任务名称' }).boundingBox();
      const modeBounds = await dlg().getByRole('combobox', { name: '模式', exact: true }).boundingBox();
      if (width <= 390)
        assert.ok(modeBounds.y >= nameBounds.y + nameBounds.height, '窄屏表单按阅读顺序改单列');
      const hint = dlg().getByText('留空时使用目标');
      assert.notEqual(await hint.evaluate((el) => getComputedStyle(el).color), 'rgb(0, 0, 0)');
      await dlg()
        .getByRole('button')
        .filter({ hasText: /^保存$/ })
        .scrollIntoViewIfNeeded();
      const saveBounds = await dlg()
        .getByRole('button')
        .filter({ hasText: /^保存$/ })
        .boundingBox();
      assert.ok(
        saveBounds.y >= bounds.y && saveBounds.y + saveBounds.height <= bounds.y + bounds.height - 16,
      );
      await shot(`simulation-dialog-${theme}-${width}`);
    }
  }
  await dlg()
    .getByRole('button')
    .filter({ hasText: /^取消$/ })
    .click();
  await page.getByRole('button', { name: '浅色', exact: true }).click();
  await page.getByRole('button', { name: '新建推演' }).click();
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.getByLabel('任务名称').fill('网关可靠性群聊');
  await page.getByRole('combobox', { name: '模式', exact: true }).click();
  await page.getByRole('option', { name: /群聊/ }).click();
  await page.getByLabel('目标').fill('找出优先修复项');
  await page.getByRole('checkbox', { name: '通用助手' }).press('Space');
  await page.getByRole('checkbox', { name: '情报分析助手' }).press('Space');
  await page.getByLabel('最大轮次').fill('2');
  await shot('simulation-new');
  await page
    .getByRole('button')
    .filter({ hasText: /^保存$/ })
    .click();
  await page.getByRole('button', { name: '网关可靠性群聊', exact: true }).click();
  await page.getByRole('button', { name: '启动' }).click();
  await page.getByRole('status').filter({ hasText: '已完成' }).waitFor();
  await shot('simulation-run');
  await page.getByLabel('问题').fill('最该先修哪一项？');
  await page.getByRole('button', { name: '提交采访' }).click();
  await page.getByText('问：最该先修哪一项？').waitFor();
  await page.getByRole('button', { name: '生成报告' }).click();
  await page.getByRole('heading', { name: '网关可靠性群聊', level: 1 }).waitFor();
  await shot('simulation-report');

  // Review host layouts with the same fixture data in both themes. / 用同一组夹具数据检查宿主布局与亮暗主题。
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.getByRole('button', { name: '深色', exact: true }).click();
    for (const section of [
      'Agent',
      '模型',
      'Skills',
      '知识库',
      '图谱',
      'MCP 服务',
      '记忆',
      '归档',
      '评估',
      '分析',
      '工具目录',
      '推演',
    ]) {
      await page.setViewportSize({ width: 1360, height: 900 });
      await nav(section);
      for (const width of [1360, 768, 375, 320]) {
        await page.setViewportSize({ width, height: 900 });
        await page.mouse.move(width - 2, 2);
        await page.waitForTimeout(250);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          false,
          `${section} 页面不能横向溢出`,
        );
        const header = await page.locator('.axc-page-header-title').boundingBox();
        const body = await page
          .locator('.axc-page-body')
          .evaluate((el) => el.getBoundingClientRect().x + parseFloat(getComputedStyle(el).paddingLeft));
        assert.equal(header.x, body, '标题与正文沿同一基线排列');
        if (width === 320 && section === 'Agent') {
          const name = page.locator('.axc-agents-name').first();
          assert.ok((await name.boundingBox()).width >= 180, '窄屏仍有可读的名称列');
          const title = name.locator('.axc-agents-name-text').first();
          assert.equal(
            await title.evaluate((el) => {
              const r = el.getBoundingClientRect();
              const hit = document.elementFromPoint(r.x + 20, r.y + 8);
              return el.contains(hit);
            }),
            true,
            '操作列不能遮住名称',
          );
          const actions = page.getByRole('button', { name: '更多', exact: true }).first();
          await actions.scrollIntoViewIfNeeded();
          await actions.click();
          await page.getByRole('menuitem', { name: '编辑' }).waitFor();
          await page.keyboard.press('Escape');
          await page.locator('.axc-page-body').evaluate((body) => {
            for (const el of body.querySelectorAll('*')) {
              if (el.scrollWidth > el.clientWidth) el.scrollLeft = 0;
            }
          });
        }
        await shot(`layout-${section}-${theme}-${width}`);
        if (section === '工具目录' && width === 375) {
          await page.locator('.axc-tools-card').first().click();
          const drawer = page.getByRole('dialog').last();
          await drawer.waitFor();
          await page.waitForTimeout(250);
          const bounds = await drawer.boundingBox();
          assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1, '375px 工具抽屉不越界');
          await shot(`tool-drawer-${theme}-375`);
          await page.keyboard.press('Escape');
          await drawer.waitFor({ state: 'hidden' });
        }
        if (section === '分析') {
          for (const tab of ['经验蒸馏', '成本', '失败分析']) {
            await page.getByRole('tab', { name: new RegExp(tab) }).click();
            await page.waitForTimeout(250);
            assert.equal(
              await page.locator('.axc-page-body').evaluate((el) => el.scrollWidth > el.clientWidth + 1),
              false,
              `${tab} 分析不能横向溢出`,
            );
            if (tab === '成本' && width === 320) {
              const tables = await page
                .locator('.axc-analytics-split > *')
                .evaluateAll((els) =>
                  els.map((el) => ({ x: el.getBoundingClientRect().x, y: el.getBoundingClientRect().y })),
                );
              assert.equal(tables[0].x, tables[1].x, '窄屏成本明细纵向排列');
              assert.ok(tables[1].y > tables[0].y, '第二份明细位于第一份下方');
            }
            await shot(`analytics-${tab}-${theme}-${width}`);
          }
        }
      }
    }
  }
  // A half-sized CSS viewport models the space available at 200% zoom. / 半尺寸 CSS 视口检查 200% 缩放时的等效可用空间。
  await page.setViewportSize({ width: 680, height: 450 });
  await page.getByRole('button', { name: '新建推演' }).click();
  await dlg().getByRole('form').waitFor();
  await page.waitForTimeout(250);
  assert.equal(await dlg().evaluate((el) => el.contains(document.activeElement)), true, '焦点进入弹窗');
  const modalBounds = await page
    .locator('.semi-modal-content')
    .filter({ has: page.getByRole('form', { name: '推演任务表单' }) })
    .boundingBox();
  assert.ok(modalBounds.y >= 0 && modalBounds.y + modalBounds.height <= 450, '小窗口内保留标题和操作');
  await dlg().getByRole('textbox', { name: '任务名称' }).fill('跨会话权限与上下文验证 / Agent 回归任务 2026');
  await page.keyboard.press('Tab');
  assert.equal(await dlg().evaluate((el) => el.contains(document.activeElement)), true);
  await shot('simulation-small-window');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Escape');
  await page.getByRole('form').waitFor({ state: 'hidden' });
  await expect(page.getByRole('button', { name: '新建推演' })).toBeFocused();
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.getByRole('button', { name: '浅色', exact: true }).click();
  await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
  await nav('工具目录');
  await page.locator('.axc-tools-card').first().focus();
  await shot('tools-forced-colors');
  await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' });

  // ---- 宿主页面里的窄抽屉 ----
  await page.goto(webUrl + '/embed.html');
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.getByRole('button', { name: '深色', exact: true }).click();
    for (const width of ['720', '390', '375']) {
      await page.setViewportSize({ width: Number(width), height: 900 });
      await page.getByLabel('抽屉宽度').selectOption(width);
      await page.getByRole('button', { name: 'AI 分析' }).click();
      await page.getByRole('dialog').waitFor();
      {
        await page
          .getByRole('button')
          .filter({ hasText: /^会话列表$/ })
          .click();
        await page.getByRole('navigation', { name: '会话列表' }).waitFor();
      }
      await page.getByRole('button', { name: '新会话' }).click();
      await page.getByRole('textbox', { name: '消息', exact: true }).fill(`专题运行 ${width}`);
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await page.getByRole('status').filter({ hasText: '已完成' }).waitFor();
      const overflow = await page.evaluate(() => {
        const d = document.querySelector('[role=dialog]').getBoundingClientRect();
        return [
          ...document.querySelectorAll('[role=dialog] header *, [role=dialog] .axc-chat-composer button'),
        ]
          .map((e) => e.getBoundingClientRect())
          .some((r) => r.width > 0 && (r.right > d.right + 0.5 || r.left < d.left - 0.5));
      });
      assert.equal(overflow, false, `${width}px 抽屉内控件不应越界`);
      await shot(`drawer-${width}-${theme}`);
      await page.getByRole('button', { name: '关闭抽屉' }).click();
    }
  }
  await page.getByRole('button', { name: '浅色', exact: true }).click();
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.getByLabel('抽屉宽度').selectOption('720');
  await page.getByRole('button', { name: 'AI 分析' }).click();
  await page
    .getByRole('button')
    .filter({ hasText: /^会话列表$/ })
    .click();
  await page.getByRole('tree', { name: '会话' }).getByText('专题运行 720', { exact: true }).first().click();
  await page.getByRole('heading', { name: /专题运行 720/ }).waitFor();
  await page.getByRole('button', { name: '关闭抽屉' }).click();

  await page.goto(webUrl + '/qa.html');
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.getByRole('button', { name: '切换主题', exact: true }).click();
    for (const width of [1360, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator('.axc-code-block').first().waitFor();
      // Two mermaid fences render as diagrams, so the fixture has two code blocks; both style entries must load.
      // 两个 mermaid 围栏渲染为关系图，夹具只剩两个代码块；两处代码块样式入口都必须加载。
      assert.ok((await page.locator('.axc-code-block').count()) >= 2, '代码块样式入口已加载');
      await page.locator('.qa-richtext svg').first().waitFor();
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
        `${theme} ${width}px QA 页不能横向溢出`,
      );
      await shot(`qa-richtext-${theme}-${width}`);
    }
  }

  await page.close();
  page = await browser.newPage({ viewport: { width: 375, height: 844 }, isMobile: true, hasTouch: true });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(webUrl);
  await page
    .getByRole('button')
    .filter({ hasText: /^会话列表$/ })
    .tap();
  await page.getByRole('combobox', { name: 'Agent', exact: true }).tap();
  await page.getByRole('option', { name: /情报分析助手/ }).tap();
  const touchAction = page.locator('.axc-wb-node-actions').first();
  await touchAction.waitFor();
  assert.equal(await touchAction.evaluate((el) => getComputedStyle(el).opacity), '1', '触屏操作不依赖悬停');
  assert.equal(
    await touchAction.evaluate((el) => getComputedStyle(el).transitionDuration),
    '0.15s',
    '宿主动效不读取系统减少动态效果设置',
  );
  await shot('chat-touch-actions');
  assert.equal(errors.length, 0, errors.join('\n'));
  console.log(
    'Browser: all 13 sections at light/dark and 375px, dialogs (success + injected failure), form validation, clipped-host drawer select, eval stop, table search/filter, JSON params/source roundtrip, chat send + queue drag reorder, graph selection/zoom, Drawer animation/Esc/focus, QA Markdown/Mermaid, 720/390/375 embedded layout passed',
  );
} catch (error) {
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  if (page) writeFileSync(join(out, 'failure.html'), await page.content());
  writeFileSync(join(out, 'backend.log'), logs);
  console.error('Browser errors:', errors);
  console.error(logs.slice(-5000));
  throw error;
} finally {
  if (browser) await browser.close();
  await closeServer?.();
  for (const p of processes) p.kill('SIGTERM');
  await Promise.all(
    processes.map(
      (p) =>
        new Promise((resolve) => {
          if (p.exitCode !== null || p.signalCode !== null) return resolve();
          const timer = setTimeout(() => {
            p.kill('SIGKILL');
            resolve();
          }, 5000);
          p.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        }),
    ),
  );
  writeFileSync(join(out, 'data-directory.txt'), temp + '\n');
}
