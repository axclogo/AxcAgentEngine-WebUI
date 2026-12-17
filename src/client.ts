// Focused host contracts compose StudioClient; implement only the surface a page needs, or use createHttpClient.
// 聚焦的宿主接口组合为 StudioClient；页面只需实现对应契约，也可直接使用 createHttpClient。
import { z } from 'zod';
import {
  snapshotSchema,
  eventSchema,
  metaSchema,
  attachmentSchema,
  grantSchema,
  type ConversationClient,
  type SimulationClient,
  type Resource,
  type Scope,
} from './core';
import * as s from './studio/schema';

export interface Crud<T, I> {
  list(signal?: AbortSignal): Promise<T[]>;
  get(id: string, signal?: AbortSignal): Promise<T>;
  create(input: I): Promise<T>;
  update(id: string, input: I): Promise<T>;
  remove(id: string): Promise<void>;
}
export interface ProviderListClient {
  providers: Pick<Crud<s.Provider, s.ProviderInput>, 'list'>;
}
export interface ProviderClient extends ProviderListClient {
  providers: Crud<s.Provider, s.ProviderInput> & {
    test(input: { id?: string; baseUrl: string; apiKey?: string }): Promise<s.ProviderTest>;
  };
}
export interface PluginClient {
  plugins(signal?: AbortSignal): Promise<s.PluginInfo[]>;
}
export interface AgentToolsClient {
  agents: Crud<s.Agent, s.AgentInput> & {
    validate(input: s.AgentInput): Promise<s.Validation>;
    tools(id: string, signal?: AbortSignal): Promise<s.ToolDeclaration[]>;
    exportUrl(id: string): string;
  };
}
export interface AgentListClient {
  agents: Pick<AgentToolsClient['agents'], 'list'>;
}
export interface AgentManagerClient extends AgentToolsClient, ProviderListClient, PluginClient {
  skills: Pick<Crud<s.Skill, s.SkillInput>, 'list'>;
  knowledge: Pick<Crud<s.KnowledgeBase, s.KnowledgeInput>, 'list'>;
  graphs: Pick<Crud<s.Graph, s.GraphInput>, 'list'>;
  mcp: Pick<Crud<s.McpServer, s.McpInput>, 'list'>;
}
export interface ToolCallClient {
  toolCalls: {
    start(input: s.ToolCallInput): Promise<s.ToolCall>;
    get(id: string, signal?: AbortSignal): Promise<s.ToolCall>;
    list(plugin: string, tool: string, signal?: AbortSignal): Promise<s.ToolCall[]>;
    reply(
      id: string,
      body: { approved: boolean; answer?: never } | { answer: string; approved?: never },
    ): Promise<s.ToolCall>;
    stop(id: string): Promise<s.ToolCall>;
  };
}
export interface PluginDebugClient extends AgentListClient, ToolCallClient {
  agents: AgentListClient['agents'] & Pick<AgentToolsClient['agents'], 'tools'>;
}
export interface ToolCatalogClient extends PluginClient, PluginDebugClient {}
export interface SkillClient {
  skills: Crud<s.Skill, s.SkillInput> & { import(file: File): Promise<s.Skill> };
}
export interface KnowledgeClient {
  knowledge: Crud<s.KnowledgeBase, s.KnowledgeInput> & {
    documents(id: string, signal?: AbortSignal): Promise<s.KnowledgeDocument[]>;
    upload(id: string, file: File): Promise<s.KnowledgeDocument>;
    addText(id: string, doc: { title: string; content: string }): Promise<s.KnowledgeDocument>;
    removeDocument(id: string, docId: string): Promise<void>;
    documentUrl(id: string, docId: string): string;
  };
}
export interface KnowledgeManagerClient extends KnowledgeClient, ProviderListClient {}
export interface GraphClient {
  graphs: Crud<s.Graph, s.GraphInput> & {
    data(id: string, signal?: AbortSignal): Promise<s.GraphData>;
    upsertEntity(id: string, input: s.EntityInput): Promise<s.GraphEntity>;
    removeEntity(id: string, entityId: string): Promise<void>;
    addRelation(id: string, input: s.RelationInput): Promise<s.GraphRelation>;
    removeRelation(id: string, relationId: string): Promise<void>;
    import(id: string, file: File): Promise<s.GraphData>;
  };
}
export interface EvalClient {
  evals: Crud<s.EvalTask, s.EvalInput> & {
    cases(id: string, signal?: AbortSignal): Promise<s.EvalCase[]>;
    addCase(id: string, input: s.EvalCaseInput): Promise<s.EvalCase>;
    removeCase(id: string, caseId: string): Promise<void>;
    run(id: string): Promise<s.EvalTask>;
    /** Cancels a running task. Optional: the page offers "stop" only when the host implements it. / 可选；宿主实现后页面才显示“停止”。 */
    stop?(id: string): Promise<s.EvalTask>;
    results(id: string, signal?: AbortSignal): Promise<s.EvalResult[]>;
    review(id: string, caseId: string, review: s.EvalReview): Promise<s.EvalResult>;
    reportUrl(id: string): string;
  };
}
export interface EvalManagerClient extends EvalClient, AgentListClient {}
export interface McpClient {
  mcp: Crud<s.McpServer, s.McpInput> & { test(id: string): Promise<s.McpTest> };
}
export interface MemoryClient {
  memories: {
    list(agentId?: string, signal?: AbortSignal): Promise<s.Memory[]>;
    remove(id: string): Promise<void>;
  };
}
export interface MemoryManagerClient extends MemoryClient, AgentListClient {}
export interface AnalyticsClient {
  analytics: {
    failures(query: AnalyticsQuery, signal?: AbortSignal): Promise<s.FailureReport>;
    distill(query: AnalyticsQuery, signal?: AbortSignal): Promise<s.DistillReport>;
    cost(query: AnalyticsQuery, signal?: AbortSignal): Promise<s.CostReport>;
  };
}
export interface AnalyticsManagerClient extends AnalyticsClient, AgentListClient {}
export interface ManagementClient
  extends AgentToolsClient,
    ProviderClient,
    PluginClient,
    ToolCallClient,
    SkillClient,
    KnowledgeClient,
    GraphClient,
    EvalClient,
    McpClient,
    MemoryClient,
    AnalyticsClient {}
