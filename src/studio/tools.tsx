import * as React from 'react';
import { Empty, Space, Tag, Typography } from '@douyinfe/semi-ui';
import { IconPuzzle } from '@douyinfe/semi-icons';
import { BaseTable, type TableColumn } from '@axclogo/uikit/table';
import { Drawer } from '@axclogo/uikit/drawer';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/condition/styles.css';
import '@axclogo/uikit/drawer/styles.css';
import '@axclogo/uikit/feedback/styles.css';
import '@axclogo/uikit/list/styles.css';
import type { PluginField, PluginInfo } from './schema';
import { Page, PageBody, PageHeader, SearchBox, LoadState, matches } from './page';
import { usePlugins } from './queries';
import { PluginDebug } from './plugin-debug';
import './tools.css';

const typeLabel: Record<string, string> = {
  string: '文本',
  integer: '整数',
  number: '数字',
  boolean: '开关',
  object: '对象',
  array: '列表',
};

export function ToolCatalog() {
  const q = usePlugins();
  const [keyword, setKeyword] = React.useState('');
  const [open, setOpen] = React.useState<PluginInfo>();
  const rows = (q.data ?? []).filter((p) => matches(keyword, p.name, p.displayName, p.description));
  const groups: [string, PluginInfo[]][] = [
    ['推理策略', rows.filter((p) => p.category === 'strategy')],
    ['资源插件', rows.filter((p) => p.category === 'resource')],
    ['能力插件', rows.filter((p) => p.category === 'capability')],
  ];
  const total = q.data?.length ?? 0;
  const fields = q.data?.reduce((n, p) => n + p.fields.length, 0) ?? 0;
  return (
    <Page>
      <PageHeader
        title="工具目录"
        description={`引擎已注册 ${total} 个插件、${fields} 个可配置项。在 Agent 的「插件」页按需开启。`}
      >
        <SearchBox value={keyword} onChange={setKeyword} placeholder="搜索插件" />
      </PageHeader>
      <PageBody>
        <LoadState loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} />
        {q.data && rows.length === 0 && <Empty title="没有匹配的插件" />}
        <div className="axc-tools-groups">
          {groups
            .filter(([, list]) => list.length)
            .map(([title, list]) => (
              <section key={title}>
                <Typography.Title heading={6} type="tertiary" className="axc-tools-group-title">
                  {title} <span className="axc-tools-num">{list.length}</span>
                </Typography.Title>
                <div className="axc-tools-grid">
                  {list.map((p) => (
                    <button key={p.name} type="button" onClick={() => setOpen(p)} className="axc-tools-card">
                      <span className="axc-tools-card-head">
                        <IconPuzzle aria-hidden className="axc-tools-card-icon" />
                        <Typography.Text strong>{p.displayName || p.name}</Typography.Text>
                        <Typography.Text type="tertiary" size="small" className="axc-tools-card-version">
                          v{p.version}
                        </Typography.Text>
                      </span>
                      <Typography.Text type="tertiary" size="small" code>
                        plugins.{p.name}
                      </Typography.Text>
                      <Typography.Paragraph type="tertiary" size="small" ellipsis={{ rows: 2 }}>
                        {p.description || '—'}
                      </Typography.Paragraph>
                      <Typography.Text type="tertiary" size="small">
                        配置项 {p.fields.length}
                      </Typography.Text>
                    </button>
                  ))}
                </div>
              </section>
            ))}
        </div>
      </PageBody>
      <Drawer
        open={!!open}
        size="large"
        title={open ? open.displayName || open.name : ''}
        onClose={() => setOpen(undefined)}
      >
        {open && (
          <div className="axc-tools-detail">
            {open.description && (
              <Typography.Paragraph type="tertiary">{open.description}</Typography.Paragraph>
            )}
            <Typography.Paragraph>
              在 agent.yaml 中通过 <Typography.Text code>plugins.{open.name}</Typography.Text> 启用与配置。
            </Typography.Paragraph>
            <Space wrap>
              {open.dependsOn.map((name) => <Tag key={name} type="ghost">前置：{name}</Tag>)}
              {open.requiredServices.map((name) => <Tag key={`service-${name}`} type="ghost">服务：{name}</Tag>)}
              {open.requiredResources.map((name) => <Tag key={`required-${name}`} color="orange">必需资源：{name}</Tag>)}
              {open.optionalResources.map((name) => <Tag key={`optional-${name}`} type="ghost">可选资源：{name}</Tag>)}
            </Space>
            {open.fields.length ? (
              <FieldTable fields={open.fields} />
            ) : (
              <Typography.Text type="tertiary">无配置项。</Typography.Text>
            )}
            {open.category !== 'strategy' && (open.tools.length > 0 || open.dynamicTools) && (
              <PluginDebug key={open.name} plugin={open} />
            )}
          </div>
        )}
      </Drawer>
    </Page>
  );
}
type FieldRow = PluginField & { depth: number; path: string };
// Nested object fields are flattened into indented rows. / 嵌套对象字段展平成缩进行。
const flatten = (fields: PluginField[], depth = 0, prefix = ''): FieldRow[] =>
  fields.flatMap((f) => {
    const path = prefix ? `${prefix}.${f.key}` : f.key;
    return [{ ...f, depth, path }, ...flatten(f.children, depth + 1, path)];
  });
const fieldColumns: TableColumn<FieldRow>[] = [
  {
    key: 'key',
    title: '字段',
    width: 200,
    render: ({ row }) => (
      <div style={{ paddingLeft: row.depth * 16 }}>
        <Typography.Text code>{row.key}</Typography.Text>
        <div>
          <Typography.Text type="tertiary" size="small">
            {row.label}
          </Typography.Text>
        </div>
      </div>
    ),
  },
  {
    key: 'type',
    title: '类型',
    width: 120,
    render: ({ row }) => (
      <span className="axc-tools-tags">
        <Tag>{typeLabel[row.type] ?? row.type}</Tag>
        {row.advanced && <Tag type="ghost">高级</Tag>}
      </span>
    ),
  },
  {
    key: 'default',
    title: '默认',
    width: 160,
    render: ({ row }) => (
      <Typography.Text type="tertiary" size="small" className="axc-tools-default">
        {row.default === null || row.default === undefined ? '—' : JSON.stringify(row.default)}
        {row.enum.length > 0 && <div>可选：{row.enum.map(String).join(' / ')}</div>}
      </Typography.Text>
    ),
  },
  {
    key: 'description',
    title: '说明',
    render: ({ row }) => (
      <Typography.Text type="tertiary" size="small">
        {row.description}
      </Typography.Text>
    ),
  },
];
function FieldTable({ fields }: { fields: PluginField[] }) {
  return <BaseTable<FieldRow> rows={flatten(fields)} rowKey="path" columns={fieldColumns} />;
}
