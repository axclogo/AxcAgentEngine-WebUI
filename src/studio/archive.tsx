import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Collapse, Empty, Space, Tag, TextArea, Typography } from '@douyinfe/semi-ui';
import {
  IconArchive,
  IconArticle,
  IconBolt,
  IconBranch,
  IconChevronRight,
  IconComment,
  IconDelete,
  IconUndo,
} from '@douyinfe/semi-icons';
import { Drawer } from '@axclogo/uikit/drawer';
import { CopyButton, Dialog, notify } from '@axclogo/uikit/feedback';
import '@axclogo/uikit/drawer/styles.css';
import '@axclogo/uikit/feedback/styles.css';
import { useStudio } from '../provider';
import { scopeKey, type ConversationClient, type Meta, type Scope, type Snapshot } from '../core';
import { Combobox } from '../select';
import { Page, PageBody, PageHeader, SearchBox, LoadState, formatTime, matches } from './page';
import { keys } from '../query-keys';
import { HostMarkdown } from '../host-markdown';
import { statusLabel } from '../labels';
import { errorText } from '../state';
import { modelGroups, modelLabel, useNavigate } from './nav';
import { useProviders } from './queries';
import './archive.css';

/**
 * Archived conversations of every agent as fork trees. Restoring or deleting a conversation also applies to
 * its branches, so a tree is never split between the workbench and the archive.
 * 归档页：按 Agent 分组，以分叉树展示全部已归档会话；恢复会连同分支一起恢复。
 */
export function ArchiveManager({
  scope = { key: 'local' },
  initialAgentId,
}: {
  scope?: Scope;
  initialAgentId?: string;
}) {
  const { client } = useStudio<ConversationClient>();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const catalog = useQuery({
    queryKey: keys.catalog(scopeKey(scope)),
    queryFn: ({ signal }) => client.catalog(scope, signal),
  });
  const listKey = [...keys.conversations(scopeKey(scope)), 'archive'];
  const list = useQuery({
    queryKey: listKey,
    queryFn: ({ signal }) =>
      client.list('conversation', scope, { keyword: '', mode: '', status: '', agentId: '' }, signal),
  });
  const [keyword, setKeyword] = React.useState('');
  const [preview, setPreview] = React.useState<Meta>();
  const [deleting, setDeleting] = React.useState<Meta>();
  const [extracting, setExtracting] = React.useState<Meta>();
  const [reading, setReading] = React.useState<Meta>();
  const [closed, setClosed] = React.useState<string[]>([]);
  const reload = () => void qc.invalidateQueries({ queryKey: keys.conversations(scopeKey(scope)) });
  const all = list.data ?? [];
  const archived = all.filter((m) => m.archived);
  const byId = new Map(all.map((m) => [m.id, m]));
  // A search hit keeps its archived ancestors so the tree still reads correctly. / 搜索结果保留祖先，树结构不断。
  const visible = new Set<string>();
  for (const m of archived) {
    if (!matches(keyword, m.title)) continue;
    for (let x: Meta | undefined = m; x && x.archived; x = x.parentId ? byId.get(x.parentId) : undefined)
      visible.add(x.id);
  }
  const agentName = (id: string) => catalog.data?.agents.find((a) => a.id === id)?.name ?? id;
  const avatar = (id: string) => catalog.data?.agents.find((a) => a.id === id)?.avatar ?? '🤖';
  const groups = [...new Set(archived.filter((m) => visible.has(m.id)).map((m) => m.agentId))].sort((a, b) =>
    a === initialAgentId ? -1 : b === initialAgentId ? 1 : agentName(a).localeCompare(agentName(b)),
  );
  const act = (m: Meta, type: 'unarchive' | 'delete') =>
    client
      .command({ kind: 'conversation', scope, id: m.id }, { type })
      .then(() => {
        const restored = `已恢复「${m.title}」及其分支`;
        notify.success(
          type === 'unarchive' ? restored : `已删除「${m.title}」`,
          type === 'unarchive' && navigate
            ? { action: { text: '去对话', onClick: () => navigate({ section: 'chat', id: m.agentId }) } }
            : undefined,
        );
        if (preview?.id === m.id) setPreview(undefined);
        reload();
      })
      .catch((e) => notify.error(errorText(e)));
  return (
    <Page>
      <PageHeader
        title="归档"
        description="已归档的会话按 Agent 分组，保留分叉关系。恢复会连同分支一起回到对话列表；只有归档后的会话可以永久删除。"
      >
        <SearchBox value={keyword} onChange={setKeyword} placeholder="搜索会话标题" />
      </PageHeader>
      <PageBody>
        <LoadState loading={list.isLoading} error={list.error} />
        {list.data && groups.length === 0 && (
          <Empty
            image={<IconArchive aria-hidden size="extra-large" />}
            title={archived.length ? '没有匹配的会话' : '还没有归档的会话'}
            description={!archived.length && '在对话页的会话列表中，选择会话的归档操作。'}
          />
        )}
        {groups.length > 0 && (
          <Collapse
            className="axc-archive-groups"
            activeKey={groups.filter((g) => !closed.includes(g))}
            onChange={(active) => {
              const open = Array.isArray(active) ? active : active ? [active] : [];
              setClosed(groups.filter((g) => !open.includes(g)));
            }}
          >
            {groups.map((agentId) => {
              const rows = archived.filter((m) => m.agentId === agentId && visible.has(m.id));
              return (
                <Collapse.Panel
                  key={agentId}
                  itemKey={agentId}
                  header={
                    <Space>
                      <span className="axc-archive-avatar">{avatar(agentId)}</span>
                      <Typography.Text strong>{agentName(agentId)}</Typography.Text>
                      <Tag>{rows.length} 个会话</Tag>
                    </Space>
                  }
                >
                  <ArchiveTree
                    rows={rows}
                    all={byId}
                    selected={preview?.id}
                    onOpen={setPreview}
                    onRestore={(m) => void act(m, 'unarchive')}
                    onDelete={setDeleting}
                    onExtract={setExtracting}
                    onRead={setReading}
                  />
                </Collapse.Panel>
              );
            })}
          </Collapse>
        )}
      </PageBody>
      <SummaryExtract
        scope={scope}
        meta={extracting}
        onClose={() => setExtracting(undefined)}
        onStored={() => void qc.invalidateQueries({ queryKey: keys.conversations(scopeKey(scope)) })}
      />
      <SummaryView meta={reading} onClose={() => setReading(undefined)} />
      {preview && (
        <ArchivePreview
          scope={scope}
          meta={preview}
          onClose={() => setPreview(undefined)}
          onRestore={() => void act(preview, 'unarchive')}
          onDelete={() => setDeleting(preview)}
        />
      )}
      <Dialog
        open={!!deleting}
        okType="danger"
        okText="永久删除"
        title={`永久删除「${deleting?.title}」？`}
        onOk={async () => void (await act(deleting!, 'delete'))}
        onClose={() => setDeleting(undefined)}
      >
        消息和附件会被删除，无法恢复。它的分支会保留并提升一级。
      </Dialog>
    </Page>
  );
}

