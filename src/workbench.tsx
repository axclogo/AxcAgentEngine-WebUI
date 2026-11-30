import * as React from 'react';
import {
  useAui,
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  ThreadPrimitive,
  MessagePrimitive,
  ComposerPrimitive,
  AttachmentPrimitive,
  MessageNotSentError,
  useAuiState,
  type ThreadMessageLike,
  type AppendMessage,
} from '@assistant-ui/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  Check,
  ArrowUp,
  Bot,
  Brain,
  ChevronRight,
  GitBranch,
  Info,
  ListTree,
  Loader2,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Plus,
  Square,
  Play,
  Trash2,
  Archive,
  ArchiveRestore,
  Wrench,
  X,
  FileText,
  PanelLeft,
  Users,
  ShieldAlert,
  MessageCircleQuestion,
  GripVertical,
  Hand,
  ShieldCheck,
  ShieldOff,
  ArrowUpToLine,
  ChevronUp,
  ChevronDown,
  BellRing,
  ExternalLink,
  KeyRound,
} from 'lucide-react';
import {
  type Scope,
  type Meta,
  type Message,
  type MessagePart,
  type Command,
  type Prompt,
  type AccessChoice,
  type Grant,
  type EditPreview,
  type QueueItem,
  type ApprovalMode,
  resourceKey,
} from './core';
import { useResource, errorText } from './state';
import { Markdown } from './markdown';
import { attachmentBridge } from './attachments';
import { statusLabel, partLabel, activityLabel } from './labels';
import { StructuredResult } from './structured';
import { useStudio } from './provider';
import { cn } from './lib/utils';
import { Badge, Button, CopyButton, NativeSelect, Textarea } from './ui/primitives';
import {
  Combobox,
  Dialog,
  DialogContent,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  Tip,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Confirm,
} from './ui/overlay';
import { keys, formatTime, formatTokens } from './studio/page';
import { AgentEditor, agentToInput, blankAgent, usePlugins } from './studio/agents';
import type { Agent } from './studio/schema';

export interface WorkbenchProps {
  scope: Scope;
  className?: string;
  /** Agent preselected when the workbench mounts. */
  initialAgentId?: string;
  /** Show 新建 / 编辑 Agent entry points next to the agent picker (needs management API). */
  manageAgents?: boolean;
  /** Extra controls under the conversation header. */
  toolbar?: React.ReactNode;
  /** Called when a conversation belongs to another page and the user wants to continue there. */
  openSource?: (meta: Meta) => void;
}

const dot: Record<string, string> = {
  running: 'bg-primary animate-pulse',
  completed: 'bg-primary/60',
  failed: 'bg-destructive',
  interrupted: 'bg-amber-500',
  cancelled: 'bg-muted-foreground/50',
  idle: 'bg-muted-foreground/30',
};
const tone = (s: string) =>
  s === 'failed'
    ? 'destructive'
    : s === 'running' || s === 'completed'
      ? 'default'
      : s === 'idle'
        ? 'secondary'
        : 'warning';

/**
 * Chat workbench: agent picker, conversation tree with unlimited fork depth, thread and composer.
 * The same component serves the full page and narrow embedded drawers (responds to its own width).
 * 会话工作台：整页与窄抽屉共用，按组件自身宽度响应。
 */
export function Workbench(props: WorkbenchProps) {
  return <WorkbenchScope key={props.scope.key} {...props} />;
}

