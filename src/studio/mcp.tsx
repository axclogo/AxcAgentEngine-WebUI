import * as React from 'react';
import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import type { ZodType } from 'zod';
import { Button, Form, Input, Select, Space, Switch, Tag, TagInput, Typography } from '@douyinfe/semi-ui';
import { IconDelete, IconEdit, IconLink, IconPlus } from '@douyinfe/semi-icons';
import { DataCrudTable, type DataColumn, type TableAction } from '@axclogo/uikit/table';
import { Drawer } from '@axclogo/uikit/drawer';
import { Dialog, notify } from '@axclogo/uikit/feedback';
import { ParamObjectEditor, type JsonFieldDefinition, type JsonValue } from '@axclogo/uikit/json-editor';
import '@axclogo/uikit/list/styles.css';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/drawer/styles.css';
import '@axclogo/uikit/feedback/styles.css';
import '@axclogo/uikit/json-editor/styles.css';
import { useStudio } from '../provider';
import { mcpInputSchema, type McpInput, type McpServer, type McpTest } from './schema';
import { Page, PageBody, PageHeader, LoadState, keys, formatTime, matches } from './page';
import { errorText } from '../state';
import './mcp.css';
const blank: McpInput = {
  name: '',
  description: '',
  enabled: true,
  transport: 'stdio',
  command: '',
  args: [],
  env: {},
  url: '',
  headers: {},
};
/** Existing secrets come back as keys only; an empty value means "keep the stored one". / 已存密钥只回键名，空值表示保留。 */
const toInput = (m: McpServer): McpInput => ({
  name: m.name,
  description: m.description,
  enabled: m.enabled,
  transport: m.transport,
  command: m.command,
  args: m.args,
  env: Object.fromEntries(m.envKeys.map((k) => [k, ''])),
  url: m.url,
  headers: Object.fromEntries(m.headerKeys.map((k) => [k, ''])),
});
/** Every value of an env/header map is a string. / 环境变量与请求头的值均为字符串。 */
const stringMap: JsonFieldDefinition = { type: 'object', additionalProperties: { type: 'string' } };
export function useMcpServers() {
  const { client } = useStudio();
  return useQuery({ queryKey: keys.mcp, queryFn: ({ signal }) => client.mcp.list(signal) });
}
/** Mutation that refreshes MCP data and reports through UIKit toasts. / 刷新 MCP 数据并以 UIKit 提示反馈。 */
function useMcpAction<V, R>(fn: (v: V) => Promise<R>, success?: string) {
  const qc = useQueryClient();
  const invalidate: QueryKey[] = [keys.mcp, keys.agents, ['catalog']];
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      for (const key of invalidate) void qc.invalidateQueries({ queryKey: key });
      if (success) notify.success(success);
    },
    onError: (e) => notify.error(errorText(e)),
  });
}
export function McpManager() {
  const { client } = useStudio();
  const q = useMcpServers();
  const [keyword, setKeyword] = React.useState('');
  const [editor, setEditor] = React.useState<{ open: boolean; server: McpServer | null; key: number }>({
    open: false,
    server: null,
    key: 0,
  });
  const [deleting, setDeleting] = React.useState<McpServer>();
  const [tested, setTested] = React.useState<{ server: McpServer; result: McpTest }>();
  const edit = (server: McpServer | null) => setEditor((e) => ({ open: true, server, key: e.key + 1 }));
  const toggle = useMcpAction((m: McpServer) =>
    client.mcp.update(m.id, { ...toInput(m), enabled: !m.enabled }),
  );
  const remove = useMcpAction((m: McpServer) => client.mcp.remove(m.id), '已删除');
  const rows = (q.data ?? []).filter((m) => matches(keyword, m.name, m.description, m.command, m.url));
  const columns: DataColumn<McpServer>[] = [
    {
      key: 'name',
      title: '名称',
      render: ({ row }) => (
        <button type="button" className="axc-mcp-name" onClick={() => edit(row)}>
          <Typography.Text strong>{row.name}</Typography.Text>
          <Typography.Text type="tertiary" size="small" ellipsis>
            {row.description || '—'}
          </Typography.Text>
        </button>
      ),
    },
    {
      key: 'transport',
      title: '接入方式',
      width: 110,
      render: ({ row }) => <Tag>{row.transport === 'stdio' ? '本地命令' : 'HTTP'}</Tag>,
    },
    {
      key: 'target',
      title: '命令 / 地址',
      ellipsis: true,
      render: ({ row }) => (
        <Typography.Text type="tertiary" size="small" code>
          {row.transport === 'stdio' ? [row.command, ...row.args].join(' ') : row.url}
        </Typography.Text>
      ),
    },
    {
      key: 'enabled',
      title: '启用',
      width: 80,
      render: ({ row }) => (
        <Switch
          size="small"
          checked={row.enabled}
          aria-label={`启用 ${row.name}`}
          onChange={() => toggle.mutate(row)}
        />
      ),
    },
    {
      key: 'updatedAt',
      title: '更新时间',
      width: 150,
      render: ({ row }) => (
        <Typography.Text type="tertiary" size="small">
          {formatTime(row.updatedAt)}
        </Typography.Text>
      ),
    },
  ];
  const actions: TableAction<McpServer>[] = [
    {
      key: 'test',
      label: '测试',
      icon: <IconLink />,
      onClick: (m) =>
        client.mcp.test(m.id).then(
          (result) => setTested({ server: m, result }),
          (e) => notify.error(errorText(e)),
        ),
    },
    { key: 'edit', label: '编辑', icon: <IconEdit />, onClick: (m) => edit(m) },
    { key: 'delete', label: '删除', icon: <IconDelete />, type: 'danger', onClick: (m) => setDeleting(m) },
  ];
  return (
    <Page>
      <PageHeader
        title="MCP 服务"
        description="接入外部 MCP Server 的工具。在 Agent 的「知识与技能」里绑定后，Agent 就能调用这些工具。"
      />
      <PageBody className="axc-mcp-body">
        <LoadState loading={q.isLoading} error={q.error} />
        {q.data && (
          <DataCrudTable<McpServer>
            rows={rows}
            rowKey="id"
            columns={columns}
            actions={actions}
            actionOverflow={1}
            onActionError={(e) => notify.error(errorText(e))}
            keyword={keyword}
            onKeywordChange={setKeyword}
            searchPlaceholder="搜索名称、命令或地址"
            primaryActions={
              <Button theme="solid" icon={<IconPlus />} onClick={() => edit(null)}>
                添加 MCP 服务
              </Button>
            }
            empty={
              q.data.length
                ? '没有匹配的服务'
                : '还没有 MCP 服务。支持本地命令（stdio）和远程地址（HTTP）两种接入方式。'
            }
          />
        )}
      </PageBody>
      <McpEditor
        key={editor.key}
        open={editor.open}
        server={editor.server}
        onClose={() => setEditor((e) => ({ ...e, open: false }))}
      />
      <Dialog
        visible={!!tested}
        title={
          tested && (tested.result.ok ? `${tested.server.name} 连接成功` : `${tested.server.name} 连接失败`)
        }
        onClose={() => setTested(undefined)}
      >
        {tested && (
          <Space vertical align="start" spacing={12} className="axc-mcp-test">
            <Typography.Text type="tertiary">{tested.result.message}</Typography.Text>
            {tested.result.tools.length > 0 ? (
              <ul className="axc-mcp-tools" aria-label="MCP 工具">
                {tested.result.tools.map((t) => (
                  <li key={t.name}>
                    <Typography.Text code>{t.name}</Typography.Text>
                    {t.description && (
                      <Typography.Paragraph type="tertiary" size="small">
                        {t.description}
                      </Typography.Paragraph>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <Typography.Text type="tertiary">
                {tested.result.ok ? '服务没有提供工具。' : '请检查命令、地址和环境变量。'}
              </Typography.Text>
            )}
          </Space>
        )}
      </Dialog>
      <Dialog
        visible={!!deleting}
        title={`删除 MCP 服务「${deleting?.name}」？`}
        onOk={() => remove.mutateAsync(deleting!).catch(() => false)}
        onClose={() => setDeleting(undefined)}
      >
        已绑定它的 Agent 会自动解除绑定。
      </Dialog>
    </Page>
  );
}
/** Label + hint/error row on Semi Form.Slot; values stay in React state. / 基于 Semi Form.Slot 的字段行，值由组件状态持有。 */
export function FieldRow({
  label,
  htmlFor,
  required,
  error,
  hint,
  className,
  children,
}: {
  label: React.ReactNode;
  htmlFor?: string;
  required?: boolean;
  error?: string;
  hint?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Form.Slot
      className={className}
      label={{ text: label, required, name: htmlFor }}
      error={{ error, helpText: hint, validateStatus: error ? 'error' : 'default' }}
    >
      {children}
    </Form.Slot>
  );
}
/** Validate with the zod contract; issues keyed by dotted path. / 用 zod 契约校验，问题按点路径索引。 */
export function validate<T>(
  schema: ZodType<T>,
  values: unknown,
): { data?: T; errors: Record<string, string> } {
  const r = schema.safeParse(values);
  if (r.success) return { data: r.data, errors: {} };
  const errors: Record<string, string> = {};
  for (const issue of r.error.issues) errors[issue.path.join('.')] ??= issue.message;
  return { errors };
}
function McpEditor({
  open,
  server,
  onClose,
}: {
  open: boolean;
  server: McpServer | null;
  onClose: () => void;
}) {
  const { client } = useStudio();
  const [v, setV] = React.useState<McpInput>(() => (server ? toInput(server) : blank));
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const set = <K extends keyof McpInput>(key: K, value: McpInput[K]) => setV((p) => ({ ...p, [key]: value }));
  const save = useMcpAction(
    (v: McpInput) => (server ? client.mcp.update(server.id, v) : client.mcp.create(v)),
    server ? '已保存' : '已添加 MCP 服务',
  );
  const submit = () => {
    const r = validate(mcpInputSchema, v);
    setErrors(r.errors);
    if (r.data) void save.mutateAsync(r.data).then(onClose, () => undefined);
  };
  const secretHint = (stored: string[]) =>
    stored.length ? `已保存：${stored.join('、')}。值留空表示保持不变，删除参数表示删除。` : undefined;
  const mapField = (name: 'env' | 'headers', label: string, stored: string[]) => (
    <FieldRow label={label} hint={secretHint(stored)}>
      <div role="group" aria-label={label}>
        <ParamObjectEditor
          value={v[name]}
          onChange={(next: JsonValue) => set(name, next as Record<string, string>)}
          rootField={stringMap}
          emptyLabel={label}
        />
      </div>
    </FieldRow>
  );
  return (
    <Drawer
      open={open}
      size="small"
      title={server ? `编辑 ${server.name}` : '添加 MCP 服务'}
      onClose={onClose}
      footer={
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button theme="solid" loading={save.isPending} onClick={submit}>
            保存
          </Button>
        </Space>
      }
    >
      <Form labelPosition="top" onSubmit={submit}>
        <Typography.Text type="tertiary" size="small">
          环境变量和请求头的值加密保存在服务端，不会回传到浏览器。
        </Typography.Text>
        <div className="axc-mcp-head">
          <FieldRow label="名称" required error={errors.name} hint="工具名会带上这个前缀">
            <Input
              aria-label="名称"
              placeholder="filesystem"
              value={v.name}
              onChange={(x) => set('name', x)}
              validateStatus={errors.name ? 'error' : 'default'}
            />
          </FieldRow>
          <FieldRow label="接入方式">
            <Select
              aria-label="接入方式"
              value={v.transport}
              onSelect={(x) => set('transport', x as McpInput['transport'])}
              optionList={[
                { value: 'stdio', label: '本地命令（stdio）' },
                { value: 'http', label: 'HTTP' },
              ]}
            />
          </FieldRow>
        </div>
        <FieldRow label="描述">
          <Input aria-label="描述" value={v.description} onChange={(x) => set('description', x)} />
        </FieldRow>
        {v.transport === 'stdio' ? (
          <>
            <FieldRow label="启动命令" required error={errors.command}>
              <Input
                aria-label="启动命令"
                className="axc-mono"
                placeholder="npx"
                value={v.command}
                onChange={(x) => set('command', x)}
                validateStatus={errors.command ? 'error' : 'default'}
              />
            </FieldRow>
            <FieldRow label="参数" hint="回车添加，按顺序传给命令">
              <TagInput
                aria-label="参数"
                value={v.args}
                onChange={(x) => set('args', x)}
                allowDuplicates
                placeholder="-y @modelcontextprotocol/server-filesystem /tmp"
              />
            </FieldRow>
            {mapField('env', '环境变量', server?.envKeys ?? [])}
          </>
        ) : (
          <>
            <FieldRow label="地址" required error={errors.url}>
              <Input
                aria-label="地址"
                className="axc-mono"
                placeholder="https://example.com/mcp"
                value={v.url}
                onChange={(x) => set('url', x)}
                validateStatus={errors.url ? 'error' : 'default'}
              />
            </FieldRow>
            {mapField('headers', '请求头', server?.headerKeys ?? [])}
          </>
        )}
        <Space>
          <Switch aria-label="启用" checked={v.enabled} onChange={(x) => set('enabled', x)} />
          <Typography.Text>启用</Typography.Text>
        </Space>
      </Form>
    </Drawer>
  );
}
