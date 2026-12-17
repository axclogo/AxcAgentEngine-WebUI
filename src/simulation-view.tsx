import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Checkbox,
  Empty,
  Form,
  Input,
  Modal,
  Select,
  Space,
  TabPane,
  Tabs,
  Tag,
  TextArea,
  Typography,
} from '@douyinfe/semi-ui';
import type { TagColor } from '@douyinfe/semi-ui/lib/es/tag/interface';
import {
  IconArrowLeft,
  IconComment,
  IconDelete,
  IconEdit,
  IconFile,
  IconOrderedList,
  IconPause,
  IconPlay,
  IconPlus,
  IconRefresh,
  IconStop,
} from '@douyinfe/semi-icons';
import { BaseTable, type TableColumn, type TableAction } from '@axclogo/uikit/table';
import { Dialog, notify } from '@axclogo/uikit/feedback';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/condition/styles.css';
import '@axclogo/uikit/feedback/styles.css';
import '@axclogo/uikit/list/styles.css';
import {
  definitionSchema,
  modes,
  resourceKey,
  scopeKey,
  type Scope,
  type SimulationClient,
  type SimulationDefinition,
  type Meta,
  type Filter,
  type Command,
  type Message,
} from './core';
import { useResource, errorText } from './state';
import { HostMarkdown } from './host-markdown';
import { modeLabel, modeLabels, phaseLabel, statusLabel } from './labels';
import { useStudio } from './provider';
import { Page, PageBody, PageHeader, LoadState, SearchBox, formatTime } from './studio/page';
import { keys } from './query-keys';
import './simulation-view.css';

export interface SimulationDetailProps {
  scope: Scope;
  taskId: string;
  readOnly?: boolean;
  onBack?: () => void;
}
const tone = (s: string): TagColor =>
  s === 'failed' ? 'red' : s === 'running' || s === 'completed' ? 'blue' : s === 'idle' ? 'grey' : 'orange';
// Semi palette tokens, so speaker colours follow dark mode. / 用 Semi 色板变量，随暗色模式切换。
const SPEAKER = ['teal', 'indigo', 'orange', 'purple', 'cyan', 'pink'].map(
  (c) => `rgba(var(--semi-${c}-6), 1)`,
);

/** Semi Select ignores aria-label and only forwards aria-labelledby. / Semi Select 只透传 aria-labelledby。 */
function LabelledSelect({
  label,
  value,
  onSelect,
  options,
  id,
  className,
}: {
  label: string;
  value: string;
  onSelect: (v: string) => void;
  options: { value: string; label: string }[];
  id?: string;
  className?: string;
}) {
  const labelId = React.useId();
  return (
    <>
      <span id={labelId} hidden>
        {label}
      </span>
      <Select
        id={id}
        aria-labelledby={labelId}
        className={className}
        value={value}
        optionList={options}
        // Controlled single Select reports onChange only after its close animation. / 受控单选用 onSelect 立即生效。
        onSelect={(v) => onSelect(String(v))}
      />
    </>
  );
}