function ArchiveTree({
  rows,
  all,
  selected,
  onOpen,
  onRestore,
  onDelete,
  onExtract,
  onRead,
}: {
  rows: Meta[];
  all: Map<string, Meta>;
  selected?: string;
  onOpen: (m: Meta) => void;
  onRestore: (m: Meta) => void;
  onDelete: (m: Meta) => void;
  onExtract: (m: Meta) => void;
  onRead: (m: Meta) => void;
}) {
  const ids = new Set(rows.map((r) => r.id));
  const children = new Map<string, Meta[]>();
  const roots: Meta[] = [];
  for (const r of rows) {
    if (r.parentId && ids.has(r.parentId)) children.set(r.parentId, [...(children.get(r.parentId) ?? []), r]);
    else roots.push(r);
  }
  const [collapsed, setCollapsed] = React.useState<Set<string>>(new Set());
  const render = (m: Meta, depth: number): React.ReactNode => {
    const kids = children.get(m.id) ?? [];
    const open = !collapsed.has(m.id);
    const parent = m.parentId ? all.get(m.parentId) : undefined;
    return (
      <li
        key={m.id}
        role="treeitem"
        aria-selected={selected === m.id}
        aria-expanded={kids.length ? open : undefined}
      >
        <div
          className={selected === m.id ? 'axc-archive-row axc-archive-row-selected' : 'axc-archive-row'}
          style={{ paddingLeft: 4 + depth * 18 }}
        >
          {kids.length ? (
            <button
              type="button"
              aria-label={open ? `收起 ${m.title} 的分支` : `展开 ${m.title} 的 ${kids.length} 个分支`}
              onClick={() =>
                setCollapsed((prev) => {
                  const next = new Set(prev);
                  if (next.has(m.id)) next.delete(m.id);
                  else next.add(m.id);
                  return next;
                })
              }
              className="axc-archive-toggle"
            >
              <IconChevronRight
                aria-hidden
                size="small"
                className={open ? 'axc-archive-chevron-open' : undefined}
              />
            </button>
          ) : (
            <span className="axc-archive-toggle">
              {depth > 0 && <IconBranch aria-hidden size="small" className="axc-archive-branch" />}
            </span>
          )}
          <button type="button" onClick={() => onOpen(m)} className="axc-archive-open">
            <Typography.Text ellipsis>{m.title}</Typography.Text>
            <Typography.Text type="tertiary" size="small" ellipsis>
              {statusLabel(m.status)} · 归档于 {formatTime(m.archivedAt ?? undefined)}
              {kids.length > 0 && ` · ${kids.length} 个分支`}
              {depth === 0 && parent && !parent.archived && ` · 来自「${parent.title}」的分支`}
              {m.archivedReason === 'edited' && ' · 因编辑源会话而归档'}
            </Typography.Text>
          </button>
          <Button
            theme="borderless"
            size="small"
            icon={<IconBolt aria-hidden />}
            aria-label={`提取摘要 ${m.title}`}
            disabled={!m.capabilities.summarize}
            onClick={() => onExtract(m)}
          >
            提取摘要
          </Button>
          <Button
            theme="borderless"
            size="small"
            icon={<IconArticle aria-hidden />}
            aria-label={`摘要 ${m.title}`}
            disabled={!m.summary}
            onClick={() => onRead(m)}
          >
            摘要
          </Button>
          <Button
            theme="borderless"
            size="small"
            icon={<IconUndo aria-hidden />}
            aria-label={`恢复 ${m.title}`}
            onClick={() => onRestore(m)}
          >
            恢复
          </Button>
          <Button
            theme="borderless"
            type="tertiary"
            size="small"
            icon={<IconDelete aria-hidden />}
            aria-label={`删除 ${m.title}`}
            className="axc-archive-delete"
            disabled={!m.capabilities.delete}
            onClick={() => onDelete(m)}
          >
            删除
          </Button>
        </div>
        {kids.length > 0 && open && (
          <ul role="group" className="axc-archive-tree">
            {kids.map((k) => render(k, depth + 1))}
          </ul>
        )}
      </li>
    );
  };
  return (
    <ul role="tree" aria-label="已归档会话" className="axc-archive-tree">
      {roots.map((r) => render(r, 0))}
    </ul>
  );
}