export type ManagementSurfaceClient =
  | AgentListClient
  | AgentManagerClient
  | AnalyticsClient
  | AnalyticsManagerClient
  | EvalClient
  | EvalManagerClient
  | GraphClient
  | KnowledgeClient
  | KnowledgeManagerClient
  | ManagementClient
  | McpClient
  | MemoryClient
  | MemoryManagerClient
  | PluginClient
  | PluginDebugClient
  | ProviderClient
  | ProviderListClient
  | SkillClient
  | ToolCallClient
  | ToolCatalogClient;

/** Public full-studio contract, composed from the three focused host surfaces. / 完整工坊契约由三个分区组合。 */
export interface StudioClient extends ConversationClient, SimulationClient, ManagementClient {}

export interface AnalyticsQuery {
  agentId?: string;
  days: number;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
async function errorOf(response: Response) {
  const text = await response.text();
  try {
    const body = JSON.parse(text);
    if (typeof body.error === 'string') return body.error;
    if (Array.isArray(body.detail)) return body.detail.map((d: { msg?: string }) => d.msg).join('；');
    if (typeof body.detail === 'string') return body.detail;
  } catch {
    /* not JSON */
  }
  return text || response.statusText;
}

async function consumeSse(
  body: ReadableStream<Uint8Array>,
  onData: (data: string) => void,
  signal: AbortSignal,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
      let boundary = buffer.indexOf('\n\n');
      while (boundary >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = block
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (data) onData(data);
        boundary = buffer.indexOf('\n\n');
      }
    }
  } finally {
    try {
      await reader.cancel();
    } finally {
      reader.releaseLock();
    }
  }
}

