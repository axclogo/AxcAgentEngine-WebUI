import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Banner,
  Button,
  Collapse,
  Descriptions,
  Dropdown,
  Space,
  Tag,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import {
  IconArchive,
  IconBell,
  IconBranch,
  IconChevronRight,
  IconClose,
  IconDelete,
  IconExternalOpen,
  IconFile,
  IconHandle,
  IconMore,
  IconPlay,
  IconPlus,
  IconShield,
  IconSidebar,
  IconStop,
  IconTick,
  IconUndo,
  IconUnlock,
  IconUserGroup,
} from '@douyinfe/semi-icons';
import {
  ChatThread,
  type ChatSendPayload,
  type ChatQueueActions,
  type ChatComposerHandle,
  type ChatComposerDraftSnapshot,
} from '@axclogo/uikit/chat';
import type {
  ChatActor,
  ChatMessage,
  ChatPart,
  ChatPartStatus,
  ChatPrompt,
  ChatQueueItem,
  ChatSendMode,
} from '@axclogo/uikit/chat/core';
import { Dialog, useAsyncAction } from '@axclogo/uikit/feedback';
import '@axclogo/uikit/chat/styles.css';
import '@axclogo/uikit/list/styles.css';
import '@axclogo/uikit/feedback/styles.css';
import '@axclogo/uikit/drawer/styles.css';
import '@axclogo/uikit/code-editor/styles.css';
import {
  type ConversationClient,
  type Scope,
  type Meta,
  type Message,
  type MessagePart,
  type Command,
  type Prompt,
  type AccessChoice,
  type Grant,
  type QueueItem,
  type ApprovalMode,
  resourceKey,
  scopeKey,
} from './core';
import { useResource, errorText } from './state';
import { HttpError } from './client';
import { attachmentUploader } from './attachments';
import { statusLabel, partLabel, activityLabel } from './labels';
import { StructuredResult, parseStructured } from './structured';
import { useStudio } from './provider';
import { Combobox } from './select';
import { formatTime, LoadState } from './studio/page';
import { keys } from './query-keys';
import './workbench.css';

export interface WorkbenchProps {
  scope: Scope;
  className?: string;
  /** Agent preselected when the workbench mounts. */
  initialAgentId?: string;
  /** Host-owned Agent management controls next to the picker; Workbench never imports the editor. */
  renderAgentActions?: (actions: WorkbenchAgentActions) => React.ReactNode;
  /** Extra controls under the conversation header. */
  toolbar?: React.ReactNode;
  /** Called when a conversation belongs to another page and the user wants to continue there. */
  openSource?: (meta: Meta) => void;
}

export interface WorkbenchAgentActions {
  /** Currently selected Agent ID, if any. */
  agentId: string;
  /** Select a newly created Agent and refresh conversation catalogs after a save. */
  onSaved: (agentId?: string) => void;
}

type TagColor = 'red' | 'blue' | 'grey' | 'orange';
const tone = (s: string): TagColor =>
  s === 'failed'
    ? 'red'
    : s === 'running' || s === 'completed'
      ? 'blue'
      : s === 'idle' || s === 'forked'
        ? 'grey'
        : 'orange';
const DOTS = new Set(['running', 'completed', 'failed', 'interrupted', 'cancelled', 'idle']);

/**
 * Chat workbench: agent picker, conversation tree with unlimited fork depth, thread and composer.
 * The same component serves the full page and narrow embedded drawers (responds to its own width).
 * 会话工作台：整页与窄抽屉共用，按组件自身宽度响应。
 */
export function Workbench(props: WorkbenchProps) {
  return <WorkbenchScope key={scopeKey(props.scope)} {...props} />;
}

type ConversationDraft = {
  snapshot: ChatComposerDraftSnapshot;
  handle: ChatComposerHandle | null;
};

function WorkbenchScope({
  scope,
  className,
  initialAgentId,
  renderAgentActions,
  toolbar,
  openSource,
}: WorkbenchProps) {
  const { client } = useStudio<ConversationClient>();
  const qc = useQueryClient();
  const [agentId, setAgentId] = React.useState(initialAgentId ?? '');
  const [selected, setSelected] = React.useState<string>();
  const [listOpen, setListOpen] = React.useState(false);
  const [error, setError] = React.useState('');
  const { busy: creating, run: createConversation } = useAsyncAction((e) => setError(errorText(e)));
  const [liveMeta, setLiveMeta] = React.useState<Meta>();
  const drafts = React.useRef(new Map<string, ConversationDraft>());
  const catalog = useQuery({
    queryKey: keys.catalog(scopeKey(scope)),
    queryFn: ({ signal }) => client.catalog(scope, signal),
  });
  const agent = agentId || catalog.data?.defaultAgentId || '';
  const listKey = [...keys.conversations(scopeKey(scope)), 'agent', agent];
  const list = useQuery({
    queryKey: listKey,
    queryFn: ({ signal }) =>
      client.list('conversation', scope, { keyword: '', mode: '', status: '', agentId: agent }, signal),
    enabled: !!agent || !!scope.shortcut,
  });
  const reload = () => void qc.invalidateQueries({ queryKey: keys.conversations(scopeKey(scope)) });
  const rows = React.useMemo(
    () => list.data?.map((m) => (m.id === liveMeta?.id ? liveMeta : m)),
    [list.data, liveMeta],
  );
  // Live status from the open conversation reflows into the list. / 打开会话的实时状态回写列表。
  const onUpdated = React.useCallback((meta: Meta) => setLiveMeta(meta), []);
  const choose = (id: string) => {
    setSelected(id);
    setListOpen(false);
  };
  const chosen = rows?.find((m) => m.id === selected);
  const active = rows?.filter((m) => !m.archived);
  const [deleting, setDeleting] = React.useState<Meta>();
  // Quick actions from the list: archive / restore, and a confirmed delete when the host allows it.
  // 列表快捷操作：归档、恢复；宿主允许时可删除，且需确认。
  const rowAction = (m: Meta, type: 'archive' | 'unarchive' | 'delete') => {
    if (type === 'delete') return setDeleting(m);
    setError('');
    void client
      .command({ kind: 'conversation', scope, id: m.id }, { type })
      .then(() => {
        if (type === 'archive' && (selected === m.id || isDescendant(rows ?? [], m.id, selected)))
          setSelected(undefined);
        reload();
      })
      .catch((e) => setError(errorText(e)));
  };
  const agents = catalog.data?.agents ?? [];
  const create = () => {
    void createConversation(async () => {
      setError('');
      const conversation = await client.create(scope, agent);
      choose(conversation.id);
      reload();
    });
  };
  const listToggle = (
    <Button
      theme="borderless"
      type="tertiary"
      size="small"
      className="axc-wb-compact-only"
      icon={<IconSidebar aria-hidden />}
      aria-expanded={listOpen}
      aria-controls="axc-conversation-list"
      onClick={() => setListOpen((v) => !v)}
    >
      会话列表
    </Button>
  );
  return (
    <section className={className ? `axc-wb ${className}` : 'axc-wb'} aria-label="Agent 工作台">
      <aside
        id="axc-conversation-list"
        aria-label="会话侧栏"
        className={listOpen ? 'axc-wb-side is-open' : 'axc-wb-side'}
      >
        <div className="axc-wb-side-top">
          <div className="axc-wb-row">
            <div className="axc-wb-grow">
              <Combobox
                aria-label="Agent"
                value={chosen?.agentId ?? (agent || null)}
                clearable={false}
                onChange={(v) => {
                  if (!v) return;
                  setAgentId(v);
                  setSelected(undefined);
                }}
                placeholder="选择 Agent"
                groups={[
                  {
                    label: 'Agent',
                    options: agents.map((a) => ({ value: a.id, label: `${a.avatar ?? '🤖'} ${a.name}` })),
                  },
                ]}
              />
            </div>
            {renderAgentActions?.({
              agentId: agent,
              onSaved: (savedId) => {
                if (savedId) setAgentId(savedId);
                void qc.invalidateQueries({ queryKey: keys.catalogRoot });
              },
            })}
            <Button
              theme="borderless"
              type="tertiary"
              className="axc-wb-compact-only"
              icon={<IconClose aria-hidden />}
              aria-label="收起会话列表"
              onClick={() => setListOpen(false)}
            />
          </div>
          {catalog.data?.create && (
            <Button
              block
              theme={selected ? 'solid' : 'light'}
              icon={<IconPlus aria-hidden />}
              loading={creating}
              disabled={!agent}
              onClick={create}
            >
              新会话
            </Button>
          )}
        </div>
        <Typography.Text type="tertiary" size="small" className="axc-wb-side-title">
          历史会话
        </Typography.Text>
        <nav aria-label="会话列表" className="axc-wb-side-list">
          {active?.length === 0 && (
            <Typography.Paragraph type="tertiary" className="axc-wb-side-empty">
              还没有会话
            </Typography.Paragraph>
          )}
          {active && (
            <ConversationTree rows={active} selected={selected} onChoose={choose} onAction={rowAction} />
          )}
        </nav>
      </aside>
      {listOpen && (
        <button
          type="button"
          aria-label="关闭会话侧栏遮罩"
          className="axc-wb-mask"
          onClick={() => setListOpen(false)}
        />
      )}
      <main className="axc-wb-main">
        <LoadState
          loading={!selected && catalog.isLoading}
          error={error || catalog.error || list.error}
          onRetry={() => {
            setError('');
            void catalog.refetch();
            void list.refetch();
          }}
        />
        {selected ? (
          <Conversation
            key={resourceKey({ kind: 'conversation', scope, id: selected })}
            drafts={drafts.current}
            scope={scope}
            id={selected}
            toolbar={toolbar}
            openSource={openSource}
            listToggle={listToggle}
            onUpdated={onUpdated}
            onSelect={(id) => {
              choose(id);
              reload();
            }}
            onDelete={() => {
              setSelected(undefined);
              reload();
            }}
          />
        ) : (
          <div className="axc-wb-column">
            <div className="axc-wb-compact-bar">{listToggle}</div>
            <div className="axc-wb-welcome">
              <div className="axc-wb-welcome-avatar">
                {agents.find((a) => a.id === agent)?.avatar ?? '🤖'}
              </div>
              <Typography.Title heading={4}>从一个问题开始</Typography.Title>
              <Typography.Paragraph type="secondary" style={{ maxWidth: '40em' }}>
                {agents.length
                  ? '选择 Agent 并新建会话，或打开一条历史会话。'
                  : '还没有可用的 Agent。先在「Agent」里新建并启用一个。'}
              </Typography.Paragraph>
              {catalog.data?.create && (
                <Button theme="solid" loading={creating} disabled={!agent} onClick={create}>
                  开始对话
                </Button>
              )}
              {toolbar}
            </div>
          </div>
        )}
      </main>
      <Dialog
        open={!!deleting}
        onClose={() => setDeleting(undefined)}
        title={`永久删除「${deleting?.title}」？`}
        okType="danger"
        okText="永久删除"
        onOk={() =>
          client.command({ kind: 'conversation', scope, id: deleting!.id }, { type: 'delete' }).then(() => {
            if (selected === deleting!.id) setSelected(undefined);
            reload();
          })
        }
      >
        会话的消息与附件会被删除，无法恢复；它的分支会保留。
      </Dialog>
    </section>
  );
}

