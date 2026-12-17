import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { Workbench } from '../src/workbench';
import { fixtureHost, snapshot, deferred, message, studio } from './fixtures';
import { installGeometry, type Geometry } from './geometry';
import type { Attachment } from '../src/core';
import { HttpError } from '../src/client';
let geometry: Geometry;
beforeEach(() => {
  geometry = installGeometry({ viewport: 600, itemHeight: () => 100 });
});
afterEach(() => geometry.restore());
// jsdom lacks object URLs used by composer image previews. / jsdom 没有输入框图片预览用的 object URL。
URL.createObjectURL ??= () => 'blob:preview';
URL.revokeObjectURL ??= () => {};
const input = () => screen.getByPlaceholderText('输入消息') as HTMLTextAreaElement;
const openMenu = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
async function open(host: ReturnType<typeof fixtureHost>['host']) {
  const view = render(<Workbench scope={{ key: 'x' }} />, { wrapper: studio(host) });
  fireEvent.click(await screen.findByText('a'));
  await screen.findByPlaceholderText('输入消息');
  return view;
}
it('IME Enter never sends, ordinary send submits once and errors restore draft', async () => {
  const { host } = fixtureHost();
  await open(host);
  const box = input();
  fireEvent.change(box, { target: { value: '中文组词' } });
  fireEvent.compositionStart(box);
  fireEvent.keyDown(box, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
  expect(host.command).not.toHaveBeenCalled();
  fireEvent.compositionEnd(box);
  host.command = vi.fn(async () => {
    throw new Error('发送被拒绝');
  });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await screen.findByText('发送被拒绝');
  await waitFor(() => expect(box.value).toBe('中文组词'));
  expect(host.command).toHaveBeenCalledTimes(1);
  const first = vi.mocked(host.command).mock.calls[0][1];
  host.command = vi.fn(async () => ({}));
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(host.command).toHaveBeenCalledTimes(1));
  expect(vi.mocked(host.command).mock.calls[0][1]).toEqual(first);
});
it('live insertion submits immediately without an optimistic duplicate or local queue', async () => {
  const { host, subscriptions } = fixtureHost();
  host.snapshot = vi.fn(async (r) => ({
    ...snapshot(r.id),
    meta: {
      ...snapshot(r.id).meta,
      status: 'running',
      capabilities: {
        ...snapshot().meta.capabilities,
        insert: true,
        enqueue: true,
        stop: true,
        cancelRequest: true,
      },
    },
    messages: [message('1', '已有消息')],
    queue: [{ id: 'q', order: 1, text: '请求一', status: 'pending' as const, mode: 'queue' as const }],
  }));
  await open(host);
  fireEvent.change(input(), { target: { value: '插话一' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() =>
    expect(host.command).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ mode: 'insert', text: '插话一' }),
    ),
  );
  expect(screen.queryByText('插话一')).toBeNull();
  act(() =>
    subscriptions
      .get('a')!
      .receive({ seq: 3, kind: 'message', value: { ...message('2', '插话一', '你'), role: 'user' } }),
  );
  expect(screen.getAllByText('插话一')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: '展开队列' }));
  const row = (await screen.findAllByText('请求一')).at(-1)!.closest('.axc-chat-queue-row') as HTMLElement;
  fireEvent.click(within(row).getByRole('button', { name: '删除' }));
  fireEvent.click(await screen.findByText('确定'));
  await waitFor(() =>
    expect(host.command).toHaveBeenCalledWith(expect.anything(), { type: 'cancelRequest', requestId: 'q' }),
  );
});
it('slow old send cannot clear another session draft', async () => {
  const { host } = fixtureHost();
  const pending = deferred<{}>();
  host.command = vi.fn(() => pending.promise);
  await open(host);
  fireEvent.change(input(), { target: { value: 'A' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  fireEvent.click(screen.getByText('b'));
  await waitFor(() => expect(screen.getByRole('heading', { name: 'b' })).toBeTruthy());
  fireEvent.change(input(), { target: { value: 'B 草稿' } });
  await act(async () => pending.resolve({}));
  expect(input().value).toBe('B 草稿');
  fireEvent.click(screen.getByText('a'));
  await screen.findByRole('heading', { name: 'a' });
  await waitFor(() => expect(input().value).toBe(''));
});
it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])(
  'a late send settles the restored draft without clearing new edits (%s, %s)',
  async (edited, leaveAgain) => {
    const { host } = fixtureHost();
    const pending = deferred<{}>();
    host.command = vi.fn(() => pending.promise);
    await open(host);
    fireEvent.change(input(), { target: { value: 'A 已发送内容' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    fireEvent.click(screen.getByText('b'));
    await screen.findByRole('heading', { name: 'b' });
    fireEvent.click(screen.getByText('a'));
    await screen.findByRole('heading', { name: 'a' });
    await waitFor(() => expect(input().value).toBe('A 已发送内容'));
    if (edited) fireEvent.change(input(), { target: { value: 'A 新草稿' } });
    if (leaveAgain) {
      fireEvent.click(screen.getByText('b'));
      await screen.findByRole('heading', { name: 'b' });
    }
    await act(async () => pending.resolve({}));
    if (leaveAgain) {
      fireEvent.click(screen.getByText('a'));
      await screen.findByRole('heading', { name: 'a' });
    }
    await waitFor(() => expect(input().value).toBe(edited ? 'A 新草稿' : ''));
  },
);
it('queue editing updates the existing request once and retains failed input', async () => {
  const { host } = fixtureHost();
  host.snapshot = vi.fn(async (r) => ({
    ...snapshot(r.id),
    meta: { ...snapshot(r.id).meta, capabilities: { ...snapshot().meta.capabilities, cancelRequest: true } },
    queue: [
      {
        id: 'q',
        order: 1,
        text: '原排队消息',
        status: 'pending' as const,
        mode: 'queue' as const,
        attachments: [{ id: 'att', name: 'proof.txt', url: '/proof', contentType: 'text/plain', size: 5 }],
      },
    ],
  }));
  host.command = vi.fn(async () => {
    throw new Error('队列写入失败');
  });
  await open(host);
  fireEvent.click(screen.getByRole('button', { name: '展开队列' }));
  const row = (await screen.findAllByText('原排队消息'))
    .at(-1)!
    .closest('.axc-chat-queue-row') as HTMLElement;
  fireEvent.click(within(row).getByRole('button', { name: '编辑' }));
  const editor = within(row).getByRole('textbox');
  fireEvent.change(editor, { target: { value: '修改后' } });
  fireEvent.click(within(row).getByRole('button', { name: '保存' }));
  await waitFor(() => expect(host.command).toHaveBeenCalledTimes(1));
  expect(host.command).toHaveBeenCalledWith(expect.anything(), {
    type: 'editQueued',
    requestId: 'q',
    text: '修改后',
  });
  await waitFor(() => expect((editor as HTMLInputElement).value).toBe('修改后'));
  expect(input().value).toBe('');
});
it('attachment upload failure, cancellation and retry retain the same composer', async () => {
  const { host } = fixtureHost();
  host.snapshot = vi.fn(async (r) => ({
    ...snapshot(r.id),
    meta: { ...snapshot(r.id).meta, capabilities: { ...snapshot().meta.capabilities, upload: true } },
  }));
  host.upload = vi.fn(async () => {
    throw new Error('上传失败');
  });
  await open(host);
  const file = new File(['x'], 'image.png', { type: 'image/png' });
  fireEvent.paste(input(), { clipboardData: { files: [file], getData: () => '' } });
  await screen.findByText(/image\.png/);
  fireEvent.change(input(), { target: { value: '图片' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await screen.findByText('上传失败');
  expect(host.command).not.toHaveBeenCalled();
  await screen.findByText(/image\.png/);
  const pending = deferred<Attachment>();
  host.upload = vi.fn(() => pending.promise);
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await screen.findByText('取消上传');
  fireEvent.click(screen.getByText('取消上传'));
  await screen.findByText(/image\.png/);
  await act(async () =>
    pending.resolve({ id: 'asset', name: 'image.png', url: '/asset', contentType: 'image/png' }),
  );
  expect(host.command).not.toHaveBeenCalled();
  host.upload = vi.fn(async () => ({
    id: 'asset',
    name: 'image.png',
    url: '/asset',
    contentType: 'image/png',
  }));
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(host.command).toHaveBeenCalledTimes(1));
  expect(vi.mocked(host.command).mock.calls[0][1]).toMatchObject({ attachments: [{ id: 'asset' }] });
});
it('recalling a queued message restores its attachments without uploading them again', async () => {
  const { host } = fixtureHost();
  const attachment = { id: 'att', name: 'proof.txt', url: '/proof', contentType: 'text/plain' };
  host.upload = vi.fn(async () => attachment);
  const queued = {
    id: 'q',
    order: 1,
    text: '排队草稿',
    mode: 'queue' as const,
    status: 'pending' as const,
    attachments: [attachment],
  };
  host.snapshot = vi.fn(async (r) => ({
    ...snapshot(r.id),
    queue: [queued],
    meta: {
      ...snapshot(r.id).meta,
      capabilities: { ...snapshot().meta.capabilities, cancelRequest: true, upload: true },
    },
  }));
  host.command = vi.fn(async (_r, c) =>
    c.type === 'cancelRequest'
      ? { events: [{ seq: 2, kind: 'queue' as const, value: { ...queued, status: 'cancelled' as const } }] }
      : {},
  );
  await open(host);
  fireEvent.change(input(), { target: { value: '已有草稿' } });
  fireEvent.click(screen.getByRole('button', { name: '展开队列' }));
  fireEvent.click(await screen.findByRole('button', { name: '取回' }));
  await screen.findByText(/将替换输入框中现有/);
  expect(host.command).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button', { name: '取回编辑' }));
  await waitFor(() => expect(input().value).toBe('排队草稿'));
  await screen.findByText('proof.txt');
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(host.command).toHaveBeenCalledTimes(2));
  expect(host.command).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({
      type: 'send',
      text: '排队草稿',
      attachments: [attachment],
    }),
  );
  expect(host.upload).not.toHaveBeenCalled();
});
it('failed recall preserves the queue and the existing draft', async () => {
  const { host } = fixtureHost();
  host.snapshot = vi.fn(async (r) => ({
    ...snapshot(r.id),
    meta: { ...snapshot(r.id).meta, capabilities: { ...snapshot().meta.capabilities, cancelRequest: true } },
    queue: [{ id: 'q', order: 1, text: '排队草稿', mode: 'queue' as const, status: 'pending' as const }],
  }));
  host.command = vi.fn(async () => {
    throw new HttpError(400, '取回被拒绝');
  });
  await open(host);
  fireEvent.change(input(), { target: { value: '保留现有草稿' } });
  fireEvent.click(screen.getByRole('button', { name: '展开队列' }));
  fireEvent.click(await screen.findByRole('button', { name: '取回' }));
  fireEvent.click(await screen.findByRole('button', { name: '取回编辑' }));
  await waitFor(() => expect(host.command).toHaveBeenCalledTimes(1));
  await screen.findAllByText('取回被拒绝');
  expect(input().value).toBe('保留现有草稿');
  expect(screen.getAllByText('排队草稿').length).toBeGreaterThan(0);
});
it('ambiguous recall failure keeps the recalled content instead of losing it', async () => {
  const { host } = fixtureHost();
  host.snapshot = vi.fn(async (r) => ({
    ...snapshot(r.id),
    meta: { ...snapshot(r.id).meta, capabilities: { ...snapshot().meta.capabilities, cancelRequest: true } },
    queue: [{ id: 'q', order: 1, text: '排队草稿', mode: 'queue' as const, status: 'pending' as const }],
  }));
  host.command = vi.fn(async () => {
    throw new HttpError(503, '响应丢失');
  });
  await open(host);
  fireEvent.change(input(), { target: { value: '保留现有草稿' } });
  fireEvent.click(screen.getByRole('button', { name: '展开队列' }));
  fireEvent.click(await screen.findByRole('button', { name: '取回' }));
  fireEvent.click(await screen.findByRole('button', { name: '取回编辑' }));
  await waitFor(() => expect(host.command).toHaveBeenCalledTimes(1));
  await screen.findAllByText('响应丢失');
  expect(input().value).toBe('排队草稿');
});
it('conversation switches retain separate draft text and local attachments', async () => {
  const { host } = fixtureHost();
  host.upload = vi.fn(async () => ({ id: 'a', name: 'local.txt', url: '/a', contentType: 'text/plain' }));
  host.snapshot = vi.fn(async (r) => ({
    ...snapshot(r.id),
    meta: { ...snapshot(r.id).meta, capabilities: { ...snapshot().meta.capabilities, upload: true } },
  }));
  await open(host);
  fireEvent.change(input(), { target: { value: 'A 草稿' } });
  fireEvent.paste(input(), {
    clipboardData: { files: [new File(['proof'], 'local.txt', { type: 'text/plain' })], getData: () => '' },
  });
  await screen.findByText(/local\.txt/);
  fireEvent.click(screen.getByText('b'));
  await screen.findByRole('heading', { name: 'b' });
  fireEvent.change(input(), { target: { value: 'B 草稿' } });
  expect(screen.queryByText(/local\.txt/)).toBeNull();
  fireEvent.click(screen.getByText('a'));
  await screen.findByRole('heading', { name: 'a' });
  await waitFor(() => expect(input().value).toBe('A 草稿'));
  await screen.findByText(/local\.txt/);
});
it('topic switches discard slow list and old subscriptions; workshop source is read-only', async () => {
  const { host } = fixtureHost();
  const old = deferred<ReturnType<typeof snapshot>['meta'][]>();
  host.list = vi.fn((_k, s) =>
    s.key === 'A' ? old.promise : Promise.resolve([{ ...snapshot('b').meta, source: 'example.topic' }]),
  );
  const view = render(<Workbench scope={{ key: 'A' }} />, { wrapper: studio(host) });
  view.rerender(<Workbench scope={{ key: 'B' }} />);
  await screen.findByText('b');
  await act(async () => old.resolve([snapshot('old').meta]));
  expect(screen.queryByText('old')).toBeNull();
  host.snapshot = vi.fn(async () => ({
    ...snapshot('b'),
    meta: { ...snapshot('b').meta, source: 'example.topic' },
  }));
  fireEvent.click(screen.getByText('b'));
  await screen.findByText('请回来源页继续对话。');
  expect(input().disabled).toBe(true);
});

it('agent picker switches agents; failed creation stays actionable', async () => {
  const { host } = fixtureHost();
  host.catalog = vi.fn(async () => ({
    agents: [
      { id: 'analyst', name: '分析师' },
      { id: 'reviewer', name: '评审' },
    ],
    defaultAgentId: 'analyst',
    create: true,
    createSimulation: false,
  }));
  host.create = vi.fn(async () => {
    throw new Error('创建失败');
  });
  render(<Workbench scope={{ key: 'x' }} toolbar={<span>业务工具栏</span>} />, { wrapper: studio(host) });
  fireEvent.click(await screen.findByRole('combobox', { name: 'Agent' }));
  fireEvent.click(await screen.findByRole('option', { name: /评审/ }));
  await waitFor(() =>
    expect(host.list).toHaveBeenLastCalledWith(
      'conversation',
      { key: 'x' },
      expect.objectContaining({ agentId: 'reviewer' }),
      expect.anything(),
    ),
  );
  fireEvent.click(await screen.findByText('新会话'));
  await screen.findByText('创建失败');
  host.create = vi.fn(async () => snapshot('new').meta);
  fireEvent.click(screen.getByText('新会话'));
  await screen.findByRole('heading', { name: 'new' });
  expect(host.create).toHaveBeenCalledWith({ key: 'x' }, 'reviewer');
});
it('host protocolLinks make raven-ref entity links clickable in messages and part cards', async () => {
  const { host } = fixtureHost();
  const opened: string[] = [];
  const protocolLinks = {
    'raven-ref': ({ href, children }: { href: string; children: React.ReactNode }) => (
      <button type="button" onClick={() => opened.push(href)}>
        {children}
      </button>
    ),
  };
  host.snapshot = vi.fn(async (r) => ({
    ...snapshot(r.id),
    messages: [
      message('1', '见 [实体甲](raven-ref:entity/1)'),
      {
        ...message('2'),
        parts: [
          { id: 'art', kind: 'artifact' as const, title: '产物', text: '来源 [实体乙](raven-ref:entity/2)' },
        ],
      },
    ],
  }));
  render(<Workbench scope={{ key: 'x' }} />, { wrapper: studio(host, { protocolLinks }) });
  fireEvent.click(await screen.findByText('a'));
  fireEvent.click(await screen.findByRole('button', { name: '实体甲' }));
  fireEvent.click(screen.getByText('产物'));
  fireEvent.click(await screen.findByRole('button', { name: '实体乙' }));
  expect(opened).toEqual(['raven-ref:entity/1', 'raven-ref:entity/2']);
});
it('progress and stable message parts update; fork navigates to host ID, stop/resume/delete are distinct', async () => {
  const { host, subscriptions } = fixtureHost();
  const state = {
    ...snapshot('a'),
    meta: {
      ...snapshot('a').meta,
      capabilities: { ...snapshot().meta.capabilities, stop: true, resume: true, fork: true, archive: true },
      archived: true,
      checkpoints: [{ id: 'cut', label: '切点' }],
    },
    messages: [
      {
        ...message('1'),
        parts: [
          { id: 'p', kind: 'text' as const, text: '正文' },
          { id: 'tool', kind: 'tool' as const, title: '工具调用', text: '工具结果', status: 'completed' },
        ],
      },
    ],
    activities: [
      { id: 'step', order: 1, kind: 'step' as const, title: '检查', status: 'running', detail: '详细进度' },
    ],
  };
  host.snapshot = vi.fn(async (r) =>
    r.id === 'a' ? state : { ...snapshot(r.id), meta: { ...state.meta, id: r.id, title: r.id } },
  );
  await open(host);
  fireEvent.click(screen.getByText('执行进度'));
  fireEvent.click(await screen.findByText('检查'));
  expect(await screen.findByText('详细进度')).toBeTruthy();
  fireEvent.click(screen.getByText('工具调用'));
  expect(await screen.findByText('工具结果')).toBeTruthy();
  expect(await screen.findByText('正文')).toBeTruthy();
  const node = document.querySelector('[data-message-id="1"]');
  act(() =>
    subscriptions.get('a')!.receive({
      seq: 4,
      kind: 'message',
      value: {
        ...state.messages[0],
        parts: [{ ...state.messages[0].parts[0], text: '更新正文' }, state.messages[0].parts[1]],
      },
    }),
  );
  expect(await screen.findByText('更新正文')).toBeTruthy();
  expect(document.querySelector('[data-message-id="1"]')).toBe(node);
  fireEvent.click(screen.getByText('停止运行'));
  await waitFor(() => expect(host.command).toHaveBeenCalledWith(expect.anything(), { type: 'stop' }));
  fireEvent.click(screen.getByText('恢复运行'));
  await waitFor(() => expect(host.command).toHaveBeenCalledWith(expect.anything(), { type: 'resume' }));
  host.command = vi.fn(async () => ({
    resource: { kind: 'conversation' as const, scope: { key: 'x' }, id: 'child' },
  }));
  openMenu('会话操作');
  fireEvent.click(await screen.findByRole('menuitem', { name: /开分支…/ }));
  fireEvent.click(await screen.findByRole('button', { name: '运行过程中的保存点 1' }));
  await screen.findByRole('heading', { name: 'child' });
  host.command = vi.fn(async () => ({}));
  openMenu('会话操作');
  fireEvent.click(await screen.findByRole('menuitem', { name: /删除会话/ }));
  fireEvent.click(await screen.findByRole('button', { name: '删除会话' }));
  await screen.findByText('从一个问题开始');
});
it('delete follows capabilities.delete, not archiving', async () => {
  // The fixture host allows deleting live conversations. / 夹具宿主允许直接删除未归档会话。
  const { host } = fixtureHost();
  const view = await open(host);
  expect(screen.getByRole('button', { name: '删除 a' })).toBeTruthy();
  openMenu('会话操作');
  fireEvent.click(await screen.findByRole('menuitem', { name: /删除会话/ }));
  fireEvent.click(await screen.findByRole('button', { name: '删除会话' }));
  await waitFor(() => expect(host.command).toHaveBeenCalledWith(expect.anything(), { type: 'delete' }));
  view.unmount();
  // Without the capability there is no delete entry. / 无删除能力时不提供删除入口。
  const locked = fixtureHost().host;
  const noDelete = (id: string) => {
    const s = snapshot(id);
    return { ...s, meta: { ...s.meta, capabilities: { ...s.meta.capabilities, delete: false } } };
  };
  locked.list = vi.fn(async () => [noDelete('a').meta, noDelete('b').meta]);
  locked.snapshot = vi.fn(async (r) => noDelete(r.id));
  await open(locked);
  expect(screen.queryByRole('button', { name: '删除 a' })).toBeNull();
  openMenu('会话操作');
  await screen.findByRole('menuitem', { name: '会话信息' });
  expect(screen.queryByRole('menuitem', { name: /删除会话/ })).toBeNull();
});
it('source navigation and custom domain rendering stay in host', async () => {
  const { host } = fixtureHost();
  host.snapshot = vi.fn(async () => ({
    ...snapshot(),
    meta: { ...snapshot().meta, source: 'topic' },
    messages: [message('1', '业务消息')],
  }));
  const source = vi.fn();
  render(<Workbench scope={{ key: 'x' }} openSource={source} />, {
    wrapper: studio(host, { renderMessage: (m) => <p>领域：{m.text}</p> }),
  });
  fireEvent.click(await screen.findByText('a'));
  await screen.findByText('领域：业务消息');
  fireEvent.click(screen.getByText('打开来源'));
  expect(source).toHaveBeenCalledWith(expect.objectContaining({ source: 'topic' }));
});
it('toggles direct send and queue mode while running', async () => {
  const { host } = fixtureHost();
  host.snapshot = vi.fn(async (r) => ({
    ...snapshot(r.id),
    meta: {
      ...snapshot(r.id).meta,
      status: 'running',
      capabilities: {
        ...snapshot().meta.capabilities,
        insert: true,
        enqueue: true,
      },
    },
  }));
  await open(host);

  fireEvent.change(input(), { target: { value: '直接消息' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() =>
    expect(host.command).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ mode: 'insert', text: '直接消息' })),
  );

  fireEvent.click(screen.getByRole('button', { name: '切换为队列模式' }));
  expect(screen.getByRole('button', { name: '切换为直接发送' })).toBeTruthy();
  fireEvent.change(input(), { target: { value: '排队消息' } });
  fireEvent.click(screen.getByRole('button', { name: '排队到下一轮' }));
  await waitFor(() =>
    expect(host.command).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ mode: 'enqueue', text: '排队消息' })),
  );
});