/**
 * Event-stream reconnect delay after `failures` consecutive failures: 1 s doubling to 30 s, with ±20% jitter so many
 * open views do not retry in lockstep. It never gives up; a successful connection resets the count.
 * 事件流连续失败后的重连间隔：从 1 秒翻倍至 30 秒，加 ±20% 抖动避免多个视图同步重试；不放弃，连接成功后重置。
 */
function reconnectDelay(failures: number, random = Math.random) {
  return Math.min(1000 * 2 ** Math.min(failures, 5), 30_000) * (0.8 + random() * 0.4);
}
function retryDelay(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener('abort', finish, { once: true });
  });
}

export interface HttpClientOptions {
  /** API prefix, default `/api`. */
  base?: string;
  /** Extra headers for every request (auth tokens, tenant ids). / 附加请求头，例如鉴权。 */
  headers?: () => Record<string, string>;
  credentials?: RequestCredentials;
  fetch?: typeof fetch;
}
const catalogSchema = z.object({
  agents: z.array(z.object({ id: z.string(), name: z.string(), avatar: z.string().optional() })),
  defaultAgentId: z.string(),
  create: z.boolean(),
  createSimulation: z.boolean(),
});
const resultSchema = z.object({
  events: z.array(eventSchema).optional(),
  resource: z
    .object({
      kind: z.enum(['conversation', 'simulation']),
      scope: z.object({
        key: z.string(),
        shortcut: z
          .object({ shortcut_key: z.string(), context: z.record(z.string(), z.unknown()) })
          .optional(),
      }),
      id: z.string(),
    })
    .optional(),
  preview: z.object({ messages: z.number(), branches: z.number(), sessions: z.number() }).optional(),
  grants: z.array(grantSchema).optional(),
});

