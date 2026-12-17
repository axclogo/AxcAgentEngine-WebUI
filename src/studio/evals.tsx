import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Button,
  Collapse,
  Empty,
  Form,
  Input,
  Select,
  TabPane,
  Tabs,
  Tag,
  Typography,
} from '@douyinfe/semi-ui';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form';
import {
  IconDelete,
  IconDownload,
  IconEdit,
  IconPlay,
  IconPlus,
  IconStop,
  IconTickCircle,
  IconClear,
  IconList,
} from '@douyinfe/semi-icons';
import { DataCrudTable, type TableColumn, type TableAction } from '@axclogo/uikit/table';
import { Drawer } from '@axclogo/uikit/drawer';
import { Dialog, FormDialog, notify } from '@axclogo/uikit/feedback';
import '@axclogo/uikit/list/styles.css';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/condition/styles.css';
import '@axclogo/uikit/drawer/styles.css';
import '@axclogo/uikit/feedback/styles.css';
import { useStudio } from '../provider';
import type { EvalManagerClient } from '../client';
import {
  evalInputSchema,
  evalCaseInputSchema,
  type EvalTask,
  type EvalInput,
  type EvalCaseInput,
  type EvalResult,
} from './schema';
import { Page, PageBody, PageHeader, LoadState, useAction, formatTime, matches, formatTokens } from './page';
import { keys } from '../query-keys';
import { useAgents } from './queries';
import { statusLabel } from '../labels';
import { errorText } from '../state';
import './evals.css';

const tone = (s: EvalTask['status']) =>
  s === 'completed' ? 'blue' : s === 'failed' ? 'red' : s === 'running' ? 'orange' : 'grey';
/** First zod issue of one field as a Semi validate message. / 取字段的第一条 zod 错误作为 Semi 校验信息。 */
const check =
  (schema: { safeParse: (v: unknown) => { success: boolean; error?: { issues: { message: string }[] } } }) =>
  (v: unknown) => {
    const r = schema.safeParse(v ?? '');
    return r.success ? '' : (r.error?.issues[0]?.message ?? '');
  };

