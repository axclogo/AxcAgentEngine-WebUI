import * as React from 'react';
import { useQuery, type QueryKey } from '@tanstack/react-query';
import { Button, Checkbox, Empty, Form, Input, Space, Switch, Tag, Typography } from '@douyinfe/semi-ui';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form/interface';
import {
  IconBolt,
  IconDelete,
  IconEdit,
  IconEyeOpened,
  IconKey,
  IconPlus,
  IconServer,
} from '@douyinfe/semi-icons';
import { DataCrudTable, type TableColumn, type TableAction } from '@axclogo/uikit/table';
import { EditorModal } from './form';
import { Dialog, notify } from '@axclogo/uikit/feedback';
import '@axclogo/uikit/list/styles.css';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/condition/styles.css';
import '@axclogo/uikit/feedback/styles.css';
import { useStudio } from '../provider';
import type { ProviderClient } from '../client';
import { Combobox } from '../select';
import { providerInputSchema, type Provider, type ProviderInput } from './schema';
import { Page, PageHeader, PageBody, LoadState, useAction, formatTime, matches } from './page';
import { keys } from '../query-keys';
import { errorText } from '../state';
import './providers.css';

type Model = ProviderInput['models'][number];
const blank: ProviderInput = {
  name: '',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  enabled: true,
  models: [],
};
const blankModel = (id = ''): Model => ({
  id,
  label: '',
  type: 'llm',
  vision: false,
  contextWindow: null,
  inputPricePer1k: null,
  outputPricePer1k: null,
});
const invalidate: QueryKey[] = [keys.providers, keys.agents];

