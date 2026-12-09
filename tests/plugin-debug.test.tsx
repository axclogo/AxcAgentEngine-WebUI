import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StudioProvider } from '../src/provider';
import type { ToolCatalogClient } from '../src/client';
import { ToolCatalog } from '../src/studio/tools';
import { selectableDebugTools } from '../src/studio/plugin-debug';
import { toolCallInputSchema, type Agent, type PluginInfo, type ToolCall } from '../src/studio/schema';

const plugin: PluginInfo = {
  name: 'builtin_tools',
  displayName: '内置工具',
  displayNameEn: 'Builtin tools',
  description: '文件与命令工具',
  descriptionEn: 'File and command tools',
  version: '1.0.0',
  category: 'capability',
  requiredServices: [],
  requiredResources: [],
  optionalResources: [],
  fields: [],
  tools: [
    {
      name: 'get_time',
      displayName: '获取时间',
      displayNameEn: 'Get time',
      description: 'Return the current time.',
      capability: '',
      riskLevel: 'safe',
      producesFileChanges: false,
      parameters: { type: 'object', properties: { timezone: { type: 'string', default: 'UTC' } } },
      invocation: 'standalone',
      availability: null,
      loadable: true,
    },
  ],
  capabilities: [],
  dependsOn: [],
  dynamicTools: false,
};

function call(status: ToolCall['status'], overrides: Partial<ToolCall> = {}): ToolCall {
  return {
    id: 'call-1',
    plugin: plugin.name,
    tool: 'get_time',
    agentId: null,
    arguments: {},
    config: {},
    workspace: '/workspace/_tools',
    initiator: 'human',
    status,
    approval: null,
    result:
      status === 'running'
        ? null
        : {
            runId: 'run-1',
            toolCallId: 'tool-call-1',
            toolName: 'get_time',
            arguments: {},
            success: true,
            content: '2026-01-01T00:00:00Z',
            error: null,
            durationMs: 3,
            artifacts: [],
          },
    createdAt: '2026-01-01T00:00:00Z',
    startedAt: '2026-01-01T00:00:00Z',
    completedAt: status === 'running' ? null : '2026-01-01T00:00:00Z',
    durationMs: status === 'running' ? 0 : 3,
    ...overrides,
  };
}

it('rejects plugin config when an Agent is selected', () => {
  expect(
    toolCallInputSchema.safeParse({
      plugin: 'builtin_tools',
      tool: 'get_time',
      agentId: 'agent-1',
      config: { load: ['get_time'] },
    }).success,
  ).toBe(false);
  expect(
    toolCallInputSchema.safeParse({
      plugin: 'builtin_tools',
      tool: 'get_time',
      agentId: 'agent-1',
      config: {},
    }).success,
  ).toBe(true);
});

it('runs a standalone tool through the debugger and reads persisted history', async () => {
  const start = vi.fn(async (_input: unknown) => call('running'));
  const client = {
    plugins: vi.fn(async () => [plugin]),
    agents: { list: vi.fn(async () => []) },
    toolCalls: {
      start,
      get: vi.fn(async () => call('succeeded')),
      list: vi.fn(async () => [call('succeeded')]),
      reply: vi.fn(),
      stop: vi.fn(),
    },
  } as unknown as ToolCatalogClient;
  render(
    <StudioProvider client={client}>
      <ToolCatalog />
    </StudioProvider>,
  );
  fireEvent.click(await screen.findByText('plugins.builtin_tools'));
  expect(screen.getByRole('heading', { name: '工具调试' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '运行' }));
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
  expect(start.mock.calls[0][0]).toMatchObject({ plugin: 'builtin_tools', tool: 'get_time', agentId: null });
  expect((await screen.findAllByText('2026-01-01T00:00:00Z')).length).toBeGreaterThan(0);
  expect(await screen.findByRole('button', { name: '回填参数' })).toBeTruthy();
  expect(document.querySelector('.axc-plugin-debug-history-summary')).toBeTruthy();
});

it('refills the original Agent or standalone context without clearing arguments', async () => {
  const agent = {
    id: 'agent-1',
    name: '文件 Agent',
    enabled: true,
    enabledPlugins: ['builtin_tools'],
  } as Agent;
  const history = [
    call('succeeded', {
      id: 'agent-call',
      agentId: agent.id,
      arguments: { timezone: 'Asia/Shanghai' },
      config: {},
    }),
    call('succeeded', {
      id: 'standalone-call',
      agentId: null,
      arguments: { timezone: 'UTC' },
      config: { load: ['get_time'] },
    }),
  ];
  const start = vi.fn(async (_input: unknown) => call('succeeded'));
  const client = {
    plugins: vi.fn(async () => [plugin]),
    agents: {
      list: vi.fn(async () => [agent]),
      tools: vi.fn(async () => [{ ...plugin.tools[0], pluginName: plugin.name, capabilityAllowed: true }]),
    },
    toolCalls: {
      start,
      get: vi.fn(async () => call('succeeded')),
      list: vi.fn(async () => history),
      reply: vi.fn(),
      stop: vi.fn(),
    },
  } as unknown as ToolCatalogClient;
  render(
    <StudioProvider client={client}>
      <ToolCatalog />
    </StudioProvider>,
  );
  fireEvent.click(await screen.findByText('plugins.builtin_tools'));
  const refill = await screen.findAllByRole('button', { name: '回填参数' });
  fireEvent.click(refill[0]);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '运行' }).hasAttribute('disabled')).toBe(false),
  );
  fireEvent.click(screen.getByRole('button', { name: '运行' }));
  await waitFor(() =>
    expect(start).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        agentId: agent.id,
        arguments: { timezone: 'Asia/Shanghai' },
      }),
    ),
  );
  fireEvent.click(screen.getAllByRole('button', { name: '回填参数' })[1]);
  fireEvent.click(screen.getByRole('button', { name: '运行' }));
  await waitFor(() =>
    expect(start).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        agentId: null,
        arguments: { timezone: 'UTC' },
        config: { load: ['get_time'] },
      }),
    ),
  );
});

it('only offers loadable standalone tools and tools actually available to the selected Agent', () => {
  const mixedPlugin: PluginInfo = {
    ...plugin,
    tools: [
      ...plugin.tools,
      {
        ...plugin.tools[0],
        name: 'agent_only',
        displayName: '仅 Agent 工具',
        invocation: 'agent',
      },
      {
        ...plugin.tools[0],
        name: 'not_loadable',
        displayName: '不可加载工具',
        loadable: false,
      },
    ],
  };
  const agentTools = [
    { ...plugin.tools[0], pluginName: plugin.name, capabilityAllowed: true },
    { ...mixedPlugin.tools[1], pluginName: plugin.name, capabilityAllowed: false },
  ];

  expect(selectableDebugTools(mixedPlugin, agentTools, false, false, null).map((tool) => tool.name)).toEqual(['get_time']);
  expect(selectableDebugTools(mixedPlugin, agentTools, true, false, null).map((tool) => tool.name)).toEqual(['get_time']);
  expect(selectableDebugTools(mixedPlugin, agentTools, true, true, null)).toEqual([]);
  expect(selectableDebugTools(mixedPlugin, agentTools, true, false, new Error('failed'))).toEqual([]);
});
