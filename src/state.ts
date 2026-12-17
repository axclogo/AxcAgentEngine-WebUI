import { useCallback, useEffect, useMemo, useState } from 'react';
import { ResourceStore, resourceKey, type ResourceClient, type Resource, type Command } from './core';
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
export function useResource(host: ResourceClient, resource: Resource) {
  const key = resourceKey(resource);
  // A new host or resource key needs a fresh event store. / 更换宿主或资源键需要独立的事件存储。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const store = useMemo(() => new ResourceStore(), [host, key]);
  // Resource identity is its serialized key; callers may pass a fresh inline object on every render.
  // 资源身份由序列化键决定；调用方可以在每次渲染时传入新对象。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stableResource = useMemo(() => resource, [key]);
  const [, render] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Commands run one at a time in submission order; the queue belongs to one store, so replacing the host starts a
  // new one. / 命令按提交顺序逐条执行；队列属于一个存储，更换宿主时重新开始。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const lifecycle = useMemo(() => ({ active: true, tail: Promise.resolve(), pending: 0 }), [store]);
  useEffect(() => {
    const lifecycleState = lifecycle;
    lifecycleState.active = true;
    let live = true;
    const controllers = new Set<AbortController>();
    setError('');
    setBusy(false);
    const fail = (e: unknown) => {
      if (live) setError(errorText(e));
    };
    const refresh = () => {
      const controller = new AbortController();
      controllers.add(controller);
      host
        .snapshot(stableResource, controller.signal)
        .then((s) => {
          if (live) {
            store.snapshot(s);
            render((n) => n + 1);
            setError('');
          }
        })
        .catch((e) => {
          if (!controller.signal.aborted) fail(e);
        })
        .finally(() => controllers.delete(controller));
    };
    const off = host.subscribe(
      stableResource,
      (e) => {
        if (live) {
          store.event(e);
          render((n) => n + 1);
        }
      },
      refresh,
      fail,
    );
    refresh();
    return () => {
      live = false;
      lifecycleState.active = false;
      off();
      controllers.forEach((c) => c.abort());
    };
  }, [host, stableResource, store, lifecycle]);
  const command = useCallback(
    (c: Command) => {
      lifecycle.pending += 1;
      setBusy(true);
      setError('');
      const run = async () => {
        try {
          const result = await host.command(stableResource, c);
          if (lifecycle.active) {
            result.events?.forEach((e) => store.event(e));
            render((n) => n + 1);
          }
          return result;
        } catch (e) {
          if (lifecycle.active) setError(errorText(e));
          throw e;
        } finally {
          lifecycle.pending -= 1;
          if (lifecycle.active && lifecycle.pending === 0) setBusy(false);
        }
      };
      // A failed command does not block the ones queued after it. / 前一条失败不阻塞后续命令。
      const next = lifecycle.tail.then(run);
      lifecycle.tail = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    [host, stableResource, store, lifecycle],
  );
  return { snapshot: store.value, error, busy, command };
}