function WorkbenchScope({
  scope,
  className,
  initialAgentId,
  manageAgents,
  toolbar,
  openSource,
}: WorkbenchProps) {
  const { client } = useStudio();
  const qc = useQueryClient();
  const [agentId, setAgentId] = React.useState(initialAgentId ?? '');
  const [selected, setSelected] = React.useState<string>();
  const [listOpen, setListOpen] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [error, setError] = React.useState('');
  const [editor, setEditor] = React.useState<{ agent?: Agent } | undefined>();
  const [liveMeta, setLiveMeta] = React.useState<Meta>();
  const catalog = useQuery({
    queryKey: keys.catalog(scope.key),
    queryFn: ({ signal }) => client.catalog(scope, signal),
  });
  const agent = agentId || catalog.data?.defaultAgentId || '';
  const listKey = ['conversations', scope.key, agent];
  const list = useQuery({
    queryKey: listKey,
    queryFn: ({ signal }) =>
      client.list('conversation', scope, { keyword: '', mode: '', status: '', agentId: agent }, signal),
    enabled: !!agent || !!scope.shortcut,
  });
  const reload = () => void qc.invalidateQueries({ queryKey: ['conversations', scope.key] });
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
  // Quick actions from the list: archive / restore; delete only for archived (confirmed).
  // 列表快捷操作：归档、恢复；仅已归档会话可删除，且需确认。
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
    setCreating(true);
    setError('');
    void client
      .create(scope, agent)
      .then((m) => {
        choose(m.id);
        reload();
      })
      .catch((e) => setError(errorText(e)))
      .finally(() => setCreating(false));
  };
  const listToggle = (
    <Button
      variant="ghost"
      size="sm"
      className="@4xl:hidden"
      aria-expanded={listOpen}
      aria-controls="axc-conversation-list"
      onClick={() => setListOpen((v) => !v)}
    >
      <PanelLeft />
      会话列表
    </Button>
  );
  const editAgent = async () => {
    const a = await qc.fetchQuery({ queryKey: keys.agents, queryFn: () => client.agents.list() });
    setEditor({ agent: a.find((x) => x.id === (chosen?.agentId ?? agent)) });
  };
  return (
    <section
      className={cn('@container relative flex h-full min-h-0 bg-background', className)}
      aria-label="Agent 工作台"
    >
      <aside
        id="axc-conversation-list"
        aria-label="会话侧栏"
        className={cn(
          'flex w-72 shrink-0 flex-col border-r bg-sidebar',
          '@max-4xl:absolute @max-4xl:inset-y-0 @max-4xl:left-0 @max-4xl:z-30 @max-4xl:w-[min(20rem,88%)] @max-4xl:shadow-xl',
          !listOpen && '@max-4xl:hidden',
        )}
      >
        <div className="flex flex-col gap-2 p-3">
          <div className="flex items-center gap-1.5">
            <Combobox
              aria-label="Agent"
              className="flex-1 bg-card"
              value={chosen?.agentId ?? (agent || null)}
              clearable={false}
              onChange={(v) => {
                if (!v) return;
                setAgentId(v);
                setSelected(undefined);
              }}
              placeholder="选择 Agent"
              searchPlaceholder="搜索 Agent"
              groups={[
                {
                  label: 'Agent',
                  options: agents.map((a) => ({ value: a.id, label: `${a.avatar ?? '🤖'} ${a.name}` })),
                },
              ]}
            />
            {manageAgents && (
              <Menu>
                <MenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label="Agent 管理">
                    <MoreHorizontal />
                  </Button>
                </MenuTrigger>
                <MenuContent>
                  <MenuItem onSelect={() => setEditor({})}>
                    <Plus />
                    新建 Agent
                  </MenuItem>
                  <MenuItem disabled={!agent} onSelect={() => void editAgent()}>
                    <Pencil />
                    编辑当前 Agent
                  </MenuItem>
                </MenuContent>
              </Menu>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              className="@4xl:hidden"
              aria-label="收起会话列表"
              onClick={() => setListOpen(false)}
            >
              <X />
            </Button>
          </div>
          {catalog.data?.create && (
            <Button className="w-full" loading={creating} disabled={!agent} onClick={create}>
              <Plus />
              新会话
            </Button>
          )}
          {(error || catalog.error || list.error) && (
            <p role="alert" className="text-sm text-destructive">
              {error || errorText(catalog.error || list.error)}
            </p>
          )}
        </div>
        <div className="px-4 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">历史会话</div>
        <nav aria-label="会话列表" className="min-h-0 flex-1 overflow-auto px-2 pb-3">
          {active?.length === 0 && (
            <p className="px-2 py-6 text-center text-sm text-muted-foreground">还没有会话</p>
          )}
          {active && (
            <ConversationTree rows={active} selected={selected} onChoose={choose} onAction={rowAction} />
          )}
        </nav>
      </aside>
      {listOpen && (
        <div
          aria-hidden
          className="absolute inset-0 z-20 bg-black/30 @4xl:hidden"
          onClick={() => setListOpen(false)}
        />
      )}
      <main className="flex min-w-0 flex-1 flex-col">
        {selected ? (
          <Conversation
            key={resourceKey({ kind: 'conversation', scope, id: selected })}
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
          <div className="flex h-full flex-col">
            <div className="flex h-12 items-center px-3 @4xl:hidden">{listToggle}</div>
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
              <div className="flex size-12 items-center justify-center rounded-2xl bg-accent text-2xl">
                {agents.find((a) => a.id === agent)?.avatar ?? (
                  <Bot className="size-6 text-accent-foreground" />
                )}
              </div>
              <h1 className="text-xl font-semibold">从一个问题开始</h1>
              <p className="max-w-sm text-sm text-muted-foreground">
                {agents.length
                  ? '选择 Agent 并新建会话，或打开一条历史会话。'
                  : '还没有可用的 Agent。先在「Agent」里新建并启用一个。'}
              </p>
              {toolbar}
            </div>
          </div>
        )}
      </main>
      <Confirm
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(undefined)}
        title={`永久删除「${deleting?.title}」？`}
        description="已归档会话的消息与附件会被删除，无法恢复；它的分支会保留。"
        confirmText="永久删除"
        onConfirm={() =>
          client.command({ kind: 'conversation', scope, id: deleting!.id }, { type: 'delete' }).then(() => {
            if (selected === deleting!.id) setSelected(undefined);
            reload();
          })
        }
      />
      <Dialog open={!!editor} onOpenChange={(o) => !o && setEditor(undefined)}>
        {editor && (
          <AgentEditor
            agent={editor.agent}
            initial={editor.agent ? agentToInput(editor.agent) : blankAgent}
            onDone={(saved) => {
              setEditor(undefined);
              void qc.invalidateQueries({ queryKey: ['catalog'] });
              if (saved && !editor.agent) setAgentId(saved.id);
            }}
          />
        )}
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
          className={cn(
            'group relative flex items-center rounded-lg pr-1 transition-colors hover:bg-muted',
            selected === m.id && 'bg-accent hover:bg-accent',
          )}
          style={{ paddingLeft: 4 + depth * 14 }}
        >
          {kids.length > 0 ? (
            <button
              type="button"
              aria-label={expanded ? `收起 ${m.title} 的分支` : `展开 ${m.title} 的 ${kids.length} 个分支`}
              className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted"
              onClick={() =>
                setOpen((prev) => {
                  const next = new Set(prev);
                  if (next.has(m.id)) next.delete(m.id);
                  else next.add(m.id);
                  return next;
                })
              }
            >
              <ChevronRight className={cn('size-3.5 transition-transform', expanded && 'rotate-90')} />
            </button>
          ) : (
            <span className="flex size-6 shrink-0 items-center justify-center">
              {depth > 0 && <GitBranch className="size-3 text-muted-foreground/60" />}
            </span>
          )}
          <button
            type="button"
            aria-current={selected === m.id}
            onClick={() => onChoose(m.id)}
            className="flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-0.5 py-1.5 pr-1 text-left"
          >
            <span
              className={cn(
                'w-full truncate text-[12.5px] leading-snug',
                selected === m.id ? 'font-medium text-accent-foreground' : 'text-foreground/90',
              )}
            >
              {m.title}
            </span>
            <span className="flex w-full items-center gap-1.5 text-xs text-muted-foreground">
              <span className={cn('size-1.5 shrink-0 rounded-full', dot[m.status] ?? dot.idle)} />
              <span className="truncate">
                {statusLabel(m.status)}
                {m.createdAt && ` · ${formatTime(m.createdAt).slice(5)}`}
                {kids.length > 0 && ` · ${kids.length} 个分支`}
              </span>
            </span>
          </button>
          <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
            {archived ? (
              <>
                <Tip content="恢复">
                  <button
                    type="button"
                    aria-label={`恢复 ${m.title}`}
                    onClick={() => onAction(m, 'unarchive')}
                    className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground"
                  >
                    <ArchiveRestore className="size-3.5" />
                  </button>
                </Tip>
                <Tip content="永久删除">
                  <button
                    type="button"
                    aria-label={`删除 ${m.title}`}
                    onClick={() => onAction(m, 'delete')}
                    className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </Tip>
              </>
            ) : (
              <Tip
                content={
                  m.capabilities.archive ? (kids.length ? '归档（含分支）' : '归档') : '运行中，结束后可归档'
                }
              >
                <button
                  type="button"
                  aria-label={`归档 ${m.title}`}
                  aria-disabled={!m.capabilities.archive}
                  onClick={() => m.capabilities.archive && onAction(m, 'archive')}
                  className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground aria-disabled:cursor-not-allowed aria-disabled:opacity-40"
                >
                  <Archive className="size-3.5" />
                </button>
              </Tip>
            )}
          </span>
        </div>
        {kids.length > 0 && expanded && (
          <ul
            role="group"
            className="relative before:absolute before:top-0 before:bottom-2 before:w-px before:bg-border"
            style={{ ['--d' as string]: depth }}
          >
            {kids.map((k) => render(k, depth + 1))}
          </ul>
        )}
      </li>
    );
  };
  return (
    <ul role="tree" aria-label={archived ? '已归档会话' : '会话'} className="flex flex-col gap-0.5">
      {roots.map((r) => render(r, 0))}
    </ul>
  );
}

// ---------- Messages ----------
type PresentationValue = {
  messages: Message[];
  forkAt: Map<string, string>;
  fork: (checkpointId: string) => void;
  canFork: boolean;
  agentName: string;
  avatar?: string;
  /** Edit a user message and resend. / 编辑重发。 */
  edit: (m: Message) => void;
  canEdit: boolean;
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
  const plugins = usePlugins();
  return React.useMemo(() => {
    const names = new Map<string, string>();
    for (const p of plugins.data ?? []) for (const t of p.tools) names.set(t.name, t.displayName);
    const sessions = plugins.data?.find((p) => p.name === 'sessions')?.tools ?? [];
    // Tools a plugin did not declare (MCP, custom) keep their own name. / 未声明的工具（MCP、自定义）保留原名。
    return { label: (name) => names.get(name) ?? name, sessions: new Set(sessions.map((t) => t.name)) };
  }, [plugins.data]);
}
// Always provided by Conversation. / 始终由 Conversation 提供。
const Presentation = React.createContext<PresentationValue>(null as unknown as PresentationValue);

