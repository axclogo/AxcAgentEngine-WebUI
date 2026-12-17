import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Button,
  Form,
  Input,
  List,
  Switch,
  Tag,
  TextArea,
  Typography,
  Upload,
  withField,
} from '@douyinfe/semi-ui';
import { IconDelete, IconDownload, IconEdit, IconFile, IconPlus, IconUpload } from '@douyinfe/semi-icons';
import { DataCrudTable, type TableColumn, type TableAction } from '@axclogo/uikit/table';
import { Drawer } from '@axclogo/uikit/drawer';
import { Dialog, FormDialog, notify } from '@axclogo/uikit/feedback';
import '@axclogo/uikit/list/styles.css';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/condition/styles.css';
import '@axclogo/uikit/drawer/styles.css';
import '@axclogo/uikit/feedback/styles.css';
import { useStudio } from '../provider';
import type { KnowledgeManagerClient } from '../client';
import { knowledgeInputSchema, type KnowledgeBase, type KnowledgeInput } from './schema';
import { Combobox } from '../select';
import { Page, PageBody, PageHeader, LoadState, useAction, formatTime, formatBytes, matches } from './page';
import { keys } from '../query-keys';
import { errorText } from '../state';
import { modelGroups, modelLabel } from './nav';
import { useProviders } from './queries';
import './knowledge.css';

const toInput = (k: KnowledgeBase): KnowledgeInput => ({
  name: k.name,
  description: k.description,
  enabled: k.enabled,
  mode: k.mode,
  embeddingModel: k.embeddingModel,
});
const blank: KnowledgeInput = {
  name: '',
  description: '',
  enabled: true,
  mode: 'WenSuo-BGE',
  embeddingModel: null,
};
const EXTENSIONS = [
  '.md',
  '.markdown',
  '.txt',
  '.rst',
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.py',
  '.js',
  '.ts',
  '.pdf',
];
const ACCEPT = ['text/*', 'application/pdf', ...EXTENSIONS].join(',');
const MAX_BYTES = 20 * 1024 * 1024;
/** Same filter the old dropzone applied: text/* or pdf by mime, or a known extension. / 与原拖放区相同的类型过滤。 */
const accepted = (f: File) =>
  f.size <= MAX_BYTES &&
  (f.type.startsWith('text/') ||
    f.type === 'application/pdf' ||
    EXTENSIONS.some((ext) => f.name.toLowerCase().endsWith(ext)));
/** Form injects value/onChange. / 由 Form 注入 value 与 onChange。 */
const FormCombobox = withField(
  Combobox as React.ComponentType<Partial<React.ComponentProps<typeof Combobox>>>,
  { valueKey: 'value', onKeyChangeFnName: 'onChange' },
);
const nameError = (v: unknown) => {
  const r = knowledgeInputSchema.shape.name.safeParse(v ?? '');
  return r.success ? '' : r.error.issues[0].message;
};

