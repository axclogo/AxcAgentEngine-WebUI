import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { AgentEditor } from '../src/studio/agents';
import { ArchiveManager } from '../src/studio/archive';
import { Workbench } from '../src/workbench';
import type { MessagePart, Prompt } from '../src/core';
import { NavContext } from '../src/studio/nav';
import { blankAgent } from '../src/studio/agents';
import { fixtureHost, snapshot, message, studio } from './fixtures';

const now = '2026-01-01T00:00:00Z';
const caps = (extra: Record<string, boolean>) => ({ ...snapshot().meta.capabilities, ...extra });
const user = (id: string, text: string, extra = {}) => ({
  ...message(id, text, '你'),
  role: 'user' as const,
  ...extra,
});
const tool = (id: string, title: string, text: string, status = 'completed'): MessagePart => ({
  id,
  kind: 'tool',
  title,
  text,
  status,
});
async function openA(host: ReturnType<typeof fixtureHost>['host']) {
  // ChatThread's virtual list needs sizes in jsdom. / ChatThread 的虚拟列表在 jsdom 中需要尺寸。
  const { installGeometry } = await import('./geometry');
  const { onTestFinished } = await import('vitest');
  const geometry = installGeometry({ viewport: 600, itemHeight: () => 100 });
  onTestFinished(() => geometry.restore());
  render(<Workbench scope={{ key: 'x' }} />, { wrapper: studio(host) });
  fireEvent.click(await screen.findByText('a'));
  await screen.findByPlaceholderText('输入消息');
}

it('session tool cards cover every outcome and the running state', async () => {
  const { host } = fixtureHost();
  const sidebar = host.list;
  host.list = vi.fn(async (kind, scope, filter, signal) =>
    filter.agentId === ''
      ? [{ ...snapshot('b').meta, title: '归档目标', archived: true, status: 'completed' }]
      : sidebar(kind, scope, filter, signal),
  );
  const parts = [
    tool('1', 'session_stop', JSON.stringify({ session_id: 'b', stopped: true })),
    tool('2', 'session_stop', JSON.stringify({ session_id: 'b', stopped: false })),
    tool('3', 'session_watch', JSON.stringify({ session_id: 'b', watching: true })),
    tool('4', 'session_watch', JSON.stringify({ session_id: 'b', watching: false })),
    tool('5', 'session_list', JSON.stringify({ count: 2 })),
    tool('6', 'session_wait', JSON.stringify({ timed_out: true })),
    tool('7', 'session_read', '用户拒绝授权：read 会话 b', 'failed'),
    tool('8', 'session_read', '[1, 2]'),
    tool('9', 'session_send', '{"session_id": "c"}', 'running'),
  ];
  host.snapshot = vi.fn(async (r) =>
    r.id === 'a' ? { ...snapshot('a'), messages: [{ ...message('1', ''), parts }] } : snapshot(r.id),
  );
  await openA(host);
  const card = (id: string) => document.querySelector(`[data-part-id="${id}"]`) as HTMLElement;
  await waitFor(() => expect(within(card('1')).getByText('归档目标')).toBeTruthy());
  expect(within(card('1')).getByLabelText('目标会话状态').textContent).toBe('已归档');
  expect(within(card('1')).getByText('已停止')).toBeTruthy();
  expect(within(card('2')).getByText('没有在运行')).toBeTruthy();
  expect(within(card('3')).getByText('已订阅')).toBeTruthy();
  expect(within(card('4')).getByText('已取消订阅')).toBeTruthy();
  expect(within(card('5')).getByText('2 个会话')).toBeTruthy();
  expect(within(card('6')).getByText('等待超时')).toBeTruthy();
  expect(within(card('7')).getByText('用户拒绝授权：read 会话 b')).toBeTruthy();
  expect(within(card('8')).queryByRole('button')).toBeNull(); // not an object: no target / 非对象：无目标
  expect(within(card('9')).getByText('c')).toBeTruthy(); // unknown target falls back to its id / 未知目标显示 ID
  expect(within(card('9')).queryByRole('button', { name: '打开' })).toBeNull(); // running / 运行中
});