function isDescendant(rows: Meta[], ancestor: string, id?: string) {
  const parent = new Map(rows.map((r) => [r.id, r.parentId ?? null]));
  for (let p = id && parent.get(id); p; p = parent.get(p)) if (p === ancestor) return true;
  return false;
}

// ---------- Conversation tree (forks nest under their parent, any depth) ----------
function ConversationTree({
  rows,
  selected,
  onChoose,
  onAction,
  archived = false,
}: {
  rows: Meta[];
  selected?: string;
  onChoose: (id: string) => void;
  onAction: (m: Meta, type: 'archive' | 'unarchive' | 'delete') => void;
  archived?: boolean;
}) {
  const { children, roots, parentOf } = React.useMemo(() => {
    const ids = new Set(rows.map((r) => r.id));
    const children = new Map<string, Meta[]>();
    const parentOf = new Map<string, string>();
    const roots: Meta[] = [];
    for (const r of rows) {
      const p = r.parentId && ids.has(r.parentId) ? r.parentId : null;
      if (p) {
        parentOf.set(r.id, p);
        children.set(p, [...(children.get(p) ?? []), r]);
      } else roots.push(r);
    }
    return { children, roots, parentOf };
  }, [rows]);
  const [open, setOpen] = React.useState<Set<string>>(new Set());
  // Reveal the selected conversation by expanding its ancestors. / 展开选中会话的所有祖先。
  React.useEffect(() => {
    if (!selected) return;
    setOpen((prev) => {
      const next = new Set(prev);
      for (let p = parentOf.get(selected); p; p = parentOf.get(p)) next.add(p);
      return next.size === prev.size ? prev : next;
    });
  }, [selected, parentOf]);
  const render = (m: Meta, depth: number): React.ReactNode => {
    const kids = children.get(m.id) ?? [];
    const expanded = open.has(m.id);
    return (
      <li
        key={m.id}
        role="treeitem"
        aria-expanded={kids.length ? expanded : undefined}
        aria-selected={selected === m.id}
      >
        <div
          className={selected === m.id ? 'axc-wb-node is-selected' : 'axc-wb-node'}
          style={{ paddingLeft: 4 + depth * 14 }}
        >
          {kids.length > 0 ? (
            <Button
              size="small"
              theme="borderless"
              type="tertiary"
              aria-label={expanded ? `收起 ${m.title} 的分支` : `展开 ${m.title} 的 ${kids.length} 个分支`}
              icon={<IconChevronRight aria-hidden className={expanded ? 'axc-wb-caret is-open' : 'axc-wb-caret'} />}
              onClick={() =>
                setOpen((prev) => {
                  const next = new Set(prev);
                  if (next.has(m.id)) next.delete(m.id);
                  else next.add(m.id);
                  return next;
                })
              }
            />
          ) : (
            <span className="axc-wb-node-gap">{depth > 0 && <IconBranch aria-hidden size="small" />}</span>
          )}
          <button
            type="button"
            aria-current={selected === m.id}
            onClick={() => onChoose(m.id)}
            className="axc-wb-node-main"
          >
            <span className="axc-wb-node-title">{m.title}</span>
            <span className="axc-wb-node-meta">
              <span className={`axc-wb-dot is-${DOTS.has(m.status) ? m.status : 'idle'}`} />
              <span className="axc-wb-ellipsis">
                {statusLabel(m.status)}
                {m.createdAt && ` · ${formatTime(m.createdAt).slice(5)}`}
                {kids.length > 0 && ` · ${kids.length} 个分支`}
              </span>
            </span>
          </button>
          <span className="axc-wb-node-actions">
            {archived ? (
              <>
                <Tooltip content="恢复">
                  <Button
                    size="small"
                    theme="borderless"
                    type="tertiary"
                    icon={<IconUndo aria-hidden />}
                    aria-label={`恢复 ${m.title}`}
                    onClick={() => onAction(m, 'unarchive')}
                  />
                </Tooltip>
                <Tooltip content="永久删除">
                  <Button
                    size="small"
                    theme="borderless"
                    type="danger"
                    icon={<IconDelete aria-hidden />}
                    aria-label={`删除 ${m.title}`}
                    disabled={!m.capabilities.delete}
                    onClick={() => onAction(m, 'delete')}
                  />
                </Tooltip>
              </>
            ) : (
              <>
                <Tooltip
                  content={
                    m.capabilities.archive ? (kids.length ? '归档（含分支）' : '归档') : '运行中，结束后可归档'
                  }
                >
                  <Button
                    size="small"
                    theme="borderless"
                    type="tertiary"
                    icon={<IconArchive aria-hidden />}
                    aria-label={`归档 ${m.title}`}
                    disabled={!m.capabilities.archive}
                    onClick={() => onAction(m, 'archive')}
                  />
                </Tooltip>
                {/* Hosts without an archive step allow deleting live conversations. / 无归档流程的宿主可直接删除。 */}
                {m.capabilities.delete && (
                  <Tooltip content="永久删除">
                    <Button
                      size="small"
                      theme="borderless"
                      type="danger"
                      icon={<IconDelete aria-hidden />}
                      aria-label={`删除 ${m.title}`}
                      onClick={() => onAction(m, 'delete')}
                    />
                  </Tooltip>
                )}
              </>
            )}
          </span>
        </div>
        {kids.length > 0 && expanded && (
          <ul role="group" className="axc-wb-tree-group">
            {kids.map((k) => render(k, depth + 1))}
          </ul>
        )}
      </li>
    );
  };
  return (
    <ul role="tree" aria-label={archived ? '已归档会话' : '会话'} className="axc-wb-tree">
      {roots.map((r) => render(r, 0))}
    </ul>
  );
}

