import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AutoComplete,
  Button,
  Empty,
  Input,
  Select,
  Switch,
  TabPane,
  Tabs,
  Tag,
  TagInput,
  TextArea,
  Typography,
} from '@douyinfe/semi-ui';
import { Form, Upload } from '@douyinfe/semi-ui';
import { IconArrowLeft, IconBranch, IconDelete, IconEdit, IconPlus, IconUpload } from '@douyinfe/semi-icons';
import { RelationGraph } from '@axclogo/uikit/graph/relation';
import type { RelationGraphRecord, RelationGraphSelection } from '@axclogo/uikit/graph/core';
import { DataCrudTable, type TableColumn, type TableAction } from '@axclogo/uikit/table';
import { Dialog, notify } from '@axclogo/uikit/feedback';
import '@axclogo/uikit/graph/styles.css';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/condition/styles.css';
import '@axclogo/uikit/feedback/styles.css';
import '@axclogo/uikit/list/styles.css';
import { useStudio } from '../provider';
import type { GraphClient } from '../client';
import { errorText } from '../state';
import {
  graphInputSchema,
  entityInputSchema,
  relationInputSchema,
  type Graph,
  type GraphInput,
  type GraphData,
  type GraphEntity,
  type EntityInput,
  type RelationInput,
} from './schema';
import { Page, PageBody, PageHeader, SearchBox, LoadState, useAction, formatTime, matches } from './page';
import { keys } from '../query-keys';
import { FieldRow, labelId, validate } from './form';
import './graphs.css';

const toInput = (g: Graph): GraphInput => ({
  name: g.name,
  description: g.description,
  enabled: g.enabled,
  entityTypes: g.entityTypes,
  relationTypes: g.relationTypes,
});
const blankGraph: GraphInput = {
  name: '',
  description: '',
  enabled: true,
  entityTypes: ['concept', 'person', 'organization'],
  relationTypes: ['RELATED_TO'],
};

