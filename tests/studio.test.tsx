import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { AgentStudio } from '../src/studio';
import { ArchiveManager } from '../src/studio/archive';
import { McpManager } from '../src/studio/mcp';
import { MemoryManager } from '../src/studio/memory';
import { ProviderManager } from '../src/studio/providers';
import { AgentEditor, blankAgent } from '../src/studio/agents';
import { GraphManager } from '../src/studio/graphs';
import { KnowledgeManager } from '../src/studio/knowledge';
import { EvalManager } from '../src/studio/evals';
import { Workbench } from '../src/workbench';
import type { StudioClient } from '../src/client';
import type { Provider, Agent, EvalTask } from '../src/studio/schema';
import type { Prompt } from '../src/core';
import { fixtureHost, snapshot, message, studio, pluginCatalog } from './fixtures';

const now = '2026-01-01T00:00:00Z';
const providers: Provider[] = [
  {
    id: 'p1',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyMasked: 'sk-••••abcd',
    hasKey: true,
    enabled: true,
    models: [
      {
        id: 'gpt-text',
        label: '',
        type: 'llm',
        vision: false,
        contextWindow: null,
        inputPricePer1k: null,
        outputPricePer1k: null,
      },
      {
        id: 'gpt-eye',
        label: '',
        type: 'llm',
        vision: true,
        contextWindow: null,
        inputPricePer1k: null,
        outputPricePer1k: null,
      },
      {
        id: 'emb-1',
        label: '',
        type: 'embedding',
        vision: false,
        contextWindow: null,
        inputPricePer1k: null,
        outputPricePer1k: null,
      },
    ],
    createdAt: now,
    updatedAt: now,
  },
  {
    id: 'p2',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKeyMasked: '',
    hasKey: false,
    enabled: true,
    models: [
      {
        id: 'deepseek-chat',
        label: '',
        type: 'llm',
        vision: false,
        contextWindow: null,
        inputPricePer1k: null,
        outputPricePer1k: null,
      },
    ],
    createdAt: now,
    updatedAt: now,
  },
];
function client() {
  const { host } = fixtureHost();
  const crud = () => ({
    list: vi.fn(async () => []),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
  });
  const c = {
    ...host,
    providers: {
      ...crud(),
      list: vi.fn(async () => providers),
      update: vi.fn(async (_id, v) => ({ ...providers[0], ...v })),
      test: vi.fn(),
    },
    plugins: vi.fn(async () => []),
    agents: {
      ...crud(),
      create: vi.fn(
        async (v) => ({ ...v, id: 'new', modelStatus: 'ok', createdAt: now, updatedAt: now }) as Agent,
      ),
      validate: vi.fn(),
      exportUrl: () => '',
    },
    skills: { ...crud(), import: vi.fn() },
    knowledge: {
      ...crud(),
      documents: vi.fn(),
      upload: vi.fn(),
      addText: vi.fn(),
      removeDocument: vi.fn(),
      documentUrl: () => '',
    },
    graphs: {
      ...crud(),
      data: vi.fn(),
      upsertEntity: vi.fn(),
      removeEntity: vi.fn(),
      addRelation: vi.fn(),
      removeRelation: vi.fn(),
      import: vi.fn(),
    },
    evals: {
      ...crud(),
      cases: vi.fn(),
      addCase: vi.fn(),
      removeCase: vi.fn(),
      run: vi.fn(),
      results: vi.fn(),
      review: vi.fn(),
      reportUrl: () => '/report',
    },
    mcp: { ...crud(), test: vi.fn() },
    memories: { list: vi.fn(async () => []), remove: vi.fn() },
    analytics: { failures: vi.fn(), distill: vi.fn(), cost: vi.fn() },
  };
  return c as unknown as StudioClient & { [k: string]: any };
}

it('studio navigation exposes section names without decorative icon names', () => {
  render(<AgentStudio client={client()} sections={['chat', 'models']} />);
  const nav = within(screen.getByRole('navigation', { name: '工坊导航' }));
  expect(nav.getByRole('menuitem', { name: '模型' })).toBeTruthy();
  expect(nav.getByRole('menuitem', { name: '对话' })).toBeTruthy();
});

