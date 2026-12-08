import { vi } from 'vitest';
import type { PluginInfo } from '../src/studio/schema';
import {
  noCapabilities,
  type ConversationClient,
  type SimulationClient,
  type Snapshot,
  type ResourceEvent,
} from '../src/core';
export const definition = {
  name: '任务 A',
  mode: 'discussion' as const,
  objective: '目标',
  topic: '议题',
  background: '背景',
  persona: '',
  agents: ['analyst'],
  maxRounds: 1,
  maxSteps: 1,
  redObjective: '',
  blueObjective: '',
};
export const message = (id = '1', text = '内容', actor = 'analyst') => ({
  id,
  order: Number(id) || 1,
  role: 'assistant' as const,
  actor,
  text,
  kind: 'chat' as const,
  createdAt: '2026-01-01T00:00:00Z',
});
export const snapshot = (id = 'a'): Snapshot => ({
  seq: 1,
  meta: {
    id,
    title: id,
    agentId: 'analyst',
    status: 'idle',
    runId: null,
    source: '',
    creator: '测试用户',
    round: 0,
    capabilities: {
      ...noCapabilities,
      send: true,
      start: true,
      interview: true,
      report: true,
      delete: true,
      edit: true,
    },
    checkpoints: [],
    definition,
  },
  messages: [],
  activities: [],
  queue: [],
  prompts: [],
  report: null,
});
export const deferred = <T>() => {
  let resolve!: (v: T) => void, reject!: (e: Error) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
};
const declared = (
  name: string,
  displayName: string,
  tools: [string, string][],
  capabilities: PluginInfo['capabilities'] = [],
): PluginInfo => ({
  name,
  displayName,
  description: '',
  displayNameEn: displayName,
  descriptionEn: '',
  version: '1',
  category: 'capability',
  requiredServices: [],
  requiredResources: [],
  optionalResources: [],
  fields: [],
  tools: tools.map(([tool, label]) => ({
    name: tool,
    displayName: label,
    displayNameEn: label,
    description: '',
    capability: tool.startsWith('session_')
      ? ['session_send', 'session_stop', 'session_create'].includes(tool)
        ? 'session_operate'
        : 'session_read'
      : '',
    riskLevel: 'safe',
    producesFileChanges: false,
    parameters: { type: 'object', properties: {} },
    invocation: 'agent',
    availability: null,
    loadable: false,
  })),
  capabilities,
  dependsOn: [],
  dynamicTools: false,
});
/** Plugin catalog with engine declarations (tool display names). / 带引擎声明的插件目录。 */
export const pluginCatalog = [
  declared('sessions', '会话操作', [
    ['session_list', '列出会话'],
    ['session_read', '读取会话'],
    ['session_send', '发消息给会话'],
    ['session_stop', '停止会话'],
    ['session_create', '新建会话'],
    ['session_watch', '订阅会话'],
    ['session_wait', '等待通知'],
  ]),
  declared('collaboration', 'Agent 协作', [['agent_list', '列出智能体']]),
  declared('knowledge', '知识库', [['knowledge_search', '检索知识库']]),
  declared('prerequisite', '前置甲', []),
  {
    ...declared(
      'dependent',
      '依赖乙',
      [],
      [
        { name: 'read', riskLevel: 'safe' },
        { name: 'write', riskLevel: 'moderate' },
        { name: 'remove', riskLevel: 'dangerous' },
      ],
    ),
    dependsOn: ['prerequisite'],
  },
];
export type FixtureHost = ConversationClient &
  SimulationClient & { plugins: (signal?: AbortSignal) => Promise<PluginInfo[]> };

export function fixtureHost() {
  const subscriptions = new Map<
    string,
    { receive: (e: ResourceEvent) => void; reconnect: () => void; error: (e: Error) => void }
  >();
  const off = vi.fn();
  const host: FixtureHost = {
    catalog: vi.fn(async () => ({
      agents: [{ id: 'analyst', name: '分析师' }],
      defaultAgentId: 'analyst',
      create: true,
      createSimulation: true,
    })),
    list: vi.fn(async () => [snapshot('a').meta, snapshot('b').meta]),
    snapshot: vi.fn(async (r) => snapshot(r.id)),
    subscribe: vi.fn((r, receive, reconnect, error) => {
      subscriptions.set(r.id, { receive, reconnect, error });
      return off;
    }),
    command: vi.fn(async () => ({})),
    create: vi.fn(async () => snapshot('new').meta),
    saveSimulation: vi.fn(async () => snapshot().meta),
    summarize: vi.fn(async () => {}),
    plugins: vi.fn(async () => pluginCatalog),
  };
  return { host, subscriptions, off };
}

import * as React from 'react';
import { StudioProvider, type StudioProviderProps } from '../src/provider';
/** Wrap SDK components for tests; conversation/simulation hosts need no management implementation. */
export const studio = (
  host: FixtureHost,
  extra: Partial<StudioProviderProps<ConversationClient & SimulationClient>> = {},
) =>
  function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(StudioProvider, {
      client: host,
      toolCatalog: (signal) => host.plugins(signal),
      ...extra,
      children,
    });
  };