export function ProviderManager() {
  const { client } = useStudio<ProviderClient>();
  const q = useQuery({ queryKey: keys.providers, queryFn: ({ signal }) => client.providers.list(signal) });
  const [keyword, setKeyword] = React.useState('');
  const [editor, setEditor] = React.useState<{ open: boolean; provider: Provider | null; key: number }>({
    open: false,
    provider: null,
    key: 0,
  });
  const [deleting, setDeleting] = React.useState<Provider>();
  const edit = (provider: Provider | null) => setEditor((e) => ({ open: true, provider, key: e.key + 1 }));
  const toggle = useAction(
    (p: Provider) => client.providers.update(p.id, { ...p, apiKey: '', enabled: !p.enabled }),
    { invalidate },
  );
  const remove = useAction((p: Provider) => client.providers.remove(p.id), {
    invalidate,
    success: '已删除提供商',
  });
  const rows = (q.data ?? []).filter((p) =>
    matches(keyword, p.name, p.baseUrl, ...p.models.map((m) => m.id)),
  );
  const columns: TableColumn<Provider>[] = [
    {
      key: 'name',
      title: '名称',
      render: ({ row }) => (
        <button type="button" className="axc-providers-link" onClick={() => edit(row)}>
          <Typography.Text strong>{row.name}</Typography.Text>
        </button>
      ),
    },
    {
      key: 'baseUrl',
      title: '地址',
      ellipsis: true,
      render: ({ row }) => (
        <Typography.Text type="tertiary" size="small" className="axc-providers-mono" title={row.baseUrl}>
          {row.baseUrl}
        </Typography.Text>
      ),
    },
    {
      key: 'key',
      title: '密钥',
      width: 140,
      render: ({ row }) =>
        row.hasKey ? (
          <Typography.Text type="tertiary" size="small" className="axc-providers-mono">
            {row.apiKeyMasked}
          </Typography.Text>
        ) : (
          <Tag color="orange">未设置</Tag>
        ),
    },
    {
      key: 'models',
      title: '模型',
      render: ({ row }) => (
        <Space wrap spacing={4}>
          {row.models.slice(0, 4).map((m) => (
            <Tag key={m.id + m.type} className="axc-providers-mono">
              {m.id}
              {m.vision && <IconEyeOpened aria-label="支持视觉" size="small" />}
            </Tag>
          ))}
          {row.models.length > 4 && <Tag type="ghost">+{row.models.length - 4}</Tag>}
          {!row.models.length && <Typography.Text type="tertiary">—</Typography.Text>}
        </Space>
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
  const actions: TableAction<Provider>[] = [
    { key: 'edit', label: '编辑', icon: <IconEdit aria-hidden />, onClick: (p) => edit(p) },
    {
      key: 'test',
      label: '测试连接',
      icon: <IconBolt aria-hidden />,
      onClick: (p) =>
        client.providers
          .test({ id: p.id, baseUrl: p.baseUrl })
          .then((r) => (r.ok ? notify.success(r.message) : notify.error(r.message)))
          .catch((e) => notify.error(errorText(e))),
    },
    {
      key: 'delete',
      label: '删除',
      icon: <IconDelete aria-hidden />,
      type: 'danger',
      onClick: (p) => setDeleting(p),
    },
  ];
  return (
    <Page>
      <PageHeader
        title="模型"
        description="配置 OpenAI 兼容的模型服务。密钥只保存在服务端，创建 Agent 时可按提供商级联选择模型。"
      />
      <PageBody>
        <LoadState loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} />
        {q.data && (
          <DataCrudTable<Provider>
            rows={rows}
            rowKey="id"
            columns={columns}
            actions={actions}
            actionOverflow={1}
            actionColumnFixed={false}
            onActionError={(e) => notify.error(errorText(e))}
            keyword={keyword}
            onKeywordChange={setKeyword}
            searchPlaceholder="搜索提供商、地址或模型"
            toolbarStart={
              <Button theme="solid" icon={<IconPlus aria-hidden />} onClick={() => edit(null)}>
                添加提供商
              </Button>
            }
            empty={
              <Empty
                image={<IconServer aria-hidden size="extra-large" />}
                title={q.data.length ? '没有匹配的提供商' : '还没有模型提供商'}
                description={
                  q.data.length
                    ? undefined
                    : '添加一个 OpenAI 兼容服务（OpenAI、DeepSeek、通义、Ollama、各类中转等），填写地址和 API Key。'
                }
              />
            }
          />
        )}
      </PageBody>
      <ProviderEditor
        formKey={editor.key}
        open={editor.open}
        provider={editor.provider}
        onClose={() => setEditor((e) => ({ ...e, open: false }))}
      />
      <Dialog
        open={!!deleting}
        title={`删除提供商「${deleting?.name}」？`}
        okType="danger"
        onOk={() => remove.mutateAsync(deleting!).catch(() => false)}
        onClose={() => setDeleting(undefined)}
      >
        使用该提供商模型的 Agent 将显示为模型不可用，需要重新选择。
      </Dialog>
    </Page>
  );
}

type Head = Omit<ProviderInput, 'models'>;

function ProviderEditor({
  formKey,
  open,
  provider,
  onClose,
}: {
  formKey: number;
  open: boolean;
  provider: Provider | null;
  onClose: () => void;
}) {
  const { client } = useStudio<ProviderClient>();
  const initial: ProviderInput = provider
    ? {
        name: provider.name,
        baseUrl: provider.baseUrl,
        apiKey: '',
        enabled: provider.enabled,
        models: provider.models,
      }
    : blank;
  const formApi = React.useRef<FormApi<Head>>();
  const [models, setModels] = React.useState<Model[]>(initial.models);
  const [modelErrors, setModelErrors] = React.useState<Set<number>>(new Set());
  const [remote, setRemote] = React.useState<string[]>();
  const [testing, setTesting] = React.useState(false);
  React.useEffect(() => {
    if (open) {
      setModels(provider?.models ?? blank.models);
      setModelErrors(new Set());
      setRemote(undefined);
    }
  }, [open, provider]);
  const save = useAction(
    (v: ProviderInput) => (provider ? client.providers.update(provider.id, v) : client.providers.create(v)),
    { invalidate, success: provider ? '已保存' : '已添加提供商' },
  );
  const values = (): ProviderInput => {
    const { models: _m, ...head } = initial;
    return { ...head, ...(formApi.current?.getValues() ?? {}), models };
  };
  const submit = () => {
    const parsed = providerInputSchema.safeParse(values());
    if (!parsed.success) {
      const bad = new Set<number>();
      const seen = new Set<string>();
      for (const issue of parsed.error.issues) {
        const [field, index] = issue.path;
        if (field === 'models' && typeof index === 'number') bad.add(index);
        else if ((field === 'name' || field === 'baseUrl') && !seen.has(field)) {
          seen.add(field);
          formApi.current?.setError(field, issue.message);
        }
      }
      setModelErrors(bad);
      return;
    }
    setModelErrors(new Set());
    void save.mutateAsync(parsed.data).then(onClose, () => undefined);
  };
  const test = async () => {
    setTesting(true);
    try {
      const v = values();
      const r = await client.providers.test({ id: provider?.id, baseUrl: v.baseUrl, apiKey: v.apiKey });
      if (r.ok) {
        notify.success(r.message);
        setRemote(r.models);
      } else notify.error(r.message);
    } catch (e) {
      notify.error(errorText(e));
    } finally {
      setTesting(false);
    }
  };
  const existing = new Set(models.map((m) => m.id));
  const append = (...list: Model[]) => setModels((ms) => [...ms, ...list]);
  const patch = (i: number, p: Partial<Model>) =>
    setModels((ms) => ms.map((m, j) => (j === i ? { ...m, ...p } : m)));
  const price = (v: string) => (v === '' ? null : Number(v));
  return (
    <EditorModal
      visible={open}
      width={800}
      title={provider ? `编辑 ${provider.name}` : '添加模型提供商'}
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
      <Typography.Text type="tertiary" size="small">
        支持任何 OpenAI 兼容的 /chat/completions 接口。
      </Typography.Text>
      <Form<Head>
        key={formKey}
        labelPosition="top"
        initValues={initial}
        getFormApi={(api) => (formApi.current = api)}
        onSubmit={submit}
      >
        <div className="axc-providers-head">
          <Form.Input
            field="name"
            label={{ text: '名称', required: true }}
            placeholder="例如 OpenAI、DeepSeek"
          />
          <Form.Switch field="enabled" label="启用" />
        </div>
        <Form.Input
          field="baseUrl"
          label={{ text: 'API 地址', required: true }}
          className="axc-providers-mono"
          extraText="通常以 /v1 结尾"
        />
        <div className="axc-providers-key">
          <Form.Input
            field="apiKey"
            mode="password"
            autoComplete="off"
            placeholder="sk-…"
            label={
              <Space spacing={4}>
                <IconKey aria-hidden size="small" />
                API Key
              </Space>
            }
            extraText={
              provider?.hasKey
                ? `已保存 ${provider.apiKeyMasked}，留空保持不变`
                : '加密保存在服务端，不会回传到浏览器'
            }
          />
          <Button
            icon={<IconBolt aria-hidden />}
            loading={testing}
            onClick={test}
            className="axc-providers-test"
          >
            测试并获取模型
          </Button>
        </div>
      </Form>
      {remote && remote.length > 0 && (
        <div className="axc-providers-remote">
          <div className="axc-providers-row">
            <Typography.Text size="small">远端返回 {remote.length} 个模型，点击添加</Typography.Text>
            <Button
              theme="borderless"
              size="small"
              onClick={() => append(...remote.filter((m) => !existing.has(m)).map((m) => blankModel(m)))}
            >
              全部添加
            </Button>
          </div>
          <div className="axc-providers-remote-list">
            {remote.map((m) => (
              <Button
                key={m}
                size="small"
                className="axc-providers-mono"
                disabled={existing.has(m)}
                onClick={() => append(blankModel(m))}
              >
                {m}
              </Button>
            ))}
          </div>
        </div>
      )}
      <div className="axc-providers-models">
        <div className="axc-providers-row">
          <Typography.Title heading={6}>模型列表</Typography.Title>
          <Button size="small" icon={<IconPlus aria-hidden />} onClick={() => append(blankModel())}>
            添加模型
          </Button>
        </div>
        {models.length === 0 ? (
          <Typography.Paragraph type="tertiary" className="axc-providers-empty">
            添加至少一个模型，Agent 才能选择它
          </Typography.Paragraph>
        ) : (
          <div className="axc-providers-grid">
            <div className="axc-providers-grid-row axc-providers-grid-head">
              <span>模型 ID</span>
              <span>显示名</span>
              <span>类型</span>
              <span>视觉</span>
              <span title="每千 token，用于成本分析">输入价/千</span>
              <span title="每千 token，用于成本分析">输出价/千</span>
              <span />
            </div>
            {models.map((m, i) => (
              <div key={i} className="axc-providers-grid-row">
                <Input
                  size="small"
                  aria-label={`模型 ${i + 1} ID`}
                  className="axc-providers-mono"
                  placeholder="gpt-4o-mini"
                  value={m.id}
                  validateStatus={modelErrors.has(i) ? 'error' : 'default'}
                  onChange={(v) => patch(i, { id: v })}
                />
                <Input
                  size="small"
                  aria-label={`模型 ${i + 1} 显示名`}
                  placeholder="可选"
                  value={m.label}
                  onChange={(v) => patch(i, { label: v })}
                />
                <Combobox
                  aria-label={`模型 ${i + 1} 类型`}
                  value={m.type}
                  clearable={false}
                  onChange={(v) => v && patch(i, { type: v as Model['type'] })}
                  groups={[
                    {
                      label: '类型',
                      options: [
                        { value: 'llm', label: '对话' },
                        { value: 'embedding', label: '向量' },
                      ],
                    },
                  ]}
                />
                <Checkbox
                  aria-label={`模型 ${i + 1} 支持视觉`}
                  checked={m.vision}
                  onChange={(e) => patch(i, { vision: e.target.checked === true })}
                />
                <Input
                  size="small"
                  aria-label={`模型 ${i + 1} 输入价`}
                  type="number"
                  min={0}
                  step="any"
                  placeholder="—"
                  value={m.inputPricePer1k ?? ''}
                  onChange={(v) => patch(i, { inputPricePer1k: price(v) })}
                />
                <Input
                  size="small"
                  aria-label={`模型 ${i + 1} 输出价`}
                  type="number"
                  min={0}
                  step="any"
                  placeholder="—"
                  value={m.outputPricePer1k ?? ''}
                  onChange={(v) => patch(i, { outputPricePer1k: price(v) })}
                />
                <Button
                  theme="borderless"
                  size="small"
                  icon={<IconDelete aria-hidden />}
                  aria-label={`删除模型 ${i + 1}`}
                  onClick={() => setModels((ms) => ms.filter((_, j) => j !== i))}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </EditorModal>
  );
}