it('studio defaults to implemented sections and honors explicit navigation order', () => {
  const { unmount } = render(<AgentStudio client={client()} />);
  let nav = within(screen.getByRole('navigation', { name: '工坊导航' }));
  expect(nav.queryByRole('menuitem', { name: '视频' })).toBeNull();
  expect(nav.queryByRole('menuitem', { name: '代码' })).toBeNull();
  expect(nav.queryByRole('menuitem', { name: '游戏' })).toBeNull();
  unmount();
  render(<AgentStudio client={client()} sections={['models', 'chat']} />);
  nav = within(screen.getByRole('navigation', { name: '工坊导航' }));
  expect(nav.getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['模型', '对话']);
});

it('archive works with a conversation-only host and does not require provider management', async () => {
  const { host } = fixtureHost();
  render(<ArchiveManager scope={{ key: 'x' }} />, { wrapper: studio(host) });
  expect(await screen.findByText('还没有归档的会话')).toBeTruthy();
  expect((host as unknown as { providers?: unknown }).providers).toBeUndefined();
});

it('graph management renders its table actions and opens the create dialog', async () => {
  render(<GraphManager />, { wrapper: studio(client()) });
  fireEvent.click(await screen.findByRole('button', { name: /新建图谱/ }));
  expect(within(screen.getByRole('dialog')).getByLabelText('名称')).toBeTruthy();
});

const evalTask = (status: EvalTask['status']): EvalTask => ({
  id: 'e1',
  name: '回归',
  agentId: 'a1',
  description: '',
  status,
  caseCount: 1,
  avgScore: null,
  passRate: null,
  error: '',
  createdAt: now,
  updatedAt: now,
});
it('a running evaluation can be stopped from the row and the drawer after confirmation', async () => {
  const c = client();
  c.evals.list = vi.fn(async () => [evalTask('running')]);
  c.evals.stop = vi.fn(async () => evalTask('failed'));
  c.evals.cases = vi.fn(async () => []);
  c.evals.results = vi.fn(async () => []);
  render(<EvalManager />, { wrapper: studio(c) });
  fireEvent.click(await screen.findByRole('button', { name: '停止' }));
  const confirm = await screen.findByRole('dialog', { name: /停止评估/ });
  fireEvent.click(within(confirm).getByRole('button', { name: '停止' }));
  await waitFor(() => expect(c.evals.stop).toHaveBeenCalledWith('e1'));
  fireEvent.click(screen.getByRole('button', { name: /^回归/ }));
  const drawer = await screen.findByRole('dialog', { name: '回归' });
  expect(await within(drawer).findByRole('button', { name: '停止运行' })).toBeTruthy();
});
it('without a host stop the running evaluation offers no stop action', async () => {
  const c = client();
  c.evals.list = vi.fn(async () => [evalTask('running')]);
  render(<EvalManager />, { wrapper: studio(c) });
  expect(await screen.findByText('回归')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '停止' })).toBeNull();
});
it('the add-case dialog names its discard button "关闭", never "完成"', async () => {
  const c = client();
  c.evals.list = vi.fn(async () => [evalTask('idle')]);
  c.evals.cases = vi.fn(async () => []);
  c.evals.results = vi.fn(async () => []);
  render(<EvalManager />, { wrapper: studio(c) });
  fireEvent.click(await screen.findByRole('button', { name: /^回归/ }));
  const drawer = await screen.findByRole('dialog', { name: '回归' });
  fireEvent.click(await within(drawer).findByRole('button', { name: '添加用例' }));
  const dialog = await screen.findByRole('dialog', { name: '添加用例' });
  expect(within(dialog).getByRole('button', { name: '关闭' })).toBeTruthy();
  expect(within(dialog).queryByRole('button', { name: '完成' })).toBeNull();
});
it('providers show only masked keys and an empty key on edit keeps the stored one', async () => {
  const c = client();
  render(<ProviderManager />, { wrapper: studio(c) });
  expect(await screen.findByText('sk-••••abcd')).toBeTruthy();
  expect(screen.getByText('未设置')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'OpenAI' }));
  const key = (await screen.findByLabelText(/API Key/)) as HTMLInputElement;
  expect(key.value).toBe('');
  expect(key.type).toBe('password');
  expect(screen.getByText('已保存 sk-••••abcd，留空保持不变')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() =>
    expect(c.providers.update).toHaveBeenCalledWith('p1', expect.objectContaining({ apiKey: '' })),
  );
});