function ArchivePreview({
  scope,
  meta,
  onClose,
  onRestore,
  onDelete,
}: {
  scope: Scope;
  meta: Meta;
  onClose: () => void;
  onRestore: () => void;
  onDelete: () => void;
}) {
  const { client } = useStudio<ConversationClient>();
  const snap = useQuery<Snapshot>({
    queryKey: keys.archivePreview(scopeKey(scope), meta.id),
    queryFn: ({ signal }) => client.snapshot({ kind: 'conversation', scope, id: meta.id }, signal),
  });
  return (
    <Drawer
      open
      size="large"
      title={meta.title}
      subtitle={`只读预览 · 归档于 ${formatTime(meta.archivedAt ?? undefined)}`}
      onClose={onClose}
      footer={
        <div className="axc-archive-footer">
          <Button
            type="danger"
            theme="borderless"
            icon={<IconDelete aria-hidden />}
            disabled={!meta.capabilities.delete}
            onClick={onDelete}
          >
            永久删除
          </Button>
          <span className="axc-archive-spacer" />
          <Button theme="solid" icon={<IconUndo aria-hidden />} onClick={onRestore}>
            恢复到对话列表
          </Button>
        </div>
      }
    >
      <div className="axc-archive-messages">
        <LoadState loading={snap.isLoading} error={snap.error} />
        {snap.data?.messages.length === 0 && (
          <Empty image={<IconComment aria-hidden size="extra-large" />} title="这个会话没有消息" />
        )}
        {snap.data?.messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="axc-archive-user">
              <HostMarkdown text={m.text} />
            </div>
          ) : (
            <div key={m.id}>
              <Typography.Text type="tertiary" size="small">
                {m.actor}
              </Typography.Text>
              <HostMarkdown text={m.text} />
            </div>
          ),
        )}
      </div>
    </Drawer>
  );
}

const DEFAULT_SUMMARY_PROMPT = [
  '你是会话摘要助手。请用中文总结下面这段对话，包含：',
  '1. 目标：用户想解决什么问题；',
  '2. 过程：关键的讨论、尝试和工具调用结果；',
  '3. 结论：已经确定的答案或决定；',
  '4. 待办：还没完成、需要后续跟进的事项。',
  '只依据对话内容，不要编造；没有的项写「无」。',
].join('\n');

