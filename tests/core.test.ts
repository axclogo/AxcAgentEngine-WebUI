import { describe, it, expect, vi } from 'vitest';
import {
  ResourceStore,
  applyEvent,
  definitionSchema,
  modes,
  resourceKey,
  scopeKey,
  eventSchema,
  snapshotSchema,
} from '../src/core';
import { snapshot, message, definition } from './fixtures';
it('uses shortcut topic identity for resource and cache keys', () => {
  const first = { key: 'shared', shortcut: { shortcut_key: 'example.topic' as const, context: { topic_id: 1 } } };
  const second = { key: 'shared', shortcut: { shortcut_key: 'example.topic' as const, context: { topic_id: 2 } } };
  expect(scopeKey(first)).toBe(JSON.stringify(['shortcut', 'example.topic', 1]));
  expect(scopeKey(second)).toBe(JSON.stringify(['shortcut', 'example.topic', 2]));
  expect(resourceKey({ kind: 'conversation', scope: first, id: 'c' })).not.toBe(
    resourceKey({ kind: 'conversation', scope: second, id: 'c' }),
  );
  expect(scopeKey({ key: 'topic:1' })).not.toBe(scopeKey(first));
  expect(scopeKey({ key: 'shared', shortcut: { shortcut_key: 'other.topic', context: { topic_id: 1 } } })).not.toBe(
    scopeKey(first),
  );
});

describe('authoritative merge', () => {
  it('replays live events over a late snapshot, dedupes HTTP/WS and orders roles', () => {
    const store = new ResourceStore();
    store.event({ seq: 3, kind: 'message', value: message('2', 'second', 'B') });
    store.event({ seq: 2, kind: 'message', value: message('1', 'first', 'A') });
    expect(store.value).toBeNull();
    store.snapshot(snapshot());
    expect(store.value!.messages.map((m) => m.actor)).toEqual(['A', 'B']);
    store.event({ seq: 3, kind: 'message', value: message('2', 'wrong') });
    store.snapshot({ ...snapshot(), seq: 2, messages: [message('1', 'first', 'A')] });
    store.snapshot(snapshot());
    expect(store.value!.messages.map((m) => m.text)).toEqual(['first', 'second']);
    store.event({ seq: 1, kind: 'message', value: message('9') });
    store.event({ seq: 4, kind: 'message', value: message('2', 'updated', 'B') });
    expect(store.value!.messages).toHaveLength(2);
    expect(store.value!.messages[1].text).toBe('updated');
  });
  it('merges only confirmed queue, progress, report and state', () => {
    let s = snapshot();
    s = applyEvent(s, {
      seq: 2,
      kind: 'activity',
      value: { id: 'step', order: 1, kind: 'step', title: '并发步骤', status: 'running', detail: 'x' },
    });
    s = applyEvent(s, { seq: 3, kind: 'activity', value: { ...s.activities[0], status: 'completed' } });
    s = applyEvent(s, {
      seq: 4,
      kind: 'queue',
      value: { id: 'request', order: 1, text: '插话', status: 'cancel_requested' },
    });
    s = applyEvent(s, { seq: 5, kind: 'report', value: 'report' });
    s = applyEvent(s, { seq: 6, kind: 'meta', value: { ...s.meta, status: 'failed' } });
    expect(s.activities).toHaveLength(1);
    expect(s.meta.status).toBe('failed');
    expect(s.report).toBe('report');
    expect(s.queue[0].status).toBe('cancel_requested');
  });
  it('isolates namespaces and scope', () => {
    expect(
      new Set(
        ['conversation', 'simulation'].flatMap((kind) =>
          ['a', 'b'].map((key) => resourceKey({ kind: kind as 'conversation', scope: { key }, id: '1' })),
        ),
      ).size,
    ).toBe(4);
  });
  it('validates unknown network input', () => {
    expect(() => snapshotSchema.parse({})).toThrow();
    expect(() => eventSchema.parse({ seq: 0, kind: 'report', value: null })).toThrow();
    expect(snapshotSchema.parse(snapshot())).toEqual(snapshot());
  });
});
describe('ten mode parity', () => {
  for (const [mode, min] of Object.entries(modes))
    it(`${mode} participant and 1–200 boundaries`, () => {
      const d = {
        ...definition,
        mode,
        agents: Array.from({ length: min }, (_, i) => String(i)),
        redObjective: '红方',
        blueObjective: '蓝方',
      };
      expect(definitionSchema.safeParse(d).success).toBe(true);
      expect(definitionSchema.safeParse({ ...d, agents: d.agents.slice(1) }).success).toBe(false);
      expect(definitionSchema.safeParse({ ...d, agents: ['a', 'a'] }).success).toBe(false);
      for (const n of [0, 201, 1.5])
        expect(definitionSchema.safeParse({ ...d, maxRounds: n, maxSteps: n }).success).toBe(false);
      expect(definitionSchema.safeParse({ ...d, maxRounds: 200, maxSteps: 200 }).success).toBe(true);
    });
  it('requires red-blue objectives and text', () => {
    expect(definitionSchema.safeParse({ ...definition, name: ' ' }).success).toBe(false);
    expect(definitionSchema.safeParse({ ...definition, mode: 'redblue', agents: ['a', 'b'] }).success).toBe(
      false,
    );
  });
});