it('dispatched messages, plain notices and their jump links', async () => {
  const { host } = fixtureHost();
  const notice = {
    ...user('3', '后台会话「B」（分析师）已完成。\n\n除非你继续给它发消息，否则它不会再做别的事。'),
    actor: '后台会话通知',
    kind: 'notice' as const,
    sourceSessionId: 'b',
  };
  host.snapshot = vi.fn(async (r) =>
    r.id === 'a'
      ? {
          ...snapshot('a'),
          meta: {
            ...snapshot('a').meta,
            editedFrom: { conversationId: 'p', messageId: 'm' },
            maxWakeups: null,
            capabilities: caps({ wake: true }),
          },
          messages: [user('2', '派来的任务', { actor: '会话「写周报」', originSessionId: 'p' }), notice],
        }
      : snapshot(r.id),
  );
  await openA(host);
  expect(screen.getByText('会话「写周报」')).toBeTruthy();
  expect(screen.getByText('分叉点已被编辑')).toBeTruthy();
  expect(screen.getByText(/自动唤醒已达上限（0\/—）/)).toBeTruthy();
  const card = screen.getByRole('region', { name: '后台会话通知' });
  expect(card.getAttribute('data-notice-held')).toBeNull();
  fireEvent.click(within(card).getByRole('button', { name: /打开会话/ }));
  await waitFor(() => expect(screen.getByRole('heading', { name: 'b' })).toBeTruthy());
});

it('operate consent shows the target agent and space', async () => {
  const { host } = fixtureHost();
  const prompt: Prompt = {
    id: 'p1',
    order: 1,
    status: 'pending',
    createdAt: now,
    kind: 'session_access',
    level: 'operate',
    targetTitle: '客户访谈',
    targetAgentId: 'intel',
    targetScope: 'topic:7',
  };
  host.snapshot = vi.fn(async () => ({
    ...snapshot('a'),
    meta: { ...snapshot('a').meta, status: 'running', capabilities: caps({ respond: true }) },
    prompts: [prompt],
  }));
  await openA(host);
  const card = await screen.findByRole('region', { name: /Agent 想.*会话「客户访谈」/ });
  expect(within(card).getByText(/操作会话「客户访谈」/)).toBeTruthy();
  expect(within(card).getByText(/所属 Agent：intel · 空间：topic:7 · 操作包括发消息/)).toBeTruthy();
});

it('conversation info shows dispatch origin and every grant state', async () => {
  const { host } = fixtureHost();
  const grants = [
    {
      id: 'g1',
      targetType: 'session' as const,
      targetId: 'b',
      targetTitle: 'B',
      level: 'read' as const,
      decision: 'denied' as const,
      reason: 'timeout',
      createdAt: now,
    },
  ];
  let answer: unknown = { grants };
  host.snapshot = vi.fn(async (r) =>
    r.id === 'a'
      ? {
          ...snapshot('a'),
          meta: {
            ...snapshot('a').meta,
            capabilities: caps({ grants: true }),
            provenance: {
              depth: 1,
              chain: ['b'],
              parentSessionId: 'b',
              parentRunId: 'r',
              rootSessionId: 'b',
            },
          },
        }
      : snapshot(r.id),
  );
  host.command = vi.fn(async (_r, c) => {
    if (c.type !== 'listGrants') return {};
    if (answer instanceof Error) throw answer;
    return answer as { grants: typeof grants };
  });
  await openA(host);
  act(() => fireEvent.click(screen.getByRole('button', { name: '会话操作' })));
  fireEvent.click(await screen.findByRole('menuitem', { name: /会话信息/ }));
  const list = await screen.findByRole('region', { name: '会话授权' });
  expect(await within(list).findByText('（超时未选择）')).toBeTruthy();
  expect(within(list).getByText('拒绝读取')).toBeTruthy();
  expect(screen.getByText(/第 1 层/)).toBeTruthy();
  answer = {};
  fireEvent.click(within(list).getByRole('button', { name: '撤销 B' }));
  expect(await within(list).findByText('还没有授权记录。')).toBeTruthy();
  answer = new Error('读取失败');
  fireEvent.click(screen.getByRole('button', { name: '打开上级会话' }));
  await waitFor(() => expect(screen.getByRole('heading', { name: 'b' })).toBeTruthy());
});