// ---------- Messages ----------
type PresentationValue = {
  /** Open another conversation (session tool cards, notices). / 打开其他会话。 */
  open: (id: string) => void;
  /** Live meta of conversations referenced by session tools. / 会话工具引用的会话的实时信息。 */
  sessionMeta: (id: string) => Meta | undefined;
  /** Tool display names declared by the engine plugins. / 引擎插件声明的工具显示名。 */
  tools: ToolNames;
};
/** Tool name -> display name, and the tools of the sessions plugin. / 工具显示名与会话插件的工具。 */
type ToolNames = { label: (name: string) => string; sessions: Set<string> };
function useToolNames(): ToolNames {
  const { toolCatalog } = useStudio<ConversationClient>();
  const plugins = useQuery({
    queryKey: keys.plugins,
    queryFn: ({ signal }) => toolCatalog!(signal),
    enabled: !!toolCatalog,
    staleTime: Infinity,
  });
  return React.useMemo(() => {
    const names = new Map<string, string>();
    for (const p of plugins.data ?? []) for (const t of p.tools) names.set(t.name, t.displayName);
    const sessions = (plugins.data ?? []).flatMap((plugin) =>
      plugin.tools.filter((tool) => tool.capability === 'session_read' || tool.capability === 'session_operate'),
    );
    // Tools a plugin did not declare (MCP, custom) keep their own name. / 未声明的工具（MCP、自定义）保留原名。
    return { label: (name) => names.get(name) ?? name, sessions: new Set(sessions.map((t) => t.name)) };
  }, [plugins.data]);
}
// Always provided by Conversation. / 始终由 Conversation 提供。
const Presentation = React.createContext<PresentationValue | null>(null);

/** Host-only parts ChatThread has no type for, rendered through `renderPart`. / ChatThread 无对应类型的宿主部件。 */
type CustomData =
  | { kind: 'notice'; message: Message }
  | { kind: 'host'; node: React.ReactNode }
  | { kind: 'session-tool'; part: MessagePart }
  | { kind: 'part'; part: MessagePart; streaming?: boolean };
const custom = (id: string, data: CustomData): ChatPart => ({ id, type: 'custom', kind: data.kind, data });
const partStatus = (s: string | undefined): ChatPartStatus =>
  s === 'running'
    ? 'running'
    : s === 'failed'
      ? 'failed'
      : s === 'cancelled' || s === 'interrupted'
        ? 'aborted'
        : s === 'pending'
          ? 'pending'
          : 'done';
const actorOf = (m: Message) => `${m.role}:${m.actor}`;

/** Host message -> ChatThread message (parts, actions, usage, attachments). / 宿主消息转换为 ChatThread 消息。 */
function toChat(
  m: Message,
  o: {
    sessions: Set<string>;
    fork: boolean;
    edit: boolean;
    render?: (m: Message) => React.ReactNode;
  },
): ChatMessage {
  const base = {
    id: m.id,
    actorId: actorOf(m),
    createdAt: m.createdAt,
    status: m.streaming ? ('streaming' as const) : ('done' as const),
    ...(m.attachments?.length ? { attachments: m.attachments } : {}),
  };
  if (m.kind === 'notice')
    return { ...base, role: 'system', parts: [custom(`${m.id}:notice`, { kind: 'notice', message: m })] };
  const hosted = o.render?.(m);
  const parts: ChatPart[] =
    hosted !== undefined && hosted !== null
      ? [custom(`${m.id}:host`, { kind: 'host', node: hosted })]
      : m.parts
        ? m.parts.map((p): ChatPart => {
            if (p.kind === 'text') return { id: p.id, type: 'text', text: p.text };
            if (p.kind === 'thinking')
              return {
                id: p.id,
                type: 'reasoning',
                text: p.text,
                status: m.streaming && !p.status ? 'running' : partStatus(p.status),
                ...(p.title && p.title !== partLabel('thinking') ? { title: p.title } : {}),
              };
            if (p.kind === 'tool') {
              if (o.sessions.has(p.title!)) return custom(p.id, { kind: 'session-tool', part: p });
              const evidence =
                p.metadata &&
                ((Array.isArray(p.metadata.artifacts) && p.metadata.artifacts.length > 0) ||
                  p.metadata.file_changes);
              const output = m.streaming
                ? undefined
                : evidence
                  ? { result: parseStructured(p.text) ?? p.text, metadata: p.metadata }
                  : parseStructured(p.text);
              return {
                id: p.id,
                type: 'tool',
                toolCallId: p.id,
                toolName: p.title ?? partLabel('tool'),
                status: partStatus(p.status),
                ...(output !== undefined ? { output } : p.text ? { summary: p.text } : {}),
              };
            }
            return custom(p.id, { kind: 'part', part: p, streaming: m.streaming });
          })
        : m.text
          ? [{ id: `${m.id}:text`, type: 'text', text: m.text }]
          : [];
  if (m.role === 'user')
    return {
      ...base,
      role: 'user',
      parts,
      ...(o.edit && m.kind === 'chat' && m.startsRun && m.rewindable ? { actions: { edit: true } } : {}),
    };
  return {
    ...base,
    role: m.role,
    parts,
    ...(m.usage ? { usage: m.usage } : {}),
    ...(m.role === 'assistant' ? { actions: { copy: true, fork: o.fork } } : {}),
  };
}

/**
 * Completion notice of a background conversation. The model receives it as a user message; the thread shows it
 * as a system card, never as the user's own words. / 后台会话完成通知：模型侧是 user 消息，界面显示为系统卡片。
 */
