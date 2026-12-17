import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Button,
  Collapsible,
  Dropdown,
  Empty,
  Form,
  Input,
  Select,
  Space,
  Switch,
  TabPane,
  Tabs,
  Tag,
  TextArea,
  Typography,
} from '@douyinfe/semi-ui';
import {
  IconBookStroked,
  IconChevronRight,
  IconComment,
  IconCopy,
  IconDelete,
  IconDownload,
  IconEdit,
  IconPlus,
  IconServer,
  IconShareStroked,
  IconStar,
  IconTick,
} from '@douyinfe/semi-icons';
import { DataCrudTable, type TableColumn, type TableAction } from '@axclogo/uikit/table';
import { Dialog, notify } from '@axclogo/uikit/feedback';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/condition/styles.css';
import '@axclogo/uikit/feedback/styles.css';
import '@axclogo/uikit/list/styles.css';
import { useStudio } from '../provider';
import type { AgentManagerClient } from '../client';
import { agentInputSchema, type Agent, type AgentInput, type PluginInfo, type Validation } from './schema';
import { Page, PageBody, PageHeader, LoadState, useAction, formatTime, matches, formatTokens } from './page';
import { keys } from '../query-keys';
import { modelGroups, modelLabel, useNavigate, type ModelSlot } from './nav';
import { PluginConfigForm } from './plugin-form';
import { useAgents, useMcpServers, usePlugins, useProviders } from './queries';
import { EditorModal, FieldRow, labelId, validate } from './form';
import { Combobox, MultiCombobox } from '../select';
import { errorText } from '../state';
import './agents.css';

export const blankAgent: AgentInput = {
  name: '',
  avatar: '🤖',
  description: '',
  enabled: true,
  systemPrompt: '',
  strategy: 'react',
  runtime: {
    maxRounds: 500,
    thinking: 'auto',
    streamIdleTimeout: null,
    stepTimeout: null,
    totalTimeout: null,
    parallelToolCalls: true,
    sessionOperations: false,
    maxWakeups: 100,
    sessionGrants: [],
  },
  models: { main: null, utility: null, vision: null },
  plugins: { compress: { enabled: true, config: {} } },
  bindings: { skills: [], knowledge: [], graph: null, mcp: [] },
  capabilityGrants: {},
};
export const agentToInput = (a: Agent): AgentInput => {
  const {
    id: _id,
    enabledPlugins: _enabledPlugins,
    modelStatus: _m,
    usage: _usage,
    createdAt: _c,
    updatedAt: _u,
    ...rest
  } = a;
  return rest;
};