function ChatMessage() {
  const messageId = useAuiState((s) => s.message.id);
  const p = React.useContext(Presentation);
  const { Link, renderMessage } = useStudio();
  const m = p.messages.find((x) => x.id === messageId);
  if (!m) return null;
  const checkpoint = p.forkAt.get(m.id);
  if (m.kind === 'notice')
    return (
      <MessagePrimitive.Root data-message-id={m.id} className="py-2">
        <NoticeCard message={m} open={p.open} />
      </MessagePrimitive.Root>
    );
  if (m.role === 'user')
    return (
      <MessagePrimitive.Root data-message-id={m.id} className="group flex flex-col items-end gap-1.5 py-2">
        <span className={m.originSessionId ? 'text-[11px] text-muted-foreground' : 'sr-only'}>{m.actor}</span>
        {m.attachments && m.attachments.length > 0 && <AttachmentList items={m.attachments} />}
        {m.text && (
          <div className="max-w-[85%] rounded-2xl rounded-br-md bg-accent px-3.5 py-2 text-accent-foreground [&_.axc-md]:text-[14px] [&_.axc-md]:leading-relaxed">
            {renderMessage?.(m) ?? <Markdown text={m.text} streaming={m.streaming} Link={Link} />}
          </div>
        )}
        {p.canEdit && m.kind === 'chat' && m.startsRun && m.rewindable && (
          <div className="opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            <Tip content="修改这条消息并重新发送；之后的回复会被删除">
              <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => p.edit(m)}>
                <Pencil />
                编辑
              </Button>
            </Tip>
          </div>
        )}
      </MessagePrimitive.Root>
    );
  return (
    <MessagePrimitive.Root data-message-id={m.id} className="group flex flex-col gap-1.5 py-3">
      <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
        <span className="flex size-6 items-center justify-center rounded-md bg-muted text-sm">
          {m.role === 'system' ? <Info className="size-3.5" /> : (p.avatar ?? '🤖')}
        </span>
        <span className="font-medium text-foreground/80">{m.actor}</span>
        {m.streaming && <Loader2 className="size-3.5 animate-spin" aria-label="生成中" />}
      </div>
      <div className={cn('min-w-0', m.role === 'system' && 'text-sm text-muted-foreground')}>
        {renderMessage?.(m) ?? <MessageBody message={m} />}
      </div>
      {!m.streaming && m.role === 'assistant' && (
        <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          <CopyButton text={m.text} />
          {m.usage && (
            <Tip content="这次运行的输入 / 输出 token">
              <span className="px-1.5 text-[11px] text-muted-foreground tabular-nums">
                {formatTokens(m.usage.inputTokens)} / {formatTokens(m.usage.outputTokens)} tokens
              </span>
            </Tip>
          )}
          {p.canFork && checkpoint && (
            <Tip content="从这条回复之后开一个分支，原会话保持不变">
              <Button
                variant="ghost"
                size="xs"
                className="text-muted-foreground"
                onClick={() => p.fork(checkpoint)}
              >
                <GitBranch />
                从这里开分支
              </Button>
            </Tip>
          )}
        </div>
      )}
    </MessagePrimitive.Root>
  );
}
function AttachmentList({ items }: { items: NonNullable<Message['attachments']> }) {
  return (
    <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
      {items.map((a) =>
        a.contentType.startsWith('image/') ? (
          <a
            key={a.id}
            href={a.url}
            target="_blank"
            rel="noreferrer"
            className="block overflow-hidden rounded-xl border"
          >
            <img src={a.url} alt={a.name} className="max-h-40 max-w-56 object-cover" />
          </a>
        ) : (
          <a
            key={a.id}
            href={a.url}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-2 rounded-xl border bg-card px-3 py-2 text-sm hover:bg-muted"
          >
            <FileText className="size-4 text-muted-foreground" />
            <span className="max-w-48 truncate">{a.name}</span>
          </a>
        ),
      )}
    </div>
  );
}
const partIcon = { thinking: Brain, tool: Wrench, agent: Users, artifact: FileText, text: FileText } as const;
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
      className="rounded-xl border border-dashed bg-muted/40 px-3.5 py-2.5 text-sm"
    >
      <header className="flex items-center gap-2">
        <BellRing className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 font-medium">{head}</span>
        {m.held && (
          <Badge variant="outline" className="font-normal">
            等待继续
          </Badge>
        )}
        {m.sourceSessionId && <SessionStatus id={m.sourceSessionId} />}
        {m.sourceSessionId && (
          <Button variant="ghost" size="xs" onClick={() => open(m.sourceSessionId!)}>
            <ExternalLink />
            打开会话
          </Button>
        )}
      </header>
      {body && <p className="mt-1.5 line-clamp-4 pl-5.5 whitespace-pre-wrap text-muted-foreground">{body}</p>}
    </section>
  );
}

function StatusBadge({ meta }: { meta: Meta }) {
  return (
    <Badge variant={tone(meta.status)} className="font-normal" aria-label="目标会话状态">
      {meta.archived ? '已归档' : statusLabel(meta.status)}
    </Badge>
  );
}
function SessionStatus({ id }: { id: string }) {
  const meta = React.useContext(Presentation).sessionMeta(id);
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
  const p = React.useContext(Presentation);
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
    <div
      data-part-id={part.id}
      data-session-tool={part.title}
      className="my-2 flex items-center gap-2 rounded-lg border bg-card/60 px-3 py-2 text-sm"
    >
      <Users className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="text-muted-foreground">{p.tools.label(part.title!)}</span>
      {target && (
        <span className="max-w-48 truncate text-[12.5px] font-medium">
          {meta?.title ?? String(data.title || target)}
        </span>
      )}
      {meta && <StatusBadge meta={meta} />}
      <span
        className={cn(
          'min-w-0 flex-1 truncate text-[12px]',
          part.status === 'failed' ? 'text-destructive' : 'text-muted-foreground',
        )}
      >
        {running ? '' : outcome}
      </span>
      {running ? (
        <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
      ) : (
        target && (
          <Button variant="ghost" size="xs" onClick={() => p.open(target)}>
            <ExternalLink />
            打开
          </Button>
        )
      )}
    </div>
  );
}