it('agent model slots cascade provider → model and filter by capability', async () => {
  const c = client();
  const done = vi.fn();
  render(<AgentEditor open initial={blankAgent} onDone={done} />, { wrapper: studio(c) });
  fireEvent.change(screen.getByLabelText(/名称/), { target: { value: '分析助手' } });
  expect(screen.getByRole('combobox', { name: '推理策略' })).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: '模型' }));
  // Each select owns the listbox named by its aria-controls. / 每个下拉框的列表由 aria-controls 指定。
  const listOf = async (name: string) => {
    const box = await screen.findByRole('combobox', { name });
    fireEvent.click(box);
    return waitFor(() => document.getElementById(box.getAttribute('aria-controls')!)!);
  };
  const list = await listOf('视觉模型');
  expect(within(list).getByText('gpt-eye')).toBeTruthy();
  expect(within(list).queryByText('gpt-text')).toBeNull();
  const main = await listOf('主模型');
  expect(within(within(main).getByRole('option', { name: /gpt-text/ })).getByText('OpenAI')).toBeTruthy();
  expect(within(main).getByText('DeepSeek')).toBeTruthy();
  expect(within(main).queryByText('emb-1')).toBeNull();
  fireEvent.click(within(main).getByText('deepseek-chat'));
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() =>
    expect(c.agents.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: '分析助手',
        models: expect.objectContaining({ main: 'p2:deepseek-chat' }),
      }),
    ),
  );
  await waitFor(() => expect(done).toHaveBeenCalled());
});

it('closing YAML validation with Escape preserves the Agent draft', async () => {
  const c = client();
  const done = vi.fn();
  c.agents.validate = vi.fn(async () => ({ ok: true, errors: [], yaml: 'name: draft', enabledPlugins: ['react'] }));
  render(<AgentEditor open initial={{ ...blankAgent, name: '未保存的草稿' }} onDone={done} />, {
    wrapper: studio(c),
  });
  fireEvent.click(await screen.findByRole('button', { name: /校验并预览 YAML/ }));
  await screen.findByRole('heading', { name: '校验通过' });
  fireEvent.keyDown(document, { key: 'Escape', keyCode: 27 });
  await waitFor(() => expect(screen.queryByRole('heading', { name: '校验通过' })).toBeNull());
  expect(done).not.toHaveBeenCalled();
  expect((screen.getByLabelText(/名称/) as HTMLInputElement).value).toBe('未保存的草稿');
  fireEvent.keyDown(document, { key: 'Escape', keyCode: 27 });
  expect(done).toHaveBeenCalledOnce();
});

it('forks nest under their parent at any depth and selecting a deep branch reveals its ancestors', async () => {
  const c = client();
  const m = (id: string, parentId: string | null) => ({
    ...snapshot(id).meta,
    title: `会话 ${id}`,
    parentId,
  });
  c.list = vi.fn(async () => [
    m('root', null),
    m('b1', 'root'),
    m('b2', 'b1'),
    m('b3', 'b2'),
    m('other', null),
  ]);
  c.snapshot = vi.fn(async (r) => ({ ...snapshot(r.id), meta: m(r.id, null) }));
  render(<Workbench scope={{ key: 'x' }} />, { wrapper: studio(c) });
  const tree = await screen.findByRole('tree');
  expect(within(tree).queryByText('会话 b1')).toBeNull();
  fireEvent.click(within(tree).getByRole('button', { name: '展开 会话 root 的 1 个分支' }));
  fireEvent.click(within(tree).getByRole('button', { name: '展开 会话 b1 的 1 个分支' }));
  fireEvent.click(within(tree).getByRole('button', { name: '展开 会话 b2 的 1 个分支' }));
  const deep = within(tree).getByText('会话 b3');
  expect(deep.closest('[role=treeitem]')?.parentElement?.closest('[role=treeitem]')?.textContent).toContain(
    '会话 b2',
  );
  fireEvent.click(within(tree).getByRole('button', { name: '收起 会话 root 的分支' }));
  expect(within(tree).queryByText('会话 b3')).toBeNull();
});