it('enqueue and priority are host commands, and a pending fork cannot navigate after switching', async () => {
  const { host } = fixtureHost();
  host.snapshot = vi.fn(async (r) => ({
    ...snapshot(r.id),
    meta: {
      ...snapshot(r.id).meta,
      status: 'running',
      capabilities: {
        ...snapshot().meta.capabilities,
        insert: true,
        enqueue: true,
        priority: true,
        fork: true,
      },
      checkpoints: [{ id: 'cut', label: '切点' }],
    },
  }));
  await open(host);
  for (const mode of ['enqueue', 'priority']) {
    fireEvent.change(input(), { target: { value: mode } });
    if (mode === 'enqueue') {
      fireEvent.click(screen.getByRole('button', { name: '切换为队列模式' }));
      fireEvent.click(screen.getByRole('button', { name: '排队到下一轮' }));
    } else {
      const priority = screen.getByRole('button', { name: '优先排队' });
      expect(priority.getAttribute('aria-pressed')).toBe('false');
      fireEvent.click(priority);
      expect(priority.getAttribute('aria-pressed')).toBe('true');
      fireEvent.click(screen.getByRole('button', { name: '排队到下一轮' }));
    }
    await waitFor(() =>
      expect(host.command).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ mode })),
    );
  }
  const pending = deferred<{ resource: { kind: 'conversation'; scope: { key: string }; id: string } }>();
  host.command = vi.fn(() => pending.promise);
  openMenu('会话操作');
  fireEvent.click(await screen.findByRole('menuitem', { name: /开分支…/ }));
  fireEvent.click(await screen.findByRole('button', { name: '运行过程中的保存点 1' }));
  fireEvent.click(await screen.findByText('b'));
  await screen.findByRole('heading', { name: 'b' });
  await act(async () =>
    pending.resolve({ resource: { kind: 'conversation' as const, scope: { key: 'x' }, id: 'old-child' } }),
  );
  expect(screen.queryByRole('heading', { name: 'old-child' })).toBeNull();
});