it('the HTTP client sends host headers on SSE and stops the fetch stream', async () => {
  const { createHttpClient } = await import('../src/client');
  const r = { kind: 'conversation' as const, scope: { key: 'local' }, id: 'c 1' };
  const calls: [string, RequestInit][] = [];
  const client = createHttpClient({
    base: '/api',
    headers: () => ({ Authorization: 'Bearer t' }),
    fetch: async (url, init) => {
      calls.push([String(url), init!]);
      const event = { seq: 1, kind: 'report', value: null };
      const payload = `data: ${JSON.stringify(event)}\r\n\r\n`;
      const split = payload.indexOf('\r\n\r\n') + 1;
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(payload.slice(0, split)));
          controller.enqueue(new TextEncoder().encode(payload.slice(split)));
        },
      });
      return new Response(body, { status: 200 });
    },
  });
  const received: unknown[] = [];
  const errors: unknown[] = [];
  const close = client.subscribe(
    r,
    (event) => received.push(event),
    () => {},
    (error) => errors.push(error),
  );
  await vi.waitFor(() => expect(received).toEqual([{ seq: 1, kind: 'report', value: null }]));
  expect(calls[0][0]).toBe(`/api/conversation/c%201?scope=${encodeURIComponent('{"key":"local"}')}&events=1`);
  expect((calls[0][1].headers as Record<string, string>).Authorization).toBe('Bearer t');
  close();
  expect(calls[0][1].signal?.aborted).toBe(true);
  expect(errors).toEqual([]);
});

it('event stream reconnects with capped exponential backoff and resets after a connection', async () => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0.5); // No jitter: delays are exact. / 去掉抖动，间隔精确。
  try {
    const { createHttpClient } = await import('../src/client');
    const r = { kind: 'conversation' as const, scope: { key: 'local' }, id: 'c' };
    const at: number[] = [];
    // Fail 7 times, connect once (the stream then ends), then fail again. / 失败 7 次、连接一次后结束、再失败。
    const client = createHttpClient({
      fetch: async () => {
        at.push(Date.now());
        if (at.length !== 8) return new Response('down', { status: 503 });
        return new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 });
      },
    });
    const close = client.subscribe(r, () => {}, () => {}, () => {});
    await vi.advanceTimersByTimeAsync(200_000);
    close();
    const gaps = at.slice(1, 10).map((t, i) => t - at[i]);
    // Doubling from 1 s, capped at 30 s; after the connection the next wait starts at 1 s again.
    // 从 1 秒翻倍、封顶 30 秒；连接成功后下一次等待重新从 1 秒开始。
    expect(gaps).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 1000, 2000]);
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
it('the HTTP client streams a summary and reports errors', async () => {
  const { createHttpClient } = await import('../src/client');
  const r = { kind: 'conversation' as const, scope: { key: 'local' }, id: 'c 1' };
  const calls: [string, RequestInit][] = [];
  const ok = createHttpClient({
    base: '/api',
    headers: () => ({ Authorization: 'Bearer t' }),
    fetch: async (url, init) => {
      calls.push([String(url), init!]);
      const body = new ReadableStream({
        start(controller) {
          for (const part of ['摘', '要']) controller.enqueue(new TextEncoder().encode(part));
          controller.close();
        },
      });
      return new Response(body, { status: 200 });
    },
  });
  let text = '';
  await ok.summarize(r, { model: 'p:m', prompt: '总结' }, (d) => (text += d));
  expect(text).toBe('摘要');
  expect(calls[0][0]).toBe(`/api/conversation/c%201/summary?scope=${encodeURIComponent('{"key":"local"}')}`);
  expect(calls[0][1]).toMatchObject({ method: 'POST', body: '{"model":"p:m","prompt":"总结"}' });
  expect((calls[0][1].headers as Record<string, string>).Authorization).toBe('Bearer t');
  const bad = createHttpClient({
    fetch: async () => new Response(JSON.stringify({ error: '只能为已归档的会话提取摘要' }), { status: 400 }),
  });
  await expect(bad.summarize(r, { model: 'p:m', prompt: 'x' }, () => {})).rejects.toThrow(
    '只能为已归档的会话提取摘要',
  );
});