it('list rows archive in one click; archived conversations leave the list', async () => {
  const c = client();
  // Like the reference host, live rows can be archived but not deleted. / 与示例宿主一致：未归档行可归档、不可删除。
  const caps = { ...snapshot().meta.capabilities, archive: true, delete: false };
  c.list = vi.fn(async () => [
    { ...snapshot('a').meta, title: '活跃会话', capabilities: caps, archived: false },
    {
      ...snapshot('r').meta,
      title: '运行中会话',
      status: 'running',
      capabilities: { ...caps, archive: false },
      archived: false,
    },
    { ...snapshot('b').meta, title: '旧会话', capabilities: { ...caps, delete: true }, archived: true },
  ]);
  c.command = vi.fn(async () => ({}));
  render(<Workbench scope={{ key: 'x' }} />, { wrapper: studio(c) });
  const tree = await screen.findByRole('tree', { name: '会话' });
  expect(within(tree).queryByText('旧会话')).toBeNull();
  expect(within(tree).queryByRole('button', { name: /^删除/ })).toBeNull();
  // Every row shows the archive action; running ones are visibly disabled instead of missing.
  expect(within(tree).getByRole('button', { name: '归档 运行中会话' }).getAttribute('aria-disabled')).toBe(
    'true',
  );
  fireEvent.click(within(tree).getByRole('button', { name: '归档 运行中会话' }));
  expect(c.command).not.toHaveBeenCalled();
  fireEvent.click(within(tree).getByRole('button', { name: '归档 活跃会话' }));
  await waitFor(() =>
    expect(c.command).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }), { type: 'archive' }),
  );
});

it('archive page groups by agent, keeps the fork tree, restores and deletes with confirmation', async () => {
  const c = client();
  c.catalog = vi.fn(async () => ({
    agents: [
      { id: 'analyst', name: '分析师' },
      { id: 'writer', name: '写手' },
    ],
    defaultAgentId: 'analyst',
    create: true,
    createSimulation: true,
  }));
  const m = (id: string, agentId: string, parentId: string | null, archived = true) => ({
    ...snapshot(id).meta,
    title: `会话 ${id}`,
    agentId,
    parentId,
    archived,
    archivedAt: now,
    capabilities: { ...snapshot().meta.capabilities, archive: true, delete: archived },
  });
  c.list = vi.fn(async () => [
    m('p', 'analyst', null),
    m('p1', 'analyst', 'p'),
    m('p2', 'analyst', 'p1'),
    m('w', 'writer', null),
    m('live', 'analyst', null, false),
  ]);
  c.command = vi.fn(async () => ({}));
  render(<ArchiveManager scope={{ key: 'x' }} />, { wrapper: studio(c) });
  expect(await screen.findByText('分析师')).toBeTruthy();
  expect(screen.getByText('写手')).toBeTruthy();
  expect(screen.queryByText('会话 live')).toBeNull();
  const deep = screen.getByText('会话 p2').closest('[role=treeitem]')!;
  expect(deep.parentElement!.closest('[role=treeitem]')!.querySelector('span')!.textContent).toBeDefined();
  expect(deep.parentElement!.closest('[role=treeitem]')!.textContent).toContain('会话 p1');
  fireEvent.click(screen.getByRole('button', { name: '恢复 会话 p' }));
  await waitFor(() =>
    expect(c.command).toHaveBeenCalledWith(expect.objectContaining({ id: 'p' }), { type: 'unarchive' }),
  );
  fireEvent.click(screen.getByRole('button', { name: '删除 会话 w' }));
  expect(c.command).not.toHaveBeenCalledWith(expect.anything(), { type: 'delete' });
  fireEvent.click(await screen.findByText('永久删除'));
  await waitFor(() =>
    expect(c.command).toHaveBeenCalledWith(expect.objectContaining({ id: 'w' }), { type: 'delete' }),
  );
});