export function GraphManager({ initialId }: { initialId?: string }) {
  const { client } = useStudio<GraphClient>();
  const q = useQuery({ queryKey: keys.graphs, queryFn: ({ signal }) => client.graphs.list(signal) });
  const [keyword, setKeyword] = React.useState('');
  const [editing, setEditing] = React.useState<Graph | null | undefined>();
  const [deleting, setDeleting] = React.useState<Graph>();
  const [openId, setOpenId] = React.useState(initialId);
  const toggle = useAction((g: Graph) => client.graphs.update(g.id, { ...toInput(g), enabled: !g.enabled }), {
    invalidate: [keys.graphs],
  });
  const remove = useAction((g: Graph) => client.graphs.remove(g.id), {
    invalidate: [keys.graphs, keys.agents],
    success: '已删除',
  });
  const opened = openId && q.data?.find((g) => g.id === openId);
  if (opened) return <GraphView graph={opened} onBack={() => setOpenId(undefined)} />;
  const rows = (q.data ?? []).filter((g) => matches(keyword, g.name, g.description));
  const columns: TableColumn<Graph>[] = [
    {
      key: 'name',
      title: '名称',
      render: ({ row }) => (
        <button type="button" className="axc-graphs-name" onClick={() => setOpenId(row.id)}>
          <Typography.Text strong>{row.name}</Typography.Text>
          <Typography.Text type="tertiary" size="small" ellipsis>
            {row.description || '—'}
          </Typography.Text>
        </button>
      ),
    },
    { key: 'entityCount', title: '实体', width: 80, render: ({ row }) => row.entityCount },
    { key: 'relationCount', title: '关系', width: 80, render: ({ row }) => row.relationCount },
    {
      key: 'types',
      title: '类型',
      render: ({ row }) => (
        <div className="axc-graphs-tags">
          {row.entityTypes.slice(0, 4).map((t) => (
            <Tag key={t}>{t}</Tag>
          ))}
        </div>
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
  const actions: TableAction<Graph>[] = [
    { key: 'view', label: '查看', icon: <IconBranch aria-hidden />, onClick: (g) => setOpenId(g.id) },
    { key: 'edit', label: '编辑信息', icon: <IconEdit aria-hidden />, onClick: (g) => setEditing(g) },
    { key: 'delete', label: '删除', icon: <IconDelete aria-hidden />, type: 'danger', onClick: (g) => setDeleting(g) },
  ];
  return (
    <Page>
      <PageHeader
        title="图谱"
        description="维护实体与关系。绑定到 Agent 后，Agent 可检索图谱，并在对话中写入新的实体和关系。"
      />
      <PageBody>
        <LoadState loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} />
        {q.data && (
          <DataCrudTable<Graph>
            rows={rows}
            rowKey="id"
            columns={columns}
            actions={actions}
            onActionError={(error) => notify.error(errorText(error))}
            actionOverflow={1}
            actionColumnFixed={false}
            keyword={keyword}
            onKeywordChange={setKeyword}
            searchPlaceholder="搜索名称或描述"
            toolbarStart={
              <Button theme="solid" icon={<IconPlus aria-hidden />} onClick={() => setEditing(null)}>
                新建图谱
              </Button>
            }
            empty={q.data.length ? '没有匹配的图谱' : '还没有图谱'}
          />
        )}
      </PageBody>
      <GraphEditor
        open={editing !== undefined}
        graph={editing ?? null}
        onDone={() => setEditing(undefined)}
      />
      <Dialog
        open={!!deleting}
        title={`删除图谱「${deleting?.name}」？`}
        okType="danger"
        onOk={() => remove.mutateAsync(deleting!).catch(() => false)}
        onClose={() => setDeleting(undefined)}
      >
        所有实体和关系会一并删除。
      </Dialog>
    </Page>
  );
}

function GraphEditor({ open, graph, onDone }: { open: boolean; graph: Graph | null; onDone: () => void }) {
  const { client } = useStudio<GraphClient>();
  const [v, setV] = React.useState<GraphInput>(() => (graph ? toInput(graph) : blankGraph));
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  React.useEffect(() => {
    if (open) {
      setV(graph ? toInput(graph) : blankGraph);
      setErrors({});
    }
  }, [open, graph]);
  const set = <K extends keyof GraphInput>(key: K, value: GraphInput[K]) =>
    setV((p) => ({ ...p, [key]: value }));
  const save = useAction(
    (v: GraphInput) => (graph ? client.graphs.update(graph.id, v) : client.graphs.create(v)),
    {
      invalidate: [keys.graphs],
      success: graph ? '已保存' : '已创建图谱',
    },
  );
  const submit = () => {
    const r = validate(graphInputSchema, v);
    setErrors(r.errors);
    return r.data ? save.mutateAsync(r.data).catch(() => false) : false;
  };
  return (
    <Dialog
      open={open}
      title={graph ? '编辑图谱' : '新建图谱'}
      okText="保存"
      onOk={submit}
      onClose={onDone}
    >
      <Form labelPosition="top">
        <FieldRow label="名称" htmlFor="g-name" required error={errors.name}>
          <Input id="g-name" value={v.name} onChange={(x) => set('name', x)} />
        </FieldRow>
        <FieldRow label="描述" htmlFor="g-desc">
          <TextArea id="g-desc" rows={2} value={v.description} onChange={(x) => set('description', x)} />
        </FieldRow>
        <FieldRow label="实体类型" hint="新增实体时的可选类型">
          <TagInput aria-label="实体类型" value={v.entityTypes} onChange={(x) => set('entityTypes', x)} />
        </FieldRow>
        <FieldRow label="关系类型">
          <TagInput aria-label="关系类型" value={v.relationTypes} onChange={(x) => set('relationTypes', x)} />
        </FieldRow>
      </Form>
    </Dialog>
  );
}

// ---------- Graph canvas ----------
const PALETTE = ['#2f7d6d', '#5a6fb0', '#b0702c', '#8a5aa6', '#2f8396', '#a2506a', '#6b7f2a'];
/** Every entity is declared once; each relation repeats its source declaration. / 实体逐个声明，关系沿用起点声明。 */
function toRecords(data: GraphData, color: (type: string) => string): RelationGraphRecord[] {
  const byId = new Map(data.entities.map((e) => [e.id, e]));
  const node = (e: GraphEntity) => ({ id: e.id, name: e.name, color: color(e.type) });
  return [
    ...data.entities.map((e) => ({ ...node(e), related_id: null, relation_type: null })),
    ...data.relations
      .filter((r) => byId.has(r.sourceId) && byId.has(r.targetId))
      .map((r) => ({
        ...node(byId.get(r.sourceId)!),
        related_id: r.targetId,
        relation_type: r.relationType,
      })),
  ];
}
function GraphView({ graph, onBack }: { graph: Graph; onBack: () => void }) {
  const { client } = useStudio<GraphClient>();
  const data = useQuery({
    queryKey: keys.graphData(graph.id),
    queryFn: ({ signal }) => client.graphs.data(graph.id, signal),
  });
  const [selected, setSelected] = React.useState<string>();
  const [keyword, setKeyword] = React.useState('');
  const [dialog, setDialog] = React.useState<'entity' | 'relation' | undefined>();
  const [entityDraft, setEntityDraft] = React.useState<GraphEntity>();
  const invalidate = [keys.graphData(graph.id), keys.graphs];
  const importer = useAction((f: File) => client.graphs.import(graph.id, f), {
    invalidate,
    success: '导入完成',
  });
  const removeEntity = useAction((id: string) => client.graphs.removeEntity(graph.id, id), { invalidate });
  const removeRelation = useAction((id: string) => client.graphs.removeRelation(graph.id, id), {
    invalidate,
  });
  const types = React.useMemo(
    () => [...new Set([...graph.entityTypes, ...(data.data?.entities.map((e) => e.type) ?? [])])],
    [graph.entityTypes, data.data],
  );
  const color = React.useCallback(
    (t: string) => PALETTE[Math.max(0, types.indexOf(t)) % PALETTE.length],
    [types],
  );
  const hit = React.useCallback(
    (e: GraphEntity) => !keyword.trim() || matches(keyword, e.name, e.type, e.description, ...e.aliases),
    [keyword],
  );
  const records = React.useMemo(() => (data.data ? toRecords(data.data, color) : []), [data.data, color]);
  const byId = React.useMemo(() => new Map(data.data?.entities.map((e) => [e.id, e])), [data.data]);
  const selection: RelationGraphSelection | null = selected ? { type: 'node', id: selected } : null;
  const entity = data.data?.entities.find((e) => e.id === selected);
  const links = data.data?.relations.filter((r) => r.sourceId === selected || r.targetId === selected) ?? [];
  const list = data.data?.entities.filter(hit) ?? [];
  const removeRelationButton = (r: GraphData['relations'][number]) => (
    <Button
      theme="borderless"
      type="tertiary"
      size="small"
      icon={<IconDelete aria-hidden />}
      aria-label={`删除关系 ${r.sourceName} ${r.relationType} ${r.targetName}`}
      className="axc-graphs-row-action"
      onClick={() => removeRelation.mutate(r.id)}
    />
  );
  return (
    <Page>
      <header className="axc-graphs-header">
        <Button theme="borderless" icon={<IconArrowLeft aria-hidden />} onClick={onBack}>
          图谱
        </Button>
        <div className="axc-graphs-title">
          <Typography.Title heading={5} ellipsis>
            {graph.name}
          </Typography.Title>
          <Typography.Text type="tertiary" size="small">
            {data.data?.entities.length ?? graph.entityCount} 个实体 ·{' '}
            {data.data?.relations.length ?? graph.relationCount} 条关系
          </Typography.Text>
        </div>
        <SearchBox
          value={keyword}
          onChange={setKeyword}
          placeholder="高亮实体"
          className="axc-graphs-search"
        />
        <Upload
          action=""
          accept=".jsonl,.json,application/json"
          showUploadList={false}
          limit={0}
          customRequest={({ fileInstance, onSuccess, onError }) =>
            importer.mutateAsync(fileInstance).then(
              () => onSuccess({}),
              (e) => onError({ status: 0 }, e),
            )
          }
        >
          <Button icon={<IconUpload aria-hidden />} loading={importer.isPending} aria-label="导入图谱文件">
            导入 JSONL / JSON
          </Button>
        </Upload>
        <Button
          icon={<IconBranch aria-hidden />}
          onClick={() => setDialog('relation')}
          disabled={(data.data?.entities.length ?? 0) < 2}
        >
          添加关系
        </Button>
        <Button
          theme="solid"
          icon={<IconPlus aria-hidden />}
          onClick={() => (setEntityDraft(undefined), setDialog('entity'))}
        >
          添加实体
        </Button>
      </header>
      <div className="axc-graphs-canvas">
        <LoadState loading={data.isLoading} error={data.error} />
        {data.data && (
          <RelationGraph
            className="axc-graphs-graph"
            title={graph.name}
            searchPlaceholder="搜索实体"
            selectionMode="node"
            visual={{ animationDuration: 180 }}
            data={records}
            selected={selection}
            onSelectionChange={(s) => setSelected(s?.type === 'node' ? s.id : undefined)}
            layout={{ type: 'force' }}
            resolveNodeView={(n) => {
              const e = byId.get(n.id)!;
              return { subtitle: e.type, highlight: !!keyword.trim() && hit(e) };
            }}
            resolveRelationView={(r) => ({ label: r.type, directed: true })}
            empty={
              <Empty
                title="图谱还是空的"
                description={
                  <>
                    添加实体，或导入 JSONL：每行一个实体 {'{"id","name","type"}'} 或关系{' '}
                    {'{"source","target","relation_type"}'}。
                  </>
                }
              />
            }
            inspectorTitle={entity ? '实体详情' : '实体与关系'}
            inspector={
              <div className="axc-graphs-inspector">
                {entity ? (
                  <div className="axc-graphs-entity">
                    <div className="axc-graphs-entity-head">
                      <div className="axc-graphs-grow">
                        <Typography.Title heading={5}>{entity.name}</Typography.Title>
                        <Tag
                          type="ghost"
                          style={{ color: color(entity.type), borderColor: color(entity.type) }}
                        >
                          {entity.type}
                        </Tag>
                      </div>
                      <Button
                        theme="borderless"
                        type="tertiary"
                        icon={<IconEdit aria-hidden />}
                        aria-label="编辑实体"
                        onClick={() => (setEntityDraft(entity), setDialog('entity'))}
                      />
                      <Button
                        theme="borderless"
                        type="tertiary"
                        icon={<IconDelete aria-hidden />}
                        aria-label="删除实体"
                        onClick={() => removeEntity.mutateAsync(entity.id).then(() => setSelected(undefined))}
                      />
                    </div>
                    {entity.description && <Typography.Paragraph>{entity.description}</Typography.Paragraph>}
                    {entity.aliases.length > 0 && (
                      <Typography.Text type="tertiary">别名：{entity.aliases.join('、')}</Typography.Text>
                    )}
                    <Typography.Text type="tertiary" size="small" strong>
                      关系（{links.length}）
                    </Typography.Text>
                    <ul className="axc-graphs-list">
                      {links.map((r) => (
                        <li key={r.id} className="axc-graphs-row">
                          <button
                            type="button"
                            className="axc-graphs-row-main"
                            onClick={() => setSelected(r.sourceId === entity.id ? r.targetId : r.sourceId)}
                          >
                            {r.sourceId === entity.id ? (
                              <>
                                <Typography.Text type="tertiary">{r.relationType} →</Typography.Text>{' '}
                                {r.targetName}
                              </>
                            ) : (
                              <>
                                {r.sourceName}{' '}
                                <Typography.Text type="tertiary">→ {r.relationType}</Typography.Text>
                              </>
                            )}
                          </button>
                          {removeRelationButton(r)}
                        </li>
                      ))}
                    </ul>
                    <Button theme="borderless" size="small" onClick={() => setSelected(undefined)}>
                      返回实体列表
                    </Button>
                  </div>
                ) : (
                  <Tabs defaultActiveKey="entities" className="axc-graphs-tabs">
                    <TabPane itemKey="entities" tab={`实体 ${list.length}`}>
                      <div className="axc-graphs-list">
                        {list.map((e) => (
                          <button
                            key={e.id}
                            type="button"
                            onClick={() => setSelected(e.id)}
                            className="axc-graphs-row axc-graphs-row-main"
                          >
                            <span className="axc-graphs-dot" style={{ background: color(e.type) }} />
                            <span className="axc-graphs-grow">{e.name}</span>
                            <Typography.Text type="tertiary" size="small">
                              {e.type}
                            </Typography.Text>
                          </button>
                        ))}
                      </div>
                    </TabPane>
                    <TabPane itemKey="relations" tab={`关系 ${data.data?.relations.length ?? 0}`}>
                      <div className="axc-graphs-list">
                        {data.data?.relations.map((r) => (
                          <div key={r.id} className="axc-graphs-row">
                            <span className="axc-graphs-grow">
                              {r.sourceName}{' '}
                              <Typography.Text type="tertiary">—{r.relationType}→</Typography.Text>{' '}
                              {r.targetName}
                            </span>
                            {removeRelationButton(r)}
                          </div>
                        ))}
                      </div>
                    </TabPane>
                  </Tabs>
                )}
              </div>
            }
          />
        )}
      </div>
      <EntityDialog
        open={dialog === 'entity'}
        graph={graph}
        types={types}
        entity={entityDraft}
        onDone={(id) => (setDialog(undefined), id && setSelected(id))}
      />
      {data.data && (
        <RelationDialog
          open={dialog === 'relation'}
          graph={graph}
          data={data.data}
          from={selected}
          onDone={() => setDialog(undefined)}
        />
      )}
    </Page>
  );
}

function EntityDialog({
  open,
  graph,
  types,
  entity,
  onDone,
}: {
  open: boolean;
  graph: Graph;
  types: string[];
  entity?: GraphEntity;
  onDone: (id?: string) => void;
}) {
  const { client } = useStudio<GraphClient>();
  const [v, setV] = React.useState<EntityInput>(() =>
    entity
      ? { name: entity.name, type: entity.type, description: entity.description, aliases: entity.aliases }
      : { name: '', type: types[0] ?? 'concept', description: '', aliases: [] },
  );
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const set = <K extends keyof EntityInput>(key: K, value: EntityInput[K]) =>
    setV((p) => ({ ...p, [key]: value }));
  const save = useAction((v: EntityInput) => client.graphs.upsertEntity(graph.id, v), {
    invalidate: [keys.graphData(graph.id), keys.graphs],
  });
  const savedId = React.useRef<string>();
  React.useEffect(() => {
    if (open) {
      setV(
        entity
          ? { name: entity.name, type: entity.type, description: entity.description, aliases: entity.aliases }
          : { name: '', type: types[0] ?? 'concept', description: '', aliases: [] },
      );
      setErrors({});
      savedId.current = undefined;
    }
  }, [open, entity, types]);
  const submit = () => {
    const r = validate(entityInputSchema, v);
    setErrors(r.errors);
    if (!r.data) return false;
    return save.mutateAsync(r.data).then(
      (e) => void (savedId.current = e.id),
      () => false,
    );
  };
  return (
    <Dialog
      open={open}
      title={entity ? '编辑实体' : '添加实体'}
      okText="保存"
      onOk={submit}
      onClose={() => onDone(savedId.current)}
    >
      <Form labelPosition="top">
        <Typography.Text type="tertiary" size="small">
          同名实体会合并更新。
        </Typography.Text>
        <div className="axc-graphs-pair">
          <FieldRow label="名称" htmlFor="e-name" required error={errors.name}>
            <Input id="e-name" readonly={!!entity} value={v.name} onChange={(x) => set('name', x)} />
          </FieldRow>
          <FieldRow label="类型" htmlFor="e-type">
            <AutoComplete
              style={{ width: '100%' }}
              id="e-type"
              data={types}
              value={v.type}
              onChange={(x) => set('type', String(x ?? ''))}
            />
          </FieldRow>
        </div>
        <FieldRow label="描述" htmlFor="e-desc">
          <TextArea id="e-desc" rows={3} value={v.description} onChange={(x) => set('description', x)} />
        </FieldRow>
        <FieldRow label="别名">
          <TagInput aria-label="别名" value={v.aliases} onChange={(x) => set('aliases', x)} />
        </FieldRow>
      </Form>
    </Dialog>
  );
}

function RelationDialog({
  open,
  graph,
  data,
  from,
  onDone,
}: {
  open: boolean;
  graph: Graph;
  data: GraphData;
  from?: string;
  onDone: () => void;
}) {
  const { client } = useStudio<GraphClient>();
  const [v, setV] = React.useState<RelationInput>({
    source: from ?? '',
    target: '',
    relationType: graph.relationTypes[0] ?? 'RELATED_TO',
    description: '',
  });
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const set = <K extends keyof RelationInput>(key: K, value: RelationInput[K]) =>
    setV((p) => ({ ...p, [key]: value }));
  const save = useAction((v: RelationInput) => client.graphs.addRelation(graph.id, v), {
    invalidate: [keys.graphData(graph.id), keys.graphs],
  });
  const submit = () => {
    const r = validate(relationInputSchema, v);
    setErrors(r.errors);
    return r.data ? save.mutateAsync(r.data).catch(() => false) : false;
  };
  const options = data.entities.map((e) => ({ value: e.id, label: `${e.name}（${e.type}）` }));
  React.useEffect(() => {
    if (open) {
      setV({
        source: from ?? '',
        target: '',
        relationType: graph.relationTypes[0] ?? 'RELATED_TO',
        description: '',
      });
      setErrors({});
    }
  }, [open, from, graph]);
  return (
    <Dialog open={open} title="添加关系" width="medium" okText="保存" onOk={submit} onClose={onDone}>
      <Form labelPosition="top">
        <div className="axc-graphs-relation">
          <FieldRow label="起点" htmlFor="r-src" required error={errors.source}>
            <Select
              style={{ width: '100%' }}
              id="r-src"
              aria-labelledby={labelId('r-src')}
              placeholder="选择实体"
              filter
              optionList={options}
              value={v.source || undefined}
              onSelect={(x) => set('source', String(x))}
            />
          </FieldRow>
          <FieldRow label="关系" htmlFor="r-type" required error={errors.relationType}>
            <AutoComplete
              style={{ width: '100%' }}
              id="r-type"
              aria-labelledby={labelId('r-type')}
              data={graph.relationTypes}
              value={v.relationType}
              onChange={(x) => set('relationType', String(x ?? ''))}
            />
          </FieldRow>
          <FieldRow label="终点" htmlFor="r-dst" required error={errors.target}>
            <Select
              style={{ width: '100%' }}
              id="r-dst"
              aria-labelledby={labelId('r-dst')}
              placeholder="选择实体"
              filter
              optionList={options}
              value={v.target || undefined}
              onSelect={(x) => set('target', String(x))}
            />
          </FieldRow>
        </div>
        <FieldRow label="描述" htmlFor="r-desc">
          <Input id="r-desc" value={v.description} onChange={(x) => set('description', x)} />
        </FieldRow>
      </Form>
    </Dialog>
  );
}
