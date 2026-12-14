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
  // Command locks belong to one store, so replacing the host also releases the old lock.
  // 命令锁属于一个存储，更换宿主时同时释放旧锁。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const lifecycle = useMemo(() => ({ active: true, locked: false }), [store]);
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
    async (c: Command) => {
      if (lifecycle.locked) throw new Error('上一条命令仍在提交');
      lifecycle.locked = true;
      setBusy(true);
      setError('');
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
        lifecycle.locked = false;
        if (lifecycle.active) setBusy(false);
      }
    },
    [host, stableResource, store, lifecycle],
  );
  return { snapshot: store.value, error, busy, command };
}