it('fork picker lists replies in plain words instead of engine checkpoint ids', async () => {
  const { installGeometry } = await import('./geometry');
  const { onTestFinished } = await import('vitest');
  const geometry = installGeometry({ viewport: 600, itemHeight: () => 100 });
  onTestFinished(() => geometry.restore());
  const c = client();
  const meta = {
    ...snapshot('a').meta,
    capabilities: { ...snapshot().meta.capabilities, fork: true },
    checkpoints: [
      { id: 'cp1', label: '3 · step', messageId: 'a2' },
      { id: 'cp2', label: '7 · step', messageId: 'a4' },
    ],
  };
  const msg = (id: string, role: 'user' | 'assistant', text: string) => ({
    ...snapshot().messages[0],
    id,
    order: Number(id.slice(1)),
    role,
    actor: role,
    text,
    kind: 'chat' as const,
    createdAt: now,
  });
  c.snapshot = vi.fn(async () => ({
    ...snapshot('a'),
    meta,
    messages: [
      msg('a1', 'user', '问题一'),
      msg('a2', 'assistant', '回答一'),
      msg('a3', 'user', '问题二'),
      msg('a4', 'assistant', '回答二'),
    ],
  }));
  c.command = vi.fn(async () => ({}));
  render(<Workbench scope={{ key: 'x' }} />, { wrapper: studio(c) });
  fireEvent.click(await screen.findByText('a'));
  await screen.findByText('回答二');
  fireEvent.click(screen.getByRole('button', { name: '会话操作' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: /开分支…/ }));
  const list = await screen.findByRole('list', { name: '分叉位置' });
  expect(within(list).queryByText(/step/)).toBeNull();
  expect(within(list).getByText('问：问题一')).toBeTruthy();
  fireEvent.click(within(list).getByText('回答一'));
  await waitFor(() =>
    expect(c.command).toHaveBeenCalledWith(expect.anything(), { type: 'fork', checkpointId: 'cp1' }),
  );
  expect(screen.getAllByRole('button', { name: '创建分支' })).toHaveLength(2);
});

it('pending approvals and ask_human questions are answered from the composer area', async () => {
  const { installGeometry } = await import('./geometry');
  const { onTestFinished } = await import('vitest');
  const geometry = installGeometry({ viewport: 600, itemHeight: () => 100 });
  onTestFinished(() => geometry.restore());
  const c = client();
  const prompt = (id: string, extra: Partial<Prompt> & Pick<Prompt, 'kind'>): Prompt => ({
    id,
    order: 1,
    status: 'pending',
    createdAt: now,
    ...extra,
  });
  c.snapshot = vi.fn(async () => ({
    ...snapshot('a'),
    meta: {
      ...snapshot('a').meta,
      status: 'running',
      capabilities: { ...snapshot().meta.capabilities, respond: true },
    },
    prompts: [
      prompt('p1', {
        kind: 'approval',
        toolName: 'run_shell',
        arguments: { cmd: 'rm -rf /tmp/x' },
        riskLevel: 'dangerous',
      }),
      prompt('p2', { kind: 'question', question: '要用哪个城市？', options: ['北京', '上海'] }),
      prompt('p3', { kind: 'question', question: '旧问题', status: 'answered', answer: '好' }),
    ],
  }));
  c.command = vi.fn(async () => ({}));
  render(<Workbench scope={{ key: 'x' }} />, { wrapper: studio(c) });
  fireEvent.click(await screen.findByText('a'));
  const card = (text: string) => screen.getByText(text).closest('.axc-chat-prompt') as HTMLElement;
  await screen.findByText('Agent 想调用工具');
  const approval = card('Agent 想调用工具');
  expect(within(approval).getByText('run_shell')).toBeTruthy();
  expect(within(approval).getByText('风险：dangerous')).toBeTruthy();
  expect(screen.queryByText('旧问题')).toBeNull();
  fireEvent.click(within(approval).getByRole('button', { name: '拒绝' }));
  await waitFor(() =>
    expect(c.command).toHaveBeenCalledWith(expect.anything(), {
      type: 'respond',
      promptId: 'p1',
      approved: false,
    }),
  );
  const question = card('要用哪个城市？');
  fireEvent.click(within(question).getByRole('button', { name: '上海' }));
  await waitFor(() =>
    expect(c.command).toHaveBeenCalledWith(expect.anything(), {
      type: 'respond',
      promptId: 'p2',
      answer: '上海',
    }),
  );
  fireEvent.change(within(question).getByPlaceholderText('输入回答'), { target: { value: '杭州' } });
  fireEvent.click(within(question).getByRole('button', { name: '发送' }));
  await waitFor(() =>
    expect(c.command).toHaveBeenCalledWith(expect.anything(), {
      type: 'respond',
      promptId: 'p2',
      answer: '杭州',
    }),
  );
});