/** Download through a temporary link so the browser keeps the server file name. / 临时链接下载，保留服务端文件名。 */
function download(href: string) {
  const a = document.createElement('a');
  a.href = href;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function AgentManager() {
  const strategyName = useStrategyName();
  const { client } = useStudio<AgentManagerClient>();
  const navigate = useNavigate();
  const q = useAgents();
  const providers = useProviders();
  const [keyword, setKeyword] = React.useState('');
  const [status, setStatus] = React.useState('');
  const [editing, setEditing] = React.useState<{ agent?: Agent; initial: AgentInput }>();
  const [deleting, setDeleting] = React.useState<Agent>();
  const edit = (agent: Agent | undefined, initial: AgentInput) => setEditing({ agent, initial });
  const toggle = useAction(
    (a: Agent) => client.agents.update(a.id, { ...agentToInput(a), enabled: !a.enabled }),
    {
      invalidate: [keys.agents],
    },
  );
  const remove = useAction((a: Agent) => client.agents.remove(a.id), {
    invalidate: [keys.agents],
    success: '已删除',
  });
  const rows = (q.data ?? []).filter(
    (a) => matches(keyword, a.name, a.description) && (!status || (status === 'on' ? a.enabled : !a.enabled)),
  );
  const columns: TableColumn<Agent>[] = [
    {
      key: 'name',
      title: '名称',
      render: ({ row: a }) => (
        <button type="button" className="axc-agents-name" onClick={() => edit(a, agentToInput(a))}>
          <span className="axc-agents-avatar">{a.avatar || '🤖'}</span>
          <span className="axc-agents-name-text">
            <Typography.Text strong ellipsis>
              {a.name}
            </Typography.Text>
            <Typography.Text type="tertiary" size="small" ellipsis>
              {a.description || '—'}
            </Typography.Text>
          </span>
        </button>
      ),
    },
    {
      key: 'strategy',
      title: '策略',
      width: 110,
      render: ({ row: a }) => <Tag type="ghost">{strategyName(a.strategy)}</Tag>,
    },
    {
      key: 'model',
      title: '主模型',
      render: ({ row: a }) =>
        a.modelStatus === 'ok' ? (
          <Typography.Text size="small" code>
            {modelLabel(providers.data, a.models.main) ?? a.models.main}
          </Typography.Text>
        ) : a.modelStatus === 'missing' ? (
          <Tag color="red">模型不可用</Tag>
        ) : (
          <Tag color="orange">未配置</Tag>
        ),
    },
    {
      key: 'bindings',
      title: '绑定',
      width: 130,
      render: ({ row: a }) => (
        <span className="axc-agents-bindings">
          {a.bindings.skills.length > 0 && (
            <span title="技能">
              <IconStar size="small" aria-label="技能" />
              {a.bindings.skills.length}
            </span>
          )}
          {a.bindings.knowledge.length > 0 && (
            <span title="知识库">
              <IconBookStroked size="small" aria-label="知识库" />
              {a.bindings.knowledge.length}
            </span>
          )}
          {a.bindings.graph && (
            <span title="图谱">
              <IconShareStroked size="small" aria-label="图谱" />1
            </span>
          )}
          {a.bindings.mcp.length > 0 && (
            <span title="MCP 服务">
              <IconServer size="small" aria-label="MCP 服务" />
              {a.bindings.mcp.length}
            </span>
          )}
          {!a.bindings.skills.length &&
            !a.bindings.knowledge.length &&
            !a.bindings.graph &&
            !a.bindings.mcp.length &&
            '—'}
        </span>
      ),
    },
    {
      key: 'usage',
      title: <span title="全部对话运行累计的输入 / 输出 token">用量</span>,
      width: 120,
      render: ({ row: a }) => (
        <Typography.Text type="tertiary" size="small">
          {a.usage.runs ? (
            <span title={`${a.usage.runs} 次运行`}>
              {formatTokens(a.usage.inputTokens)} / {formatTokens(a.usage.outputTokens)}
            </span>
          ) : (
            '—'
          )}
        </Typography.Text>
      ),
    },
    {
      key: 'enabled',
      title: '启用',
      width: 80,
      render: ({ row: a }) => (
        <Switch
          size="small"
          checked={a.enabled}
          aria-label={`启用 ${a.name}`}
          onChange={() => toggle.mutate(a)}
        />
      ),
    },
    {
      key: 'updatedAt',
      title: '更新时间',
      width: 150,
      render: ({ row: a }) => (
        <Typography.Text type="tertiary" size="small">
          {formatTime(a.updatedAt)}
        </Typography.Text>
      ),
    },
  ];
  const actions: TableAction<Agent>[] = [
    ...(navigate
      ? [
          {
            key: 'chat',
            label: '对话',
            icon: <IconComment aria-hidden />,
            disabled: (a: Agent) => !a.enabled,
            onClick: (a: Agent) => navigate({ section: 'chat', id: a.id }),
          },
        ]
      : []),
    { key: 'edit', label: '编辑', icon: <IconEdit aria-hidden />, onClick: (a) => edit(a, agentToInput(a)) },
    {
      key: 'copy',
      label: '复制为新 Agent',
      icon: <IconCopy aria-hidden />,
      onClick: (a) => edit(undefined, { ...agentToInput(a), name: `${a.name} 副本` }),
    },
    {
      key: 'export',
      label: '导出 YAML',
      icon: <IconDownload aria-hidden />,
      onClick: (a) => download(client.agents.exportUrl(a.id)),
    },
    { key: 'delete', label: '删除', icon: <IconDelete aria-hidden />, type: 'danger', onClick: (a) => setDeleting(a) },
  ];
  return (
    <Page>
      <PageHeader
        title="Agent"
        description="定义提示词、模型、运行参数、插件，以及可用的技能、知识库和图谱。"
      />
      <PageBody>
        <LoadState loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} />
        {q.data && (
          <DataCrudTable<Agent>
            rows={rows}
            rowKey="id"
            columns={columns}
            actions={actions}
            actionOverflow={navigate ? 1 : 0}
            actionColumnFixed={false}
            onActionError={(e) => notify.error(errorText(e))}
            keyword={keyword}
            onKeywordChange={setKeyword}
            searchPlaceholder="搜索名称或描述"
            toolbarStart={
              <Button theme="solid" icon={<IconPlus aria-hidden />} onClick={() => edit(undefined, blankAgent)}>
                新建 Agent
              </Button>
            }
            toolbarEnd={
              <Combobox
                aria-label="启用状态"
                className="axc-agents-status"
                value={status || null}
                onChange={(v) => setStatus(v ?? '')}
                placeholder="全部状态"
                groups={[
                  {
                    label: '启用状态',
                    options: [
                      { value: '', label: '全部状态' },
                      { value: 'on', label: '已启用' },
                      { value: 'off', label: '已停用' },
                    ],
                  },
                ]}
              />
            }
            empty={
              <Empty
                title={q.data.length ? '没有匹配的 Agent' : '还没有 Agent'}
                description={!q.data.length && '新建一个 Agent，先在「模型」里配置可用的模型。'}
              />
            }
          />
        )}
      </PageBody>
      <AgentEditor
        open={!!editing}
        agent={editing?.agent}
        initial={editing?.initial ?? blankAgent}
        onDone={() => setEditing(undefined)}
      />
      <Dialog
        open={!!deleting}
        title={`删除 Agent「${deleting?.name}」？`}
        okType="danger"
        onOk={() => remove.mutateAsync(deleting!).catch(() => false)}
        onClose={() => setDeleting(undefined)}
      >
        历史会话会保留，但无法再继续对话。
      </Dialog>
    </Page>
  );
}

const AVATARS = ['🤖', '🧭', '🧠', '📊', '🔍', '🛠️', '📝', '🧪', '💡', '🛡️', '📚', '🌐'];
const EMPTY_ENABLED_PLUGINS: string[] = [];

type SetAgent = React.Dispatch<React.SetStateAction<AgentInput>>;
interface FormPart {
  value: AgentInput;
  setValue: SetAgent;
  errors: Record<string, string>;
}

/**
 * Bounded Agent editor, shared with the chat page. / 对话页复用的定宽 Agent 编辑弹窗。
 */