export function EvalManager() {
  const { client } = useStudio<EvalManagerClient>();
  const agents = useAgents();
  const q = useQuery({
    queryKey: keys.evals,
    queryFn: ({ signal }) => client.evals.list(signal),
    refetchInterval: (query) => (query.state.data?.some((e) => e.status === 'running') ? 1500 : false),
  });
  const [keyword, setKeyword] = React.useState('');
  const [editing, setEditing] = React.useState<EvalTask | null | undefined>();
  const [open, setOpen] = React.useState<string>();
  const [deleting, setDeleting] = React.useState<EvalTask>();
  const run = useAction((e: EvalTask) => client.evals.run(e.id), {
    invalidate: [keys.evals],
    success: '已开始运行',
  });
  const remove = useAction((e: EvalTask) => client.evals.remove(e.id), {
    invalidate: [keys.evals],
    success: '已删除',
  });
  const [stopping, setStopping] = React.useState<EvalTask>();
  const stopRun = client.evals.stop?.bind(client.evals);
  const stop = useAction((e: EvalTask) => stopRun!(e.id), {
    invalidate: [keys.evals],
    success: '已停止运行',
  });
  const askStop = stopRun ? setStopping : undefined;
  const agentName = (id: string) => agents.data?.find((a) => a.id === id)?.name ?? id;
  const rows = (q.data ?? []).filter((e) => matches(keyword, e.name, e.description, agentName(e.agentId)));
  const current = q.data?.find((e) => e.id === open);
  const columns: TableColumn<EvalTask>[] = [
    {
      key: 'name',
      title: '名称',
      render: ({ row }) => (
        <button type="button" className="axc-evals-name" onClick={() => setOpen(row.id)}>
          <Typography.Text strong>{row.name}</Typography.Text>
          <Typography.Text type="tertiary" size="small" ellipsis>
            {row.description || '—'}
          </Typography.Text>
        </button>
      ),
    },
    { key: 'agent', title: 'Agent', width: 140, render: ({ row }) => agentName(row.agentId) },
    { key: 'caseCount', title: '用例', width: 70, render: ({ row }) => row.caseCount },
    {
      key: 'status',
      title: '状态',
      width: 90,
      render: ({ row }) => (
        <span title={row.error || undefined}>
          <Tag color={tone(row.status)}>{statusLabel(row.status)}</Tag>
        </span>
      ),
    },
    {
      key: 'avgScore',
      title: '平均分',
      width: 90,
      render: ({ row }) => (row.avgScore === null ? '—' : `${row.avgScore.toFixed(1)} / 10`),
    },
    {
      key: 'passRate',
      title: '通过率',
      width: 80,
      render: ({ row }) => (row.passRate === null ? '—' : `${Math.round(row.passRate * 100)}%`),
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
  const actions: TableAction<EvalTask>[] = [
    {
      key: 'run',
      label: '运行',
      icon: <IconPlay aria-hidden />,
      visible: (e) => !askStop || e.status !== 'running',
      disabled: (e) => e.status === 'running' || e.caseCount === 0,
      onClick: (e) => run.mutate(e),
    },
    ...(askStop
      ? [
          {
            key: 'stop',
            label: '停止',
            icon: <IconStop aria-hidden />,
            type: 'warning' as const,
            visible: (e: EvalTask) => e.status === 'running',
            onClick: askStop,
          },
        ]
      : []),
    { key: 'detail', label: '用例与结果', icon: <IconList aria-hidden />, onClick: (e) => setOpen(e.id) },
    { key: 'edit', label: '编辑信息', icon: <IconEdit aria-hidden />, onClick: (e) => setEditing(e) },
    {
      key: 'delete',
      label: '删除',
      icon: <IconDelete aria-hidden />,
      type: 'danger',
      onClick: (e) => setDeleting(e),
    },
  ];
  return (
    <Page>
      <PageHeader
        title="评估"
        description="用一组用例衡量 Agent 的回答质量和工具使用；裁判模型为该 Agent 的辅助模型，6 分及以上为通过。"
      />
      <PageBody>
        <LoadState loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} />
        {q.data && (
          <DataCrudTable<EvalTask>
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
                新建评估
              </Button>
            }
            empty={q.data.length ? '没有匹配的评估' : '还没有评估任务'}
          />
        )}
      </PageBody>
      <EvalEditor open={editing !== undefined} task={editing ?? null} onDone={() => setEditing(undefined)} />
      {current ? (
        <EvalDetail
          task={current}
          onRun={() => run.mutate(current)}
          onStop={askStop && (() => askStop(current))}
          onClose={() => setOpen(undefined)}
        />
      ) : null}
      <Dialog
        open={!!stopping}
        okType="danger"
        okText="停止"
        title={`停止评估「${stopping?.name}」？`}
        onOk={() => stop.mutateAsync(stopping!).catch(() => false)}
        onClose={() => setStopping(undefined)}
      >
        本次运行的结果不会保存，可以稍后重新运行。
      </Dialog>
      <Dialog
        open={!!deleting}
        okType="danger"
        title={`删除评估「${deleting?.name}」？`}
        onOk={() => remove.mutateAsync(deleting!).catch(() => false)}
        onClose={() => setDeleting(undefined)}
      />
    </Page>
  );
}