it.each([
  { capability: 'enqueue only', enqueue: true, priority: false, engineMode: 'enqueue' },
  { capability: 'priority only', enqueue: false, priority: true, engineMode: 'priority' },
])(
  'running with $capability keeps queue sending available without insert',
  async ({ capability, enqueue, priority, engineMode }) => {
    const { host } = fixtureHost();
    host.snapshot = vi.fn(async (r) => ({
      ...snapshot(r.id),
      meta: {
        ...snapshot(r.id).meta,
        status: 'running',
        capabilities: {
          ...snapshot().meta.capabilities,
          insert: false,
          enqueue,
          priority,
        },
      },
    }));
    await open(host);

    expect(input().disabled).toBe(false);
    expect(screen.queryByRole('button', { name: '发送' })).toBeNull();
    if (priority) {
      expect(screen.getByRole('button', { name: '优先排队' }).hasAttribute('disabled')).toBe(false);
    } else {
      expect(screen.queryByRole('button', { name: '优先排队' })).toBeNull();
    }
    fireEvent.change(input(), { target: { value: `${capability} 消息` } });
    fireEvent.click(screen.getByRole('button', { name: '排队到下一轮' }));
    await waitFor(() =>
      expect(host.command).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ mode: engineMode, text: `${capability} 消息` }),
      ),
    );
  },
);