function NoticeCard({ message: m, open }: { message: Message; open: (id: string) => void }) {
  const [head, ...rest] = m.text.split('\n');
  const body = rest.slice(0, -1).join('\n').trim();
  return (
    <section
      aria-label="后台会话通知"
      data-notice-held={m.held ? 'true' : undefined}
      className="axc-wb-notice"
    >
      <header className="axc-wb-row">
        <IconBell aria-hidden size="small" />
        <Typography.Text strong className="axc-wb-grow">
          {head}
        </Typography.Text>
        {m.held && (
          <Tag size="small" type="ghost">
            等待继续
          </Tag>
        )}
        {m.sourceSessionId && <SessionStatus id={m.sourceSessionId} />}
        {m.sourceSessionId && (
          <Button
            size="small"
            theme="borderless"
            icon={<IconExternalOpen aria-hidden />}
            onClick={() => open(m.sourceSessionId!)}
          >
            打开会话
          </Button>
        )}
      </header>
      {body && (
        <Typography.Paragraph type="secondary" style={{ margin: '8px 0 0' }} className="axc-wb-notice-body">
          {body}
        </Typography.Paragraph>
      )}
    </section>
  );
}

function StatusBadge({ meta }: { meta: Meta }) {
  return (
    <span aria-label="目标会话状态">
      <Tag size="small" color={tone(meta.status)}>
        {meta.archived ? '已归档' : statusLabel(meta.status)}
      </Tag>
    </span>
  );
}
function SessionStatus({ id }: { id: string }) {
  const meta = React.useContext(Presentation)!.sessionMeta(id);
  return meta ? <StatusBadge meta={meta} /> : null;
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
/** session_* tool call: target conversation, outcome and a jump link. / 会话工具卡片：目标、结果与跳转。 */
function SessionToolCard({ part }: { part: MessagePart }) {
  const p = React.useContext(Presentation)!;
  const data = parseJson(part.text) ?? {};
  const target = typeof data.session_id === 'string' ? data.session_id : '';
  const meta = target ? p.sessionMeta(target) : undefined;
  const running = part.status === 'running';
  const outcome =
    part.status === 'failed'
      ? part.text.slice(0, 120)
      : data.accepted === true
        ? '已接收'
        : data.stopped === true
          ? '已停止'
          : data.stopped === false
            ? '没有在运行'
            : data.watching === true
              ? '已订阅'
              : data.watching === false
                ? '已取消订阅'
                : typeof data.count === 'number'
                  ? `${data.count} 个会话`
                  : data.timed_out === true
                    ? '等待超时'
                    : '';
  return (
    <div data-session-tool={part.title} className="axc-wb-card axc-wb-row">
      <IconUserGroup aria-hidden size="small" />
      <Typography.Text type="tertiary">{p.tools.label(part.title!)}</Typography.Text>
      {target && (
        <Typography.Text strong ellipsis className="axc-wb-session-target">
          {meta?.title ?? String(data.title || target)}
        </Typography.Text>
      )}
      {meta && <StatusBadge meta={meta} />}
      <Typography.Text
        size="small"
        type={part.status === 'failed' ? 'danger' : 'tertiary'}
        className="axc-wb-grow axc-wb-ellipsis"
      >
        {running ? '' : outcome}
      </Typography.Text>
      {running ? (
        <Tag size="small" color="blue">
          {statusLabel('running')}
        </Tag>
      ) : (
        target && (
          <Button size="small" theme="borderless" icon={<IconExternalOpen aria-hidden />} onClick={() => p.open(target)}>
            打开
          </Button>
        )
      )}
    </div>
  );
}

/** Artifact and sub-agent parts: collapsed card with the structured result. / 产物与子 Agent 部件。 */
function PartBlock({ part, streaming }: { part: MessagePart; streaming?: boolean }) {
  const running = part.status === 'running';
  return (
    <div className="axc-wb-card axc-wb-part">
      <Collapse>
        <Collapse.Panel
          itemKey="body"
          header={
            <span className="axc-wb-row axc-wb-grow">
              <IconFile aria-hidden size="small" />
              <Typography.Text type="tertiary">{partLabel(part.kind)}</Typography.Text>
              {part.title && part.title !== partLabel(part.kind) && (
                <Typography.Text code>{part.title}</Typography.Text>
              )}
              <span className="axc-wb-grow" />
              {part.status && (
                <Tag size="small" color={part.status === 'failed' ? 'red' : running ? 'blue' : 'grey'}>
                  {statusLabel(part.status)}
                </Tag>
              )}
            </span>
          }
        >
          <StructuredResult text={part.text} streaming={streaming} />
        </Collapse.Panel>
      </Collapse>
    </div>
  );
}
function renderCustom(part: Extract<ChatPart, { type: 'custom' }>, open: (id: string) => void) {
  const data = part.data as CustomData;
  if (data.kind === 'notice') return <NoticeCard message={data.message} open={open} />;
  if (data.kind === 'host') return <>{data.node}</>;
  if (data.kind === 'session-tool') return <SessionToolCard part={data.part} />;
  return <PartBlock part={data.part} streaming={data.streaming} />;
}

// ---------- Conversation ----------
function Conversation({
  drafts,
  scope,
  id,
  toolbar,
  openSource,
  listToggle,
  onSelect,
  onDelete,
  onUpdated,
}: {
  drafts: Map<string, ConversationDraft>;
  scope: Scope;
  id: string;
  toolbar?: React.ReactNode;
  openSource?: (meta: Meta) => void;
  listToggle: React.ReactNode;
  onSelect: (id: string) => void;
  onDelete: () => void;
  onUpdated: (meta: Meta) => void;
}) {
  const { client, Link, protocolLinks, renderMessage } = useStudio<ConversationClient>();
  const resource = React.useMemo(() => ({ kind: 'conversation' as const, scope, id }), [scope, id]);
  const threadId = resourceKey(resource);
  const composer = React.useRef<ChatComposerHandle | null>(null);
  const restored = React.useRef(false);
  const savedDraft = React.useRef<ConversationDraft>();
  // Keep a draft's identity across remounts; edits create a new entry, so late sends cannot clear new input.
  // 草稿跨卸载保留身份，编辑后建立新记录，避免迟到的发送结果清空新输入。
  const rememberDraft = React.useCallback(
    (handle: ChatComposerHandle) => {
      const snapshot = handle.getDraft();
      const entry =
        savedDraft.current?.snapshot.revision === snapshot.revision
          ? savedDraft.current
          : { snapshot, handle };
      entry.snapshot = snapshot;
      entry.handle = handle;
      savedDraft.current = entry;
      drafts.set(threadId, entry);
      return entry;
    },
    [drafts, threadId],
  );
  const bindComposer = React.useCallback(
    (handle: ChatComposerHandle | null) => {
      if (!handle && composer.current) rememberDraft(composer.current).handle = null;
      composer.current = handle;
      if (handle) {
        if (!restored.current) {
          restored.current = true;
          const entry = drafts.get(threadId);
          if (entry) {
            handle.setDraft(entry.snapshot);
            entry.snapshot = handle.getDraft();
            savedDraft.current = entry;
          }
        }
        rememberDraft(handle);
      }
    },
    [drafts, threadId, rememberDraft],
  );
  const [recall, setRecall] = React.useState<{ item: ChatQueueItem; draft: ChatComposerDraftSnapshot }>();
  const recalling = React.useRef(false);
  const { snapshot: s, error, busy, command } = useResource(client, resource);
  const catalog = useQuery({
    queryKey: keys.catalog(scopeKey(scope)),
    queryFn: ({ signal }) => client.catalog(scope, signal),
  });
  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const meta = s?.meta;
  React.useEffect(() => {
    if (meta) onUpdated(meta);
  }, [meta, onUpdated]);
  const [uploadError, setUploadError] = React.useState('');
  const [forkOpen, setForkOpen] = React.useState(false);
  const [infoOpen, setInfoOpen] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [queueMode, setQueueMode] = React.useState(false);
  const [priorityQueue, setPriorityQueue] = React.useState(false);
  // One request id per edit, shared by preview and confirm. / 每次编辑一个请求 ID，预览与确认共用。
  const editReceipt = React.useRef('');
  const canUpload = React.useRef(false);
  const upload = React.useMemo(
    () =>
      attachmentUploader(
        (file, signal) => client.upload!(resource, file, signal),
        setUploadError,
        () => canUpload.current,
      ),
    [client, resource],
  );
  const blocked = !!s?.meta.source && !scope.shortcut;
  const c = s?.meta.capabilities;
  const running = s?.meta.status === 'running';
  canUpload.current = !!c?.upload && !blocked;
  // ChatComposer exposes direct send and queue; the engine's insert and priority variants remain host-owned.
  // ChatComposer 只暴露直接发送与排队；引擎的 insert 与 priority 变体由宿主选择。
  const directMode: ChatSendMode = 'send';
  const canDirect = !running || !!c?.insert;
  const canEnqueue = !!c?.enqueue;
  const canPriority = !!c?.priority;
  const canQueue = running && (canEnqueue || canPriority);
  const queuedCommandMode = priorityQueue && canPriority ? 'priority' : canEnqueue ? 'enqueue' : 'priority';
  const effectiveQueueMode = canQueue && (!canDirect || queueMode);
  const sendModes: ChatSendMode[] = running
    ? canDirect
      ? canQueue
        ? ['send', 'queue']
        : ['send']
      : canQueue
        ? ['queue']
        : ['send']
    : ['send'];
  React.useEffect(() => {
    if (!canQueue) setQueueMode(false);
    if (!canPriority) setPriorityQueue(false);
  }, [canQueue, canPriority]);
  const disabledReason = blocked
    ? '回来源页继续对话'
    : running
      ? canDirect || canQueue
        ? undefined
        : '运行中，暂不能发送'
      : c?.send
        ? undefined
        : '当前不能发送消息';
  const act = (action: Command) => {
    void command(action)
      .then((result) => {
        if (!mounted.current) return;
        if (result.resource) onSelect(result.resource.id);
        if (action.type === 'delete') onDelete();
      })
      // Failures are already shown in the header via useResource's error state. / 失败已由 useResource 的 error 展示。
      .catch(() => {});
  };
  const send = async ({ requestId, text, attachments, mode }: ChatSendPayload) => {
    setUploadError('');
    const submitted = composer.current ? rememberDraft(composer.current) : undefined;
    const engineMode = mode === 'queue' ? queuedCommandMode : running && c?.insert ? 'insert' : 'send';
    await command({ type: 'send', requestId, text, attachments, mode: engineMode });
    if (!mounted.current && submitted && drafts.get(threadId) === submitted) {
      if (submitted.handle) {
        if (submitted.handle.setDraft({ text: '', attachments: [] }, submitted.snapshot))
          submitted.snapshot = submitted.handle.getDraft();
      } else drafts.delete(threadId);
    }
  };
  const recallQueued = async () => {
    const handle = composer.current;
    if (!handle || !recall) return false;
    // Confirmed replacement aborts pending uploads before the queue mutation. / 确认替换后先中止旧上传再修改队列。
    const previous = handle.getDraft();
    if (!handle.setDraft(recall.draft, recall.draft)) {
      setRecall({ ...recall, draft: handle.getDraft() });
      throw new Error('草稿已变化，请核对后重新确认取回');
    }
    setRecall({ ...recall, draft: handle.getDraft() });
    const applyDraft = (draft: Pick<ChatComposerDraftSnapshot, 'text' | 'attachments'>) => {
      if (!handle.setDraft(draft))
        drafts.set(threadId, { snapshot: { ...draft, threadId, revision: 0 }, handle: null });
      else handle.focus();
    };
    recalling.current = true;
    let result;
    try {
      result = await command({ type: 'cancelRequest', requestId: recall.item.id });
    } catch (error) {
      if (error instanceof HttpError && error.status >= 400 && error.status < 500) {
        handle.setDraft(previous);
        setRecall({ ...recall, draft: previous });
      } else {
        applyDraft({ text: recall.item.text, attachments: recall.item.attachments ?? [] });
      }
      throw error;
    } finally {
      recalling.current = false;
    }
    const event = result.events?.find((e) => e.kind === 'queue' && e.value.id === recall.item.id);
    if (!event || event.kind !== 'queue') throw new Error('取回未返回排队消息，请刷新会话核对');
    applyDraft({ text: event.value.text, attachments: event.value.attachments ?? [] });
  };
  // Conversations referenced by session tools or notices, refreshed while any of them is running.
  // 会话工具或通知引用的会话；其中有运行中的会话时定期刷新。
  const referenced = React.useMemo(
    () =>
      (s?.messages ?? []).some(
        (m) =>
          m.kind === 'notice' || m.parts?.some((x) => x.kind === 'tool' && x.title?.startsWith('session_')),
      ),
    [s?.messages],
  );
  const others = useQuery({
    queryKey: [...keys.conversations(scopeKey(scope)), 'all'],
    queryFn: ({ signal }) =>
      client.list('conversation', scope, { keyword: '', mode: '', status: '', agentId: '' }, signal),
    enabled: referenced,
    refetchInterval: (q) => (q.state.data?.some((m) => m.status === 'running') ? 5000 : false),
  });
  const tools = useToolNames();
  const sessionMeta = React.useCallback(
    (ref: string) => others.data?.find((m) => m.id === ref),
    [others.data],
  );
  const forkAt = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const cp of s?.meta.checkpoints ?? []) if (cp.messageId) map.set(cp.messageId, cp.id);
    return map;
  }, [s?.meta.checkpoints]);
  const canFork = !!c?.fork && !busy;
  const canEdit = !!c?.editMessage && !busy && !blocked;
  const agentInfo = catalog.data?.agents.find((a) => a.id === s?.meta.agentId);
  const messages = React.useMemo(
    () =>
      (s?.messages ?? []).map((m) =>
        toChat(m, {
          sessions: tools.sessions,
          fork: canFork && forkAt.has(m.id),
          edit: canEdit,
          render: renderMessage,
        }),
      ),
    [s?.messages, tools.sessions, canFork, canEdit, forkAt, renderMessage],
  );
  const actors = React.useMemo<ChatActor[]>(() => {
    const seen = new Map<string, ChatActor>();
    for (const m of s?.messages ?? [])
      if (!seen.has(actorOf(m)))
        seen.set(actorOf(m), {
          id: actorOf(m),
          name: m.actor,
          ...(m.role === 'assistant' && agentInfo?.avatar && /^(https?:|\/)/.test(agentInfo.avatar)
            ? { avatar: agentInfo.avatar }
            : {}),
        });
    return [...seen.values()];
  }, [s?.messages, agentInfo?.avatar]);
  const prompts = React.useMemo(
    () =>
      (s?.prompts ?? [])
        .filter((p) => p.status === 'pending')
        .flatMap((p): ChatPrompt[] =>
          p.kind === 'approval'
            ? [
                {
                  id: p.id,
                  type: 'approval',
                  title: p.selfChecked ? 'Agent 已完成自检，想调用工具' : 'Agent 想调用工具',
                  toolName: p.toolName ?? '',
                  ...(p.arguments && Object.keys(p.arguments).length ? { args: p.arguments } : {}),
                  ...(p.riskLevel || p.explanation
                    ? { risk: [p.riskLevel ? `风险：${p.riskLevel}` : '', p.explanation ? `自检说明：${p.explanation}` : ''].filter(Boolean).join('；') }
                    : {}),
                  allowReason: false,
                  status: p.status,
                },
              ]
            : p.kind === 'question'
              ? [
                  {
                    id: p.id,
                    type: 'question',
                    question: p.question ?? '',
                    options: p.options ?? [],
                    allowFreeText: true,
                    status: p.status,
                  },
                ]
              : [
                  {
                    id: p.id,
                    type: 'approval',
                    title: `Agent 想${p.level === 'operate' ? '操作' : '读取'}会话「${p.targetTitle}」`,
                    toolName: 'session_access',
                    approveOptions: accessOptions,
                    allowReason: false,
                    status: p.status,
                  },
                ],
        ),
    [s?.prompts],
  );
  const queued = (s?.queue ?? []).filter((q) => q.mode === 'queue' && q.status === 'pending');
  const queue = React.useMemo(
    () => (s?.queue ?? []).flatMap((q): ChatQueueItem[] => toQueueItem(q)),
    [s?.queue],
  );
  if (!s)
    return (
      <div className="axc-wb-column">
        <div className="axc-wb-compact-bar">{listToggle}</div>
        <Typography.Paragraph
          type={error ? 'danger' : 'tertiary'}
          className="axc-wb-loading"
          role={error ? 'alert' : 'status'}
        >
          {error || '正在读取会话…'}
        </Typography.Paragraph>
      </div>
    );
  const hostMessage = (m: ChatMessage) => s.messages.find((x) => x.id === m.id)!;
  const queueActions: ChatQueueActions = {
    ...(!busy && {
      reorder: (ids: string[]) => {
        // Only the queued group can be ordered. / 只有排队组可以排序。
        if (ids.every((x) => queued.some((q) => q.id === x))) act({ type: 'reorderQueue', ids });
      },
    }),
    ...(!busy && running && { steer: (requestId: string) => act({ type: 'steerQueued', requestId }) }),
    ...(!busy &&
      c?.cancelRequest && {
        remove: (requestId: string) => act({ type: 'cancelRequest', requestId }),
        edit: (requestId: string, text: string) => command({ type: 'editQueued', requestId, text }),
        recall: (item: ChatQueueItem) => {
          const draft = composer.current?.getDraft();
          if (draft) setRecall({ item, draft });
        },
      }),
  };
  const header = (
    <div className="axc-wb-header">
      <div className="axc-wb-header-bar">
        {listToggle}
        <Typography.Title
          heading={6}
          ellipsis={{ showTooltip: true }}
          style={{ margin: 0 }}
          className="axc-wb-header-title"
        >
          {s.meta.title}
        </Typography.Title>
        <span role="status">
          <Tag size="small" color={tone(s.meta.status)}>
            {statusLabel(s.meta.status)}
          </Tag>
        </span>
        {s.meta.archived && (
          <Tag size="small" type="ghost" prefixIcon={<IconArchive aria-hidden />}>
            已归档
          </Tag>
        )}
        {s.meta.parentId && (
          <Tooltip content="这是一个分支会话">
            <IconBranch size="small" aria-label="分支" />
          </Tooltip>
        )}
        {s.meta.editedFrom && (
          <Tag size="small" type="ghost">
            分叉点已被编辑
          </Tag>
        )}
        <span className="axc-wb-grow" />
        <Space spacing={4}>
          {c?.stop && !running && (
            <Button size="small" icon={<IconStop aria-hidden />} disabled={busy} onClick={() => act({ type: 'stop' })}>
              停止运行
            </Button>
          )}
          {c?.resume && (
            <Button size="small" icon={<IconPlay aria-hidden />} disabled={busy} onClick={() => act({ type: 'resume' })}>
              恢复运行
            </Button>
          )}
          <Dropdown
            trigger="click"
            position="bottomRight"
            render={
              <Dropdown.Menu>
                <Dropdown.Item onClick={() => setInfoOpen(true)}>会话信息</Dropdown.Item>
                {c?.fork && (
                  <Dropdown.Item
                    icon={<IconBranch aria-hidden />}
                    disabled={busy || !s.meta.checkpoints.length}
                    onClick={() => setForkOpen(true)}
                  >
                    开分支…
                  </Dropdown.Item>
                )}
                {(c?.archive || c?.delete) && <Dropdown.Divider />}
                {c?.archive && (
                  <Dropdown.Item
                    icon={s.meta.archived ? <IconUndo aria-hidden /> : <IconArchive aria-hidden />}
                    disabled={busy}
                    onClick={() => act({ type: s.meta.archived ? 'unarchive' : 'archive' })}
                  >
                    {s.meta.archived ? '取消归档' : '归档会话'}
                  </Dropdown.Item>
                )}
                {c?.delete && (
                  <Dropdown.Item
                    type="danger"
                    icon={<IconDelete aria-hidden />}
                    disabled={busy}
                    onClick={() => setConfirmDelete(true)}
                  >
                    删除会话
                  </Dropdown.Item>
                )}
              </Dropdown.Menu>
            }
          >
            <Button theme="borderless" type="tertiary" icon={<IconMore aria-hidden />} aria-label="会话操作" />
          </Dropdown>
        </Space>
      </div>
      {toolbar}
      {blocked && (
        <Banner
          type="info"
          closeIcon={null}
          description={
            <Space>
              请回来源页继续对话。
              {openSource && (
                <Button size="small" onClick={() => openSource(s.meta)}>
                  打开来源
                </Button>
              )}
            </Space>
          }
        />
      )}
      {s.activities.length > 0 && (
        <Collapse defaultActiveKey={running ? ['progress'] : []} className="axc-wb-progress">
          <Collapse.Panel
            itemKey="progress"
            header={
              <span>
                执行进度 <Typography.Text type="tertiary">{s.activities.length} 项</Typography.Text>
              </span>
            }
          >
            <Collapse className="axc-wb-progress-list">
              {s.activities.map((a) => (
                <Collapse.Panel
                  key={a.id}
                  itemKey={a.id}
                  data-activity-id={a.id}
                  header={
                    <span className="axc-wb-row axc-wb-grow">
                      <Tag size="small" type="ghost">
                        {activityLabel(a.kind)}
                      </Tag>
                      <span className="axc-wb-grow axc-wb-ellipsis">{tools.label(a.title)}</span>
                      <Typography.Text type="tertiary" size="small">
                        {statusLabel(a.status)}
                      </Typography.Text>
                    </span>
                  }
                >
                  <StructuredResult text={a.detail} />
                </Collapse.Panel>
              ))}
            </Collapse>
          </Collapse.Panel>
        </Collapse>
      )}
    </div>
  );
  const composerTop = (
    <div className="axc-wb-composer-top">
      {(error || uploadError) && (
        <Typography.Text type="danger" role="alert">
          {error || uploadError}
        </Typography.Text>
      )}
      {c?.wake && (
        <section aria-label="自动唤醒已达上限" className="axc-wb-card axc-wb-row">
          <IconBell aria-hidden size="small" />
          <span className="axc-wb-grow">
            自动唤醒已达上限（{s.meta.autoWakeups ?? 0}/{s.meta.maxWakeups ?? '—'}
            ），后台会话的通知已暂存
          </span>
          <Button size="small" theme="solid" disabled={busy} onClick={() => act({ type: 'wake' })}>
            继续
          </Button>
        </section>
      )}
      {c?.sendQueued && queued.length > 0 && (
        <section aria-label="队列已暂停" className="axc-wb-card axc-wb-row">
          <Typography.Text type="tertiary" size="small" className="axc-wb-grow">
            上一轮没有正常完成，队列已暂停。
          </Typography.Text>
          <Button size="small" theme="solid" disabled={busy} onClick={() => act({ type: 'sendQueued' })}>
            发送下一条
          </Button>
        </section>
      )}
    </div>
  );
  return (
    <Presentation.Provider value={{ open: onSelect, sessionMeta, tools }}>
      <div className="axc-wb-column">
        <ChatThread
          className="axc-wb-thread"
          threadId={resourceKey(resource)}
          messages={messages}
          actors={actors}
          prompts={prompts}
          queue={{ items: queue, actions: queueActions }}
          composer={{
            handleRef: bindComposer,
            running,
            sendModes,
            defaultSendMode: effectiveQueueMode ? 'queue' : directMode,
            disabledReason,
            onSend: send,
            onStop: c?.stop ? () => act({ type: 'stop' }) : undefined,
            upload: c?.upload && client.upload && !blocked ? upload : undefined,
            inputLabel: '消息',
            placeholder: '输入消息',
          }}
          renderers={{
            Link,
            protocolLinks,
            toolLabel: tools.label,
            showActorName: (message, previous) => message.actorId !== previous?.actorId,
            renderPromptDetail: (prompt) => {
              const source = s.prompts.find((p) => p.id === prompt.id)!;
              return source.kind === 'session_access' ? <SessionAccessDetail prompt={source} /> : null;
            },
            renderPart: (part) => renderCustom(part, onSelect),
          }}
          actions={{
            onRespond: c?.respond
              ? (promptId, answer) => {
                  const source = s.prompts.find((p) => p.id === promptId)!;
                  if (source.kind === 'session_access') {
                    let choice: string;
                    if ('choice' in answer) choice = answer.choice;
                    else if ('approved' in answer) {
                      choice = answer.approved
                        ? accessOptions.find((option) => option.id === answer.option)!.id
                        : 'deny';
                    } else throw new Error('会话授权回复无效');
                    const allowed = accessOptions.find((option) => option.id === choice);
                    if (!allowed && choice !== 'deny') throw new Error('会话授权回复无效');
                    return command({ type: 'respond', promptId, choice: allowed?.id ?? 'deny' });
                  }
                  if ('choice' in answer) throw new Error('当前提示不支持 choice 回复');
                  return command({
                    type: 'respond',
                    promptId,
                    ...('answer' in answer ? { answer: answer.answer } : { approved: answer.approved }),
                  });
                }
              : undefined,
            onCopy: (m) => navigator.clipboard.writeText(hostMessage(m).text),
            onFork: canFork ? (m) => act({ type: 'fork', checkpointId: forkAt.get(m.id)! }) : undefined,
            onPreviewEdit: canEdit
              ? async (m) => {
                  editReceipt.current = crypto.randomUUID();
                  const r = await command({ type: 'editPreview', messageId: m.id });
                  const p = r.preview;
                  return p
                    ? `将删除 ${p.messages} 条消息，归档 ${p.branches} 个分支和 ${p.sessions} 个派生会话`
                    : '修改后重新发送，这条消息之后的回复会被删除。';
                }
              : undefined,
            onEdit: canEdit
              ? (m, text) =>
                  command({
                    type: 'editMessage',
                    messageId: m.id,
                    requestId: editReceipt.current || crypto.randomUUID(),
                    text: text.trim(),
                    attachments: hostMessage(m).attachments ?? [],
                  })
              : undefined,
          }}
          slots={{
            header,
            composerTop,
            composerTools: (
              <Space spacing={8}>
                <Tooltip content={canQueue && canDirect ? '切换直接发送与队列模式' : '运行中可切换队列模式'}>
                  <Button
                    size="small"
                    theme={effectiveQueueMode ? 'solid' : 'borderless'}
                    type={effectiveQueueMode ? 'primary' : 'tertiary'}
                    aria-label={effectiveQueueMode ? '切换为直接发送' : '切换为队列模式'}
                    disabled={!canQueue || !canDirect}
                    onClick={() => setQueueMode((current) => !current)}
                  >
                    {effectiveQueueMode ? '队列模式' : '直接发送'}
                  </Button>
                </Tooltip>
                {canPriority && (
                  <Button
                    size="small"
                    theme={priorityQueue ? 'solid' : 'borderless'}
                    aria-pressed={priorityQueue}
                    disabled={!effectiveQueueMode}
                    onClick={() => setPriorityQueue((current) => !current)}
                  >
                    优先排队
                  </Button>
                )}
                {c?.approvalMode && s.meta.approvalMode && (
                  <ApprovalMenu
                    mode={s.meta.approvalMode}
                    set={(mode) => act({ type: 'setApprovalMode', approvalMode: mode })}
                  />
                )}
              </Space>
            ),
          }}
        />
      </div>
      <Dialog
        open={!!recall}
        title="取回排队消息"
        okText="取回编辑"
        onClose={() => {
          if (!recalling.current) setRecall(undefined);
        }}
        onOk={recallQueued}
      >
        {recall && (recall.draft.text || recall.draft.attachments.length)
          ? '将替换输入框中现有的文字和附件。取回的消息会退出发送队列，编辑后需重新发送。'
          : '这条消息和附件将回到输入框并退出发送队列，编辑后需重新发送。'}
      </Dialog>
      <Dialog closeOnly open={infoOpen} onClose={() => setInfoOpen(false)} title="会话信息">
        <Descriptions
          size="small"
          data={[
            { key: 'Agent', value: agentInfo?.name ?? s.meta.agentId },
            { key: '创建人', value: s.meta.creator || '—' },
            { key: '创建时间', value: formatTime(s.meta.createdAt) },
            { key: '来源', value: <Typography.Text code>{s.meta.source || '工坊'}</Typography.Text> },
            { key: '会话 ID', value: <Typography.Text code>{s.meta.id}</Typography.Text> },
            ...(s.meta.provenance?.depth
              ? [
                  {
                    key: '派发来源',
                    value: (
                      <Space>
                        第 {s.meta.provenance.depth} 层
                        {s.meta.provenance.parentSessionId && (
                          <Button
                            size="small"
                            theme="borderless"
                            onClick={() => onSelect(s.meta.provenance!.parentSessionId!)}
                          >
                            打开上级会话
                          </Button>
                        )}
                      </Space>
                    ),
                  },
                ]
              : []),
          ]}
        />
        {c?.grants && infoOpen && <GrantList command={command} />}
      </Dialog>
      <Dialog closeOnly open={forkOpen} onClose={() => setForkOpen(false)} title="开分支" width="medium">
        {forkOpen && (
          <ForkPicker
            messages={s.messages}
            checkpoints={s.meta.checkpoints}
            onPick={(checkpointId) => {
              setForkOpen(false);
              act({ type: 'fork', checkpointId });
            }}
          />
        )}
      </Dialog>
      <Dialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="删除这个会话？"
        okType="danger"
        okText="删除会话"
        onOk={() => act({ type: 'delete' })}
      >
        会话的消息与附件会被永久删除，无法恢复；它的分支会保留，并提升到上一级。
      </Dialog>
    </Presentation.Provider>
  );
}