export function AgentEditor({
  open,
  agent,
  initial,
  onDone,
}: {
  open: boolean;
  agent?: Agent;
  initial: AgentInput;
  onDone: (saved?: Agent) => void;
}) {
  const { client } = useStudio<AgentManagerClient>();
  const strategies = useStrategies();
  const [value, setValue] = React.useState<AgentInput>(initial);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [validation, setValidation] = React.useState<Validation>();
  const [validating, setValidating] = React.useState(false);
  const [tab, setTab] = React.useState('basic');
  const [confirm, setConfirm] = React.useState<PluginConfirmation | null>(null);
  React.useEffect(() => {
    if (open) {
      setValue(initial);
      setErrors({});
      setValidation(undefined);
      setTab('basic');
      setConfirm(null);
    }
  }, [open, initial]);
  const save = useAction(
    (v: AgentInput) => (agent ? client.agents.update(agent.id, v) : client.agents.create(v)),
    {
      invalidate: [keys.agents],
      success: agent ? '已保存' : '已创建 Agent',
    },
  );
  /** Validate with the zod contract and jump to the tab holding the first error. / 校验并跳到首个错误所在页。 */
  const checked = (run: (v: AgentInput) => unknown) => () => {
    const r = validate(agentInputSchema, value);
    const selfCheck = value.plugins.human_in_the_loop?.config.self_check as
      | { enabled?: unknown; guideline?: unknown }
      | undefined;
    if (
      selfCheck?.enabled === true &&
      (typeof selfCheck.guideline !== 'string' || !selfCheck.guideline.trim())
    ) {
      r.errors['plugins.human_in_the_loop.config.self_check.guideline'] =
        '开启人工交互自检时，询问准则不能为空';
      delete r.data;
    }
    setErrors(r.errors);
    if (r.data) return void run(r.data);
    const paths = Object.keys(r.errors);
    if (paths.includes('name')) setTab('basic');
    else if (paths.some((p) => p.startsWith('runtime'))) setTab('runtime');
    else if (paths.some((p) => p.startsWith('plugins'))) setTab('plugins');
  };
  const set = <K extends keyof AgentInput>(key: K, v: AgentInput[K]) => setValue((p) => ({ ...p, [key]: v }));
  const part: FormPart = { value, setValue, errors };
  return (
    <EditorModal
      visible={open}
      width={800}
      closeOnEsc={!validation && !confirm}
      title={agent ? `编辑 ${agent.name}` : '新建 Agent'}
      onClose={() => onDone()}
      footer={
        <div className="axc-agents-footer">
          <Button
            icon={<IconTick aria-hidden="true" />}
            style={{ marginLeft: 0 }}
            loading={validating}
            onClick={checked(async (v) => {
              setValidating(true);
              try {
                setValidation(await client.agents.validate(v));
              } catch (e) {
                notify.error(errorText(e));
              } finally {
                setValidating(false);
              }
            })}
          >
            校验并预览 YAML
          </Button>
          <span className="axc-agents-grow" />
          <Button style={{ marginLeft: 0 }} onClick={() => onDone()}>
            取消
          </Button>
          <Button
            theme="solid"
            style={{ marginLeft: 0 }}
            loading={save.isPending}
            onClick={checked((v) => save.mutateAsync(v).then(onDone, () => undefined))}
          >
            保存
          </Button>
        </div>
      }
    >
      <Typography.Text type="tertiary" size="small">
        保存后立即对新会话生效；运行中的会话使用旧定义直到结束。
      </Typography.Text>
      <Form labelPosition="top" className="axc-agents-form">
        <Tabs activeKey={tab} onChange={setTab} keepDOM tabPaneMotion={false}>
          <TabPane itemKey="basic" tab="基础信息">
            <div className="axc-agents-identity">
              <FieldRow label="头像">
                <Dropdown
                  trigger="click"
                  position="bottomLeft"
                  render={
                    <Dropdown.Menu className="axc-agents-avatars">
                      {AVATARS.map((e) => (
                        <Dropdown.Item
                          key={e}
                          style={{ justifyContent: 'center', fontSize: 18 }}
                          onClick={() => set('avatar', e)}
                        >
                          {e}
                        </Dropdown.Item>
                      ))}
                    </Dropdown.Menu>
                  }
                >
                  <Button aria-label="选择头像" className="axc-agents-avatar-button">
                    {value.avatar || '🤖'}
                  </Button>
                </Dropdown>
              </FieldRow>
              <FieldRow label="名称" htmlFor="a-name" required error={errors.name}>
                <Input
                  id="a-name"
                  placeholder="例如 情报分析助手"
                  value={value.name}
                  onChange={(v) => set('name', v)}
                  validateStatus={errors.name ? 'error' : 'default'}
                />
              </FieldRow>
            </div>
            <FieldRow label="描述" htmlFor="a-desc" hint="出现在 Agent 列表和对话页的选择器里">
              <Input id="a-desc" value={value.description} onChange={(v) => set('description', v)} />
            </FieldRow>
            <FieldRow label="系统提示词" htmlFor="a-prompt" hint="描述角色、规则与输出要求，支持 Markdown">
              <TextArea
                id="a-prompt"
                rows={10}
                className="axc-mono"
                value={value.systemPrompt}
                onChange={(v) => set('systemPrompt', v)}
              />
            </FieldRow>
            <div className="axc-agents-grid">
              <FieldRow
                label="推理策略"
                htmlFor="a-strategy"
                hint={strategies.find((s) => s.name === value.strategy)?.description}
              >
                <Select
                  id="a-strategy"
                  aria-labelledby={labelId('a-strategy')}
                  className="axc-agents-fill"
                  value={value.strategy}
                  onSelect={(v) => set('strategy', String(v))}
                  optionList={strategies.map((s) => ({ value: s.name, label: s.displayName }))}
                />
              </FieldRow>
              <FieldRow label="启用" htmlFor="a-enabled" hint="停用后不出现在对话与推演的 Agent 列表中">
                <Switch id="a-enabled" checked={value.enabled} onChange={(v) => set('enabled', v)} />
              </FieldRow>
            </div>
          </TabPane>
          <TabPane itemKey="models" tab="模型">
            <ModelFields {...part} />
          </TabPane>
          <TabPane itemKey="resources" tab="知识与技能">
            <ResourceFields {...part} />
          </TabPane>
          <TabPane itemKey="runtime" tab="运行参数">
            <RuntimeFields {...part} />
          </TabPane>
          <TabPane itemKey="plugins" tab="插件">
            <PluginFields
              {...part}
              enabledPlugins={agent?.enabledPlugins ?? EMPTY_ENABLED_PLUGINS}
              confirm={confirm}
              setConfirm={setConfirm}
            />
          </TabPane>
        </Tabs>
      </Form>
      <Dialog
        closeOnly
        open={!!validation}
        width="large"
        title={validation?.ok ? '校验通过' : '校验未通过'}
        onClose={() => setValidation(undefined)}
      >
        {validation && (
          <div className="axc-agents-validation">
            <Typography.Text type="tertiary">
              {validation.ok ? '引擎可以加载这份定义。' : '请根据下列问题修改。'}
            </Typography.Text>
            {validation.errors.length > 0 && (
              <ul className="axc-agents-issues">
                {validation.errors.map((e, i) => (
                  <li key={i}>
                    <Typography.Text type="danger">
                      <Typography.Text code>{e.path || '—'}</Typography.Text>：{e.message}
                    </Typography.Text>
                  </li>
                ))}
              </ul>
            )}
            <pre className="axc-agents-yaml">{validation.yaml}</pre>
          </div>
        )}
      </Dialog>
    </EditorModal>
  );
}