function EvalEditor({ open, task, onDone }: { open: boolean; task: EvalTask | null; onDone: () => void }) {
  const { client } = useStudio<EvalManagerClient>();
  const agents = useAgents();
  const blank: EvalInput = { name: '', agentId: '', description: '' };
  const save = useAction(
    (v: EvalInput) => (task ? client.evals.update(task.id, v) : client.evals.create(v)),
    { invalidate: [keys.evals], success: task ? '已保存' : '已创建评估' },
  );
  return (
    <FormDialog<EvalInput>
      open={open}
      title={task ? '编辑评估' : '新建评估'}
      initValues={task ? { name: task.name, agentId: task.agentId, description: task.description } : blank}
      onClose={onDone}
      onSubmit={(values) =>
        save.mutateAsync(evalInputSchema.parse({ ...blank, ...values })).catch(() => false)
      }
    >
      <Form.Input
        field="name"
        label="名称"
        aria-label="名称"
        required
        validate={check(evalInputSchema.shape.name)}
      />
      <Form.Select
        field="agentId"
        label="Agent"
        placeholder="选择 Agent"
        rules={[{ required: true, message: '请选择 Agent' }]}
        optionList={agents.data?.map((a) => ({ value: a.id, label: `${a.avatar} ${a.name}` })) ?? []}
      />
      <Form.TextArea field="description" label="描述" aria-label="描述" rows={3} />
    </FormDialog>
  );
}