export function KnowledgeManager() {
  const { client } = useStudio<KnowledgeManagerClient>();
  const providers = useProviders();
  const q = useQuery({ queryKey: keys.knowledge, queryFn: ({ signal }) => client.knowledge.list(signal) });
  const [keyword, setKeyword] = React.useState('');
  const [editing, setEditing] = React.useState<KnowledgeBase | null | undefined>();
  const [open, setOpen] = React.useState<KnowledgeBase>();
  const [deleting, setDeleting] = React.useState<KnowledgeBase>();
  const toggle = useAction(
    (k: KnowledgeBase) => client.knowledge.update(k.id, { ...toInput(k), enabled: !k.enabled }),
    { invalidate: [keys.knowledge] },
  );
  const remove = useAction((k: KnowledgeBase) => client.knowledge.remove(k.id), {
    invalidate: [keys.knowledge, keys.agents],
    success: '已删除',
  });
  const rows = (q.data ?? []).filter((k) => matches(keyword, k.name, k.description));
  const current = open && q.data?.find((k) => k.id === open.id);
  const columns: TableColumn<KnowledgeBase>[] = [
    {
      key: 'name',
      title: '名称',
      render: ({ row }) => (
        <button type="button" className="axc-knowledge-name" onClick={() => setOpen(row)}>
          <Typography.Text strong>{row.name}</Typography.Text>
          <Typography.Text type="tertiary" size="small" ellipsis>
            {row.description || '—'}
          </Typography.Text>
        </button>
      ),
    },
    { key: 'documentCount', title: '文档', width: 80, render: ({ row }) => row.documentCount },
    {
      key: 'search',
      title: '检索',
      width: 200,
      render: ({ row }) => (
        <Tag color="blue">
          {row.mode === 'External-Embedding'
            ? `External-Embedding · ${modelLabel(providers.data, row.embeddingModel) ?? '模型不可用'}`
            : 'WenSuo-BGE'}
        </Tag>
      ),
    },
    {
      key: 'totalBytes',
      title: '大小',
      width: 100,
      render: ({ row }) => (
        <Typography.Text type="tertiary" size="small">
          {formatBytes(row.totalBytes)}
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
  const actions: TableAction<KnowledgeBase>[] = [
    { key: 'docs', label: '文档', icon: <IconFile aria-hidden />, onClick: (k) => setOpen(k) },
    { key: 'edit', label: '编辑信息', icon: <IconEdit aria-hidden />, onClick: (k) => setEditing(k) },
    {
      key: 'delete',
      label: '删除',
      icon: <IconDelete aria-hidden />,
      type: 'danger',
      onClick: (k) => setDeleting(k),
    },
  ];
  return (
    <Page>
      <PageHeader
        title="知识库"
        description="上传 Markdown、文本或 PDF 文档。绑定到 Agent 后，对话中可检索并引用。"
      />
      <PageBody>
        <LoadState loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} />
        {q.data && (
          <DataCrudTable<KnowledgeBase>
            rows={rows}
            rowKey="id"
            columns={columns}
            actions={actions}
            actionOverflow={1}
            actionColumnFixed={false}
            onActionError={(e) => notify.error(errorText(e))}
            keyword={keyword}
            onKeywordChange={setKeyword}
            searchPlaceholder="搜索名称或描述"
            toolbarStart={
              <Button theme="solid" icon={<IconPlus aria-hidden />} onClick={() => setEditing(null)}>
                新建知识库
              </Button>
            }
            empty={q.data.length ? '没有匹配的知识库' : '还没有知识库'}
          />
        )}
      </PageBody>
      <KnowledgeEditor
        open={editing !== undefined}
        base={editing ?? null}
        onDone={() => setEditing(undefined)}
      />
      <Drawer open={!!current} size="medium" title={current?.name ?? ''} onClose={() => setOpen(undefined)}>
        {current && <DocumentsSheet base={current} />}
      </Drawer>
      <Dialog
        open={!!deleting}
        okType="danger"
        title={`删除知识库「${deleting?.name}」？`}
        onOk={() => remove.mutateAsync(deleting!).catch(() => false)}
        onClose={() => setDeleting(undefined)}
      >
        文档会一并删除，已绑定的 Agent 自动解除绑定。
      </Dialog>
    </Page>
  );
}

function KnowledgeEditor({
  open,
  base,
  onDone,
}: {
  open: boolean;
  base: KnowledgeBase | null;
  onDone: () => void;
}) {
  const { client } = useStudio<KnowledgeManagerClient>();
  const providers = useProviders();
  const [mode, setMode] = React.useState<KnowledgeInput['mode']>(base?.mode ?? 'WenSuo-BGE');
  React.useEffect(() => {
    if (open) setMode(base?.mode ?? 'WenSuo-BGE');
  }, [open, base]);
  const save = useAction(
    (v: KnowledgeInput) => (base ? client.knowledge.update(base.id, v) : client.knowledge.create(v)),
    { invalidate: [keys.knowledge], success: base ? '已保存' : '已创建知识库' },
  );
  return (
    <FormDialog<KnowledgeInput>
      open={open}
      title={base ? '编辑知识库' : '新建知识库'}
      initValues={base ? toInput(base) : blank}
      onClose={onDone}
      onSubmit={(values) => {
        const parsed = knowledgeInputSchema.parse({
          ...blank,
          ...values,
          embeddingModel: mode === 'WenSuo-BGE' ? null : (values.embeddingModel ?? null),
        });
        // useAction already toasts the error; false keeps the dialog open. / 错误已提示，返回 false 保持打开。
        return save.mutateAsync(parsed).catch(() => false);
      }}
    >
      <Form.Input
        field="name"
        labelPosition="top"
        labelWidth="auto"
        label="名称"
        aria-label="名称"
        required
        validate={nameError}
      />
      <Form.TextArea
        field="description"
        labelPosition="top"
        labelWidth="auto"
        label="描述"
        aria-label="描述"
        rows={3}
      />
      <Form.Select
        field="mode"
        labelPosition="top"
        labelWidth="auto"
        label="检索模式"
        aria-label="检索模式"
        onChange={(v) => setMode(v as KnowledgeInput['mode'])}
        optionList={[
          { value: 'WenSuo-BGE', label: 'WenSuo-BGE（默认）' },
          { value: 'External-Embedding', label: 'External-Embedding' },
        ]}
        extraText={
          mode === 'WenSuo-BGE'
            ? '使用文索内置 BGE 与关键词融合检索，支持引用和原文阅读。模型资产须由宿主预先准备。'
            : '使用所选本地或远程模型生成文档及查询向量。此后端是内存参考索引，重启后重新生成向量。'
        }
      />
      {mode === 'External-Embedding' && (
        <FormCombobox
          field="embeddingModel"
          labelPosition="top"
          labelWidth="auto"
          label="向量模型"
          aria-label="向量模型"
          rules={[{ required: true, message: '请选择向量模型' }]}
          validate={(value: unknown) => (value ? '' : '请选择向量模型')}
          extraText="切换模型会重建全部文档向量，失败时保留原配置和索引。同一 Agent 绑定的知识库须使用相同模式和模型。"
          groups={modelGroups(providers.data ?? [], 'embedding')}
          placeholder="请选择向量模型"
          empty="没有向量模型，先在「模型」里把模型类型设为「向量」"
        />
      )}
      <Form.Switch field="enabled" labelPosition="top" labelWidth="auto" label="启用" aria-label="启用" />
    </FormDialog>
  );
}

function DocumentsSheet({ base }: { base: KnowledgeBase }) {
  const { client } = useStudio<KnowledgeManagerClient>();
  const docs = useQuery({
    queryKey: keys.documents(base.id),
    queryFn: ({ signal }) => client.knowledge.documents(base.id, signal),
  });
  const upload = useAction((f: File) => client.knowledge.upload(base.id, f), {
    invalidate: [keys.documents(base.id), keys.knowledge],
  });
  const remove = useAction((docId: string) => client.knowledge.removeDocument(base.id, docId), {
    invalidate: [keys.documents(base.id), keys.knowledge],
  });
  const [writing, setWriting] = React.useState(false);
  const zone = React.useRef<HTMLDivElement>(null);
  // Semi Upload has no prop for the file input's name. / Semi Upload 不支持给文件输入框命名。
  React.useEffect(() => {
    zone.current?.querySelector('input[type=file]')?.setAttribute('aria-label', '上传文档');
  }, []);
  // Upload one by one, as before; failures are toasted by useAction. / 逐个上传，失败由 useAction 提示。
  const onFiles = async (files: File[]) => {
    for (const f of files.filter(accepted)) await upload.mutateAsync(f).catch(() => {});
  };
  return (
    <div className="axc-knowledge-docs">
      <Typography.Text type="tertiary">{base.description || '管理知识库中的文档'}</Typography.Text>
      <div ref={zone}>
        <Upload
          draggable
          multiple
          accept={ACCEPT}
          action=""
          uploadTrigger="custom"
          showUploadList={false}
          onFileChange={(files) => void onFiles(files)}
          dragIcon={<IconUpload aria-hidden size="extra-large" />}
          dragMainText={upload.isPending ? '正在上传…' : '拖入文件，或点击选择'}
          dragSubText="支持 md、txt、pdf、json、yaml 等，单个不超过 20 MB"
        />
      </div>
      <div className="axc-knowledge-docs-head">
        <Typography.Title heading={6}>文档（{docs.data?.length ?? 0}）</Typography.Title>
        <Button icon={<IconPlus aria-hidden />} size="small" onClick={() => setWriting(true)}>
          粘贴文本
        </Button>
      </div>
      <LoadState loading={docs.isLoading} error={docs.error} />
      {docs.data?.length === 0 && (
        <Typography.Text type="tertiary" className="axc-knowledge-empty">
          还没有文档
        </Typography.Text>
      )}
      {!!docs.data?.length && (
        <List
          bordered
          dataSource={docs.data}
          renderItem={(d) => (
            <List.Item
              key={d.id}
              header={<IconFile aria-hidden />}
              main={
                <div className="axc-knowledge-doc">
                  <Typography.Text ellipsis>{d.title}</Typography.Text>
                  <Typography.Text type="tertiary" size="small">
                    {formatBytes(d.size)} · {formatTime(d.createdAt)}
                  </Typography.Text>
                </div>
              }
              extra={
                <>
                  <a
                    className="axc-knowledge-icon"
                    href={client.knowledge.documentUrl(base.id, d.id)}
                    download
                    aria-label={`下载 ${d.title}`}
                  >
                    <IconDownload aria-hidden />
                  </a>
                  <Button
                    theme="borderless"
                    type="tertiary"
                    size="small"
                    icon={<IconDelete aria-hidden />}
                    aria-label={`删除 ${d.title}`}
                    onClick={() => remove.mutate(d.id)}
                  />
                </>
              }
            />
          )}
        />
      )}
      <TextDocument baseId={base.id} open={writing} onDone={() => setWriting(false)} />
    </div>
  );
}

function TextDocument({ baseId, open, onDone }: { baseId: string; open: boolean; onDone: () => void }) {
  const { client } = useStudio<KnowledgeManagerClient>();
  const [title, setTitle] = React.useState('');
  const [content, setContent] = React.useState('');
  React.useEffect(() => {
    if (open) {
      setTitle('');
      setContent('');
    }
  }, [open]);
  const add = useAction(() => client.knowledge.addText(baseId, { title: title.trim(), content }), {
    invalidate: [keys.documents(baseId), keys.knowledge],
    success: '已添加文档',
  });
  return (
    <Dialog
      open={open}
      width="large"
      title="粘贴文本文档"
      okText="添加"
      okDisabled={!title.trim() || !content.trim()}
      onOk={() => add.mutateAsync(undefined).catch(() => false)}
      onClose={onDone}
    >
      <div className="axc-knowledge-text">
        <label className="axc-knowledge-label axc-knowledge-required" htmlFor="d-title">
          标题
        </label>
        <Input id="d-title" value={title} onChange={setTitle} />
        <label className="axc-knowledge-label axc-knowledge-required" htmlFor="d-content">
          内容（Markdown）
        </label>
        <TextArea id="d-content" rows={14} value={content} onChange={setContent} />
      </div>
    </Dialog>
  );
}