/** Requests still waiting: queued messages and unread insertions. / 仍在等待的请求：排队消息与未读插话。 */
function toQueueItem(q: QueueItem): ChatQueueItem[] {
  const queuedItem = q.mode === 'queue' && q.status === 'pending';
  const inserted = q.mode !== 'queue' && (q.status === 'pending' || q.status === 'accepted');
  if (!queuedItem && !inserted) return [];
  return [
    {
      id: q.id,
      text: q.text,
      mode: queuedItem ? 'queue' : 'insert',
      status: q.status === 'accepted' ? 'accepted' : 'pending',
      ...(q.attachments?.length ? { attachments: q.attachments } : {}),
    },
  ];
}

/**
 * Pick where to branch by reply, not by engine checkpoint ids. The new branch keeps everything up to
 * and including that reply; the original conversation is untouched.
 * 按「哪条回复之后」选择分叉位置：新分支包含到该回复为止的全部内容，原会话不变。
 */
function ForkPicker({
  messages,
  checkpoints,
  onPick,
}: {
  messages: Message[];
  checkpoints: Meta['checkpoints'];
  onPick: (checkpointId: string) => void;
}) {
  const byMessage = new Map<string, string>();
  for (const cp of checkpoints) if (cp.messageId) byMessage.set(cp.messageId, cp.id);
  const points = messages
    .map((m, i) => ({ m, i, cp: byMessage.get(m.id) }))
    .filter((x): x is { m: Message; i: number; cp: string } => !!x.cp)
    .reverse();
  const question = (i: number) => {
    for (let j = i - 1; j >= 0; j--) if (messages[j].role === 'user') return messages[j].text;
    return '';
  };
  const loose = checkpoints.filter((cp) => !cp.messageId);
  return (
    <div className="axc-wb-fork">
      <Typography.Paragraph type="tertiary">
        选择从哪条回复之后分出新会话。新分支保留到这条回复为止的内容，挂在当前会话下方；原会话不受影响。
      </Typography.Paragraph>
      {points.length === 0 && loose.length === 0 && (
        <Typography.Paragraph type="tertiary">这个会话还没有可以分叉的回复。</Typography.Paragraph>
      )}
      <ul className="axc-wb-fork-list" aria-label="分叉位置">
        {points.map(({ m, i, cp }, k) => (
          <li key={cp}>
            <button type="button" onClick={() => onPick(cp)} className="axc-wb-fork-item">
              <Typography.Text type="tertiary" size="small" icon={<IconBranch aria-hidden />}>
                第 {points.length - k} 轮回复之后{k === 0 && ' · 最新'}
              </Typography.Text>
              {question(i) && (
                <Typography.Text type="tertiary" size="small" ellipsis>
                  问：{question(i)}
                </Typography.Text>
              )}
              <Typography.Paragraph ellipsis={{ rows: 2 }}>{m.text || '（无文本内容）'}</Typography.Paragraph>
            </button>
          </li>
        ))}
        {loose.map((cp, k) => (
          <li key={cp.id}>
            <button type="button" onClick={() => onPick(cp.id)} className="axc-wb-fork-item is-loose">
              运行过程中的保存点 {k + 1}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const accessOptions: { id: Exclude<AccessChoice, 'deny'>; label: string }[] = [
  { id: 'session', label: '仅这个会话' },
  { id: 'agent', label: '该 Agent 的全部会话' },
];
/** Host authorization context inside UIKit's approval card. / UIKit 审批卡中的宿主授权上下文。 */
function SessionAccessDetail({ prompt: p }: { prompt: Prompt }) {
  return (
    <Typography.Text type="tertiary" size="small">
      所属 Agent：{p.targetAgentName || p.targetAgentId}
      {p.targetScope && p.targetScope !== 'local' && ` · 空间：${p.targetScope}`}
      {p.level === 'operate' && ' · 操作包括发消息、停止，并包含读取'}
    </Typography.Text>
  );
}

/** Session-access grants of this conversation, revocable. / 本会话的会话授权，可撤销。 */
function GrantList({ command }: { command: (c: Command) => Promise<{ grants?: Grant[] }> }) {
  const [grants, setGrants] = React.useState<Grant[] | null>(null);
  const [error, setError] = React.useState('');
  const load = React.useCallback(() => {
    setError('');
    void command({ type: 'listGrants' })
      .then((r) => setGrants(r.grants ?? []))
      .catch((cause) => setError(errorText(cause)));
  }, [command]);
  React.useEffect(load, [load]);
  return (
    <section aria-label="会话授权" className="axc-wb-grants">
      <Typography.Title heading={6}>会话授权</Typography.Title>
      {error ? (
        <Space>
          <Typography.Text type="danger">授权读取失败：{error}</Typography.Text>
          <Button size="small" onClick={load}>重试</Button>
        </Space>
      ) : grants === null ? (
        <Typography.Text type="tertiary">正在读取…</Typography.Text>
      ) : grants.length === 0 ? (
        <Typography.Text type="tertiary">还没有授权记录。</Typography.Text>
      ) : (
        <ul className="axc-wb-grant-list">
          {grants.map((g) => (
            <li key={g.id} className="axc-wb-row">
              <Tag size="small" color={g.decision === 'granted' ? 'grey' : 'red'}>
                {g.decision === 'granted' ? '允许' : '拒绝'}
                {g.level === 'operate' ? '操作' : '读取'}
              </Tag>
              <span className="axc-wb-grow axc-wb-ellipsis">
                {g.targetType === 'agent'
                  ? `Agent「${g.targetTitle}」的全部会话`
                  : `会话「${g.targetTitle}」`}
                {g.reason === 'timeout' && <Typography.Text type="tertiary">（超时未选择）</Typography.Text>}
              </span>
              <Button
                size="small"
                theme="borderless"
                aria-label={`撤销 ${g.targetTitle}`}
                onClick={() =>
                  void command({ type: 'revokeGrant', grantId: g.id })
                    .then(load)
                    .catch((cause) => setError(errorText(cause)))
                }
              >
                撤销
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const APPROVAL = {
  ask: { icon: IconHandle, label: '需要审批', hint: '有风险的工具调用和访问其他会话前都先问你' },
  auto: { icon: IconShield, label: '自动审批', hint: '只在可能不安全的操作前问你' },
  full: { icon: IconUnlock, label: '完全访问', hint: '不再询问，工具调用和其他会话访问全部放行' },
} as const;
/**
 * How this conversation's actions are approved; applies from the next approval on.
 * 本会话操作的审批方式，从下一次审批起生效。
 */
function ApprovalMenu({ mode, set }: { mode: ApprovalMode; set: (mode: ApprovalMode) => void }) {
  const Current = APPROVAL[mode].icon;
  return (
    <Dropdown
      trigger="click"
      position="topLeft"
      render={
        <Dropdown.Menu className="axc-wb-approval">
          <Dropdown.Title>这个会话的操作如何审批？</Dropdown.Title>
          {(Object.keys(APPROVAL) as ApprovalMode[]).map((key) => {
            const { icon: Icon, label, hint } = APPROVAL[key];
            return (
              <Dropdown.Item
                key={key}
                active={key === mode}
                type={key === 'full' ? 'warning' : undefined}
                icon={<Icon />}
                onClick={() => set(key)}
              >
                <span className="axc-wb-approval-item">
                  <span>{label}</span>
                  <Typography.Text type="tertiary" size="small">
                    {hint}
                  </Typography.Text>
                </span>
                {key === mode && <IconTick aria-label="当前" />}
              </Dropdown.Item>
            );
          })}
        </Dropdown.Menu>
      }
    >
      <Button
        size="small"
        theme="borderless"
        type={mode === 'full' ? 'warning' : 'tertiary'}
        icon={<Current />}
        aria-label={`审批方式：${APPROVAL[mode].label}`}
      >
        {APPROVAL[mode].label}
      </Button>
    </Dropdown>
  );
}
