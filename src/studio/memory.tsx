import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Empty, Select, Tag, Typography } from '@douyinfe/semi-ui';
import { IconDelete } from '@douyinfe/semi-icons';
import { BaseTable, type TableColumn } from '@axclogo/uikit/table';
import { Dialog } from '@axclogo/uikit/feedback';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/condition/styles.css';
import '@axclogo/uikit/feedback/styles.css';
import '@axclogo/uikit/list/styles.css';
import { useStudio } from '../provider';
import type { MemoryManagerClient } from '../client';
import type { Memory } from './schema';
import { Page, PageBody, PageHeader, SearchBox, LoadState, useAction, formatTime, matches } from './page';
import { keys } from '../query-keys';
import { useAgents } from './queries';
import './memory.css';

const layerLabel: Record<string, string> = {
  identity: '身份',
  semantic: '事实',
  episodic: '经历',
  lesson: '经验',
};

/**
 * What the engine memory plugin has remembered, per agent. Memories are written by the agents themselves;
 * here they can be reviewed and deleted.
 * 引擎记忆插件按 Agent 记下的内容；由 Agent 自己写入，这里可查看和删除。
 */
export function MemoryManager() {
  const { client } = useStudio<MemoryManagerClient>();
  const agents = useAgents();
  const [agentId, setAgentId] = React.useState('');
  const [keyword, setKeyword] = React.useState('');
  const [deleting, setDeleting] = React.useState<Memory>();
  const q = useQuery({
    queryKey: keys.memories(agentId),
    queryFn: ({ signal }) => client.memories.list(agentId || undefined, signal),
  });
  const remove = useAction((m: Memory) => client.memories.remove(m.id), {
    invalidate: [keys.memoriesRoot],
    success: '已删除这条记忆',
  });
  const agentName = (id: string) => agents.data?.find((a) => a.id === id)?.name ?? id;
  const withMemory = agents.data?.filter((a) => a.plugins.memory?.enabled) ?? [];
  const rows = (q.data ?? []).filter((m) => matches(keyword, m.content, m.factType));
  const agentLabel = React.useId();
  const columns: TableColumn<Memory>[] = [
    {
      key: 'content',
      title: '内容',
      render: ({ row }) => (
        <Typography.Paragraph className="axc-memory-content">{row.content}</Typography.Paragraph>
      ),
    },
    {
      key: 'agent',
      title: 'Agent',
      width: 140,
      render: ({ row }) => <Typography.Text size="small">{agentName(row.agentId)}</Typography.Text>,
    },
    {
      key: 'layer',
      title: '类型',
      width: 160,
      render: ({ row }) => (
        <span className="axc-memory-tags">
          <Tag>{layerLabel[row.layer] ?? row.layer}</Tag>
          {row.factType && <Tag type="ghost">{row.factType}</Tag>}
        </span>
      ),
    },
    { key: 'importance', title: '重要度', width: 90, render: ({ row }) => row.importance.toFixed(2) },
    { key: 'accessCount', title: '使用次数', width: 90, render: ({ row }) => row.accessCount },
    {
      key: 'createdAt',
      title: '记下时间',
      width: 150,
      render: ({ row }) => (
        <Typography.Text type="tertiary" size="small">
          {formatTime(row.createdAt)}
        </Typography.Text>
      ),
    },
    {
      key: 'delete',
      title: '',
      width: 56,
      render: ({ row }) => (
        <Button
          theme="borderless"
          type="tertiary"
          size="small"
          icon={<IconDelete aria-hidden />}
          aria-label="删除这条记忆"
          onClick={() => setDeleting(row)}
        />
      ),
    },
  ];
  return (
    <Page>
      <PageHeader
        title="记忆"
        description="Agent 在对话中记住的事实与偏好（引擎记忆插件）。在 Agent 的「插件」里开启「记忆系统」后才会写入。"
      >
        <SearchBox value={keyword} onChange={setKeyword} placeholder="搜索记忆内容" />
        <span id={agentLabel} hidden>
          Agent
        </span>
        <Select
          aria-labelledby={agentLabel}
          className="axc-memory-agent"
          value={agentId}
          onSelect={(v) => setAgentId(String(v))}
          optionList={[
            { value: '', label: '全部 Agent' },
            ...(agents.data ?? []).map((a) => ({ value: a.id, label: `${a.avatar} ${a.name}` })),
          ]}
        />
      </PageHeader>
      <PageBody>
        <LoadState loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} />
        {q.data && rows.length === 0 && (
          <Empty
            className="axc-memory-empty"
            title={q.data.length ? '没有匹配的记忆' : '还没有记忆'}
            description={
              !q.data.length && (
                <Typography.Paragraph type="secondary" style={{ textAlign: 'left', margin: 0 }}>
                  {withMemory.length
                    ? `已开启记忆的 Agent：${withMemory.map((a) => a.name).join('、')}。和它们对话后，这里会出现记下的内容。引擎默认只保留 50 字以上的事实，中文对话建议在插件配置里把「最小内容长度」调小。`
                    : '还没有 Agent 开启记忆系统。'}
                </Typography.Paragraph>
              )
            }
          />
        )}
        {rows.length > 0 && <BaseTable<Memory> rows={rows} rowKey="id" columns={columns} />}
      </PageBody>
      <Dialog
        open={!!deleting}
        title="删除这条记忆？"
        okText="删除"
        okType="danger"
        onOk={() => remove.mutateAsync(deleting!).catch(() => false)}
        onClose={() => setDeleting(undefined)}
      >
        {deleting?.content}
      </Dialog>
    </Page>
  );
}
