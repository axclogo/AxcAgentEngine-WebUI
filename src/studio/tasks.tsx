import * as React from 'react';
import { useStudio } from '../provider';
import { useAgents } from './agents';
import { Page, PageHeader, PageBody } from './page';
import { Button, CopyButton, Input, Textarea } from '../ui/primitives';
import {
  mergeTasks,
  mergeTaskEvents,
  taskLabel,
  reasonText,
  settlementLabels,
  shortId,
  taskTree,
  TaskRequestError,
  type ProjectTask,
  type ProjectEvent,
  type TaskClient,
} from '../tasks';

const storageKey = 'axc-engine-task-draft-v1';
const blank = () => ({
  idempotency_key: crypto.randomUUID(),
  agent_id: '',
  collaborators: '',
  source_text: '',
  objective: '',
  schema: '{"type":"integer"}',
  verifier_id: 'expected_result',
  rule: '{"expected":42}',
  required_input_bytes: 64000,
  requirement_task_id: null as string | null,
  requirement_revision: null as number | null,
  constraints: [] as ProjectTask['requirements'][number]['constraints'],
  attempted: false,
});
type Draft = ReturnType<typeof blank>;
function loadDraft(): Draft {
  const saved = sessionStorage.getItem(storageKey);
  return saved ? JSON.parse(saved) : blank();
}
function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function TaskManager() {
  const { client } = useStudio();
  return client.tasks ? <TaskWorkspace api={client.tasks} /> : <p role="alert">宿主未提供新版任务服务</p>;
}
export function TaskWorkspace({ api }: { api: TaskClient }) {
  const agents = useAgents();
  const [tasks, setTasks] = React.useState<ProjectTask[]>([]);
  const [selected, select] = React.useState('');
  const [events, setEvents] = React.useState<Record<string, ProjectEvent[]>>({});
  const cursors = React.useRef<Record<string, number>>({});
  const [draft, setDraft] = React.useState(loadDraft);
  const [loading, setLoading] = React.useState(true);
  const [connection, setConnection] = React.useState('正在连接');
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const inFlight = React.useRef(false);
  const [revision, setRevision] = React.useState('');
  React.useEffect(() => {
    setRevision('');
  }, [selected]);
  const [preview, setPreview] = React.useState('');
  const [workerError, setWorkerError] = React.useState('');
  React.useEffect(() => {
    sessionStorage.setItem(storageKey, JSON.stringify(draft));
  }, [draft]);
  React.useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let sessionReady = false;
    async function poll() {
      try {
        if (!sessionReady) {
          await api.session();
          sessionReady = true;
        }
        const [rows, health] = await Promise.all([api.list(abort.signal), api.health(abort.signal)]);
        if (abort.signal.aborted) return;
        setTasks((old) => mergeTasks(old, rows));
        setWorkerError(health.error);
        for (const row of rows) {
          const id = row.contract.task_id;
          const next = await api.events(id, cursors.current[id] ?? 0, abort.signal);
          if (abort.signal.aborted) return;
          setEvents((old) => ({ ...old, [id]: mergeTaskEvents(old[id] ?? [], next, id) }));
          cursors.current[id] = Math.max(cursors.current[id] ?? 0, ...next.map((e) => e.sequence));
        }
        setConnection('已连接 · 按任务序号续读');
        setLoading(false);
      } catch (e) {
        if (abort.signal.aborted) return;
        if (e instanceof TaskRequestError && e.status === 401) sessionReady = false;
        setConnection(`连接失败，正在重连：${message(e)}`);
        setLoading(false);
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(poll, 1000);
      }
    }
    void poll();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [api]);
  async function action(work: () => Promise<unknown>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(`${message(e)}。状态将重新读取，请勿盲目重试。`);
    } finally {
      try {
        const rows = await api.list();
        setTasks((old) => mergeTasks(old, rows));
      } catch (e) {
        setConnection(`连接失败：${message(e)}`);
      }
      inFlight.current = false;
      setBusy(false);
    }
  }
  async function submit() {
    const body = {
      requirement_task_id: draft.requirement_task_id,
      requirement_revision: draft.requirement_revision,
      constraints: draft.constraints,
      idempotency_key: draft.idempotency_key,
      agent_id: draft.agent_id,
      collaborators: draft.collaborators
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      source_text: draft.source_text,
      objective: draft.objective,
      output_schema: JSON.parse(draft.schema),
      verifier_id: draft.verifier_id,
      rule: JSON.parse(draft.rule),
      policy: { required_input_bytes: draft.required_input_bytes },
    };
    const saved = { ...draft, attempted: true };
    sessionStorage.setItem(storageKey, JSON.stringify(saved));
    setDraft(saved);
    const result = await api.create(body);
    select(result.contract.task_id);
  }
  function nextRevision(task: ProjectTask) {
    const latest = task.latest_requirements[0],
      check = task.contract.checks[0];
    const collaborators =
      task.contract.constraints.find((c) => c.constraint_id === 'host.execution_agents')?.values ?? [];
    setDraft({
      ...blank(),
      agent_id: task.contract.agent_name,
      collaborators: collaborators.join(','),
      source_text: latest.source_text,
      objective: '',
      schema: JSON.stringify(task.contract.output_schema),
      verifier_id: check.verifier_id,
      rule: '',
      constraints: latest.constraints,
      requirement_task_id: task.contract.task_id,
      requirement_revision: latest.revision,
      required_input_bytes: task.contract.policy.required_input_bytes,
    });
    select('');
  }
  const task = tasks.find((t) => t.contract.task_id === selected);
  const tree = taskTree(tasks);
  return (
    <Page>
      <PageHeader
        title="工程任务"
        description="原始需求 → 任务契约 → Agent 协作 → 独立验收。聊天完成不代表任务通过。"
      />
      <PageBody>
        <div className="space-y-4 p-5">
          <p role="status">{connection}</p>
          {workerError && <p role="alert">{workerError}</p>}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <details open={!selected}>
            <summary>创建工程任务</summary>
            {draft.requirement_task_id && (
              <p>使用已发布需求 v{draft.requirement_revision}；请重新填写任务目标与独立验收规则。</p>
            )}
            <form
              className="mt-3 grid gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                void action(submit);
              }}
            >
              <fieldset disabled={busy || draft.attempted} className="grid gap-3">
                <label>
                  执行 Agent
                  <select
                    aria-label="执行 Agent"
                    className="ml-2 border p-1"
                    value={draft.agent_id}
                    onChange={(e) => setDraft({ ...draft, agent_id: e.target.value })}
                    required
                  >
                    <option value="">请选择</option>
                    {agents.data?.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  协作 Agent ID（逗号分隔）
                  <Input
                    value={draft.collaborators}
                    onChange={(e) => setDraft({ ...draft, collaborators: e.target.value })}
                  />
                </label>
                <label>
                  原始需求
                  <Textarea
                    required
                    readOnly={!!draft.requirement_task_id}
                    value={draft.source_text}
                    onChange={(e) => setDraft({ ...draft, source_text: e.target.value })}
                  />
                </label>
                <label>
                  任务目标
                  <Textarea
                    required
                    value={draft.objective}
                    onChange={(e) => setDraft({ ...draft, objective: e.target.value })}
                  />
                </label>
                <label>
                  输出 JSON Schema
                  <Textarea
                    required
                    value={draft.schema}
                    onChange={(e) => setDraft({ ...draft, schema: e.target.value })}
                  />
                </label>
                <label>
                  独立验收器
                  <select
                    aria-label="独立验收器"
                    value={draft.verifier_id}
                    onChange={(e) => setDraft({ ...draft, verifier_id: e.target.value })}
                  >
                    <option value="expected_result">预期业务结果</option>
                    <option value="python_function">纯算术 Python 函数用例</option>
                  </select>
                </label>
                <label>
                  验收规则 JSON
                  <Textarea
                    required
                    value={draft.rule}
                    onChange={(e) => setDraft({ ...draft, rule: e.target.value })}
                  />
                </label>
                <p className="text-sm text-muted-foreground">
                  函数验收规则：function 为函数名，cases 为 args / expected
                  用例。产物仅支持一个纯函数及整数加减乘；不会执行任意 Python。
                </p>
                <label>
                  必需输入预算（UTF-8 字节）
                  <Input
                    type="number"
                    min="1"
                    value={draft.required_input_bytes}
                    onChange={(e) => setDraft({ ...draft, required_input_bytes: Number(e.target.value) })}
                  />
                </label>
              </fieldset>
              <p className="break-all text-xs">
                提交键：{draft.idempotency_key}。网络重发保留此键；只有“新建另一任务”生成新键。
              </p>
              <div className="flex gap-2">
                <Button disabled={busy || !!workerError} type="submit">
                  {draft.attempted ? '核对 / 重发同一提交' : '提交工程任务'}
                </Button>
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setDraft(blank());
                    select('');
                  }}
                >
                  新建另一任务
                </Button>
              </div>
            </form>
          </details>
          {loading ? <p>正在加载任务…</p> : !tasks.length && <p>暂无工程任务。普通聊天不会创建任务。</p>}
          <ul aria-label="任务树" className="space-y-2">
            {tree.map(({ task: t, depth }) => (
              <li key={t.contract.task_id} style={{ marginLeft: Math.min(depth, 8) * 20 }}>
                <button
                  className="w-full rounded border p-3 text-left"
                  onClick={() => {
                    select(t.contract.task_id);
                    setPreview('');
                  }}
                >
                  <span>{t.contract.objective}</span> · <strong>{taskLabel(t)}</strong>
                  <span className="block break-all text-xs">
                    <span title={t.contract.task_id}>{shortId(t.contract.task_id)}</span> · v{t.state_version}{' '}
                    · 需求 {t.contract.requirements.map((r) => r.revision).join(', ')}
                    {!t.current && ' · 历史需求'}
                    {t.contract.parent_task_id && (
                      <span title={t.contract.parent_task_id}>
                        {' '}
                        · 父任务 {shortId(t.contract.parent_task_id)}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {task && (
            <section aria-label="任务详情" className="space-y-3 rounded border p-4">
              <h2>{taskLabel(task)}</h2>
              <p>{reasonText(task.reason)}</p>
              <IdLine label="任务 ID" id={task.contract.task_id} />
              {task.status === 'accepted' && task.purpose === 'engineering' && (
                <p>通过范围以已配置检查为准；未覆盖的原始要求、协作过程和报告真实性仍需独立核验。</p>
              )}
              {task.status === 'blocked' && (
                <p role="alert">
                  需要核对实际效果；禁止直接重跑。请由授权宿主操作员先核对后代，再核对父任务。本页面不提供无条件继续。
                </p>
              )}
              <h3>原始需求与使用版本</h3>
              {task.requirements.map((r) => (
                <pre key={r.requirement_id} className="whitespace-pre-wrap">
                  v{r.revision} {r.source_text}
                </pre>
              ))}
              {!['accepted', 'failed', 'blocked', 'cancelled', 'superseded', 'cancel_requested'].includes(
                task.status,
              ) && (
                <Button
                  disabled={busy}
                  onClick={() =>
                    void action(async () => {
                      await api.cancel(selected, task.state_version);
                    })
                  }
                >
                  请求取消
                </Button>
              )}
              {!task.contract.parent_task_id && (
                <div>
                  <label>
                    发布新版本需求
                    <Textarea value={revision} onChange={(e) => setRevision(e.target.value)} />
                  </label>
                  <Button
                    disabled={busy || !revision.trim()}
                    onClick={() =>
                      void action(() => api.revise(selected, task.latest_requirements[0].revision, revision))
                    }
                  >
                    发布需求新版本
                  </Button>
                </div>
              )}
              {task.purpose === 'engineering' &&
                !task.contract.parent_task_id &&
                task.latest_requirements[0].revision > task.requirements[0].revision &&
                task.status !== 'blocked' && (
                  <Button disabled={busy} onClick={() => nextRevision(task)}>
                    为新版需求创建交付任务
                  </Button>
                )}
              <details>
                <summary>不可变任务契约与约束</summary>
                <pre className="whitespace-pre-wrap break-all">{JSON.stringify(task.contract, null, 2)}</pre>
              </details>
              {task.attempts.map((a) => (
                <div key={a.attempt_id} className="space-y-2 border-t pt-3">
                  <div className="text-xs">
                    <IdLine label="attempt_id" id={a.attempt_id} />
                    <IdLine label="run_id" id={a.run_id} />
                    <IdLine label="session_id" id={a.session_id} />
                  </div>
                  <p>
                    效果结算：{settlementLabels[a.settlement]} {a.error}
                  </p>
                  {a.result && (
                    <section aria-label="候选需求交代">
                      <p>Agent 声称完成：{a.result.completed_requirements.map(shortId).join(', ') || '无'}</p>
                      <p>
                        Agent 报告未完成：{a.result.unfulfilled_requirements.map(shortId).join(', ') || '无'}
                      </p>
                      <p>这些是候选声明；是否通过仍以独立验收记录为准。</p>
                    </section>
                  )}
                  <h3>结构化候选结果</h3>
                  <pre className="whitespace-pre-wrap break-all">
                    {JSON.stringify(a.result?.output, null, 2)}
                  </pre>
                  <details>
                    <summary>完整候选、产物来源与验收证据</summary>
                    <pre className="whitespace-pre-wrap break-all">
                      {JSON.stringify({ result: a.result, verifications: a.verifications }, null, 2)}
                    </pre>
                  </details>
                  <h3>独立验收记录</h3>
                  {a.verifications.map((v) => (
                    <p key={v.check_id}>
                      {v.passed ? '通过' : '拒绝'}：{v.detail}
                    </p>
                  ))}
                  {a.result?.artifacts.map((ref) => (
                    <Button
                      key={ref.artifact_id}
                      disabled={busy}
                      onClick={() =>
                        void action(async () => {
                          setPreview(await api.artifact(selected, ref.artifact_id));
                        })
                      }
                    >
                      查看产物 {ref.artifact_id.slice(0, 12)} · {ref.size} 字节
                    </Button>
                  ))}
                </div>
              ))}
              {preview && (
                <pre aria-label="产物预览" className="whitespace-pre-wrap break-all">
                  {preview}
                </pre>
              )}
              <details>
                <summary>任务事件（按本任务 sequence 去重）</summary>
                {(events[selected] ?? []).map((e) => (
                  <p key={e.sequence}>
                    {e.sequence} · {e.status} · {reasonText(e.reason)}
                  </p>
                ))}
              </details>
            </section>
          )}
        </div>
      </PageBody>
    </Page>
  );
}
/** Shortened identifier with full value on hover and a copy button. / 缩写标识，悬停看全值并可复制。 */
function IdLine({ label, id }: { label: string; id: string }) {
  return (
    <p className="flex items-center gap-1 text-xs text-muted-foreground">
      {label}：<span title={id}>{shortId(id)}</span>
      <CopyButton text={id} label={`复制${label}`} />
    </p>
  );
}
