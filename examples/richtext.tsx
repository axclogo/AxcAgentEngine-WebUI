import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown } from '../src/markdown';
import { Workbench } from '../src/workbench';
import { StudioProvider } from '../src/provider';
import type { LinkProps } from '../src/markdown';
import { noCapabilities, type ConversationClient, type Snapshot, type ResourceEvent } from '../src/core';
const scope = { key: 'qa' };
const state: Snapshot = {
  seq: 1,
  meta: {
    id: '1',
    title: '流式阅读',
    status: 'running',
    runId: 'run',
    agentId: 'agent',
    source: '',
    creator: '夹具',
    round: 1,
    capabilities: { ...noCapabilities, insert: true },
    checkpoints: [],
  },
  messages: Array.from({ length: 50 }, (_, i) => ({
    id: String(i),
    order: i,
    role: 'assistant',
    actor: 'Agent',
    text: `第 ${i} 条内容\n\n中文历史用于滚动阅读验证。`,
    createdAt: '2026-01-01T00:00:00Z',
    kind: 'chat',
  })),
  activities: [],
  queue: [],
  prompts: [],
  report: null,
};
const listeners = new Set<(e: ResourceEvent) => void>();
const host: ConversationClient = {
  catalog: async () => ({
    agents: [{ id: 'agent', name: 'Agent' }],
    defaultAgentId: 'agent',
    create: false,
    createSimulation: false,
  }),
  list: async () => [state.meta],
  snapshot: async () => state,
  subscribe: (_r, receive) => {
    listeners.add(receive);
    return () => {
      listeners.delete(receive);
    };
  },
  command: async () => ({}),
  create: async () => state.meta,
  summarize: async () => {},
};
const source =
  '## 中文报告\n\n|维度|结果|\n|---|---|\n|引用|[跨块][ref]|\n\n[ref]: https://example.com\n\n[有权引用](https://example.com/entities/2)\n\n```typescript\n' +
  Array.from({ length: 30 }, (_, i) => `const value${i} = "中文";`).join('\n') +
  '\n```\n\n```mermaid\ngraph TD\nA[问题] --> B[证据]\nB --> C[结论]\n```';
function App() {
  const [dark, setDark] = useState(false),
    [opened, setOpened] = useState(false);
  useEffect(() => {
    if (dark) document.body.setAttribute('theme-mode', 'dark');
    else document.body.removeAttribute('theme-mode');
  }, [dark]);
  const Link = ({ href, children }: LinkProps) =>
    href.startsWith('https://example.com/entities/') ? (
      <button onClick={() => setOpened(true)}>{children}</button>
    ) : (
      <a href={href}>{children}</a>
    );
  return (
    <StudioProvider client={host} theme={dark ? 'dark' : 'light'} Link={Link} style={{ height: 'auto' }}>
      <button onClick={() => setDark(!dark)}>切换主题</button>
      <button
        onClick={() => {
          const m = state.messages[49];
          m.text += '\n\n新增流式段落';
          const e: ResourceEvent = { seq: ++state.seq, kind: 'message', value: { ...m } };
          listeners.forEach((fn) => fn(e));
        }}
      >
        注入增量
      </button>
      {opened && (
        <div role="dialog">
          宿主详情 · 专题 1 / 情报 2<button onClick={() => setOpened(false)}>关闭详情</button>
        </div>
      )}
      <div style={{ height: 500 }}>
        <Workbench scope={scope} />
      </div>
      <section className="qa-richtext" style={{ padding: 24 }}>
        <Markdown text={source} Link={Link} />
        <Markdown text={'```mermaid\nnot-a-valid-diagram # broken\n```'} />
        <Markdown streaming text={'```js\nconst incomplete = "未闭合围栏'} />
      </section>
    </StudioProvider>
  );
}
export function mountRichtext() {
  createRoot(document.getElementById('root')!).render(<App />);
}