export function createHttpClient(options: HttpClientOptions = {}): StudioClient {
  const base = options.base ?? '/api';
  const doFetch = options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  async function call<T>(
    method: string,
    path: string,
    schema: z.ZodType<T> | null,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const form = body instanceof FormData;
    const response = await doFetch(base + path, {
      method,
      headers: {
        ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers?.(),
      },
      body: body === undefined ? undefined : form ? body : JSON.stringify(body),
      signal,
      credentials: options.credentials ?? 'same-origin',
    });
    if (!response.ok) throw new HttpError(response.status, await errorOf(response));
    if (!schema || response.status === 204) return undefined as T;
    return schema.parse(await response.json());
  }
  const fileForm = (file: File) => {
    const f = new FormData();
    f.append('file', file);
    return f;
  };
  function crud<T, I>(path: string, schema: z.ZodType<T>): Crud<T, I> {
    return {
      list: (signal) => call('GET', path, z.array(schema), undefined, signal),
      get: (id, signal) => call('GET', `${path}/${encodeURIComponent(id)}`, schema, undefined, signal),
      create: (input) => call('POST', path, schema, input),
      update: (id, input) => call('PUT', `${path}/${encodeURIComponent(id)}`, schema, input),
      remove: (id) => call('DELETE', `${path}/${encodeURIComponent(id)}`, null),
    };
  }
  const enc = encodeURIComponent;
  const analyticsQuery = (q: AnalyticsQuery) =>
    new URLSearchParams({ days: String(q.days), ...(q.agentId ? { agentId: q.agentId } : {}) }).toString();
  const scopeQuery = (scope: Scope) => enc(JSON.stringify(scope));
  const resourcePath = (r: Resource) => `/${r.kind}/${enc(r.id)}?scope=${scopeQuery(r.scope)}`;
  async function summarize(
    r: Resource,
    body: { model: string; prompt: string },
    onText: (delta: string) => void,
    signal?: AbortSignal,
  ) {
    const response = await doFetch(`${base}/conversation/${enc(r.id)}/summary?scope=${scopeQuery(r.scope)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...options.headers?.() },
      body: JSON.stringify(body),
      signal,
      credentials: options.credentials ?? 'same-origin',
    });
    if (!response.ok) throw new HttpError(response.status, await errorOf(response));
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    try {
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) onText(chunk.value);
    } finally {
      try {
        await reader.cancel();
      } finally {
        reader.releaseLock();
      }
    }
  }
  return {
    summarize,
    // ----- conversations & simulations -----
    catalog: (scope, signal) =>
      call('GET', `/catalog?scope=${scopeQuery(scope)}`, catalogSchema, undefined, signal),
    list: (kind, scope, filter, signal) =>
      call(
        'GET',
        `/${kind}?scope=${scopeQuery(scope)}&filter=${enc(JSON.stringify(filter))}`,
        z.array(metaSchema),
        undefined,
        signal,
      ),
    snapshot: (r, signal) => call('GET', resourcePath(r), snapshotSchema, undefined, signal),
    subscribe: (r, receive, reconnect, error) => {
      const controller = new AbortController();
      let stopped = false;
      let failures = 0;
      const connect = async () => {
        while (!stopped) {
          try {
            const response = await doFetch(base + resourcePath(r) + '&events=1', {
              headers: options.headers?.(),
              signal: controller.signal,
              credentials: options.credentials ?? 'same-origin',
            });
            if (!response.ok) throw new HttpError(response.status, await errorOf(response));
            if (!response.body) throw new Error('事件流响应没有 body');
            failures = 0;
            reconnect();
            await consumeSse(
              response.body,
              (data) => receive(eventSchema.parse(JSON.parse(data))),
              controller.signal,
            );
            if (!stopped) throw new Error('连接已结束');
          } catch (err) {
            if (stopped || controller.signal.aborted) return;
            error(err instanceof Error ? err : new Error(String(err)));
            await retryDelay(reconnectDelay(failures++), controller.signal);
          }
        }
      };
      void connect();
      return () => {
        stopped = true;
        controller.abort();
      };
    },
    command: (r, command) => call('POST', resourcePath(r), resultSchema, command),
    create: (scope, agentId) => call('POST', '/conversation', metaSchema, { scope, agentId }),
    saveSimulation: (scope, definition, id) =>
      call('POST', '/simulation', metaSchema, { scope, definition, id }),
    upload: async (r, file, signal) =>
      call(
        'POST',
        `/conversation/${enc(r.id)}/attachments?scope=${scopeQuery(r.scope)}`,
        attachmentSchema,
        fileForm(file),
        signal,
      ),
    // ----- management -----
    providers: {
      ...crud('/providers', s.providerSchema),
      test: (input) => call('POST', '/providers/test', s.providerTestSchema, input),
    },
    plugins: (signal) => call('GET', '/plugins', z.array(s.pluginInfoSchema), undefined, signal),
    agents: {
      ...crud('/agents', s.agentSchema),
      validate: (input) => call('POST', '/agents/validate', s.validationSchema, input),
      tools: (id, signal) =>
        call('GET', `/agents/${enc(id)}/tools`, z.array(s.toolDeclarationSchema), undefined, signal),
      exportUrl: (id) => `${base}/agents/${enc(id)}/export`,
    },
    toolCalls: {
      start: (input) => call('POST', '/plugins/tool-calls', s.toolCallSchema, input),
      get: (id, signal) => call('GET', `/plugins/tool-calls/${enc(id)}`, s.toolCallSchema, undefined, signal),
      list: (plugin, tool, signal) =>
        call(
          'GET',
          `/plugins/${enc(plugin)}/tools/${enc(tool)}/calls`,
          z.array(s.toolCallSchema),
          undefined,
          signal,
        ),
      reply: (id, body) => call('POST', `/plugins/tool-calls/${enc(id)}/reply`, s.toolCallSchema, body),
      stop: (id) => call('POST', `/plugins/tool-calls/${enc(id)}/stop`, s.toolCallSchema, {}),
    },
    skills: {
      ...crud('/skills', s.skillSchema),
      import: (file) => call('POST', '/skills/import', s.skillSchema, fileForm(file)),
    },
    knowledge: {
      ...crud('/knowledge', s.knowledgeSchema),
      documents: (id, signal) =>
        call('GET', `/knowledge/${enc(id)}/documents`, z.array(s.knowledgeDocumentSchema), undefined, signal),
      upload: (id, file) =>
        call('POST', `/knowledge/${enc(id)}/documents`, s.knowledgeDocumentSchema, fileForm(file)),
      addText: (id, doc) => call('POST', `/knowledge/${enc(id)}/documents`, s.knowledgeDocumentSchema, doc),
      removeDocument: (id, docId) => call('DELETE', `/knowledge/${enc(id)}/documents/${enc(docId)}`, null),
      documentUrl: (id, docId) => `${base}/knowledge/${enc(id)}/documents/${enc(docId)}`,
    },
    graphs: {
      ...crud('/graphs', s.graphSchema),
      data: (id, signal) => call('GET', `/graphs/${enc(id)}/data`, s.graphDataSchema, undefined, signal),
      upsertEntity: (id, input) => call('POST', `/graphs/${enc(id)}/entities`, s.entitySchema, input),
      removeEntity: (id, entityId) => call('DELETE', `/graphs/${enc(id)}/entities/${enc(entityId)}`, null),
      addRelation: (id, input) => call('POST', `/graphs/${enc(id)}/relations`, s.relationSchema, input),
      removeRelation: (id, relationId) =>
        call('DELETE', `/graphs/${enc(id)}/relations/${enc(relationId)}`, null),
      import: (id, file) => call('POST', `/graphs/${enc(id)}/import`, s.graphDataSchema, fileForm(file)),
    },
    evals: {
      ...crud('/evals', s.evalSchema),
      cases: (id, signal) =>
        call('GET', `/evals/${enc(id)}/cases`, z.array(s.evalCaseSchema), undefined, signal),
      addCase: (id, input) => call('POST', `/evals/${enc(id)}/cases`, s.evalCaseSchema, input),
      removeCase: (id, caseId) => call('DELETE', `/evals/${enc(id)}/cases/${enc(caseId)}`, null),
      run: (id) => call('POST', `/evals/${enc(id)}/run`, s.evalSchema, {}),
      stop: (id) => call('POST', `/evals/${enc(id)}/stop`, s.evalSchema, {}),
      results: (id, signal) =>
        call('GET', `/evals/${enc(id)}/results`, z.array(s.evalResultSchema), undefined, signal),
      review: (id, caseId, review) =>
        call('PUT', `/evals/${enc(id)}/results/${enc(caseId)}`, s.evalResultSchema, review),
      reportUrl: (id) => `${base}/evals/${enc(id)}/report`,
    },
    mcp: {
      ...crud('/mcp', s.mcpSchema),
      test: (id) => call('POST', `/mcp/${enc(id)}/test`, s.mcpTestSchema, {}),
    },
    memories: {
      list: (agentId, signal) =>
        call(
          'GET',
          `/memories${agentId ? `?agentId=${enc(agentId)}` : ''}`,
          z.array(s.memorySchema),
          undefined,
          signal,
        ),
      remove: (id) => call('DELETE', `/memories/${enc(id)}`, null),
    },
    analytics: {
      failures: (q, signal) =>
        call('GET', `/analytics/failures?${analyticsQuery(q)}`, s.failureReportSchema, undefined, signal),
      distill: (q, signal) =>
        call('GET', `/analytics/distill?${analyticsQuery(q)}`, s.distillReportSchema, undefined, signal),
      cost: (q, signal) =>
        call('GET', `/analytics/cost?${analyticsQuery(q)}`, s.costReportSchema, undefined, signal),
    },
  };
}
