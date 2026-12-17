import { it, expect, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useResource, errorText } from '../src/state';
import { fixtureHost, snapshot, deferred } from './fixtures';
it('replacing the host detaches an outstanding command and its queue', async () => {
  const first = fixtureHost().host;
  const second = fixtureHost().host;
  const pending = deferred<{}>();
  first.command = vi.fn(() => pending.promise);
  const view = renderHook(
    ({ host }) => useResource(host, { kind: 'conversation', scope: { key: 'x' }, id: 'a' }),
    { initialProps: { host: first } },
  );
  await waitFor(() => expect(view.result.current.snapshot).not.toBeNull());
  let sent!: Promise<{}>;
  act(() => {
    sent = view.result.current.command({ type: 'stop' });
  });
  view.rerender({ host: second });
  await waitFor(() => expect(view.result.current.snapshot).not.toBeNull());
  await act(async () => {
    await view.result.current.command({ type: 'resume' });
  });
  await act(async () => {
    pending.reject(new Error('旧宿主失败'));
    await expect(sent).rejects.toThrow('旧宿主失败');
  });
  expect(view.result.current.error).toBe('');
  expect(view.result.current.busy).toBe(false);
});
it('exposes load and connection errors and clears them only after successful snapshot recovery', async () => {
  const { host, subscriptions } = fixtureHost();
  host.snapshot = vi.fn(async () => {
    throw new Error('加载失败');
  });
  const { result } = renderHook(() =>
    useResource(host, { kind: 'simulation', scope: { key: 'x' }, id: 'a' }),
  );
  await waitFor(() => expect(result.current.error).toBe('加载失败'));
  act(() => subscriptions.get('a')!.error(new Error('断线')));
  expect(result.current.error).toBe('断线');
  host.snapshot = vi.fn(async () => snapshot());
  act(() => subscriptions.get('a')!.reconnect());
  await waitFor(() => expect(result.current.snapshot).not.toBeNull());
  expect(result.current.error).toBe('');
});
it('queues a command sent while another is in flight and runs them in order', async () => {
  const { host } = fixtureHost();
  const first = deferred<{}>();
  const order: string[] = [];
  host.command = vi.fn((_r, c) => {
    order.push(c.type);
    return c.type === 'stop' ? first.promise : Promise.resolve({});
  });
  const view = renderHook(() => useResource(host, { kind: 'conversation', scope: { key: 'x' }, id: 'a' }));
  await waitFor(() => expect(view.result.current.snapshot).not.toBeNull());
  let stop!: Promise<{}>;
  let send!: Promise<{}>;
  act(() => {
    stop = view.result.current.command({ type: 'stop' });
    send = view.result.current.command({ type: 'sendQueued' });
  });
  // The second command waits for the first instead of failing. / 第二条等待第一条，不报错。
  await waitFor(() => expect(order).toEqual(['stop']));
  await new Promise((r) => setTimeout(r, 20));
  expect(order).toEqual(['stop']);
  expect(view.result.current.busy).toBe(true);
  // A failed first command does not block the queued one. / 前一条失败不阻塞后续命令。
  await act(async () => first.reject(new Error('停止失败')));
  await expect(stop).rejects.toThrow('停止失败');
  await expect(send).resolves.toEqual({});
  expect(order).toEqual(['stop', 'sendQueued']);
  await waitFor(() => expect(view.result.current.busy).toBe(false));
});
it('ignores rejection after unmount and keeps failed query visible', async () => {
  const { host } = fixtureHost();
  const pending = deferred<{}>();
  host.command = vi.fn(() => pending.promise);
  const view = renderHook(() => useResource(host, { kind: 'conversation', scope: { key: 'x' }, id: 'a' }));
  await waitFor(() => expect(view.result.current.snapshot).not.toBeNull());
  let sent!: Promise<{}>;
  act(() => {
    sent = view.result.current.command({ type: 'stop' });
  });
  view.unmount();
  pending.reject(new Error('旧错误'));
  await expect(sent).rejects.toThrow('旧错误');
  expect(errorText(42)).toBe('42');
});