const SLOTS: { slot: Exclude<ModelSlot, 'embedding'>; label: string; hint: string }[] = [
  { slot: 'main', label: '主模型', hint: '对话与工具调用使用的模型，必填才能运行' },
  { slot: 'utility', label: '辅助模型', hint: '摘要、改写、重排与评估裁判；不设置时使用主模型' },
  { slot: 'vision', label: '视觉模型', hint: '消息含图片时替代主模型；仅列出标记为「视觉」的模型' },
];
function ModelFields({ value, setValue }: FormPart) {
  const providers = useProviders();
  const navigate = useNavigate();
  const list = providers.data ?? [];
  return (
    <div className="axc-agents-stack">
      {providers.data && list.every((p) => !p.models.length) && (
        <div className="axc-agents-notice">
          <Typography.Text type="tertiary">还没有可选的模型。</Typography.Text>
          {navigate && (
            <Button theme="borderless" size="small" onClick={() => navigate({ section: 'models' })}>
              去添加模型提供商
            </Button>
          )}
        </div>
      )}
      <div className="axc-agents-grid">
        {SLOTS.map(({ slot, label, hint }) => (
          <FieldRow key={slot} label={label} hint={hint} required={slot === 'main'}>
            <Combobox
              aria-label={label}
              className="axc-agents-fill"
              value={value.models[slot]}
              onChange={(v) => setValue((p) => ({ ...p, models: { ...p.models, [slot]: v } }))}
              groups={modelGroups(list, slot)}
              placeholder="不设置"
              empty="没有符合条件的模型"
            />
          </FieldRow>
        ))}
      </div>
    </div>
  );
}

function ResourceFields({ value, setValue }: FormPart) {
  const { client } = useStudio<AgentManagerClient>();
  const skills = useQuery({ queryKey: keys.skills, queryFn: ({ signal }) => client.skills.list(signal) });
  const kbs = useQuery({ queryKey: keys.knowledge, queryFn: ({ signal }) => client.knowledge.list(signal) });
  const graphs = useQuery({ queryKey: keys.graphs, queryFn: ({ signal }) => client.graphs.list(signal) });
  const mcp = useMcpServers();
  const bind = <K extends keyof AgentInput['bindings']>(key: K, v: AgentInput['bindings'][K]) =>
    setValue((p) => ({ ...p, bindings: { ...p.bindings, [key]: v } }));
  return (
    <div className="axc-agents-stack">
      <FieldRow label="技能（Skills）" hint="Agent 可按需加载这些技能的说明与脚本">
        <MultiCombobox
          aria-label="技能"
          value={value.bindings.skills}
          onChange={(v) => bind('skills', v)}
          placeholder="选择技能"
          options={(skills.data ?? []).map((s) => ({
            value: s.id,
            label: s.name,
            hint: s.enabled ? undefined : '已停用',
          }))}
        />
      </FieldRow>
      <FieldRow label="知识库" hint="对话时可通过 knowledge_search 检索这些知识库中的文档">
        <MultiCombobox
          aria-label="知识库"
          value={value.bindings.knowledge}
          onChange={(v) => bind('knowledge', v)}
          placeholder="选择知识库"
          options={(kbs.data ?? []).map((k) => ({
            value: k.id,
            label: k.name,
            hint: `${k.documentCount} 篇`,
          }))}
        />
      </FieldRow>
      <FieldRow label="图谱" hint="引擎图谱插件每个 Agent 挂载一个图谱，Agent 可检索并写入实体与关系">
        <Combobox
          aria-label="图谱"
          className="axc-agents-fill"
          value={value.bindings.graph}
          onChange={(v) => bind('graph', v)}
          placeholder="不绑定"
          groups={[
            {
              label: '图谱',
              options: (graphs.data ?? []).map((g) => ({
                value: g.id,
                label: g.name,
                hint: `${g.entityCount} 实体`,
              })),
            },
          ]}
        />
      </FieldRow>
      <FieldRow label="MCP 服务" hint="Agent 可以调用这些 MCP Server 提供的工具">
        <MultiCombobox
          aria-label="MCP 服务"
          value={value.bindings.mcp}
          onChange={(v) => bind('mcp', v)}
          placeholder="选择 MCP 服务"
          options={(mcp.data ?? []).map((m) => ({
            value: m.id,
            label: m.name,
            hint: m.enabled ? (m.transport === 'stdio' ? '本地命令' : 'HTTP') : '已停用',
          }))}
        />
      </FieldRow>
    </div>
  );
}