it('running with enqueue and priority defaults to enqueue and toggles priority without insert', async () => {
  const { host } = fixtureHost();
  host.snapshot = vi.fn(async (r) => ({
    ...snapshot(r.id),
    meta: {
      ...snapshot(r.id).meta,
      status: 'running',
      capabilities: {
        ...snapshot().meta.capabilities,
        insert: false,
        enqueue: true,
        priority: true,
      },
    },
  }));
  await open(host);

  const priority = screen.getByRole('button', { name: '优先排队' });
  const sendQueued = async (text: string, mode: 'enqueue' | 'priority') => {
    fireEvent.change(input(), { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: '排队到下一轮' }));
    await waitFor(() => {
      expect(host.command).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ mode, text }),
      );
      expect(input().value).toBe('');
    });
  };

  expect(priority.getAttribute('aria-pressed')).toBe('false');
  await sendQueued('普通排队', 'enqueue');
  fireEvent.click(priority);
  expect(priority.getAttribute('aria-pressed')).toBe('true');
  await sendQueued('优先消息', 'priority');
  fireEvent.click(priority);
  expect(priority.getAttribute('aria-pressed')).toBe('false');
  await sendQueued('恢复普通排队', 'enqueue');
  expect(host.command).toHaveBeenCalledTimes(3);
});