it('assistant replies show the run token usage', async () => {
  const { installGeometry } = await import('./geometry');
  const { onTestFinished } = await import('vitest');
  const geometry = installGeometry({ viewport: 600, itemHeight: () => 100 });
  onTestFinished(() => geometry.restore());
  const c = client();
  c.snapshot = vi.fn(async () => ({
    ...snapshot('a'),
    messages: [{ ...message('1', '答', 'A'), usage: { inputTokens: 1234, outputTokens: 56 } }],
  }));
  render(<Workbench scope={{ key: 'x' }} />, { wrapper: studio(c) });
  fireEvent.click(await screen.findByText('a'));
  expect(await screen.findByText('输入 1.2k · 输出 56')).toBeTruthy();
});

it('MCP secrets are write-only: stored keys come back blank and blank keeps the value', async () => {
  const c = client();
  const server = {
    id: 'm1',
    name: 'files',
    description: '',
    enabled: true,
    transport: 'stdio' as const,
    command: 'npx',
    args: ['-y', 'srv'],
    envKeys: ['TOKEN'],
    url: '',
    headerKeys: [],
    createdAt: now,
    updatedAt: now,
  };
  c.mcp.list = vi.fn(async () => [server]);
  c.mcp.update = vi.fn(async () => server);
  c.mcp.test = vi.fn(async () => ({ ok: false, message: '连接失败：ENOENT', tools: [] }));
  render(<McpManager />, { wrapper: studio(c) });
  fireEvent.click(await screen.findByRole('button', { name: '测试' }));
  expect(await screen.findByText('files 连接失败')).toBeTruthy();
  expect(screen.getByText('连接失败：ENOENT')).toBeTruthy();
  expect(within(screen.getByRole('dialog')).queryByRole('button', { name: '取消' })).toBeNull();
  fireEvent.click(screen.getByText('关闭'));
  await waitFor(() => expect(screen.queryByText('files 连接失败')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'files —' }));
  const env = await screen.findByRole('group', { name: '环境变量' });
  expect(screen.getByRole('combobox', { name: '接入方式' })).toBeTruthy();
  // The stored key comes back with an empty value. / 已保存的键回传为空值。
  const inputs = [...env.querySelectorAll('input')].map((i) => i.value);
  expect(inputs).toContain('TOKEN');
  expect(inputs.filter((v) => v !== 'TOKEN').every((v) => v === '')).toBe(true);
  expect(screen.getByText(/已保存：TOKEN/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() =>
    expect(c.mcp.update).toHaveBeenCalledWith('m1', expect.objectContaining({ env: { TOKEN: '' } })),
  );
});