type Runtime = AgentInput['runtime'];
const setRuntime = (setValue: SetAgent, patch: Partial<Runtime>) =>
  setValue((p) => ({ ...p, runtime: { ...p.runtime, ...patch } }));

function RuntimeFields(part: FormPart) {
  const { value, setValue, errors } = part;
  const rt = value.runtime;
  const set = (patch: Partial<Runtime>) => setRuntime(setValue, patch);
  // Blank timeout means "engine default". / 超时留空表示使用引擎默认值。
  const timeout = (
    key: 'streamIdleTimeout' | 'stepTimeout' | 'totalTimeout',
    id: string,
    placeholder: string,
  ) => (
    <Input
      id={id}
      type="number"
      min={1}
      placeholder={placeholder}
      value={rt[key] === null ? '' : String(rt[key])}
      onChange={(v) => set({ [key]: v === '' ? null : Number(v) })}
    />
  );
  return (
    <div className="axc-agents-runtime">
      <fieldset className="axc-agents-section">
        <legend>执行方式</legend>
        <div className="axc-agents-grid">
          <FieldRow
            label="最大轮数"
            htmlFor="r-rounds"
            hint="单次运行中模型调用的上限，1–100000"
            error={errors['runtime.maxRounds']}
          >
            <Input
              id="r-rounds"
              type="number"
              min={1}
              max={100000}
              value={Number.isNaN(rt.maxRounds) ? '' : String(rt.maxRounds)}
              onChange={(v) => set({ maxRounds: v === '' ? NaN : Number(v) })}
              validateStatus={errors['runtime.maxRounds'] ? 'error' : 'default'}
            />
          </FieldRow>
          <FieldRow label="思考模式" htmlFor="r-thinking" hint="模型支持时开启推理过程">
            <Select
              id="r-thinking"
              aria-labelledby={labelId('r-thinking')}
              className="axc-agents-fill"
              value={rt.thinking}
              onSelect={(v) => set({ thinking: v as Runtime['thinking'] })}
              optionList={[
                { value: 'auto', label: '自动' },
                { value: 'always', label: '始终开启' },
                { value: 'never', label: '关闭' },
              ]}
            />
          </FieldRow>
        </div>
        <SettingRow label="并行工具调用" hint="一次回复里可同时执行多个工具">
          <Switch
            aria-label="并行工具调用"
            checked={rt.parallelToolCalls}
            onChange={(v) => set({ parallelToolCalls: v })}
          />
        </SettingRow>
      </fieldset>
      <fieldset className="axc-agents-section">
        <legend>超时限制</legend>
        <div className="axc-agents-grid">
          <FieldRow label="流空闲超时（秒）" htmlFor="r-idle" hint="留空使用引擎默认 60 秒">
            {timeout('streamIdleTimeout', 'r-idle', '60')}
          </FieldRow>
          <FieldRow label="单步超时（秒）" htmlFor="r-step" hint="留空使用引擎默认 300 秒">
            {timeout('stepTimeout', 'r-step', '300')}
          </FieldRow>
          <FieldRow label="总超时（秒）" htmlFor="r-total" hint="留空使用引擎默认 600 秒">
            {timeout('totalTimeout', 'r-total', '600')}
          </FieldRow>
        </div>
      </fieldset>
      <fieldset className="axc-agents-section">
        <legend>会话协作</legend>
        <SettingRow
          label="允许操作其他会话"
          hint="Agent 可以读取、发消息、停止或新建其他会话；每个目标第一次访问时会请你授权"
        >
          <Switch
            aria-label="允许操作其他会话"
            checked={rt.sessionOperations}
            onChange={(v) => set({ sessionOperations: v })}
          />
        </SettingRow>
        {rt.sessionOperations && <SessionOperationsFields {...part} />}
      </fieldset>
    </div>
  );
}

function SettingRow({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <label className="axc-agents-setting">
      <span className="axc-agents-setting-text">
        <Typography.Text strong>{label}</Typography.Text>
        <Typography.Text type="tertiary" size="small">
          {hint}
        </Typography.Text>
      </span>
      <span className="axc-agents-setting-control">{children}</span>
    </label>
  );
}

/**
 * Session-operation settings: wake-up limit, the sessions plugin config (defaults from the engine catalog) and
 * pre-authorized access for unattended runs.
 * 会话操作设置：唤醒上限、sessions 插件配置（默认值取自引擎插件目录）、无人值守时的预先授权。
 */