function EvalDetail({
  task,
  onRun,
  onStop,
  onClose,
}: {
  task: EvalTask;
  onRun: () => void;
  onStop?: () => void;
  onClose: () => void;
}) {
  const { client } = useStudio<EvalManagerClient>();
  const cases = useQuery({
    queryKey: keys.evalCases(task.id),
    queryFn: ({ signal }) => client.evals.cases(task.id, signal),
  });
  const results = useQuery({
    queryKey: [...keys.evalResults(task.id), task.status, task.updatedAt],
    queryFn: ({ signal }) => client.evals.results(task.id, signal),
  });
  const [adding, setAdding] = React.useState(false);
  const remove = useAction((caseId: string) => client.evals.removeCase(task.id, caseId), {
    invalidate: [keys.evalCases(task.id), keys.evals],
  });
  const resultOf = (id: string) => results.data?.find((r) => r.caseId === id);
  const hasResults = !!results.data?.length;
  return (
    <Drawer
      open
      size="large"
      title={task.name}
      onClose={onClose}
      footer={
        <div className="axc-evals-footer">
          <Button icon={<IconPlus aria-hidden />} onClick={() => setAdding(true)}>
            添加用例
          </Button>
          {hasResults ? (
            <a className="axc-evals-report" href={client.evals.reportUrl(task.id)} download>
              <IconDownload aria-hidden />
              下载报告
            </a>
          ) : (
            <Button theme="borderless" icon={<IconDownload aria-hidden />} disabled>
              下载报告
            </Button>
          )}
          <span className="axc-evals-spacer" />
          {task.status === 'running' && onStop ? (
            <Button type="danger" icon={<IconStop aria-hidden />} onClick={onStop}>
              停止运行
            </Button>
          ) : (
            <Button
              theme="solid"
              icon={<IconPlay aria-hidden />}
              disabled={task.status === 'running' || !cases.data?.length}
              loading={task.status === 'running'}
              onClick={onRun}
            >
              {task.status === 'running' ? '运行中' : '运行评估'}
            </Button>
          )}
        </div>
      }
    >
      <div className="axc-evals-detail">
        <Typography.Text type="tertiary">
          {task.avgScore === null
            ? '尚未运行'
            : `平均 ${task.avgScore.toFixed(1)} 分 · 通过率 ${Math.round((task.passRate ?? 0) * 100)}%`}
        </Typography.Text>
        {task.error && (
          <Typography.Text type="danger" role="alert" className="axc-evals-error">
            {task.error}
          </Typography.Text>
        )}
        <Tabs type="button" defaultActiveKey="cases">
          <TabPane itemKey="cases" tab={`用例 ${cases.data?.length ?? 0}`}>
            <LoadState loading={cases.isLoading} error={cases.error} />
            {cases.data?.length === 0 && <Empty title="还没有用例" className="axc-evals-empty" />}
            <ol className="axc-evals-list">
              {cases.data?.map((c, i) => {
                const r = resultOf(c.id);
                return (
                  <li key={c.id} className="axc-evals-case">
                    <div className="axc-evals-row">
                      <Typography.Text type="tertiary" size="small">
                        #{i + 1}
                      </Typography.Text>
                      <Typography.Paragraph className="axc-evals-grow axc-evals-pre">
                        {c.input}
                      </Typography.Paragraph>
                      {r && <Score result={r} judge />}
                      <Button
                        theme="borderless"
                        type="tertiary"
                        size="small"
                        icon={<IconDelete aria-hidden />}
                        aria-label={`删除用例 ${i + 1}`}
                        className="axc-evals-case-delete"
                        onClick={() => remove.mutate(c.id)}
                      />
                    </div>
                    {(c.expectedOutput || c.expectedTools.length > 0) && (
                      <Typography.Text type="tertiary" size="small" className="axc-evals-expected">
                        {c.expectedOutput && <>期望：{c.expectedOutput}</>}
                        {c.expectedTools.length > 0 && <> · 工具：{c.expectedTools.join('、')}</>}
                      </Typography.Text>
                    )}
                  </li>
                );
              })}
            </ol>
          </TabPane>
          <TabPane itemKey="results" tab={`结果 ${results.data?.length ?? 0}`}>
            {results.data?.length === 0 && (
              <Empty title="运行后在这里查看每条用例的得分与裁判理由" className="axc-evals-empty" />
            )}
            {hasResults && (
              <Collapse>
                {results.data!.map((r) => (
                  <Collapse.Panel
                    key={r.caseId}
                    itemKey={r.caseId}
                    header={
                      <div className="axc-evals-row axc-evals-grow">
                        <Score result={r} />
                        {r.manualPassed !== null && (
                          <Tag type="ghost">人工{r.manualPassed ? '通过' : '不通过'}</Tag>
                        )}
                        <Typography.Text ellipsis className="axc-evals-grow">
                          {r.input}
                        </Typography.Text>
                        <Typography.Text type="tertiary" size="small">
                          {formatTokens(r.inputTokens)} / {formatTokens(r.outputTokens)}
                        </Typography.Text>
                        <Typography.Text type="tertiary" size="small">
                          {(r.durationMs / 1000).toFixed(1)}s
                        </Typography.Text>
                      </div>
                    }
                  >
                    <div className="axc-evals-result">
                      {r.error && <Typography.Text type="danger">{r.error}</Typography.Text>}
                      <div>
                        <Typography.Text type="tertiary" size="small">
                          输出
                        </Typography.Text>
                        <Typography.Paragraph className="axc-evals-pre">
                          {r.output || '—'}
                        </Typography.Paragraph>
                      </div>
                      {r.tools.length > 0 && (
                        <Typography.Text type="tertiary" size="small">
                          调用工具：{r.tools.join('、')}
                        </Typography.Text>
                      )}
                      {r.reason && (
                        <div>
                          <Typography.Text type="tertiary" size="small">
                            裁判理由
                          </Typography.Text>
                          <Typography.Paragraph type="tertiary" className="axc-evals-pre">
                            {r.reason}
                          </Typography.Paragraph>
                        </div>
                      )}
                      <Review taskId={task.id} result={r} />
                    </div>
                  </Collapse.Panel>
                ))}
              </Collapse>
            )}
          </TabPane>
        </Tabs>
      </div>
      <CaseEditor taskId={task.id} open={adding} onDone={() => setAdding(false)} />
    </Drawer>
  );
}

/** Effective verdict: a human review overrides the judge. / 人工判定优先于裁判结果。 */
const verdict = (r: EvalResult) => r.manualPassed ?? r.passed;

/** Score tag; `judge` shows the judge's own pass icon as the case list did. / 用例列表沿用裁判自身的通过图标。 */
function Score({ result: r, judge }: { result: EvalResult; judge?: boolean }) {
  const pass = judge ? r.passed : verdict(r);
  return (
    <Tag
      color={verdict(r) ? 'blue' : 'red'}
      prefixIcon={pass ? <IconTickCircle aria-label="通过" /> : <IconClear aria-label="未通过" />}
    >
      {r.score.toFixed(1)}
    </Tag>
  );
}

