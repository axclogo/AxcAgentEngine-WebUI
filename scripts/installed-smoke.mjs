import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient } from '@tanstack/react-query';
import { Workbench } from '@axclogo/agent-workbench/workbench';
import { ToolCatalog } from '@axclogo/agent-workbench/tools';
import { SimulationDetail, SimulationManager } from '@axclogo/agent-workbench/simulation';
import { StudioProvider } from '@axclogo/agent-workbench/provider';
import { noCapabilities } from '@axclogo/agent-workbench/core';
import '@douyinfe/semi-ui/dist/css/semi.min.css';
import '@axclogo/agent-workbench/styles.css';

// The installed package renders in a browser with the actual Semi stylesheet. / 已安装的包在浏览器中加载真实 Semi 样式。
export async function run() {
  const { act } = React;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const assert = {
    ok(value) {
      if (!value) throw new Error('Installed component assertion failed');
    },
    equal(actual, expected) {
      if (actual !== expected) throw new Error(`Expected ${expected}, got ${actual}`);
    },
  };
  const caps = { ...noCapabilities, send: true };
  const meta = {
    id: '1',
    title: '安装验证',
    status: 'idle',
    runId: null,
    agentId: 'agent',
    source: '',
    creator: 'test',
    round: 0,
    capabilities: caps,
    checkpoints: [],
    definition: {
      name: '推演',
      mode: 'discussion',
      objective: '验证',
      topic: '验证',
      background: '',
      persona: '',
      agents: ['agent'],
      maxRounds: 1,
      maxSteps: 1,
      redObjective: '',
      blueObjective: '',
    },
  };
  let subscriptions = 0,
    unsubscriptions = 0;
  const host = {
    catalog: async () => ({
      agents: [{ id: 'agent', name: 'Agent' }],
      defaultAgentId: 'agent',
      create: true,
      createSimulation: true,
    }),
    list: async () => [meta],
    snapshot: async () => ({
      seq: 1,
      meta,
      messages: [],
      activities: [],
      queue: [],
      prompts: [],
      report: null,
    }),
    subscribe: () => {
      subscriptions++;
      return () => unsubscriptions++;
    },
    command: async () => ({}),
    plugins: async () => [],
    create: async () => meta,
    saveSimulation: async () => meta,
  };
  const root = createRoot(document.getElementById('root')),
    scope = { key: 'test' };
  // Own and clear the cache between mounts. / 自己持有并清理挂载期间的查询缓存。
  const queryClient = new QueryClient();
  const wrap = (child) => React.createElement(StudioProvider, { client: host, queryClient }, child);
  for (const width of [1200, 560]) {
    await act(async () => {
      root.render(
        React.createElement(
          'div',
          { style: { height: 600, width } },
          wrap(React.createElement(Workbench, { scope })),
        ),
      );
    });
    const find = () =>
      [...document.querySelectorAll('button')].find((b) => b.textContent.includes('安装验证'));
    for (let i = 0; i < 50 && !find(); i++) await act(() => new Promise((r) => setTimeout(r, 20)));
    const button = find();
    assert.ok(button);
    await act(async () => button.click());
    await (async () => {
      for (let i = 0; i < 50 && !document.querySelector('[aria-label="消息"]'); i++)
        await act(() => new Promise((r) => setTimeout(r, 20)));
    })();
    assert.ok(document.querySelector('[aria-label="消息"]'));
    await act(async () => root.render(null));
  }
  await act(async () => root.render(wrap(React.createElement(SimulationManager, { scope }))));
  const settle = async (ok) => {
    for (let i = 0; i < 50 && !ok(); i++) await act(() => new Promise((r) => setTimeout(r, 20)));
    assert.ok(ok());
  };
  await settle(() => [...document.querySelectorAll('button')].some((b) => b.textContent === '安装验证'));
  await act(async () =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === '安装验证').click(),
  );
  await settle(() => document.querySelector('[aria-label="推演详情"]'));
  await act(async () =>
    root.render(wrap(React.createElement(SimulationDetail, { scope, taskId: '1', readOnly: true }))),
  );
  await settle(() => document.body.textContent.includes('尚未生成'));
  await act(async () => root.render(wrap(React.createElement(ToolCatalog))));
  await settle(() => document.body.textContent.includes('工具目录'));
  await act(async () => root.unmount());
  queryClient.clear();
  assert.equal(subscriptions, unsubscriptions);
  return { react: React.version, subscriptions, unsubscriptions };
}