function SessionOperationsFields({ value: form, setValue }: FormPart) {
  const plugins = usePlugins();
  const agents = useAgents();
  const fields = plugins.data?.find((p) => p.name === 'sessions')?.fields ?? [];
  const config = form.plugins.sessions?.config ?? {};
  const grants = form.runtime.sessionGrants;
  const value = (key: string) => config[key] ?? fields.find((f) => f.key === key)?.default;
  const setConfig = (key: string, v: unknown) =>
    setValue((p) => ({
      ...p,
      plugins: {
        ...p.plugins,
        sessions: { enabled: true, config: { ...(p.plugins.sessions?.config ?? {}), [key]: v } },
      },
    }));
  const setGrants = (next: Runtime['sessionGrants']) => setRuntime(setValue, { sessionGrants: next });
  const numberSetting = (key: string, label: string, hint: string, min: number, max: number) => (
    <SettingRow key={key} label={label} hint={hint}>
      <Input
        type="number"
        aria-label={label}
        style={{ width: 96 }}
        min={min}
        max={max}
        value={String(value(key) ?? '')}
        onChange={(v) => setConfig(key, Number(v))}
      />
    </SettingRow>
  );
  const switchSetting = (key: string, label: string, hint: string) => (
    <SettingRow key={key} label={label} hint={hint}>
      <Switch aria-label={label} checked={value(key) === true} onChange={(v) => setConfig(key, v)} />
    </SettingRow>
  );
  const targets = [
    {
      label: '授权目标',
      options: [
        { value: '*', label: '全部会话' },
        ...(agents.data ?? []).map((a) => ({ value: a.id, label: `${a.name} 的全部会话` })),
      ],
    },
  ];
  const levels = [
    {
      label: '授权级别',
      options: [
        { value: 'read', label: '只读' },
        { value: 'operate', label: '读取和操作' },
      ],
    },
  ];
  return (
    <>
      <SettingRow
        label="自动唤醒上限"
        hint="后台会话完成通知让本会话多跑一步就计一次，达到后等你继续；0 为不限制"
      >
        <Input
          type="number"
          aria-label="自动唤醒上限"
          style={{ width: 96 }}
          min={0}
          max={100000}
          value={String(form.runtime.maxWakeups)}
          onChange={(v) => setRuntime(setValue, { maxWakeups: v === '' ? 0 : Number(v) })}
        />
      </SettingRow>
      {numberSetting(
        'max_active',
        '同时运行的派发会话',
        '本会话派出去、仍在运行的会话数上限，超过直接拒绝',
        1,
        256,
      )}
      {numberSetting('max_depth', '派发层数上限', 'A 派 B、B 再派 C 算两层', 1, 20)}
      {switchSetting('allow_create', '允许新建会话', '关闭后只能操作已有会话')}
      {switchSetting('allow_operate', '允许发消息和停止', '关闭后只能读取其他会话')}
      {switchSetting('cross_agent', '允许访问其他 Agent 的会话', '关闭后只能访问同一个 Agent 的会话')}
      <section aria-label="预先授权" className="axc-agents-box axc-agents-span">
        <Typography.Text strong>预先授权</Typography.Text>
        <Typography.Paragraph type="tertiary" size="small">
          无人值守的长任务用：这里列出的目标不再弹窗确认。你对某个会话的明确拒绝仍然优先。
        </Typography.Paragraph>
        <ul className="axc-agents-grants">
          {grants.map((g, i) => (
            <li key={i}>
              <Combobox
                aria-label={`授权目标 ${i + 1}`}
                className="axc-agents-grow"
                clearable={false}
                value={g.target}
                onChange={(v) => setGrants(grants.map((x, j) => (j === i ? { ...x, target: v ?? '*' } : x)))}
                groups={targets}
              />
              <Combobox
                aria-label={`授权级别 ${i + 1}`}
                className="axc-agents-level"
                clearable={false}
                value={g.level}
                onChange={(v) =>
                  setGrants(grants.map((x, j) => (j === i ? { ...x, level: (v ?? 'read') as 'read' } : x)))
                }
                groups={levels}
              />
              <Button
                theme="borderless"
                type="tertiary"
                icon={<IconDelete aria-hidden />}
                aria-label={`删除授权 ${i + 1}`}
                onClick={() => setGrants(grants.filter((_, j) => j !== i))}
              />
            </li>
          ))}
        </ul>
        <Button
          size="small"
          aria-label="添加授权"
          icon={<IconPlus aria-hidden />}
          onClick={() => setGrants([...grants, { target: '*', level: 'read' }])}
        >
          添加授权
        </Button>
      </section>
    </>
  );
}

/** Engine execution strategies (ReAct, POR, CodeAct, …) as declared by the plugin catalog. / 引擎声明的执行策略。 */
function useStrategies() {
  return (usePlugins().data ?? []).filter((p) => p.category === 'strategy');
}
function useStrategyName() {
  const strategies = useStrategies();
  return (name: string) => strategies.find((s) => s.name === name)?.displayName ?? name;
}
const riskText = { moderate: '中风险', dangerous: '高风险' } as const;
/**
 * Moderate and dangerous capabilities of one enabled plugin, granted by the user; safe ones come with the plugin.
 * 已启用插件的中高风险能力由用户勾选授予；低风险能力随插件开启自动授予。
 */