function PartBlock({ part, streaming }: { part: MessagePart; streaming?: boolean }) {
  const { Link } = useStudio();
  const { tools } = React.useContext(Presentation);
  if (part.kind === 'tool' && tools.sessions.has(part.title!)) return <SessionToolCard part={part} />;
  const Icon = partIcon[part.kind];
  const running = part.status === 'running' || (streaming && part.kind === 'thinking' && !part.status);
  return (
    <Collapsible
      data-part-id={part.id}
      defaultOpen={false}
      className="my-2 rounded-lg border bg-card/60 text-sm"
    >
      <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left">
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
        <Icon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">
          <span className="text-muted-foreground">{partLabel(part.kind)}</span>
          {part.title &&
            part.title !== partLabel(part.kind) &&
            (part.kind === 'tool' && tools.label(part.title) !== part.title ? (
              <span className="ml-1.5" title={part.title}>
                {tools.label(part.title)}
              </span>
            ) : (
              <span className="ml-1.5 font-mono text-[12px]">{part.title}</span>
            ))}
        </span>
        {running ? (
          <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
        ) : (
          part.status && (
            <Badge variant={part.status === 'failed' ? 'destructive' : 'secondary'} className="font-normal">
              {statusLabel(part.status)}
            </Badge>
          )
        )}
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t px-3 py-2.5 text-[12.5px] [&_.axc-md]:text-[12.5px]">
        {part.kind === 'tool' || part.kind === 'artifact' ? (
          <StructuredResult text={part.text} streaming={streaming} Link={Link} />
        ) : (
          <div className={cn(part.kind === 'thinking' && 'text-muted-foreground')}>
            <Markdown text={part.text} streaming={streaming} Link={Link} />
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
function MessageBody({ message: m }: { message: Message }) {
  const { Link } = useStudio();
  if (!m.parts) return <Markdown text={m.text} streaming={m.streaming} Link={Link} />;
  return (
    <>
      {m.parts.map((part) =>
        part.kind === 'text' ? (
          <div key={part.id} data-part-id={part.id}>
            <Markdown text={part.text} streaming={m.streaming} Link={Link} />
          </div>
        ) : (
          <PartBlock key={part.id} part={part} streaming={m.streaming} />
        ),
      )}
    </>
  );
}

// ---------- Conversation ----------
function Conversation({
  scope,
  id,
  toolbar,
  openSource,
  listToggle,
  onSelect,
  onDelete,
  onUpdated,
}: {
  scope: Scope;
  id: string;
  toolbar?: React.ReactNode;
  openSource?: (meta: Meta) => void;
  listToggle: React.ReactNode;
  onSelect: (id: string) => void;
  onDelete: () => void;
  onUpdated: (meta: Meta) => void;
}) {
  const { client } = useStudio();
  const resource = React.useMemo(() => ({ kind: 'conversation' as const, scope, id }), [scope, id]);
  const { snapshot: s, error, busy, command } = useResource(client, resource);
  const catalog = useQuery({
    queryKey: keys.catalog(scope.key),
    queryFn: ({ signal }) => client.catalog(scope, signal),
  });
  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  React.useEffect(() => {
    if (s) onUpdated(s.meta);
  }, [s?.meta, onUpdated]);
  const [sendError, setSendError] = React.useState('');
  const [mode, setMode] = React.useState<'send' | 'insert' | 'enqueue' | 'priority'>('send');
  const [sending, setSending] = React.useState(false);
  const [forkOpen, setForkOpen] = React.useState(false);
  const [infoOpen, setInfoOpen] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  // Edit and resend: draft -> preview counts -> confirm. / 编辑重发：草稿 -> 影响预览 -> 确认。
  const [editing, setEditing] = React.useState<Message | null>(null);
  const [editText, setEditText] = React.useState('');
  const [editPreview, setEditPreview] = React.useState<EditPreview | null>(null);
  const editReceipt = React.useRef('');
  const sendLock = React.useRef(false);
  const receipt = React.useRef({ fingerprint: '', id: '' });
  const canUpload = React.useRef(false);
  // Adapter is stable from the first render so capability arrival never races a paste.
  // 适配器从首帧起稳定，能力到达与粘贴不竞争。
  const bridge = React.useMemo(
    () =>
      attachmentBridge(
        (file, signal) => client.upload!(resource, file, signal),
        setSendError,
        () => canUpload.current,
      ),
    [client, resource],
  );
  const blocked = !!s?.meta.source && !scope.shortcut;
  const c = s?.meta.capabilities;
  const running = s?.meta.status === 'running';
  // While running, Enter queues for the next turn by default; insertion is an explicit choice.
  // 运行中回车默认排队到下一轮；插话需要明确选择。
  const selectedMode = running ? (mode === 'send' ? 'enqueue' : mode) : 'send';
  const allowed = !blocked && !!c?.[selectedMode];
  canUpload.current = !!c?.upload && !blocked;
  const onNew = async (message: AppendMessage) => {
    if (sendLock.current) return;
    sendLock.current = true;
    setSending(true);
    setSendError('');
    const text = message.content
      .filter((p) => p.type === 'text')
      .map((p) => p.text)
      .join('\n');
    try {
      const attachments = bridge.resolve(message.attachments ?? []);
      const fingerprint = JSON.stringify([text, attachments, selectedMode]);
      if (receipt.current.fingerprint !== fingerprint)
        receipt.current = { fingerprint, id: crypto.randomUUID() };
      await command({ type: 'send', requestId: receipt.current.id, text, attachments, mode: selectedMode });
      receipt.current = { fingerprint: '', id: '' };
    } catch (e) {
      setSendError(errorText(e));
      throw new MessageNotSentError(errorText(e));
    } finally {
      sendLock.current = false;
      setSending(false);
    }
  };
  // Host queues and live insertion submit immediately; never use a second runtime queue.
  // 宿主排队与插话立即提交，不创建第二条运行时队列。
  const runtime = useExternalStoreRuntime<Message>({
    messages: s?.messages ?? [],
    isRunning: false,
    isDisabled: !allowed || sending,
    adapters: { attachments: client.upload ? bridge.adapter : undefined },
    convertMessage: (m): ThreadMessageLike => ({
      id: m.id,
      role: m.role,
      content: [{ type: 'text', text: m.text }],
      createdAt: new Date(m.createdAt),
    }),
    onNew,
  });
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
  const startEdit = (m: Message) => {
    setEditing(m);
    setEditText(m.text);
    setEditPreview(null);
    editReceipt.current = crypto.randomUUID();
  };
  const previewEdit = (m: Message) => {
    void command({ type: 'editPreview', messageId: m.id })
      .then((r) => {
        if (mounted.current && r.preview) setEditPreview(r.preview);
      })
      .catch(() => {});
  };
  const confirmEdit = async (m: Message) => {
    await command({
      type: 'editMessage',
      messageId: m.id,
      requestId: editReceipt.current,
      text: editText.trim(),
      attachments: m.attachments ?? [],
    });
    if (mounted.current) {
      setEditing(null);
      setEditPreview(null);
    }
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
    queryKey: ['conversations', scope.key, '*'],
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
  if (!s)
    return (
      <div className="flex h-full flex-col">
        <div className="flex h-12 items-center px-3 @4xl:hidden">{listToggle}</div>
        <p className="px-6 py-10 text-center text-sm text-muted-foreground" role={error ? 'alert' : 'status'}>
          {error || '正在读取会话…'}
        </p>
      </div>
    );
  const agentInfo = catalog.data?.agents.find((a) => a.id === s.meta.agentId);
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Presentation.Provider
        value={{
          messages: s.messages,
          forkAt,
          fork: (checkpointId) => act({ type: 'fork', checkpointId }),
          canFork: !!c?.fork && !busy,
          agentName: agentInfo?.name ?? s.meta.agentId,
          avatar: agentInfo?.avatar,
          edit: startEdit,
          canEdit: !!c?.editMessage && !busy && !blocked,
          open: onSelect,
          sessionMeta,
          tools,
        }}
      >
        <ThreadPrimitive.Root className="flex h-full min-h-0 flex-col">
          <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3 @2xl:px-5">
            {listToggle}
            <h2 className="min-w-0 truncate text-[13.5px] font-semibold" title={s.meta.title}>
              {s.meta.title}
            </h2>
            <Badge role="status" variant={tone(s.meta.status)} className="font-normal">
              {statusLabel(s.meta.status)}
            </Badge>
            {s.meta.archived && (
              <Badge variant="outline" className="font-normal">
                <Archive />
                已归档
              </Badge>
            )}
            {s.meta.parentId && (
              <Tip content="这是一个分支会话">
                <GitBranch className="size-3.5 shrink-0 text-muted-foreground" aria-label="分支" />
              </Tip>
            )}
            {s.meta.editedFrom && (
              <Badge variant="outline" className="font-normal">
                分叉点已被编辑
              </Badge>
            )}
            <div className="ml-auto flex items-center gap-1">
              {c?.stop && (
                <Button variant="outline" size="sm" disabled={busy} onClick={() => act({ type: 'stop' })}>
                  <Square className="!size-3" />
                  停止运行
                </Button>
              )}
              {c?.resume && (
                <Button variant="outline" size="sm" disabled={busy} onClick={() => act({ type: 'resume' })}>
                  <Play className="!size-3" />
                  恢复运行
                </Button>
              )}
              <Menu>
                <MenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label="会话操作">
                    <MoreHorizontal />
                  </Button>
                </MenuTrigger>
                <MenuContent>
                  <MenuItem onSelect={() => setInfoOpen(true)}>
                    <Info />
                    会话信息
                  </MenuItem>
                  {c?.fork && (
                    <MenuItem
                      disabled={busy || !s.meta.checkpoints.length}
                      onSelect={() => setForkOpen(true)}
                    >
                      <GitBranch />
                      开分支…
                    </MenuItem>
                  )}
                  {(c?.archive || c?.delete) && <MenuSeparator />}
                  {c?.archive && (
                    <MenuItem
                      disabled={busy}
                      onSelect={() => act({ type: s.meta.archived ? 'unarchive' : 'archive' })}
                    >
                      {s.meta.archived ? <ArchiveRestore /> : <Archive />}
                      {s.meta.archived ? '取消归档' : '归档会话'}
                    </MenuItem>
                  )}
                  {c?.delete && s.meta.archived && (
                    <MenuItem destructive disabled={busy} onSelect={() => setConfirmDelete(true)}>
                      <Trash2 />
                      删除会话
                    </MenuItem>
                  )}
                </MenuContent>
              </Menu>
            </div>
          </header>
          {toolbar}
          <ThreadPrimitive.Viewport className="relative flex min-h-0 flex-1 flex-col overflow-y-auto [scrollbar-gutter:stable]">
            <div className="mx-auto w-full max-w-3xl flex-1 px-4 pt-5 pb-2 @2xl:px-6">
              {blocked && (
                <p className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border bg-muted/50 px-3 py-2 text-sm">
                  请回来源页继续对话。
                  {openSource && (
                    <Button size="xs" variant="outline" onClick={() => openSource(s.meta)}>
                      打开来源
                    </Button>
                  )}
                </p>
              )}
              {s.activities.length > 0 && (
                <Collapsible defaultOpen={running} className="mb-4 rounded-lg border bg-card/60 text-sm">
                  <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left">
                    <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
                    <ListTree className="size-3.5 text-muted-foreground" />
                    执行进度
                    <span className="text-muted-foreground">{s.activities.length} 项</span>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="max-h-72 overflow-auto border-t px-2 py-1.5">
                    {s.activities.map((a) => (
                      <Collapsible key={a.id} data-activity-id={a.id}>
                        <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted">
                          <Badge variant="outline" className="font-normal">
                            {activityLabel(a.kind)}
                          </Badge>
                          <span className="min-w-0 flex-1 truncate">{tools.label(a.title)}</span>
                          <span className="text-xs text-muted-foreground">{statusLabel(a.status)}</span>
                        </CollapsibleTrigger>
                        <CollapsibleContent className="px-2 pb-2">
                          <StructuredResult text={a.detail} />
                        </CollapsibleContent>
                      </Collapsible>
                    ))}
                  </CollapsibleContent>
                </Collapsible>
              )}
              <ThreadPrimitive.Messages
                components={{
                  UserMessage: ChatMessage,
                  AssistantMessage: ChatMessage,
                  SystemMessage: ChatMessage,
                }}
              />
            </div>
            <ThreadPrimitive.ViewportFooter className="sticky bottom-0 z-10 bg-gradient-to-t from-background from-80% to-transparent pt-4">
              <ThreadPrimitive.ScrollToBottom
                className="absolute -top-8 left-1/2 flex h-8 -translate-x-1/2 cursor-pointer items-center gap-1 rounded-full border bg-card px-3 text-xs shadow-md hover:bg-muted disabled:hidden"
                aria-label="回到底部"
              >
                <ArrowDown className="size-3.5" />
                回到底部
              </ThreadPrimitive.ScrollToBottom>
              <div className="mx-auto w-full max-w-3xl px-4 pb-4 @2xl:px-6">
                {(error || sendError) && (
                  <p className="mb-2 px-1 text-sm text-destructive" role="alert">
                    {error || sendError}
                  </p>
                )}
                {c?.wake && (
                  <section
                    aria-label="自动唤醒已达上限"
                    className="mb-2 flex items-center gap-2 rounded-xl border bg-muted/40 px-3 py-2 text-sm"
                  >
                    <BellRing className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      自动唤醒已达上限（{s.meta.autoWakeups ?? 0}/{s.meta.maxWakeups ?? '—'}
                      ），后台会话的通知已暂存
                    </span>
                    <Button size="sm" disabled={busy} onClick={() => act({ type: 'wake' })}>
                      继续
                    </Button>
                  </section>
                )}
                {s.prompts
                  .filter((p) => p.status === 'pending')
                  .map((p) => (
                    <PromptCard
                      key={p.id}
                      prompt={p}
                      busy={busy || !c?.respond}
                      onRespond={(r) => act({ type: 'respond', promptId: p.id, ...r })}
                    />
                  ))}
                <QueuePanel
                  queue={s.queue}
                  running={running}
                  busy={busy}
                  can={{ cancel: !!c?.cancelRequest, next: !!c?.sendQueued }}
                  act={act}
                />
                <Composer
                  blocked={blocked}
                  running={running}
                  upload={!!c?.upload && !!client.upload && !blocked}
                  mode={selectedMode}
                  setMode={setMode}
                  modes={{ insert: !!c?.insert, enqueue: !!c?.enqueue, priority: !!c?.priority }}
                  disabled={!allowed || sending}
                  sending={sending}
                  approval={
                    c?.approvalMode && s.meta.approvalMode
                      ? {
                          mode: s.meta.approvalMode,
                          set: (mode) => act({ type: 'setApprovalMode', approvalMode: mode }),
                        }
                      : undefined
                  }
                />
              </div>
            </ThreadPrimitive.ViewportFooter>
          </ThreadPrimitive.Viewport>
        </ThreadPrimitive.Root>
        <Dialog open={infoOpen} onOpenChange={setInfoOpen}>
          {infoOpen && (
            <DialogContent size="sm" title="会话信息">
              <dl className="grid grid-cols-[5rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
                <dt className="text-muted-foreground">Agent</dt>
                <dd>{agentInfo?.name ?? s.meta.agentId}</dd>
                <dt className="text-muted-foreground">创建人</dt>
                <dd>{s.meta.creator || '—'}</dd>
                <dt className="text-muted-foreground">创建时间</dt>
                <dd>{formatTime(s.meta.createdAt)}</dd>
                <dt className="text-muted-foreground">来源</dt>
                <dd>
                  <code className="font-mono text-[12px] break-all">{s.meta.source || '工坊'}</code>
                </dd>
                <dt className="text-muted-foreground">会话 ID</dt>
                <dd>
                  <code className="font-mono text-[12px] break-all">{s.meta.id}</code>
                </dd>
                {!!s.meta.provenance?.depth && (
                  <>
                    <dt className="text-muted-foreground">派发来源</dt>
                    <dd>
                      第 {s.meta.provenance.depth} 层
                      {s.meta.provenance.parentSessionId && (
                        <Button
                          variant="link"
                          size="xs"
                          onClick={() => onSelect(s.meta.provenance!.parentSessionId!)}
                        >
                          打开上级会话
                        </Button>
                      )}
                    </dd>
                  </>
                )}
              </dl>
              {c?.grants && <GrantList command={command} />}
            </DialogContent>
          )}
        </Dialog>
        <Dialog open={forkOpen} onOpenChange={setForkOpen}>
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
        <Dialog open={!!editing && !editPreview} onOpenChange={(v) => !v && setEditing(null)}>
          {editing && !editPreview && (
            <DialogContent
              size="md"
              title="编辑消息"
              description="修改后重新发送，这条消息之后的回复会被删除。"
            >
              <form
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  previewEdit(editing);
                }}
              >
                <Textarea
                  aria-label="编辑内容"
                  rows={5}
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                />
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="outline" onClick={() => setEditing(null)}>
                    取消
                  </Button>
                  <Button type="submit" disabled={busy || !editText.trim()}>
                    重新发送
                  </Button>
                </div>
              </form>
            </DialogContent>
          )}
        </Dialog>
        <Confirm
          open={!!editPreview}
          onOpenChange={(v) => !v && setEditPreview(null)}
          title="编辑并重新发送？"
          description={
            editPreview
              ? `将删除 ${editPreview.messages} 条消息，归档 ${editPreview.branches} 个分支和 ${editPreview.sessions} 个派生会话`
              : ''
          }
          confirmText="确认发送"
          onConfirm={() => confirmEdit(editing!)}
        />
        <Confirm
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title="删除这个会话？"
          description="已归档会话的消息与附件会被永久删除，无法恢复；它的分支会保留，并提升到上一级。"
          confirmText="删除会话"
          onConfirm={() => act({ type: 'delete' })}
        />
      </Presentation.Provider>
    </AssistantRuntimeProvider>
  );
}

function Composer({
  blocked,
  running,
  upload,
  mode,
  setMode,
  modes,
  disabled,
  approval,
  sending,
}: {
  sending: boolean;
  blocked: boolean;
  running: boolean;
  upload: boolean;
  mode: string;
  setMode: (m: 'send' | 'insert' | 'enqueue' | 'priority') => void;
  modes: { insert: boolean; enqueue: boolean; priority: boolean };
  disabled: boolean;
  /** Shown when the agent asks the user. / Agent 会向用户发起审批时显示。 */
  approval?: { mode: ApprovalMode; set: (mode: ApprovalMode) => void };
}) {
  const inputRef = React.useRef<HTMLTextAreaElement>(null);
  const wasSending = React.useRef(false);
  const inputDisabled = useAuiState((s) => s.thread.isDisabled || s.composer.dictation?.inputDisabled);
  // Wait for the runtime to re-enable the DOM input before restoring focus after submission.
  // 等运行时解除输入框禁用后再恢复焦点，避免父组件先完成发送而聚焦无效。
  React.useEffect(() => {
    if (sending) wasSending.current = true;
    else if (wasSending.current && !inputDisabled) {
      inputRef.current?.focus();
      wasSending.current = false;
    }
  }, [sending, inputDisabled]);
  return (
    <ComposerPrimitive.Root className="rounded-2xl border border-input bg-card shadow-sm transition-colors focus-within:border-ring/70 focus-within:ring-3 focus-within:ring-ring/10">
      <ComposerPrimitive.AttachmentDropzone className="relative rounded-2xl data-[dragging=true]:bg-accent/40">
        <div className="flex flex-wrap gap-1.5 px-3 pt-2.5 empty:hidden">
          <ComposerPrimitive.Attachments>
            {({ attachment }) => (
              <AttachmentPrimitive.Root className="flex items-center gap-1.5 rounded-lg border bg-muted/60 py-1 pr-1 pl-2.5 text-[12px]">
                <FileText className="size-3.5 text-muted-foreground" />
                <span className="max-w-40 truncate">
                  <AttachmentPrimitive.Name />
                </span>
                <AttachmentPrimitive.Remove
                  aria-label={`移除 ${attachment.name}`}
                  className="flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="size-3.5" />
                </AttachmentPrimitive.Remove>
              </AttachmentPrimitive.Root>
            )}
          </ComposerPrimitive.Attachments>
        </div>
        <ComposerPrimitive.Input
          ref={inputRef}
          aria-label="消息"
          rows={1}
          placeholder={
            blocked
              ? '回来源页继续对话'
              : running
                ? '运行中，可继续补充要求…'
                : '输入消息，Enter 发送，Shift + Enter 换行'
          }
          className="block max-h-[40vh] min-h-12 w-full resize-none bg-transparent px-4 pt-3 pb-1 text-[14.5px] leading-relaxed outline-none placeholder:text-muted-foreground focus-visible:outline-none"
        />
        <div className="flex items-center gap-1.5 px-2 pb-2">
          {upload && (
            <Tip content="添加附件，也可直接拖入或粘贴">
              <ComposerPrimitive.AddAttachment
                aria-label="添加附件"
                className="flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Paperclip className="size-4" />
              </ComposerPrimitive.AddAttachment>
            </Tip>
          )}
          {approval && <ApprovalMenu mode={approval.mode} set={approval.set} />}
          <span className="flex-1" />
          {running && !blocked && (
            <NativeSelect
              aria-label="发送方式"
              className="h-8 w-auto text-[12px]"
              value={mode}
              onChange={(e) => setMode(e.target.value as 'insert')}
            >
              {modes.enqueue && <option value="enqueue">排队到下一轮</option>}
              {modes.priority && <option value="priority">排到队首</option>}
              {modes.insert && <option value="insert">立即插话</option>}
            </NativeSelect>
          )}
          <UploadCancel />
          <ComposerPrimitive.Send
            aria-label="发送"
            disabled={disabled}
            className="flex size-8 cursor-pointer items-center justify-center rounded-lg bg-primary text-primary-foreground transition-opacity hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-35"
          >
            <ArrowUp className="size-4" />
          </ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.AttachmentDropzone>
    </ComposerPrimitive.Root>
  );
}
function UploadCancel() {
  const submission = useAuiState((s) => s.composer.submission);
  return submission ? (
    <ComposerPrimitive.Cancel className="h-8 cursor-pointer rounded-lg px-2.5 text-[12px] text-muted-foreground hover:bg-muted">
      取消上传
    </ComposerPrimitive.Cancel>
  ) : null;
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
    <DialogContent
      size="md"
      title="开分支"
      description="选择从哪条回复之后分出新会话。新分支保留到这条回复为止的内容，挂在当前会话下方；原会话不受影响。"
    >
      {points.length === 0 && loose.length === 0 && (
        <p className="py-6 text-center text-sm text-muted-foreground">这个会话还没有可以分叉的回复。</p>
      )}
      <ul className="flex flex-col gap-1.5" aria-label="分叉位置">
        {points.map(({ m, i, cp }, k) => (
          <li key={cp}>
            <button
              type="button"
              onClick={() => onPick(cp)}
              className="flex w-full cursor-pointer flex-col gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors hover:border-primary/50 hover:bg-accent/40"
            >
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                <GitBranch className="size-3.5" />第 {points.length - k} 轮回复之后{k === 0 && ' · 最新'}
              </span>
              {question(i) && (
                <span className="line-clamp-1 text-[12px] text-muted-foreground">问：{question(i)}</span>
              )}
              <span className="line-clamp-2 text-sm">{m.text || '（无文本内容）'}</span>
            </button>
          </li>
        ))}
        {loose.map((cp, k) => (
          <li key={cp.id}>
            <button
              type="button"
              onClick={() => onPick(cp.id)}
              className="w-full cursor-pointer rounded-lg border border-dashed px-3 py-2 text-left text-sm text-muted-foreground hover:bg-muted"
            >
              运行过程中的保存点 {k + 1}
            </button>
          </li>
        ))}
      </ul>
    </DialogContent>
  );
}

/**
 * A pending engine interaction: approve a risky tool call, or answer an ask_human question.
 * The run is paused on the server until this is answered or the run ends.
 * 待处理的人工交互：审批高风险工具，或回答 ask_human 提问；回答前运行在服务端暂停。
 */
function PromptCard({
  prompt: p,
  busy,
  onRespond,
}: {
  prompt: Prompt;
  busy: boolean;
  onRespond: (r: { approved?: boolean; answer?: string; choice?: AccessChoice }) => void;
}) {
  const [answer, setAnswer] = React.useState('');
  if (p.kind === 'session_access')
    return (
      <section
        aria-label="会话授权"
        className="mb-2 rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 text-sm"
      >
        <header className="flex items-center gap-2 font-medium">
          <KeyRound className="size-4 text-amber-600 dark:text-amber-400" />
          Agent 想{p.level === 'operate' ? '操作' : '读取'}会话「{p.targetTitle}」
        </header>
        <p className="mt-1 pl-6 text-[12px] text-muted-foreground">
          所属 Agent：{p.targetAgentName || p.targetAgentId}
          {p.targetScope && p.targetScope !== 'local' && ` · 空间：${p.targetScope}`}
          {p.level === 'operate' && ' · 操作包括发消息、停止，并包含读取'}
        </p>
        <div className="mt-2.5 flex flex-wrap justify-end gap-2">
          <Button variant="outline" size="sm" disabled={busy} onClick={() => onRespond({ choice: 'deny' })}>
            拒绝
          </Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => onRespond({ choice: 'agent' })}>
            该 Agent 的全部会话
          </Button>
          <Button size="sm" disabled={busy} onClick={() => onRespond({ choice: 'session' })}>
            仅这个会话
          </Button>
        </div>
      </section>
    );
  if (p.kind === 'approval')
    return (
      <section
        aria-label="工具审批"
        className="mb-2 rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 text-sm"
      >
        <header className="flex items-center gap-2 font-medium">
          <ShieldAlert className="size-4 text-amber-600 dark:text-amber-400" />
          Agent 想调用工具 <code className="font-mono">{p.toolName}</code>
          {p.riskLevel && (
            <Badge variant="warning" className="font-normal">
              风险：{p.riskLevel}
            </Badge>
          )}
        </header>
        {p.arguments && Object.keys(p.arguments).length > 0 && (
          <pre className="mt-2 max-h-40 overflow-auto rounded-md bg-code p-2 font-mono text-[11px] leading-relaxed">
            {JSON.stringify(p.arguments, null, 2)}
          </pre>
        )}
        <div className="mt-2.5 flex justify-end gap-2">
          <Button variant="outline" size="sm" disabled={busy} onClick={() => onRespond({ approved: false })}>
            拒绝
          </Button>
          <Button size="sm" disabled={busy} onClick={() => onRespond({ approved: true })}>
            允许
          </Button>
        </div>
      </section>
    );
  return (
    <section
      aria-label="Agent 提问"
      className="mb-2 rounded-xl border border-primary/40 bg-accent/30 p-3 text-sm"
    >
      <header className="flex items-start gap-2">
        <MessageCircleQuestion className="mt-0.5 size-4 shrink-0 text-primary" />
        <p className="font-medium whitespace-pre-wrap">{p.question}</p>
      </header>
      {!!p.options?.length && (
        <div className="mt-2 flex flex-wrap gap-1.5 pl-6">
          {p.options.map((o) => (
            <Button
              key={o}
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => onRespond({ answer: o })}
            >
              {o}
            </Button>
          ))}
        </div>
      )}
      <form
        className="mt-2 flex gap-2 pl-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (answer.trim()) onRespond({ answer: answer.trim() });
        }}
      >
        <input
          aria-label="回答"
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          placeholder={p.options?.length ? '或输入其他回答' : '输入回答'}
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-card px-2.5 text-[13px] outline-none focus-visible:border-ring"
        />
        <Button type="submit" size="sm" disabled={busy || !answer.trim()}>
          回答
        </Button>
      </form>
    </section>
  );
}