/**
 * Extract a summary of an archived conversation with a chosen model and an editable prompt; the result streams
 * in and is stored on the conversation. 选择模型、编辑提示词，流式提取归档会话的摘要并保存。
 */
function SummaryExtract({
  scope,
  meta,
  onStored,
  onClose,
}: {
  scope: Scope;
  meta?: Meta;
  onStored: () => void;
  onClose: () => void;
}) {
  const { client } = useStudio<ConversationClient>();
  const providers = useProviders();
  const [model, setModel] = React.useState<string | null>(meta?.summary?.model ?? null);
  const [prompt, setPrompt] = React.useState(meta?.summary?.prompt ?? DEFAULT_SUMMARY_PROMPT);
  const [text, setText] = React.useState('');
  const [error, setError] = React.useState('');
  const [running, setRunning] = React.useState(false);
  const abort = React.useRef<AbortController | null>(null);
  React.useEffect(() => {
    setModel(meta?.summary?.model ?? null);
    setPrompt(meta?.summary?.prompt ?? DEFAULT_SUMMARY_PROMPT);
    setText('');
    setError('');
    setRunning(false);
    return () => abort.current?.abort();
  }, [meta]);
  const extract = async () => {
    if (!meta) return;
    const controller = new AbortController();
    abort.current = controller;
    setRunning(true);
    setText('');
    setError('');
    try {
      await client.summarize(
        { kind: 'conversation', scope, id: meta.id },
        { model: model!, prompt },
        (delta) => {
          if (!controller.signal.aborted) setText((t) => t + delta);
        },
        controller.signal,
      );
      if (!controller.signal.aborted) onStored();
    } catch (e) {
      if (!controller.signal.aborted) setError(errorText(e));
    } finally {
      if (!controller.signal.aborted) setRunning(false);
    }
  };
  return (
    <Dialog
      open={!!meta}
      width="large"
      title={`提取摘要：${meta?.title ?? ''}`}
      closeOnly
      closeText="完成"
      onClose={onClose}
    >
      {meta && (
        <div className="axc-archive-summary">
          <Typography.Text type="tertiary">选择模型并确认提示词，结果会保存到这个归档会话。</Typography.Text>
          <Combobox
            aria-label="摘要模型"
            value={model}
            onChange={setModel}
            groups={modelGroups(providers.data ?? [], 'main')}
            placeholder="选择模型"
            empty="没有可用的模型"
          />
          <TextArea aria-label="提示词" rows={7} value={prompt} onChange={setPrompt} />
          <div className="axc-archive-footer">
            <span className="axc-archive-spacer" />
            <Button disabled={running} onClick={() => setPrompt(DEFAULT_SUMMARY_PROMPT)}>
              恢复默认提示词
            </Button>
            <Button
              theme="solid"
              icon={<IconBolt aria-hidden />}
              disabled={running || !model || !prompt.trim()}
              onClick={() => void extract()}
            >
              {running ? '提取中…' : '提取'}
            </Button>
          </div>
          {error && (
            <Typography.Text type="danger" role="alert">
              {error}
            </Typography.Text>
          )}
          {(text || running) && (
            <section aria-label="摘要结果" className="axc-archive-result">
              <div className="axc-archive-copy">
                <CopyButton text={text} label="复制摘要" />
              </div>
              <HostMarkdown text={text} streaming={running} />
            </section>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** The stored summary of an archived conversation. / 归档会话已保存的摘要。 */
function SummaryView({ meta, onClose }: { meta?: Meta; onClose: () => void }) {
  const providers = useProviders();
  const summary = meta?.summary;
  return (
    <Dialog open={!!meta} width="large" title={`摘要：${meta?.title ?? ''}`} closeOnly onClose={onClose}>
      {summary && (
        <div className="axc-archive-summary">
          <Typography.Text type="tertiary">
            {`${modelLabel(providers.data, summary.model) ?? summary.model} · ${formatTime(summary.createdAt)}`}
          </Typography.Text>
          <section aria-label="摘要内容" className="axc-archive-result axc-archive-result-tall">
            <div className="axc-archive-copy">
              <CopyButton text={summary.text} label="复制摘要" />
            </div>
            <HostMarkdown text={summary.text} />
          </section>
        </div>
      )}
    </Dialog>
  );
}