it('running without insert or queue capabilities disables sending with an accessible reason', async () => {
  const { host } = fixtureHost();
  host.snapshot = vi.fn(async (r) => ({
    ...snapshot(r.id),
    meta: {
      ...snapshot(r.id).meta,
      status: 'running',
      capabilities: {
        ...snapshot().meta.capabilities,
        insert: false,
        enqueue: false,
        priority: false,
      },
    },
  }));
  await open(host);

  const box = input();
  const send = screen.getByRole('button', { name: '发送' }) as HTMLButtonElement;
  const reason = screen.getByText('运行中，暂不能发送');
  expect(box.disabled).toBe(true);
  expect(send.disabled).toBe(true);
  expect(box.getAttribute('aria-describedby')).toContain(reason.id);
  expect(screen.queryByRole('button', { name: '排队到下一轮' })).toBeNull();
  expect(screen.queryByRole('button', { name: '优先排队' })).toBeNull();
  fireEvent.click(send);
  expect(host.command).not.toHaveBeenCalled();
});

it('sending by click restores the message input focus after the request completes', async () => {
  const { host } = fixtureHost();
  const pending = deferred<{}>();
  host.command = vi.fn(() => pending.promise);
  await open(host);
  const box = input();
  fireEvent.change(box, { target: { value: '连续任务' } });
  const send = screen.getByRole('button', { name: '发送' });
  send.focus();
  fireEvent.click(send);
  await waitFor(() => expect(host.command).toHaveBeenCalledTimes(1));
  expect(document.activeElement).not.toBe(box);
  await act(async () => pending.resolve({}));
  await waitFor(() => expect(document.activeElement).toBe(box));
  expect(box.value).toBe('');
});