/** Session-access grants of this conversation, revocable. / 本会话的会话授权，可撤销。 */
function GrantList({ command }: { command: (c: Command) => Promise<{ grants?: Grant[] }> }) {
  const [grants, setGrants] = React.useState<Grant[] | null>(null);
  const load = React.useCallback(() => {
    void command({ type: 'listGrants' })
      .then((r) => setGrants(r.grants ?? []))
      .catch(() => setGrants([]));
  }, [command]);
  React.useEffect(load, [load]);
  return (
    <section aria-label="会话授权" className="mt-4 border-t pt-3">
      <h3 className="mb-2 text-sm font-medium">会话授权</h3>
      {grants === null ? (
        <p className="text-sm text-muted-foreground">正在读取…</p>
      ) : grants.length === 0 ? (
        <p className="text-sm text-muted-foreground">还没有授权记录。</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {grants.map((g) => (
            <li key={g.id} className="flex items-center gap-2 text-sm">
              <Badge variant={g.decision === 'granted' ? 'secondary' : 'destructive'} className="font-normal">
                {g.decision === 'granted' ? '允许' : '拒绝'}
                {g.level === 'operate' ? '操作' : '读取'}
              </Badge>
              <span className="min-w-0 flex-1 truncate">
                {g.targetType === 'agent'
                  ? `Agent「${g.targetTitle}」的全部会话`
                  : `会话「${g.targetTitle}」`}
                {g.reason === 'timeout' && <span className="text-muted-foreground">（超时未选择）</span>}
              </span>
              <Button
                variant="ghost"
                size="xs"
                aria-label={`撤销 ${g.targetTitle}`}
                onClick={() =>
                  void command({ type: 'revokeGrant', grantId: g.id })
                    .then(load)
                    .catch(() => {})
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

/**
 * Requests waiting above the composer. Queued messages start the next turns in order: drag the grip or use the
 * arrows to reorder, pull one back into the composer to edit it, send it into the running turn now, or cancel it.
 * Insertions show until the running turn has read them.
 * 输入框上方的等待请求：排队消息按顺序开启后续轮次，可拖动或用箭头调整顺序、取回编辑、立即插话或取消；插话在被读取前显示。
 */
function QueuePanel({
  queue,
  running,
  busy,
  can,
  act,
}: {
  queue: QueueItem[];
  running: boolean;
  busy: boolean;
  can: { cancel: boolean; next: boolean };
  act: (c: Command) => void;
}) {
  const aui = useAui();
  const [dragging, setDragging] = React.useState<string | null>(null);
  const queued = queue.filter((q) => q.mode === 'queue' && q.status === 'pending');
  const inserted = queue.filter((q) => q.mode !== 'queue' && ['pending', 'accepted'].includes(q.status));
  if (!queued.length && !inserted.length) return null;
  const move = (id: string, to: number) => {
    const ids = queued.map((q) => q.id).filter((x) => x !== id);
    ids.splice(Math.max(0, Math.min(to, ids.length)), 0, id);
    act({ type: 'reorderQueue', ids });
  };
  return (
    <section aria-label="请求队列" className="mb-2 rounded-lg border bg-card p-1.5 text-sm">
      {inserted.map((q) => (
        <div key={q.id} className="flex items-center gap-2 px-1.5 py-0.5">
          <span className="min-w-0 flex-1 truncate">{q.text}</span>
          <Badge variant="secondary" className="font-normal">
            插话 · {statusLabel(q.status)}
          </Badge>
        </div>
      ))}
      {queued.length > 0 && (
        <ol aria-label="排队消息" className="flex max-h-40 flex-col gap-0.5 overflow-auto">
          {queued.map((q, i) => (
            <li
              key={q.id}
              draggable={!busy}
              onDragStart={() => setDragging(q.id)}
              onDragEnd={() => setDragging(null)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragging && dragging !== q.id) move(dragging, i);
                setDragging(null);
              }}
              className={cn(
                'flex items-center gap-1.5 rounded-md px-1 py-0.5',
                dragging === q.id && 'opacity-50',
              )}
            >
              <GripVertical className="size-3.5 shrink-0 cursor-grab text-muted-foreground" aria-hidden />
              <span className="w-5 shrink-0 text-center text-[11px] text-muted-foreground tabular-nums">
                {i + 1}
              </span>
              <span className="min-w-0 flex-1 truncate">{q.text}</span>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`上移 ${q.text}`}
                disabled={busy || i === 0}
                onClick={() => move(q.id, i - 1)}
              >
                <ChevronUp />
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`下移 ${q.text}`}
                disabled={busy || i === queued.length - 1}
                onClick={() => move(q.id, i + 1)}
              >
                <ChevronDown />
              </Button>
              {running && (
                <Tip content="现在送进当前这一轮，模型下一步就会读到">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`立即插话 ${q.text}`}
                    disabled={busy || !!q.attachments?.length}
                    onClick={() => act({ type: 'steerQueued', requestId: q.id })}
                  >
                    <ArrowUpToLine />
                  </Button>
                </Tip>
              )}
              <Button
                variant="ghost"
                size="xs"
                aria-label={`编辑 ${q.text}`}
                disabled={busy || !can.cancel}
                onClick={() => {
                  aui.thread().composer().setText(q.text);
                  act({ type: 'cancelRequest', requestId: q.id });
                }}
              >
                编辑
              </Button>
              <Button
                variant="ghost"
                size="xs"
                aria-label={`取消请求 ${q.text}`}
                disabled={busy || !can.cancel}
                onClick={() => act({ type: 'cancelRequest', requestId: q.id })}
              >
                取消
              </Button>
            </li>
          ))}
        </ol>
      )}
      {can.next && (
        <div className="flex items-center justify-between gap-2 px-1.5 pt-1 text-xs text-muted-foreground">
          上一轮没有正常完成，队列已暂停。
          <Button size="xs" disabled={busy} onClick={() => act({ type: 'sendQueued' })}>
            发送下一条
          </Button>
        </div>
      )}
    </section>
  );
}

const APPROVAL = {
  ask: { icon: Hand, label: '需要审批', hint: '有风险的工具调用和访问其他会话前都先问你' },
  auto: { icon: ShieldCheck, label: '自动审批', hint: '只在可能不安全的操作前问你' },
  full: { icon: ShieldOff, label: '完全访问', hint: '不再询问，工具调用和其他会话访问全部放行' },
} as const;
/**
 * How this conversation's actions are approved; applies from the next approval on.
 * 本会话操作的审批方式，从下一次审批起生效。
 */
function ApprovalMenu({ mode, set }: { mode: ApprovalMode; set: (mode: ApprovalMode) => void }) {
  const Current = APPROVAL[mode].icon;
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`审批方式：${APPROVAL[mode].label}`}
          className={cn(
            'h-8 text-[12px]',
            mode === 'full' ? 'text-orange-600 dark:text-orange-400' : 'text-muted-foreground',
          )}
        >
          <Current />
          {APPROVAL[mode].label}
        </Button>
      </MenuTrigger>
      <MenuContent align="start" className="w-72">
        <p className="px-2 py-1.5 text-xs text-muted-foreground">这个会话的操作如何审批？</p>
        {(Object.keys(APPROVAL) as ApprovalMode[]).map((key) => {
          const { icon: Icon, label, hint } = APPROVAL[key];
          return (
            <MenuItem
              key={key}
              onSelect={() => set(key)}
              className={cn(
                'items-start gap-2.5 py-2',
                key === 'full' && 'text-orange-600 dark:text-orange-400',
              )}
            >
              <Icon className="mt-0.5" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm">{label}</span>
                <span
                  className={cn('block text-xs', key === 'full' ? 'opacity-80' : 'text-muted-foreground')}
                >
                  {hint}
                </span>
              </span>
              {key === mode && <Check aria-label="当前" className="mt-0.5" />}
            </MenuItem>
          );
        })}
      </MenuContent>
    </Menu>
  );
}