it('memories list per agent and delete with confirmation', async () => {
  const c = client();
  c.agents.list = vi.fn(async () => []);
  c.memories.list = vi.fn(async () => [
    {
      id: 'memory:k1',
      agentId: 'agent-general',
      layer: 'semantic',
      content: '用户偏好简洁的回答',
      factType: 'preference',
      importance: 0.8,
      source: '',
      accessCount: 2,
      createdAt: now,
      lastAccessedAt: now,
    },
  ]);
  c.memories.remove = vi.fn(async () => {});
  render(<MemoryManager />, { wrapper: studio(c) });
  expect(await screen.findByText('用户偏好简洁的回答')).toBeTruthy();
  expect(screen.getByText('事实')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '删除这条记忆' }));
  expect(c.memories.remove).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByText('删除'));
  await waitFor(() => expect(c.memories.remove).toHaveBeenCalledWith('memory:k1'));
});

async function pluginEditor(enabled = false) {
  const c = client();
  c.plugins = vi.fn(async () => pluginCatalog);
  render(
    <AgentEditor
      open
      initial={{
        ...blankAgent,
        name: '声明验收',
        plugins: enabled
          ? {
              prerequisite: { enabled: true, config: {} },
              dependent: { enabled: true, config: {} },
            }
          : {},
      }}
      onDone={vi.fn()}
    />,
    { wrapper: studio(c) },
  );
  fireEvent.click(screen.getByRole('tab', { name: '插件' }));
  await screen.findByRole('switch', { name: '启用插件 依赖乙' });
  return c;
}