function CapabilityChecks({ plugin, value, setValue }: { plugin: PluginInfo } & FormPart) {
  const risky = plugin.capabilities.filter((c) => c.riskLevel !== 'safe');
  if (!risky.length) return null;
  const granted = value.capabilityGrants[plugin.name] ?? [];
  const toggle = (cap: string, on: boolean) =>
    setValue((p) => {
      const was = p.capabilityGrants[plugin.name] ?? [];
      return {
        ...p,
        capabilityGrants: {
          ...p.capabilityGrants,
          [plugin.name]: on ? [...was, cap] : was.filter((c) => c !== cap),
        },
      };
    });
  return (
    <ul aria-label={`${plugin.displayName} 的能力授权`} className="axc-agents-caps">
      {risky.map((c) => (
        <li key={c.name}>
          <Switch
            size="small"
            aria-label={`授予 ${plugin.displayName} ${c.name}`}
            checked={granted.includes(c.name)}
            onChange={(on) => toggle(c.name, on)}
          />
          <Typography.Text code size="small">
            {c.name}
          </Typography.Text>
          <Tag color={c.riskLevel === 'dangerous' ? 'red' : 'orange'}>
            {riskText[c.riskLevel as 'moderate' | 'dangerous']}
          </Tag>
          <Typography.Text type="tertiary" size="small" ellipsis>
            {plugin.tools
              .filter((t) => t.capability === c.name)
              .map((t) => t.displayName)
              .join('、')}
          </Typography.Text>
        </li>
      ))}
    </ul>
  );
}
function HumanInteractionFields({ value, setValue, errors }: FormPart) {
  const current = value.plugins.human_in_the_loop?.config.self_check;
  const selfCheck =
    current && typeof current === 'object' && !Array.isArray(current)
      ? (current as Record<string, unknown>)
      : {};
  const enabled = selfCheck.enabled === true;
  const guideline = typeof selfCheck.guideline === 'string' ? selfCheck.guideline : '';
  const update = (patch: Record<string, unknown>) =>
    setValue((p) => ({
      ...p,
      plugins: {
        ...p.plugins,
        human_in_the_loop: {
          enabled: true,
          config: {
            ...p.plugins.human_in_the_loop?.config,
            self_check: { ...selfCheck, ...patch },
          },
        },
      },
    }));
  return (
    <section aria-label="人工交互" className="axc-agents-box">
      <Typography.Text strong>人工交互</Typography.Text>
      <Typography.Paragraph type="tertiary" size="small">
        开启后，Agent 发起的提问和人工审批先按本 Agent 的询问准则自检。人工手动调用不参与自检。
      </Typography.Paragraph>
      <FieldRow label="启用交互自检" htmlFor="a-self-check">
        <Switch id="a-self-check" checked={enabled} onChange={(on) => update({ enabled: on })} />
      </FieldRow>
      <FieldRow
        label="询问准则"
        htmlFor="a-self-check-guideline"
        required={enabled}
        error={errors['plugins.human_in_the_loop.config.self_check.guideline']}
        hint="填写本 Agent 的完整准则；开启自检时不能为空。"
      >
        <TextArea
          id="a-self-check-guideline"
          rows={4}
          value={guideline}
          placeholder="例如：先自行查清可验证的事实，再决定是否需要询问。"
          validateStatus={
            errors['plugins.human_in_the_loop.config.self_check.guideline'] ? 'error' : 'default'
          }
          onChange={(v) => update({ guideline: v })}
        />
      </FieldRow>
    </section>
  );
}

