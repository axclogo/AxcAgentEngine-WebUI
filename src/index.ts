// Full-studio entry. Focused surfaces live in their own package entrypoints so they do not load every manager.
// 完整工坊入口；独立界面使用各自子路径，避免静态加载全部分区。
export { AgentStudio } from './studio';
export type { AgentStudioProps, SectionId } from './studio';
export { StudioProvider, useStudio } from './provider';
export type {
  StudioProviderProps,
  StudioConfig,
  StudioSurfaceClient,
  PluginCatalog,
  Theme,
} from './provider';
export { createHttpClient, HttpError } from './client';
export type {
  StudioClient,
  ManagementClient,
  ManagementSurfaceClient,
  AgentListClient,
  AgentManagerClient,
  AgentToolsClient,
  AnalyticsClient,
  AnalyticsManagerClient,
  EvalClient,
  EvalManagerClient,
  GraphClient,
  KnowledgeClient,
  KnowledgeManagerClient,
  McpClient,
  MemoryClient,
  MemoryManagerClient,
  PluginClient,
  PluginDebugClient,
  ProviderClient,
  ProviderListClient,
  SkillClient,
  ToolCallClient,
  ToolCatalogClient,
  Crud,
  HttpClientOptions,
  AnalyticsQuery,
} from './client';
export * from './studio/schema';
export type {
  ResourceClient,
  ConversationClient,
  SimulationClient,
  Scope,
  Resource,
  Message,
  MessagePart,
  Meta,
  Command,
  Capabilities,
  Snapshot,
  ResourceEvent,
  Attachment,
  Prompt,
  AccessChoice,
  Grant,
  EditPreview,
  CommandResult,
  SimulationDefinition,
  Mode,
} from './core';