it('the edit dialog can be cancelled', async () => {
  const { host } = fixtureHost();
  host.snapshot = vi.fn(async () => ({
    ...snapshot('a'),
    meta: { ...snapshot('a').meta, status: 'completed', capabilities: caps({ editMessage: true }) },
    messages: [user('1', '第一轮', { startsRun: true, rewindable: true, runId: 'r1' })],
  }));
  await openA(host);
  fireEvent.click(await screen.findByRole('button', { name: '编辑' }));
  await screen.findByLabelText('编辑消息');
  fireEvent.click(await screen.findByRole('button', { name: '取消' }));
  await waitFor(() => expect(screen.queryByLabelText('编辑消息')).toBeNull());
  expect(host.command).not.toHaveBeenCalled();
});

it('session settings without catalog defaults, empty inputs and removed grants', async () => {
  const { host } = fixtureHost();
  const create = vi.fn(async (body: unknown) => ({ id: 'x', ...(body as object) }));
  const c = {
    ...host,
    agents: { list: vi.fn(() => new Promise(() => {})), create, update: vi.fn() },
    plugins: vi.fn(async () => []),
    providers: { list: vi.fn(async () => []) },
    skills: { list: vi.fn(async () => []) },
    knowledge: { list: vi.fn(async () => []) },
    graphs: { list: vi.fn(async () => []) },
    mcp: { list: vi.fn(async () => []) },
    validateAgent: vi.fn(async () => ({ ok: true, errors: [], yaml: '' })),
  };
  render(<AgentEditor open initial={blankAgent} onDone={vi.fn()} />, { wrapper: studio(c as never) });
  fireEvent.change(screen.getByLabelText(/名称/), { target: { value: '长任务' } });
  fireEvent.click(screen.getByRole('tab', { name: '运行参数' }));
  fireEvent.click(await screen.findByRole('switch', { name: '允许操作其他会话' }));
  expect((screen.getByLabelText('同时运行的派发会话') as HTMLInputElement).value).toBe('');
  fireEvent.change(screen.getByLabelText('自动唤醒上限'), { target: { value: '' } });
  expect((screen.getByLabelText('自动唤醒上限') as HTMLInputElement).value).toBe('0');
  fireEvent.click(screen.getByRole('button', { name: '添加授权' }));
  fireEvent.click(screen.getByRole('button', { name: '删除授权 1' }));
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ runtime: expect.objectContaining({ maxWakeups: 0, sessionGrants: [] }) }),
    ),
  );
});

it('the archive explains conversations archived by an edit', async () => {
  const { host } = fixtureHost();
  host.list = vi.fn(async () => [
    {
      ...snapshot('e').meta,
      title: '会话 e',
      archived: true,
      archivedAt: now,
      archivedReason: 'edited',
      capabilities: caps({ archive: true, delete: true }),
    },
  ]);
  render(<ArchiveManager scope={{ key: 'x' }} />, { wrapper: studio(host) });
  expect(await screen.findByText(/因编辑源会话而归档/)).toBeTruthy();
});