/** Read-only or operable simulation detail; shared by the manager and standalone embeds. / 推演详情，管理页与独立嵌入共用。 */
export function SimulationDetail(props: SimulationDetailProps) {
  return (
    <Detail key={resourceKey({ kind: 'simulation', scope: props.scope, id: props.taskId })} {...props} />
  );
}
function useAgentNames(scope: Scope) {
  const { client } = useStudio<SimulationClient>();
  const catalog = useQuery({
    queryKey: keys.catalog(scopeKey(scope)),
    queryFn: ({ signal }) => client.catalog(scope, signal),
  });
  return (id: string) => catalog.data?.agents.find((a) => a.id === id)?.name ?? id;
}
function Detail({ scope, taskId, readOnly = false, onBack }: SimulationDetailProps) {
  const { client, renderMessage } = useStudio<SimulationClient>();
  const resource = React.useMemo(
    () => ({ kind: 'simulation' as const, scope, id: taskId }),
    [scope, taskId],
  );
  const {
    snapshot: s,
    error,
    busy,
    command,
  } = useResource(client, resource);
  const name = useAgentNames(scope);
  const [target, setTarget] = React.useState('all');
  const [question, setQuestion] = React.useState('');
  const [tab, setTab] = React.useState<'process' | 'report'>('process');
  // Command failures surface through useResource's error banner. / 命令失败由 useResource 的错误横幅展示。
  const act = (c: Command) => void command(c).catch(() => {});
  if (!s)
    return (
      <section className="axc-sim-loading">
        <Typography.Text role={error ? 'alert' : 'status'} type={error ? 'danger' : 'tertiary'}>
          {error || '正在读取推演…'}
        </Typography.Text>
        {onBack && (
          <Button size="small" onClick={onBack}>
            返回
          </Button>
        )}
      </section>
    );
  const d = s.meta.definition!;
  const participants = d.agents.map(name);
  const rounds = groupRounds(s.messages);
  const controls = (['start', 'pause', 'resume', 'stop'] as const).filter(
    (a) => !readOnly && s.meta.capabilities[a],
  );
  const icon = { start: <IconPlay aria-hidden />, pause: <IconPause aria-hidden />, resume: <IconPlay aria-hidden />, stop: <IconStop aria-hidden /> };
  return (
    <section className="axc-sim-detail" aria-label="推演详情">
      <header className="axc-sim-header">
        {onBack && (
          <Button theme="borderless" size="small" icon={<IconArrowLeft aria-hidden />} onClick={onBack}>
            返回
          </Button>
        )}
        <div className="axc-sim-header-title">
          <Typography.Title heading={5} ellipsis title={s.meta.title}>
            {s.meta.title}
          </Typography.Title>
          <Typography.Text type="tertiary" size="small" ellipsis>
            {modeLabel(d.mode)} · {participants.join('、')}
          </Typography.Text>
        </div>
        <span role="status">
          <Tag color={tone(s.meta.status)}>
            {statusLabel(s.meta.status)}
            {s.meta.round > 0 && ` · 第 ${s.meta.round} 轮`}
          </Tag>
        </span>
        {controls.map((a) => (
          <Button
            key={a}
            size="small"
            theme={a === 'start' ? 'solid' : 'light'}
            type={a === 'stop' ? 'danger' : 'primary'}
            icon={icon[a]}
            disabled={busy}
            onClick={() => act({ type: a })}
          >
            {{ start: '启动', pause: '暂停', resume: '恢复', stop: '停止' }[a]}
          </Button>
        ))}
      </header>
      {error && (
        <div role="alert" className="axc-sim-error">
          <Typography.Text type="danger">{error}</Typography.Text>
        </div>
      )}
      <div className="axc-sim-body">
        <Tabs
          className="axc-sim-tabs"
          activeKey={tab}
          onChange={(k) => setTab(k as 'process')}
          keepDOM
          tabPaneMotion={false}
          tabBarStyle={{ padding: '0 16px' }}
          contentStyle={{ flex: 1, minHeight: 0, padding: 0 }}
          aria-label="阅读视图"
          tabBarExtraContent={
            !readOnly &&
            s.meta.capabilities.report && (
              <Button
                theme="borderless"
                size="small"
                icon={s.report === null ? <IconFile aria-hidden /> : <IconRefresh aria-hidden />}
                disabled={busy}
                onClick={() =>
                  void command({ type: 'generateReport' })
                    .then(() => setTab('report'))
                    .catch(() => {})
                }
              >
                {s.report === null ? '生成报告' : '重新生成报告'}
              </Button>
            )
          }
        >
          <TabPane
            style={{ height: '100%' }}
            itemKey="process"
            tab={
              <span className="axc-sim-tab">
                <IconOrderedList aria-hidden size="small" />
                过程
              </span>
            }
          >
            <div className="axc-sim-pane" role="region" aria-label="推演事件流">
              <div className="axc-sim-column">
                {s.messages.length === 0 && (
                  <Empty
                    image={<IconComment aria-hidden size="extra-large" />}
                    title={s.meta.status === 'idle' ? '尚未开始' : '暂无事件'}
                    description={
                      s.meta.status === 'idle'
                        ? '启动后，参与者的发言和系统进度会按轮次显示在这里。'
                        : undefined
                    }
                  />
                )}
                {rounds.map((r) => (
                  <section key={r.key} aria-label={r.title ?? '准备阶段'} className="axc-sim-round">
                    {r.title && <h3 className="axc-sim-round-title">{r.title}</h3>}
                    {r.messages.map((m) => (
                      <React.Fragment key={m.id}>
                        {simEvent(
                          m,
                          d.agents.indexOf(m.actor) >= 0
                            ? d.agents.indexOf(m.actor)
                            : participants.indexOf(m.actor),
                        )}
                      </React.Fragment>
                    ))}
                  </section>
                ))}
              </div>
            </div>
          </TabPane>
          <TabPane
            style={{ height: '100%' }}
            itemKey="report"
            tab={
              <span className="axc-sim-tab">
                <IconFile aria-hidden size="small" />
                报告
                {s.report !== null && <span className="axc-sim-dot" aria-label="已生成" />}
              </span>
            }
          >
            <div className="axc-sim-pane" role="region" aria-label="推演报告">
              <article className="axc-sim-column">
                {s.report === null ? (
                  <Empty
                    image={<IconFile aria-hidden size="extra-large" />}
                    title="尚未生成"
                    description="推演结束后可生成报告，在这里完整阅读。"
                  />
                ) : (
                  <HostMarkdown text={s.report} />
                )}
              </article>
            </div>
          </TabPane>
        </Tabs>
        <aside className="axc-sim-aside" aria-label="采访与设置">
          {!readOnly && s.meta.capabilities.interview && (
            <Form
              labelPosition="top"
              className="axc-sim-interview"
              onSubmit={() => {
                if (busy || !question.trim()) return;
                void command({ type: 'interview', requestId: crypto.randomUUID(), target, question })
                  .then(() => {
                    setQuestion('');
                    setTab('process');
                  })
                  .catch(() => {});
              }}
            >
              <Typography.Title heading={6}>采访</Typography.Title>
              <Form.Slot label={{ text: '采访对象', name: 'sim-target' }}>
                <LabelledSelect
                  id="sim-target"
                  label="采访对象"
                  className="axc-sim-full"
                  value={target}
                  onSelect={setTarget}
                  options={[
                    { value: 'all', label: '全体参与者' },
                    ...d.agents.map((a) => ({ value: a, label: name(a) })),
                  ]}
                />
              </Form.Slot>
              <Form.Slot label={{ text: '问题', name: 'sim-question', required: true }}>
                <TextArea
                  id="sim-question"
                  aria-label="问题"
                  rows={3}
                  value={question}
                  onChange={(v) => setQuestion(v)}
                />
              </Form.Slot>
              <Button htmlType="submit" theme="solid" size="small" disabled={busy || !question.trim()}>
                提交采访
              </Button>
            </Form>
          )}
          <section className="axc-sim-settings">
            <Typography.Title heading={6}>任务设置</Typography.Title>
            <dl>
              {(
                [
                  ['目标', d.objective],
                  ['议题', d.topic !== d.objective ? d.topic : ''],
                  ['背景', d.background],
                  ...(d.mode === 'redblue'
                    ? [
                        ['红方', d.redObjective],
                        ['蓝方', d.blueObjective],
                      ]
                    : []),
                  ['角色设定', d.persona],
                  ['上限', `轮次 ${d.maxRounds} · 步骤 ${d.maxSteps}`],
                ] as [string, string][]
              )
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
            </dl>
          </section>
        </aside>
      </div>
    </section>
  );

  function simEvent(m: Message, tone: number) {
    if (m.kind === 'phase') {
      const label = phaseLabel(m.text);
      const failed = m.actor === '运行错误';
      return (
        <div
          data-message-id={m.id}
          className={failed ? 'axc-sim-phase axc-sim-phase-failed' : 'axc-sim-phase'}
        >
          <Tag size="small" color={failed ? 'red' : 'grey'}>
            {failed ? m.actor : (label ?? '系统')}
          </Tag>
          {!label && (
            <span className="axc-sim-phase-text">
              {renderMessage?.(m) ?? <HostMarkdown text={m.text} />}
            </span>
          )}
        </div>
      );
    }
    if (m.kind === 'interview')
      return (
        <article data-message-id={m.id} className="axc-sim-card axc-sim-card-interview">
          <header className="axc-sim-card-head">
            <Tag size="small" type="ghost">
              采访
            </Tag>
            <strong>{m.target === 'all' ? '全体参与者' : name(m.target ?? '')}</strong>
          </header>
          <p className="axc-sim-question">问：{m.question}</p>
          {renderMessage?.(m) ?? <HostMarkdown text={m.text} streaming={m.streaming} />}
        </article>
      );
    const color = SPEAKER[(tone >= 0 ? tone : 0) % SPEAKER.length];
    return (
      <article data-message-id={m.id} className="axc-sim-card" style={{ borderLeftColor: color }}>
        <header className="axc-sim-card-head">
          <span className="axc-sim-avatar" style={{ background: color }} aria-hidden>
            {m.actor.slice(0, 1).toUpperCase()}
          </span>
          <strong style={{ color }}>{m.actor}</strong>
        </header>
        {renderMessage?.(m) ?? <HostMarkdown text={m.text} streaming={m.streaming} />}
      </article>
    );
  }
}
type Round = { key: string; title?: string; messages: Message[] };
// Group by engine round markers; modes without markers stay one flat group. / 按引擎轮次标记分组。
function groupRounds(messages: Message[]): Round[] {
  const out: Round[] = [];
  let n = 0;
  for (const m of messages) {
    if (m.kind === 'phase' && m.text.trim() === 'round_start') {
      n += 1;
      out.push({ key: m.id, title: `第 ${n} 轮`, messages: [] });
      continue;
    }
    if (!out.length) out.push({ key: 'lead', messages: [] });
    out[out.length - 1].messages.push(m);
  }
  return out;
}

// ---------- Form ----------
const blank: SimulationDefinition = {
  name: '',
  mode: 'discussion',
  objective: '',
  topic: '',
  background: '',
  persona: '',
  agents: [],
  maxRounds: 10,
  maxSteps: 10,
  redObjective: '',
  blueObjective: '',
};
export function SimulationForm({
  initial,
  agents,
  onSave,
  onCancel,
}: {
  initial?: SimulationDefinition;
  agents: { id: string; name: string; avatar?: string }[];
  onSave: (v: SimulationDefinition) => Promise<void>;
  onCancel: () => void;
}) {
  const [v, setV] = React.useState(initial ?? blank);
  const [error, setError] = React.useState('');
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);
  const row = (
    key: string,
    label: string,
    children: React.ReactNode,
    opts: { hint?: string; wide?: boolean } = {},
  ) => (
    <Form.Slot
      key={key}
      className={opts.wide ? 'axc-sim-form-wide' : undefined}
      label={{ text: label, name: `sf-${key}` }}
      error={{
        error: errors[key],
        errorMessageId: `sf-${key}-error`,
        helpTextId: `sf-${key}-hint`,
        helpText: opts.hint && (
          <Typography.Text id={`sf-${key}-hint`} type="tertiary" size="small">
            {opts.hint}
          </Typography.Text>
        ),
        validateStatus: errors[key] ? 'error' : 'default',
      }}
    >
      {children}
    </Form.Slot>
  );
  const text = (
    key: keyof SimulationDefinition,
    label: string,
    opts: { multiline?: boolean; hint?: string; wide?: boolean } = {},
  ) =>
    row(
      key,
      label,
      opts.multiline ? (
        <TextArea
          id={`sf-${key}`}
          aria-label={label}
          aria-invalid={!!errors[key]}
          aria-describedby={errors[key] ? `sf-${key}-error` : opts.hint ? `sf-${key}-hint` : undefined}
          rows={3}
          validateStatus={errors[key] ? 'error' : 'default'}
          value={String(v[key])}
          onChange={(x) => setV({ ...v, [key]: x })}
        />
      ) : (
        <Input
          id={`sf-${key}`}
          aria-label={label}
          aria-invalid={!!errors[key]}
          aria-describedby={errors[key] ? `sf-${key}-error` : opts.hint ? `sf-${key}-hint` : undefined}
          value={String(v[key])}
          validateStatus={errors[key] ? 'error' : 'default'}
          onChange={(x) => setV({ ...v, [key]: x })}
        />
      ),
      { hint: opts.hint, wide: opts.wide || opts.multiline },
    );
  const num = (key: 'maxRounds' | 'maxSteps', label: string) =>
    row(
      key,
      label,
      <Input
        id={`sf-${key}`}
        aria-label={label}
        aria-invalid={!!errors[key]}
        aria-describedby={errors[key] ? `sf-${key}-error` : undefined}
        validateStatus={errors[key] ? 'error' : 'default'}
        type="number"
        min={1}
        max={200}
        value={String(v[key])}
        onChange={(x) => setV({ ...v, [key]: Number(x) })}
      />,
    );
  const submit = () => {
    if (busy) return;
    setError('');
    const parsed = definitionSchema.safeParse({ ...v, topic: v.topic.trim() || v.objective });
    if (!parsed.success) {
      const map: Record<string, string> = {};
      for (const i of parsed.error.issues) map[i.path.join('.')] ??= i.message;
      setErrors(map);
      setError(parsed.error.issues.map((i) => i.message).join('；'));
      return;
    }
    setErrors({});
    setBusy(true);
    void onSave(parsed.data)
      .catch((e) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };
  return (
    <Form labelPosition="top" className="axc-sim-form" aria-label="推演任务表单" onSubmit={submit}>
      <div className="axc-sim-form-scroll">
        <div className="axc-sim-form-grid">
          {text('name', '任务名称')}
          {row(
            'mode',
            '模式',
            <LabelledSelect
              id="sf-mode"
              label="模式"
              className="axc-sim-full"
              value={v.mode}
              onSelect={(m) => setV({ ...v, mode: m as SimulationDefinition['mode'] })}
              options={Object.keys(modes).map((m) => ({ value: m, label: modeLabel(m) }))}
            />,
          )}
          {text('objective', '目标', { multiline: true })}
          {['group_chat', 'supervisor', 'discussion'].includes(v.mode) &&
            text('topic', '讨论议题', { hint: '留空时使用目标', wide: true })}
          <fieldset className="axc-sim-form-wide axc-sim-agents">
            <legend>
              参与者{' '}
              <Typography.Text type="tertiary" size="small">
                至少 {modes[v.mode]} 名 · 已选 {v.agents.length}
              </Typography.Text>
            </legend>
            <Space wrap>
              {agents.map((a) => {
                const on = v.agents.includes(a.id);
                return (
                  <Checkbox
                    key={a.id}
                    aria-label={a.name}
                    checked={on}
                    onChange={(e) =>
                      setV({
                        ...v,
                        agents: e.target.checked ? [...v.agents, a.id] : v.agents.filter((id) => id !== a.id),
                      })
                    }
                  >
                    {a.avatar && <span aria-hidden>{a.avatar} </span>}
                    {a.name}
                  </Checkbox>
                );
              })}
              {agents.length === 0 && <Typography.Text type="tertiary">没有可用的 Agent</Typography.Text>}
            </Space>
            {errors.agents && (
              <Typography.Text type="danger" size="small">
                {errors.agents}
              </Typography.Text>
            )}
          </fieldset>
          {v.mode === 'redblue' ? (
            <>
              {text('redObjective', '红方目标')}
              {text('blueObjective', '蓝方目标')}
            </>
          ) : (
            ['interview', 'social'].includes(v.mode) && text('persona', '角色设定', { wide: true })
          )}
          {text('background', '背景', { multiline: true })}
        </div>
        <fieldset className="axc-sim-form-params">
          <legend className="axc-sim-sr-only">运行参数</legend>
          <Typography.Text type="tertiary" size="small">
            运行参数
          </Typography.Text>
          <div className="axc-sim-form-grid axc-sim-form-narrow">
            {num('maxRounds', '最大轮次')}
            {num('maxSteps', '最大步骤')}
          </div>
        </fieldset>
      </div>
      <footer className="axc-sim-form-footer">
        {error ? (
          <Typography.Text role="alert" type="danger" className="axc-sim-grow">
            {error}
          </Typography.Text>
        ) : (
          <span className="axc-sim-grow" />
        )}
        <Space>
          <Button onClick={onCancel}>取消</Button>
          <Button htmlType="submit" theme="solid" loading={busy}>
            保存
          </Button>
        </Space>
      </footer>
    </Form>
  );
}

// ---------- Manager ----------
export interface SimulationManagerProps {
  scope: Scope;
}
export function SimulationManager(props: SimulationManagerProps) {
  return <Manager key={props.scope.key} {...props} />;
}
function Manager({ scope }: SimulationManagerProps) {
  const { client } = useStudio<SimulationClient>();
  const qc = useQueryClient();
  const [filter, setFilter] = React.useState<Filter>({ keyword: '', mode: '', status: '' });
  const [selected, setSelected] = React.useState<string>();
  const [editing, setEditing] = React.useState<Meta | null | undefined>();
  const [deleting, setDeleting] = React.useState<Meta>();
  const catalog = useQuery({
    queryKey: keys.catalog(scopeKey(scope)),
    queryFn: ({ signal }) => client.catalog(scope, signal),
  });
  const listKey = [...keys.simulations(scopeKey(scope)), filter];
  const list = useQuery({
    queryKey: listKey,
    queryFn: ({ signal }) => client.list('simulation', scope, filter, signal),
  });
  const reload = () => void qc.invalidateQueries({ queryKey: keys.simulations(scopeKey(scope)) });
  const name = (id: string) => catalog.data?.agents.find((a) => a.id === id)?.name ?? id;
  if (selected)
    return (
      <SimulationDetail
        scope={scope}
        taskId={selected}
        onBack={() => {
          setSelected(undefined);
          reload();
        }}
      />
    );
  const columns: TableColumn<Meta>[] = [
    {
      key: 'title',
      title: '任务',
      render: ({ row }) => (
        <button type="button" className="axc-sim-link" onClick={() => setSelected(row.id)}>
          <Typography.Text strong>{row.title}</Typography.Text>
        </button>
      ),
    },
    {
      key: 'mode',
      title: '类型',
      width: 110,
      render: ({ row }) => <Tag type="ghost">{modeLabel(row.definition?.mode)}</Tag>,
    },
    {
      key: 'agents',
      title: '参与者',
      ellipsis: true,
      render: ({ row }) => (
        <Typography.Text type="tertiary" size="small">
          {row.definition?.agents.map(name).join('、')}
        </Typography.Text>
      ),
    },
    {
      key: 'status',
      title: '状态',
      width: 100,
      render: ({ row }) => <Tag color={tone(row.status)}>{statusLabel(row.status)}</Tag>,
    },
    { key: 'round', title: '轮次', width: 70, align: 'right', render: ({ row }) => row.round },
    {
      key: 'createdAt',
      title: '创建时间',
      width: 150,
      render: ({ row }) => (
        <Typography.Text type="tertiary" size="small">
          {formatTime(row.createdAt)}
        </Typography.Text>
      ),
    },
  ];
  const actions: TableAction<Meta>[] = [
    { key: 'open', label: '打开', icon: <IconComment aria-hidden />, onClick: (m) => setSelected(m.id) },
    {
      key: 'edit',
      label: '编辑',
      icon: <IconEdit aria-hidden />,
      visible: (m) => m.capabilities.edit,
      onClick: (m) => setEditing(m),
    },
    {
      key: 'delete',
      label: '删除',
      icon: <IconDelete aria-hidden />,
      type: 'danger',
      visible: (m) => m.capabilities.delete,
      onClick: (m) => setDeleting(m),
    },
  ];
  const fault = catalog.error || list.error;
  return (
    <Page>
      <PageHeader
        title="推演"
        description="让多个 Agent 围绕一个目标讨论、对抗或模拟，观察过程、随时采访并生成报告。"
        actions={
          catalog.data?.createSimulation && (
            <Button theme="solid" icon={<IconPlus aria-hidden />} onClick={() => setEditing(null)}>
              新建推演
            </Button>
          )
        }
      >
        <SearchBox
          value={filter.keyword}
          onChange={(keyword) => setFilter({ ...filter, keyword })}
          placeholder="搜索推演"
        />
        <LabelledSelect
          label="类型筛选"
          className="axc-sim-filter"
          value={filter.mode}
          onSelect={(mode) => setFilter({ ...filter, mode: mode as Filter['mode'] })}
          options={[
            { value: '', label: '全部类型' },
            ...Object.keys(modes).map((m) => ({ value: m, label: modeLabels[m] })),
          ]}
        />
        <LabelledSelect
          label="状态筛选"
          className="axc-sim-filter"
          value={filter.status}
          onSelect={(status) => setFilter({ ...filter, status })}
          options={[
            { value: '', label: '全部状态' },
            ...['idle', 'running', 'paused', 'completed', 'cancelled', 'failed'].map((s) => ({
              value: s,
              label: statusLabel(s),
            })),
          ]}
        />
      </PageHeader>
      <PageBody>
        <LoadState
          loading={list.isLoading || catalog.isLoading}
          error={fault}
          onRetry={() => {
            void list.refetch();
            void catalog.refetch();
          }}
        />
        {!list.isLoading && !list.error && list.data?.length === 0 && (
          <Empty
            image={<IconComment aria-hidden size="extra-large" />}
            title={filter.keyword || filter.mode || filter.status ? '没有符合条件的推演' : '还没有推演任务'}
            description={
              filter.keyword || filter.mode || filter.status ? (
                <Button theme="borderless" onClick={() => setFilter({ keyword: '', mode: '', status: '' })}>
                  清除筛选
                </Button>
              ) : (
                '新建任务，选择参与者和目标，再启动推演。'
              )
            }
          />
        )}
        {!!list.data?.length && (
          <BaseTable<Meta>
            rows={list.data}
            rowKey="id"
            columns={columns}
            actions={actions}
            actionOverflow={3}
            actionColumnFixed={false}
            onActionError={(e) => notify.error(errorText(e))}
          />
        )}
      </PageBody>
      <Modal
        visible={editing !== undefined}
        centered
        width={640}
        style={{ maxWidth: 'calc(100vw - 32px)' }}
        title={editing ? '编辑推演' : '新建推演'}
        footer={null}
        onCancel={() => setEditing(undefined)}
      >
        {editing !== undefined && (
          <SimulationForm
            key={editing?.id ?? 'new'}
            initial={editing?.definition}
            agents={catalog.data?.agents ?? []}
            onCancel={() => setEditing(undefined)}
            onSave={async (d) => {
              await client.saveSimulation(scope, d, editing?.id);
              setEditing(undefined);
              reload();
            }}
          />
        )}
      </Modal>
      <Dialog
        open={!!deleting}
        title={`删除推演「${deleting?.title}」？`}
        okText="删除"
        okType="danger"
        onClose={() => setDeleting(undefined)}
        onOk={() =>
          client
            .command({ kind: 'simulation', scope, id: deleting!.id }, { type: 'delete' })
            .then(() => {
              notify.success('已删除');
              reload();
            })
            .catch((e) => notify.error(errorText(e)))
        }
      />
    </Page>
  );
}