it('plugin prerequisites show labels and enabling requires confirmation; cancellation preserves state', async () => {
  const c = await pluginEditor();
  expect(screen.getByText('前置：前置甲')).toBeTruthy();
  const dependent = screen.getByRole('switch', { name: '启用插件 依赖乙' });
  const prerequisite = screen.getByRole('switch', { name: '启用插件 前置甲' });
  fireEvent.click(dependent);
  expect(screen.getByText('开启「依赖乙」需要同时开启：前置甲。是否一起打开？')).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape', keyCode: 27 });
  await waitFor(() => expect(screen.queryByRole('heading', { name: '需要前置插件' })).toBeNull());
  expect(dependent.getAttribute('aria-checked')).toBe('false');
  expect(prerequisite.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(dependent);
  fireEvent.click(screen.getByText('一起打开'));
  expect(dependent.getAttribute('aria-checked')).toBe('true');
  expect(prerequisite.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() =>
    expect(c.agents.create).toHaveBeenCalledWith(
      expect.objectContaining({
        plugins: { prerequisite: { enabled: true, config: {} }, dependent: { enabled: true, config: {} } },
        capabilityGrants: { dependent: ['write'] },
      }),
    ),
  );
});

it('disabling a prerequisite asks to close dependents and cancellation preserves both', async () => {
  const c = await pluginEditor(true);
  const dependent = screen.getByRole('switch', { name: '启用插件 依赖乙' });
  const prerequisite = screen.getByRole('switch', { name: '启用插件 前置甲' });
  fireEvent.click(prerequisite);
  expect(screen.getByText('「依赖乙」依赖「前置甲」，是否一起关闭？')).toBeTruthy();
  const confirmation = (await screen.findByRole('heading', { name: '有插件依赖它' })).closest(
    '[role="dialog"]',
  ) as HTMLElement;
  fireEvent.click(within(confirmation).getByText('取消'));
  expect(dependent.getAttribute('aria-checked')).toBe('true');
  expect(prerequisite.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(prerequisite);
  fireEvent.click(screen.getByText('一起关闭'));
  expect(dependent.getAttribute('aria-checked')).toBe('false');
  expect(prerequisite.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() =>
    expect(c.agents.create).toHaveBeenCalledWith(
      expect.objectContaining({
        plugins: { prerequisite: { enabled: false, config: {} }, dependent: { enabled: false, config: {} } },
        capabilityGrants: {},
      }),
    ),
  );
});

it('capability controls hide safe, precheck moderate, and persist explicit risky grants', async () => {
  const c = await pluginEditor();
  fireEvent.click(screen.getByRole('switch', { name: '启用插件 依赖乙' }));
  fireEvent.click(screen.getByText('一起打开'));
  expect(screen.queryByRole('switch', { name: '授予 依赖乙 read' })).toBeNull();
  const moderate = screen.getByRole('switch', { name: '授予 依赖乙 write' });
  const dangerous = screen.getByRole('switch', { name: '授予 依赖乙 remove' });
  expect(moderate.getAttribute('aria-checked')).toBe('true');
  expect(dangerous.getAttribute('aria-checked')).toBe('false');
  expect(screen.getByText('中风险')).toBeTruthy();
  expect(screen.getByText('高风险')).toBeTruthy();
  fireEvent.click(moderate);
  fireEvent.click(dangerous);
  expect(moderate.getAttribute('aria-checked')).toBe('false');
  expect(dangerous.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() =>
    expect(c.agents.create).toHaveBeenCalledWith(
      expect.objectContaining({
        capabilityGrants: { dependent: ['remove'] },
      }),
    ),
  );
});

it('a plugin without prerequisites toggles directly without a confirmation', async () => {
  const c = await pluginEditor();
  const prerequisite = screen.getByRole('switch', { name: '启用插件 前置甲' });
  fireEvent.click(prerequisite);
  expect(prerequisite.getAttribute('aria-checked')).toBe('true');
  expect(screen.queryByText('一起打开')).toBeNull();
  fireEvent.click(prerequisite);
  expect(prerequisite.getAttribute('aria-checked')).toBe('false');
  expect(screen.queryByText('一起打开')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() =>
    expect(c.agents.create).toHaveBeenCalledWith(
      expect.objectContaining({
        plugins: { prerequisite: { enabled: false, config: {} } },
      }),
    ),
  );
});

it('failed provider loading offers retry and restores the list state', async () => {
  const c = client();
  c.providers.list = vi.fn(async () => {
    throw new Error('无法读取模型服务');
  });
  render(<ProviderManager />, { wrapper: studio(c) });
  await screen.findByText('无法读取模型服务', {}, { timeout: 4000 });
  c.providers.list = vi.fn(async () => []);
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await screen.findByText('还没有模型提供商');
  expect(screen.queryByText('无法读取模型服务')).toBeNull();
});

it('knowledge defaults to BGE and only external mode offers a required embedding model', async () => {
  const c = client();
  c.knowledge.create = vi.fn(async () => {
    throw new Error('重建失败');
  });
  render(<KnowledgeManager />, { wrapper: studio(c) });
  fireEvent.click(await screen.findByRole('button', { name: /新建知识库/ }));
  const dialog = () => within(screen.getByRole('dialog', { name: '新建知识库' }));
  expect(dialog().queryByLabelText('向量模型')).toBeNull();
  fireEvent.change(dialog().getByLabelText('名称'), { target: { value: '验收库' } });
  fireEvent.click(dialog().getByRole('combobox', { name: '检索模式' }));
  const option = await screen.findByText('External-Embedding', { exact: true });
  const popup = option.closest('[role=dialog]')!;
  // Semi commits a controlled selection after its CSS animation; jsdom does not animate.
  // Semi 在 CSS 关闭动画结束后提交受控选项；jsdom 不执行动画。
  fireEvent.animationEnd(popup);
  fireEvent.click(option);
  fireEvent.animationEnd(popup);
  expect(await dialog().findByText(/内存参考索引/)).toBeTruthy();
  fireEvent.click(dialog().getByRole('button', { name: '确定' }));
  await waitFor(() => expect(dialog().getAllByText('请选择向量模型').length).toBeGreaterThan(0));
  expect(c.knowledge.create).not.toHaveBeenCalled();
  fireEvent.click(dialog().getByRole('combobox', { name: '向量模型' }));
  fireEvent.click(await screen.findByText('emb-1', { exact: true }));
  fireEvent.click(dialog().getByRole('button', { name: '确定' }));
  await waitFor(() =>
    expect(c.knowledge.create).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'External-Embedding',
        embeddingModel: 'p1:emb-1',
      }),
    ),
  );
  expect(screen.getByRole('dialog', { name: '新建知识库' })).toBeTruthy();
});