type PluginConfirmation = { text: string; names: string[]; on: boolean };
function PluginFields({
  enabledPlugins,
  confirm,
  setConfirm,
  ...part
}: FormPart & {
  enabledPlugins: string[];
  confirm: PluginConfirmation | null;
  setConfirm: (value: PluginConfirmation | null) => void;
}) {
  const { value, setValue } = part;
  const plugins = usePlugins();
  const catalog = React.useMemo(() => plugins.data ?? [], [plugins.data]);
  const list = React.useMemo(
    () => catalog.filter((p) => p.category === 'capability' && p.name !== 'human_in_the_loop' && p.name !== 'sessions'),
    [catalog],
  );
  const enabled = React.useMemo(() => {
    const editableNames = new Set(list.map((plugin) => plugin.name));
    return new Set([
      ...enabledPlugins.filter((name) => !editableNames.has(name)),
      ...list.filter((plugin) => value.plugins[plugin.name]?.enabled).map((plugin) => plugin.name),
    ]);
  }, [enabledPlugins, list, value.plugins]);
  const byName = React.useMemo(() => new Map(catalog.map((p) => [p.name, p])), [catalog]);
  const label = (name: string) => byName.get(name)?.displayName ?? name;

  // A plugin turning on pre-checks its moderate capabilities; dangerous ones stay off until the user grants them.
  // 插件开启时预先勾选中风险能力；高风险能力保持关闭，由用户授予。
  const seen = React.useRef<Set<string> | null>(null);
  React.useEffect(() => {
    if (!catalog.length) return;
    const before = seen.current;
    seen.current = enabled;
    if (!before) return;
    setValue((p) => {
      const grants = { ...p.capabilityGrants };
      for (const name of enabled) {
        if (before.has(name)) continue;
        const moderate = byName
          .get(name)!
          .capabilities.filter((c) => c.riskLevel === 'moderate')
          .map((c) => c.name);
        if (moderate.length) grants[name] = [...new Set([...(grants[name] ?? []), ...moderate])];
      }
      return { ...p, capabilityGrants: grants };
    });
  }, [enabled, byName, setValue, catalog.length]);
  const setEnabled = (names: string[], on: boolean) =>
    setValue((p) => {
      const next = { ...p.plugins };
      for (const n of names) next[n] = { enabled: on, config: next[n]?.config ?? {} };
      return { ...p, plugins: next };
    });
  const toggle = (p: PluginInfo, on: boolean) => {
    if (on) {
      const missing = p.dependsOn.filter((d) => !enabled.has(d));
      if (missing.length)
        return setConfirm({
          text: `开启「${p.displayName}」需要同时开启：${missing.map(label).join('、')}。是否一起打开？`,
          names: [p.name, ...missing],
          on: true,
        });
    } else {
      const dependents = catalog.filter((q) => enabled.has(q.name) && q.dependsOn.includes(p.name));
      if (dependents.length)
        return setConfirm({
          text: `${dependents.map((q) => `「${q.displayName}」`).join('、')}依赖「${p.displayName}」，是否一起关闭？`,
          names: [p.name, ...dependents.map((q) => q.name)],
          on: false,
        });
    }
    setEnabled([p.name], on);
  };
  const hostBoundRisky = catalog.filter(
    (p) => !list.includes(p) && enabled.has(p.name) && p.capabilities.some((c) => c.riskLevel !== 'safe'),
  );
  if (plugins.isLoading) return <Typography.Text type="tertiary">正在读取插件目录…</Typography.Text>;
  return (
    <div className="axc-agents-plugins">
      <HumanInteractionFields {...part} />
      <Typography.Paragraph type="tertiary">
        资源插件由「知识与技能」中的绑定启用，会话操作由「运行参数」启用，人工审批始终开启。实际启用插件以宿主渲染结果为准；其余能力插件按需开启。低风险能力随插件开启授予，中高风险能力需要在下面打开。
      </Typography.Paragraph>
      {hostBoundRisky.length > 0 && (
        <section aria-label="宿主接线插件的能力授权" className="axc-agents-box">
          {hostBoundRisky.map((p) => (
            <div key={p.name} className="axc-agents-stack-tight">
              <Typography.Text strong>{p.displayName}</Typography.Text>
              <CapabilityChecks plugin={p} {...part} />
            </div>
          ))}
        </section>
      )}
      {list.map((p) => (
        <PluginRow
          key={p.name}
          plugin={p}
          state={value.plugins[p.name]}
          prerequisites={p.dependsOn.map(label)}
          onToggle={(on) => toggle(p, on)}
          onChange={(next) => setValue((v) => ({ ...v, plugins: { ...v.plugins, [p.name]: next } }))}
        >
          <CapabilityChecks plugin={p} {...part} />
        </PluginRow>
      ))}
      <Dialog
        open={!!confirm}
        title={confirm?.on ? '需要前置插件' : '有插件依赖它'}
        okType={confirm?.on ? 'primary' : 'danger'}
        okText={confirm?.on ? '一起打开' : '一起关闭'}
        onOk={() => setEnabled(confirm!.names, confirm!.on)}
        onClose={() => setConfirm(null)}
      >
        {confirm?.text}
      </Dialog>
    </div>
  );
}
function PluginRow({
  plugin,
  state,
  prerequisites,
  onToggle,
  onChange,
  children,
}: {
  plugin: PluginInfo;
  state?: { enabled: boolean; config: Record<string, unknown> };
  /** Display names of the plugins this one needs. / 前置插件的显示名。 */
  prerequisites: string[];
  onToggle: (on: boolean) => void;
  onChange: (v: { enabled: boolean; config: Record<string, unknown> }) => void;
  /** Capability grants, shown while enabled. / 能力授权，启用时显示。 */
  children: React.ReactNode;
}) {
  const enabled = !!state?.enabled;
  const [open, setOpen] = React.useState(false);
  const fields = plugin.fields.filter((f) => f.key !== 'enabled');
  const expandable = enabled && fields.length > 0;
  const expanded = open && enabled;
  return (
    <div className="axc-agents-plugin">
      <div className="axc-agents-plugin-head">
        <button
          type="button"
          className="axc-agents-plugin-toggle"
          disabled={!expandable}
          aria-expanded={expanded}
          onClick={() => setOpen((o) => !o)}
        >
          <IconChevronRight
            aria-hidden
            className={
              expandable
                ? expanded
                  ? 'axc-agents-chevron is-open'
                  : 'axc-agents-chevron'
                : 'axc-agents-chevron is-hidden'
            }
          />
          <span className="axc-agents-plugin-text">
            <Space spacing={8} wrap>
              <Typography.Text strong>{plugin.displayName}</Typography.Text>
              <Typography.Text type="tertiary" size="small" code>
                {plugin.name}
              </Typography.Text>
              {prerequisites.map((d) => (
                <Tag key={d} type="ghost">
                  前置：{d}
                </Tag>
              ))}
            </Space>
            <Typography.Text type="tertiary" size="small">
              {plugin.description}
            </Typography.Text>
          </span>
        </button>
        {expandable && (
          <Typography.Text type="tertiary" size="small" className="axc-agents-plugin-count">
            {Object.keys(state?.config ?? {}).length} 项已设置
          </Typography.Text>
        )}
        <Switch
          aria-label={`启用插件 ${plugin.displayName}`}
          checked={enabled}
          onChange={(v) => {
            onToggle(v);
            if (v) setOpen(true);
          }}
        />
      </div>
      {enabled && <div className="axc-agents-plugin-caps">{children}</div>}
      <Collapsible isOpen={expanded} keepDOM={false}>
        <div className="axc-agents-plugin-config">
          <PluginConfigForm
            fields={fields}
            value={state?.config ?? {}}
            onChange={(config) => onChange({ enabled: true, config })}
          />
        </div>
      </Collapsible>
    </div>
  );
}
