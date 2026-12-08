import { expectTypeOf, it } from 'vitest';
import type {
  AgentManagerClient,
  AnalyticsManagerClient,
  EvalManagerClient,
  KnowledgeManagerClient,
  ManagementClient,
  MemoryManagerClient,
  ToolCatalogClient,
} from '../src/client';

it('management client composites include every method used by their pages', () => {
  expectTypeOf<AgentManagerClient>().toHaveProperty('plugins');
  expectTypeOf<AgentManagerClient>().toHaveProperty('providers');
  expectTypeOf<AgentManagerClient>().toHaveProperty('mcp');
  expectTypeOf<KnowledgeManagerClient>().toHaveProperty('providers');
  expectTypeOf<EvalManagerClient>().toHaveProperty('agents');
  expectTypeOf<AnalyticsManagerClient>().toHaveProperty('agents');
  expectTypeOf<MemoryManagerClient>().toHaveProperty('agents');
  expectTypeOf<ToolCatalogClient>().toHaveProperty('plugins');
  expectTypeOf<ToolCatalogClient>().toHaveProperty('toolCalls');
  expectTypeOf<ManagementClient>().toExtend<AgentManagerClient>();
  expectTypeOf<ManagementClient>().toExtend<KnowledgeManagerClient>();
  expectTypeOf<ManagementClient>().toExtend<EvalManagerClient>();
  expectTypeOf<ManagementClient>().toExtend<AnalyticsManagerClient>();
  expectTypeOf<ManagementClient>().toExtend<MemoryManagerClient>();
  expectTypeOf<ManagementClient>().toExtend<ToolCatalogClient>();
});