it('tool cards display the name returned by the plugin catalog', async () => {
  const { host } = fixtureHost();
  vi.mocked((host as any).plugins).mockResolvedValue([
    {
      name: 'custom',
      tools: [{ name: 'custom_lookup', displayName: '声明提供的查询名称' }],
    },
  ]);
  host.snapshot = vi.fn(async () => ({
    ...snapshot(),
    messages: [
      {
        ...message(),
        parts: [
          {
            id: 'custom-tool',
            kind: 'tool' as const,
            title: 'custom_lookup',
            status: 'completed',
            text: '查询完成',
          },
        ],
      },
    ],
  }));
  await open(host);
  expect(await screen.findByText('声明提供的查询名称')).toBeTruthy();
  expect((host as any).plugins).toHaveBeenCalled();
});
it('consecutive messages hide repeated sender names and IME Escape preserves an edit', async () => {
  const { host } = fixtureHost();
  host.snapshot = vi.fn(async () => ({
    ...snapshot('a'),
    meta: { ...snapshot('a').meta, capabilities: { ...snapshot('a').meta.capabilities, editMessage: true } },
    messages: [
      message('1', '第一段', '同一助手'),
      message('2', '第二段', '同一助手'),
      { ...message('3', '原始消息', '用户'), role: 'user' as const, startsRun: true, rewindable: true },
    ],
  }));
  await open(host);
  expect(screen.getAllByText('同一助手')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: '编辑' }));
  const editor = screen.getByLabelText('编辑消息');
  fireEvent.change(editor, { target: { value: '编辑中' } });
  fireEvent.compositionStart(editor);
  fireEvent.keyDown(editor, { key: 'Escape', keyCode: 229, isComposing: true });
  expect(screen.getByLabelText('编辑消息')).toBeTruthy();
  fireEvent.compositionEnd(editor);
  fireEvent.keyDown(editor, { key: 'Escape', keyCode: 27 });
  await waitFor(() => expect(screen.queryByLabelText('编辑消息')).toBeNull());
  expect(host.command).not.toHaveBeenCalled();
});