function Review({ taskId, result: r }: { taskId: string; result: EvalResult }) {
  const { client } = useStudio<EvalManagerClient>();
  const [manual, setManual] = React.useState(r.manualPassed === null ? '' : String(r.manualPassed));
  const [note, setNote] = React.useState(r.note);
  const labelId = React.useId();
  const save = useAction(
    () =>
      client.evals.review(taskId, r.caseId, { manualPassed: manual === '' ? null : manual === 'true', note }),
    { invalidate: [keys.evalResults(taskId), keys.evals], success: '已保存人工判定' },
  );
  const dirty = manual !== (r.manualPassed === null ? '' : String(r.manualPassed)) || note !== r.note;
  return (
    <div className="axc-evals-review">
      <Typography.Text strong size="small" id={labelId}>
        人工判定
      </Typography.Text>
      <Select
        aria-labelledby={labelId}
        size="small"
        className="axc-evals-verdict"
        value={manual}
        onSelect={(v) => setManual(String(v))}
        optionList={[
          { value: '', label: '未复核' },
          { value: 'true', label: '通过' },
          { value: 'false', label: '不通过' },
        ]}
      />
      <Input
        aria-label="备注"
        size="small"
        className="axc-evals-grow"
        placeholder="备注（可选）"
        value={note}
        onChange={setNote}
      />
      <Button
        size="small"
        theme="solid"
        disabled={!dirty}
        loading={save.isPending}
        onClick={() => save.mutate(undefined)}
      >
        保存
      </Button>
    </div>
  );
}

const blankCase: EvalCaseInput = { input: '', expectedOutput: '', expectedTools: [] };

/**
 * Plain Dialog + Form: "save and continue" keeps the dialog open and clears it; "close" saves nothing, so it must not
 * read as "done". / 「保存并继续」保持打开并清空表单；「关闭」不保存，因此不能叫「完成」。
 */
function CaseEditor({ taskId, open, onDone }: { taskId: string; open: boolean; onDone: () => void }) {
  const { client } = useStudio<EvalManagerClient>();
  const api = React.useRef<FormApi<EvalCaseInput>>();
  const save = useAction((v: EvalCaseInput) => client.evals.addCase(taskId, v), {
    invalidate: [keys.evalCases(taskId), keys.evals],
  });
  return (
    <Dialog
      open={open}
      width="medium"
      title="添加用例"
      okText="保存并继续"
      cancelText="关闭"
      onClose={onDone}
      onOk={async () => {
        let values: EvalCaseInput;
        try {
          values = await api.current!.validate();
        } catch {
          return false;
        }
        await save
          .mutateAsync(evalCaseInputSchema.parse({ ...blankCase, ...values }))
          .then(() => api.current!.reset())
          .catch(() => {});
        return false;
      }}
    >
      {open && (
        <Form<EvalCaseInput>
          initValues={blankCase}
          getFormApi={(a) => {
            api.current = a;
          }}
        >
          <Form.TextArea
            field="input"
            label="输入"
            aria-label="输入"
            required
            rows={4}
            validate={check(evalCaseInputSchema.shape.input)}
          />
          <Form.TextArea
            field="expectedOutput"
            label="期望输出"
            aria-label="期望输出"
            rows={3}
            extraText="可选；裁判据此判断回答是否正确"
          />
          <Form.TagInput
            field="expectedTools"
            label="期望调用的工具"
            aria-label="期望调用的工具"
            extraText="可选，例如 knowledge_search"
          />
          <Typography.Text type="tertiary" size="small">
            每条用例需点「保存并继续」才会保存；「关闭」会丢弃未保存的内容。
          </Typography.Text>
        </Form>
      )}
    </Dialog>
  );
}
