import { z } from 'zod';
import type { HttpClientOptions } from './client';

export const taskStatus = z.enum([
  'draft',
  'ready',
  'running',
  'submitted',
  'verifying',
  'accepted',
  'blocked',
  'failed',
  'cancel_requested',
  'cancelled',
  'superseded',
]);
const artifact = z
  .object({
    artifact_id: z.string(),
    media_type: z.string(),
    size: z.number(),
    content_hash: z.string(),
    producer_task_id: z.string(),
    producer_attempt_id: z.string(),
  })
  .passthrough();
const constraint = z
  .object({
    constraint_id: z.string(),
    text: z.string(),
    kind: z.string(),
    values: z.array(z.string()),
  })
  .passthrough();
const requirement = z
  .object({
    requirement_id: z.string(),
    revision: z.number(),
    source_text: z.string(),
    constraints: z.array(constraint),
  })
  .passthrough();
export const taskSchema = z
  .object({
    contract: z
      .object({
        task_id: z.string(),
        agent_name: z.string(),
        objective: z.string(),
        parent_task_id: z.string().nullable(),
        requirements: z.array(z.object({ requirement_id: z.string(), revision: z.number() }).passthrough()),
        output_schema: z.record(z.string(), z.unknown()),
        constraints: z.array(constraint),
        checks: z.array(
          z.object({ verifier_id: z.string(), rule: z.record(z.string(), z.unknown()) }).passthrough(),
        ),
        policy: z.object({ required_input_bytes: z.number() }).passthrough(),
      })
      .passthrough(),
    purpose: z.enum(['discussion', 'engineering']),
    status: taskStatus,
    state_version: z.number(),
    current: z.boolean(),
    reason: z.string(),
    requirements: z.array(requirement),
    latest_requirements: z.array(requirement),
    attempts: z.array(
      z
        .object({
          attempt_id: z.string(),
          run_id: z.string(),
          session_id: z.string(),
          settlement: z.enum(['known', 'outcome_unknown']),
          error: z.string(),
          result: z
            .object({
              output: z.unknown(),
              artifacts: z.array(artifact),
              completed_requirements: z.array(z.string()),
              unfulfilled_requirements: z.array(z.string()),
            })
            .passthrough()
            .nullable(),
          verifications: z.array(
            z.object({ check_id: z.string(), passed: z.boolean(), detail: z.string() }).passthrough(),
          ),
        })
        .passthrough(),
    ),
  })
  .passthrough();