it('the approval menu shows the mode and switches it', async () => {
  const { host } = fixtureHost();
  host.snapshot = vi.fn(async () => ({
    ...snapshot('a'),
    meta: {
      ...snapshot('a').meta,
      approvalMode: 'auto' as const,
      capabilities: caps({ approvalMode: true }),
    },
  }));
  await openA(host);
  const approvalButton = screen.getByRole('button', { name: '审批方式：自动审批' });
  const messageInput = screen.getByRole('textbox', { name: '消息' });
  expect(messageInput.compareDocumentPosition(approvalButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  act(() => fireEvent.click(screen.getByRole('button', { name: '审批方式：自动审批' })));
  expect(await screen.findByText('只在可能不安全的操作前问你')).toBeTruthy();
  expect(screen.getByLabelText('当前')).toBeTruthy();
  fireEvent.click(screen.getByRole('menuitem', { name: /完全访问/ }));
  await waitFor(() =>
    expect(host.command).toHaveBeenCalledWith(expect.anything(), {
      type: 'setApprovalMode',
      approvalMode: 'full',
    }),
  );
});

it('full access is highlighted in the composer', async () => {
  const { host } = fixtureHost();
  host.snapshot = vi.fn(async () => ({
    ...snapshot('a'),
    meta: {
      ...snapshot('a').meta,
      approvalMode: 'full' as const,
      capabilities: caps({ approvalMode: true }),
    },
  }));
  await openA(host);
  expect(screen.getByRole('button', { name: '审批方式：完全访问' }).className).toContain(
    'semi-button-warning',
  );
});

it('a summary whose model was removed shows the model reference', async () => {
  const { host } = fixtureHost();
  host.list = vi.fn(async () => [
    archived('e', { summary: { text: '旧摘要', model: 'gone:m', prompt: 'p', createdAt: now } }),
  ]);
  const c = { ...host, summarize: vi.fn(), providers: { list: vi.fn(async () => []) } };
  render(<ArchiveManager scope={{ key: 'x' }} />, { wrapper: studio(c as never) });
  fireEvent.click(await screen.findByRole('button', { name: '摘要 会话 e' }));
  expect(await screen.findByText(/gone:m/)).toBeTruthy();
});

it('no approval menu when the agent never asks the user', async () => {
  const { host } = fixtureHost();
  host.snapshot = vi.fn(async () => ({
    ...snapshot('a'),
    meta: { ...snapshot('a').meta, approvalMode: 'auto' as const },
  }));
  await openA(host);
  expect(screen.queryByRole('button', { name: /审批方式/ })).toBeNull();
});

const archived = (id: string, extra = {}) => ({
  ...snapshot(id).meta,
  title: `会话 ${id}`,
  archived: true,
  archivedAt: now,
  capabilities: caps({ archive: true, delete: true, summarize: true }),
  ...extra,
});
const providerList = [
  {
    id: 'p',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    apiKeyMasked: '',
    hasKey: true,
    enabled: true,
    models: [
      {
        id: 'flash',
        label: '',
        type: 'llm' as const,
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

it('extract a summary: choose a model, edit the prompt, stream, copy, then read it', async () => {
  const { host } = fixtureHost();
  let stored = false;
  host.list = vi.fn(async () => [
    archived(
      'e',
      stored ? { summary: { text: '最终摘要', model: 'p:flash', prompt: '自定义', createdAt: now } } : {},
    ),
  ]);
  const deltas = ['## 目标', '\n结论'];
  const summarize = vi.fn(async (_r: unknown, _b: unknown, onText: (d: string) => void) => {
    deltas.forEach(onText);
    stored = true;
  });
  const c = { ...host, summarize, providers: { list: vi.fn(async () => providerList) } };
  render(<ArchiveManager scope={{ key: 'x' }} />, { wrapper: studio(c as never) });
  const read = await screen.findByRole('button', { name: '摘要 会话 e' });
  expect((read as HTMLButtonElement).disabled).toBe(true); // nothing extracted yet / 尚未提取
  fireEvent.click(screen.getByRole('button', { name: '提取摘要 会话 e' }));
  const prompt = (await screen.findByLabelText('提示词')) as HTMLTextAreaElement;
  expect(prompt.value).toContain('你是会话摘要助手');
  expect((screen.getByRole('button', { name: /提取$/ }) as HTMLButtonElement).disabled).toBe(true); // no model yet
  fireEvent.click(screen.getByRole('combobox', { name: '摘要模型' }));
  fireEvent.click(within(await screen.findByRole('listbox')).getByText('flash'));
  fireEvent.change(prompt, { target: { value: '自定义' } });
  fireEvent.click(screen.getByRole('button', { name: '恢复默认提示词' }));
  expect(prompt.value).toContain('你是会话摘要助手');
  fireEvent.change(prompt, { target: { value: '自定义' } });
  fireEvent.click(screen.getByRole('button', { name: /提取$/ }));
  const result = await screen.findByRole('region', { name: '摘要结果' });
  await waitFor(() => expect(within(result).getByText('结论')).toBeTruthy());
  expect(summarize).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'conversation', id: 'e' }),
    { model: 'p:flash', prompt: '自定义' },
    expect.any(Function),
    expect.any(AbortSignal),
  );
  const write = vi.fn(async () => {});
  Object.assign(navigator, { clipboard: { writeText: write } });
  fireEvent.click(within(result).getByRole('button', { name: '复制摘要' }));
  await waitFor(() => expect(write).toHaveBeenCalledWith('## 目标\n结论'));
  fireEvent.keyDown(result, { key: 'Escape', keyCode: 27 });
  await waitFor(() =>
    expect((screen.getByRole('button', { name: '摘要 会话 e' }) as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(screen.getByRole('button', { name: '摘要 会话 e' }));
  const view = await screen.findByRole('region', { name: '摘要内容' });
  expect(within(view).getByText('最终摘要')).toBeTruthy();
  expect(screen.getByText(/DeepSeek \/ flash/)).toBeTruthy();
  fireEvent.keyDown(view, { key: 'Escape', keyCode: 27 });
  await waitFor(() => expect(screen.queryByRole('region', { name: '摘要内容' })).toBeNull());
});

it('a failed extraction shows its reason; a closed dialog drops a late failure', async () => {
  const { host } = fixtureHost();
  host.list = vi.fn(async () => [
    archived('e', { summary: { text: 't', model: 'p:flash', prompt: '旧提示词', createdAt: now } }),
  ]);
  let reject: (e: Error) => void = () => {};
  const summarize = vi
    .fn()
    .mockRejectedValueOnce(new Error('模型不可用'))
    .mockImplementationOnce(
      (_r: unknown, _b: unknown, _t: unknown, signal: AbortSignal) =>
        new Promise<void>((_ok, fail) => {
          reject = fail;
          signal.addEventListener('abort', () => fail(new Error('aborted')));
        }),
    );
  const c = { ...host, summarize, providers: { list: vi.fn(async () => providerList) } };
  render(<ArchiveManager scope={{ key: 'x' }} />, { wrapper: studio(c as never) });
  fireEvent.click(await screen.findByRole('button', { name: '提取摘要 会话 e' }));
  expect(((await screen.findByLabelText('提示词')) as HTMLTextAreaElement).value).toBe('旧提示词');
  fireEvent.click(screen.getByRole('button', { name: /提取$/ }));
  // Toasts also use role=alert, so look for the inline error by its text. / 提示框同为 alert，按文字查找。
  expect((await screen.findByText('模型不可用')).getAttribute('role')).toBe('alert');
  fireEvent.click(screen.getByRole('button', { name: /提取$/ }));
  await screen.findByRole('button', { name: /提取中/ });
  fireEvent.keyDown(screen.getByLabelText('提示词'), { key: 'Escape', keyCode: 27 });
  await waitFor(() => expect(screen.queryByLabelText('提示词')).toBeNull());
  reject(new Error('late'));
  expect(screen.queryByText('late')).toBeNull();
});

it('tool calls and progress show Chinese names; unknown tools keep their own', async () => {
  const { host } = fixtureHost();
  const parts = [tool('k', 'agent_list', '[]'), tool('m', 'mcp_weather', '{}')];
  host.snapshot = vi.fn(async () => ({
    ...snapshot('a'),
    messages: [{ ...message('1', ''), parts }],
    activities: [
      {
        id: 'act',
        order: 1,
        kind: 'tool' as const,
        title: 'knowledge_search',
        status: 'completed',
        detail: '{}',
      },
    ],
  }));
  await openA(host);
  // Consecutive tool calls form one collapsed group. / 连续的工具调用合并为一个折叠组。
  fireEvent.click(await screen.findByText('调用 2 个工具'));
  expect(await screen.findByText('列出智能体')).toBeTruthy();
  expect(screen.getByText('mcp_weather')).toBeTruthy();
  fireEvent.click(screen.getByText('执行进度'));
  expect(await screen.findByText('检索知识库')).toBeTruthy();
});

it('restoring an archive uses the UIKit notification action to navigate', async () => {
  const { host } = fixtureHost();
  const navigate = vi.fn();
  host.list = vi.fn(async () => [archived('e', { capabilities: caps({ archive: true }) })]);
  render(
    <NavContext.Provider value={navigate}>
      <ArchiveManager scope={{ key: 'x' }} />
    </NavContext.Provider>,
    { wrapper: studio(host) },
  );
  fireEvent.click(await screen.findByRole('button', { name: '恢复 会话 e' }));
  fireEvent.click(await screen.findByRole('button', { name: '去对话' }));
  expect(navigate).toHaveBeenCalledWith({ section: 'chat', id: snapshot('e').meta.agentId });
});