it('conversation-only hosts need neither plugin catalogs nor Agent management APIs', async () => {
  const { host } = fixtureHost();
  render(
    <Workbench
      scope={{ key: 'x' }}
      renderAgentActions={({ onSaved }) => (
        <button type="button" onClick={() => onSaved('analyst')}>
          宿主 Agent 操作
        </button>
      )}
    />,
    { wrapper: studio(host, { toolCatalog: undefined }) },
  );
  fireEvent.click(await screen.findByText('a'));
  await screen.findByPlaceholderText('输入消息');
  expect(screen.queryByRole('button', { name: 'Agent 管理' })).toBeNull();
  const catalogCalls = vi.mocked(host.catalog).mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: '宿主 Agent 操作' }));
  await waitFor(() => expect(vi.mocked(host.catalog).mock.calls.length).toBeGreaterThan(catalogCalls));
  expect(host.plugins).not.toHaveBeenCalled();
});

it('both conversation entry points share one pending operation and failures stay in the main area', async () => {
  const { host } = fixtureHost();
  const pending = deferred<ReturnType<typeof snapshot>['meta']>();
  host.create = vi.fn(() => pending.promise);
  render(<Workbench scope={{ key: 'x' }} />, { wrapper: studio(host) });
  fireEvent.click(await screen.findByRole('button', { name: '开始对话' }));
  fireEvent.click(screen.getByRole('button', { name: '新会话' }));
  expect(host.create).toHaveBeenCalledTimes(1);
  await act(async () => pending.reject(new Error('暂时无法创建会话')));
  expect(within(screen.getByRole('main')).getByRole('alert').textContent).toContain('暂时无法创建会话');
  host.create = vi.fn(async () => snapshot('new').meta);
  fireEvent.click(screen.getByRole('button', { name: '开始对话' }));
  await screen.findByPlaceholderText('输入消息');
  expect(host.create).toHaveBeenCalledTimes(1);
});