export const taskEventSchema = z.object({
  task_id: z.string(),
  sequence: z.number(),
  state_version: z.number(),
  status: taskStatus,
  reason: z.string(),
});
export type ProjectTask = z.infer<typeof taskSchema>;
export type ProjectEvent = z.infer<typeof taskEventSchema>;
export type TaskStatus = ProjectTask['status'];
export const taskLabels: Record<TaskStatus, string> = {
  draft: '草稿',
  ready: '等待执行',
  running: '执行中',
  submitted: '候选已提交 · 待验收',
  verifying: '独立验收中',
  accepted: '已配置验收通过',
  blocked: '需要核对',
  failed: '失败',
  cancel_requested: '已请求取消 · 等待结算',
  cancelled: '已取消',
  superseded: '需求已失效',
};
/** Engine reason codes shown in Chinese; free-text reasons pass through. / 引擎原因码的中文展示，自由文本原样显示。 */
export const taskReasons: Record<string, string> = {
  submitted: '已提交',
  claimed: '已领取执行',
  dependencies_accepted: '前置任务均已验收',
  result_submitted: '候选结果已提交',
  verification_started: '开始独立验收',
  verified: '验收检查全部通过',
  verification_rejected: '验收检查未通过',
  verification_rejected_with_effects: '验收未通过，且已产生外部效果',
  requirement_revision_changed: '需求已发布新版本',
  cancelled_before_execution: '执行前已取消',
  execution_cancelled: '执行中已取消',
  execution_timeout_seconds: '执行超时',
  outcome_unknown: '执行结果未知，需要核对',
};
export const settlementLabels: Record<'known' | 'outcome_unknown', string> = {
  known: '效果已确定',
  outcome_unknown: '效果未知，需要核对',
};
export function reasonText(reason: string) {
  return taskReasons[reason] ?? reason;
}
/** Short form of a long identifier. / 长标识的缩写。 */
export function shortId(id: string) {
  return id.length > 16 ? id.slice(0, 12) + '…' : id;
}
export function taskLabel(task: ProjectTask) {
  if (task.purpose === 'discussion' && task.status === 'accepted') return '讨论格式已检查 · 非工程交付验收';
  return !task.current && task.status === 'accepted'
    ? '历史版本已验收 · 不代表当前交付'
    : taskLabels[task.status];
}
export function mergeTasks(previous: ProjectTask[], incoming: ProjectTask[]) {
  return incoming.map((task) => {
    const old = previous.find((t) => t.contract.task_id === task.contract.task_id);
    if (!old) return task;
    const newest = old.state_version > task.state_version ? old : task;
    const revisions = new Map(old.latest_requirements.map((r) => [r.requirement_id, r]));
    for (const ref of task.latest_requirements) {
      if ((revisions.get(ref.requirement_id)?.revision ?? 0) < ref.revision)
        revisions.set(ref.requirement_id, ref);
    }
    return { ...newest, current: old.current && task.current, latest_requirements: [...revisions.values()] };
  });
}
export function taskTree(tasks: ProjectTask[]) {
  const seen = new Set<string>();
  const rows: { task: ProjectTask; depth: number }[] = [];
  function visit(task: ProjectTask, depth: number) {
    if (seen.has(task.contract.task_id)) return;
    seen.add(task.contract.task_id);
    rows.push({ task, depth });
    for (const child of tasks.filter((t) => t.contract.parent_task_id === task.contract.task_id))
      visit(child, depth + 1);
  }
  for (const task of tasks.filter((t) => !t.contract.parent_task_id)) visit(task, 0);
  for (const task of tasks) if (!seen.has(task.contract.task_id)) visit(task, 0);
  return rows;
}
export function mergeTaskEvents(previous: ProjectEvent[], incoming: ProjectEvent[], taskId: string) {
  const entries = new Map(previous.filter((e) => e.task_id === taskId).map((e) => [e.sequence, e]));
  for (const event of incoming) if (event.task_id === taskId) entries.set(event.sequence, event);
  return [...entries.values()].sort((a, b) => a.sequence - b.sequence);
}
export class TaskRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(`${code}: ${message}`);
  }
}
export function createTaskClient(options: HttpClientOptions = {}) {
  const base = (options.base ?? '/api') + '/tasks';
  const fetcher = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  async function request(path: string, body?: unknown, signal?: AbortSignal) {
    const response = await fetcher(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      signal,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...options.headers?.(),
      },
      credentials: options.credentials ?? 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const value = await response.json();
      throw new TaskRequestError(
        response.status,
        value.code ?? `http_${response.status}`,
        value.error ?? value.detail ?? response.statusText,
      );
    }
    return response;
  }
  return {
    session: async () => {
      await request('/session', {});
    },
    health: async (signal?: AbortSignal) =>
      z
        .object({ running: z.boolean(), error: z.string() })
        .parse(await (await request('/health', undefined, signal)).json()),
    list: async (signal?: AbortSignal) =>
      z.array(taskSchema).parse(await (await request('', undefined, signal)).json()),
    create: async (body: unknown) => taskSchema.parse(await (await request('', body)).json()),
    cancel: async (id: string, expected_version: number) =>
      taskSchema.parse(
        await (
          await request(`/${encodeURIComponent(id)}/cancel`, { expected_version, reason: '用户明确请求取消' })
        ).json(),
      ),
    revise: async (id: string, expected_revision: number, source_text: string) => {
      await request(`/${encodeURIComponent(id)}/revision`, { expected_revision, source_text });
    },
    events: async (id: string, after: number, signal?: AbortSignal) =>
      z
        .array(taskEventSchema)
        .parse(
          await (
            await request(`/${encodeURIComponent(id)}/events?after_sequence=${after}`, undefined, signal)
          ).json(),
        ),
    artifact: async (id: string, artifactId: string) =>
      (await request(`/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(artifactId)}`)).text(),
  };
}
export type TaskClient = ReturnType<typeof createTaskClient>;
