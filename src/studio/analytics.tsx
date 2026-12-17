import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Card, Empty, Space, TabPane, Tabs, Tag, Typography } from '@douyinfe/semi-ui';
import { IconAlertTriangle, IconBulb, IconCoinMoneyStroked } from '@douyinfe/semi-icons';
import { BaseTable, type TableColumn } from '@axclogo/uikit/table';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/condition/styles.css';
import '@axclogo/uikit/feedback/styles.css';
import '@axclogo/uikit/list/styles.css';
import { useStudio } from '../provider';
import type { AnalyticsManagerClient } from '../client';
import { Combobox } from '../select';
import { Page, PageBody, PageHeader, LoadState, formatTokens } from './page';
import { keys } from '../query-keys';
import { useAgents } from './queries';
import { useNavigate } from './nav';
import type { AnalyticsQuery } from '../client';
import './analytics.css';

// Categories and suggestions from the engine failure miner (sidecar/failure_miner/core.py), shown in Chinese.
// 引擎失败分析的分类与建议，在界面上以中文展示。
const categoryLabel: Record<string, string> = {
  timeout: '超时',
  policy: '权限策略',
  format: '输出格式',
  tool: '工具',
  provider_limit: '模型服务限流',
  context_budget: '上下文超限',
  unknown: '未分类',
};
const suggestion = (category: string, tool: string) =>
  ({
    timeout: '增加超时预算或进度检查点，或把任务拆成更小的步骤。',
    policy: '检查能力权限配置，确认 Agent 只拥有所需的权限。',
    format: '为这条路径加上输出格式校验或更严格的结构修复（output_format 插件）。',
    tool: tool ? `为工具 ${tool} 增加契约测试并完善错误映射。` : '增加工具契约测试并完善结构化错误映射。',
    provider_limit: '调整模型路由、备用模型、限流或重试退避。',
    context_budget: '缩减提示词与上下文，或调整上下文治理（compress 插件）的压缩边界。',
  })[category] ?? '查看样例，把反复出现的失败整理成评估用例。';

// The distiller and cost optimizer emit fixed English templates; show them in Chinese. Text that matches
// no known template (a newer engine) is shown unchanged rather than guessed.
// 蒸馏与成本模块输出固定的英文模板，这里译成中文；不认识的模板原样显示，不做猜测。
const templates: [RegExp, (...m: string[]) => string][] = [
  [/^Avoid repeating failure pattern: (.*)$/s, (e) => `避免重复出现的失败：${e}`],
  [/^Create a skill for recurring '(.*)' tasks$/, (t) => `为反复出现的「${t}」类任务创建技能`],
  [
    /^Prefer tool '(.*)' for similar tasks when its inputs are available\.$/,
    (t) => `同类任务在条件具备时优先使用工具 ${t}`,
  ],
  [
    /^Treat '(.*)' tasks as a recurring task family and route them through a repeatable checklist\.$/,
    (t) => `把「${t}」视为一类常见任务，用固定的检查清单来处理`,
  ],
  [/^Highest spend Agent: (.*)$/, (a) => `花费最高的 Agent：${a}`],
  [/^Highest spend model: (.*)$/, (m) => `花费最高的模型：${m}`],
  [/^Large contexts without compression$/, () => '大上下文运行未启用压缩'],
  [/^Slow Agent: (.*)$/, (a) => `响应慢的 Agent：${a}`],
  [/^Failed runs still consume budget: (.*)$/, (a) => `失败的运行仍在消耗预算：${a}`],
  [
    /^Review model choice, context size, and tool strategy for this Agent\.$/,
    () => '检查这个 Agent 的模型选择、上下文大小和工具策略。',
  ],
  [
    /^Consider routing simple or utility tasks to a cheaper provider\.$/,
    () => '把简单或辅助性任务交给更便宜的模型。',
  ],
  [
    /^Enable or tighten compression boundaries for large-context runs\.$/,
    () => '为大上下文运行开启或收紧压缩（compress 插件）。',
  ],
  [
    /^Inspect tool latency, provider routing, and step decomposition\.$/,
    () => '排查工具耗时、模型路由和步骤拆分。',
  ],
  [
    /^Mine failures into eval cases and add earlier validation or guardrails\.$/,
    () => '把失败整理成评估用例，并更早加入校验或防护。',
  ],
];
const zh = (text: string) => {
  for (const [re, fn] of templates) {
    const m = re.exec(text);
    if (m) return fn(...m.slice(1));
  }
  return text;
};

/**
 * Reports built by the engine sidecars from recorded conversation runs: failure clusters, distilled
 * rules and skill candidates, and cost with optimization findings.
 * 由引擎旁路模块基于对话运行记录生成：失败聚类、经验蒸馏、成本分析。
 */
export function AnalyticsManager() {
  const agents = useAgents();
  const [agentId, setAgentId] = React.useState('');
  const [days, setDays] = React.useState(30);
  const query: AnalyticsQuery = { agentId: agentId || undefined, days };
  const agentName = (id: string) => agents.data?.find((a) => a.id === id)?.name ?? id;
  return (
    <Page>
      <PageHeader
        title="分析"
        description="基于对话运行记录，用引擎的失败分析、经验蒸馏和成本分析模块生成报告。"
      >
        <Combobox
          aria-label="Agent"
          className="axc-analytics-agent"
          clearable={false}
          value={agentId}
          onChange={(v) => setAgentId(v ?? '')}
          groups={[
            {
              label: 'Agent',
              options: [
                { value: '', label: '全部 Agent' },
                ...(agents.data ?? []).map((a) => ({ value: a.id, label: `${a.avatar} ${a.name}` })),
              ],
            },
          ]}
        />
        <Combobox
          aria-label="时间范围"
          className="axc-analytics-days"
          clearable={false}
          value={String(days)}
          onChange={(v) => v && setDays(Number(v))}
          groups={[
            {
              label: '时间范围',
              options: [7, 30, 90].map((d) => ({ value: String(d), label: `最近 ${d} 天` })),
            },
          ]}
        />
      </PageHeader>
      <PageBody>
        <Tabs type="button" defaultActiveKey="failures" className="axc-analytics-tabs">
          <TabPane
            itemKey="failures"
            tab={
              <Space spacing={4}>
                <IconAlertTriangle aria-hidden size="small" />
                失败分析
              </Space>
            }
          >
            <Failures query={query} agentName={agentName} />
          </TabPane>
          <TabPane
            itemKey="distill"
            tab={
              <Space spacing={4}>
                <IconBulb aria-hidden size="small" />
                经验蒸馏
              </Space>
            }
          >
            <Distill query={query} />
          </TabPane>
          <TabPane
            itemKey="cost"
            tab={
              <Space spacing={4}>
                <IconCoinMoneyStroked aria-hidden size="small" />
                成本
              </Space>
            }
          >
            <Cost query={query} agentName={agentName} />
          </TabPane>
        </Tabs>
      </PageBody>
    </Page>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <Card bodyStyle={{ padding: '12px 16px' }}>
      <Typography.Text type="tertiary" size="small">
        {label}
      </Typography.Text>
      <Typography.Title heading={5} className="axc-analytics-num">
        {value}
      </Typography.Title>
    </Card>
  );
}

function Failures({ query, agentName }: { query: AnalyticsQuery; agentName: (id: string) => string }) {
  const { client } = useStudio<AnalyticsManagerClient>();
  const q = useQuery({
    queryKey: keys.analytics('failures', query.agentId ?? '', query.days),
    queryFn: ({ signal }) => client.analytics.failures(query, signal),
  });
  if (!q.data) return <LoadState loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} />;
  const r = q.data;
  if (!r.records)
    return (
      <Empty
        image={<IconAlertTriangle aria-hidden size="extra-large" />}
        title="这段时间没有失败的运行或工具调用"
      />
    );
  return (
    <div className="axc-analytics-stack">
      <div className="axc-analytics-stats">
        <Stat label="失败记录" value={r.records} />
        <Stat label="失败模式" value={r.clusters.length} />
        {Object.entries(r.categoryCounts)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 2)
          .map(([c, n]) => (
            <Stat key={c} label={categoryLabel[c] ?? c} value={n} />
          ))}
      </div>
      <ul className="axc-analytics-list" aria-label="失败模式">
        {r.clusters.map((c) => (
          <li key={c.key} className="axc-analytics-card">
            <div className="axc-analytics-line">
              <Tag color="red">{categoryLabel[c.category] ?? c.category}</Tag>
              <Typography.Text strong>出现 {c.count} 次</Typography.Text>
              <Typography.Text type="tertiary" size="small">
                严重度 {c.severity.toFixed(2)}
              </Typography.Text>
              <Typography.Text type="tertiary" size="small" className="axc-analytics-push">
                {c.agents.map(agentName).join('、')}
              </Typography.Text>
            </div>
            <Typography.Paragraph className="axc-analytics-gap" title={c.suggestedAction}>
              <Typography.Text type="tertiary">建议：</Typography.Text>
              {suggestion(c.category, c.examples[0]?.toolName ?? '')}
            </Typography.Paragraph>
            <ul className="axc-analytics-examples">
              {c.examples.slice(0, 3).map((e) => (
                <li key={e.id}>
                  {e.toolName && <Typography.Text code>{e.toolName}</Typography.Text>} {e.message || e.task}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Distill({ query }: { query: AnalyticsQuery }) {
  const { client } = useStudio<AnalyticsManagerClient>();
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: keys.analytics('distill', query.agentId ?? '', query.days),
    queryFn: ({ signal }) => client.analytics.distill(query, signal),
  });
  if (!q.data) return <LoadState loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} />;
  const r = q.data;
  if (!r.traces)
    return <Empty image={<IconBulb aria-hidden size="extra-large" />} title="这段时间还没有运行记录" />;
  const rules = (title: string, list: typeof r.rules, tone: 'blue' | 'red') =>
    list.length > 0 && (
      <section>
        <Typography.Title heading={6} className="axc-analytics-h">
          {title}
        </Typography.Title>
        <ul className="axc-analytics-list">
          {list.map((x) => (
            <li key={x.text} className="axc-analytics-card axc-analytics-card-sm">
              <div className="axc-analytics-line">
                <Typography.Text className="axc-analytics-grow">{zh(x.text)}</Typography.Text>
                <Tag color={tone}>置信度 {Math.round(x.confidence * 100)}%</Tag>
              </div>
              {x.evidence.length > 0 && (
                <Typography.Paragraph type="tertiary" size="small" ellipsis={{ rows: 2 }}>
                  依据：{x.evidence.join('；')}
                </Typography.Paragraph>
              )}
            </li>
          ))}
        </ul>
      </section>
    );
  return (
    <div className="axc-analytics-stack">
      <Typography.Text type="tertiary">基于 {r.traces} 次运行。</Typography.Text>
      {rules('有效做法', r.rules, 'blue')}
      {rules('应避免', r.antiPatterns, 'red')}
      {r.toolPreferences.length > 0 && (
        <section>
          <Typography.Title heading={6} className="axc-analytics-h">
            工具偏好
          </Typography.Title>
          <ul className="axc-analytics-bullets">
            {r.toolPreferences.map((t) => (
              <li key={t}>{zh(t)}</li>
            ))}
          </ul>
        </section>
      )}
      {r.skillCandidates.length > 0 && (
        <section>
          <Typography.Title heading={6} className="axc-analytics-h">
            可以沉淀为技能
          </Typography.Title>
          <Space wrap>
            {r.skillCandidates.map((t) => (
              <Tag key={t} type="ghost">
                {zh(t)}
              </Tag>
            ))}
          </Space>
          {navigate && (
            <div>
              <Button theme="borderless" onClick={() => navigate({ section: 'skills' })}>
                去 Skills 新建
              </Button>
            </div>
          )}
        </section>
      )}
      {!r.rules.length &&
        !r.antiPatterns.length &&
        !r.toolPreferences.length &&
        !r.skillCandidates.length && <Empty title="运行记录还太少，暂时提炼不出规律" />}
    </div>
  );
}

type Finding = { title: string; impact: number; recommendation: string };

function Cost({ query, agentName }: { query: AnalyticsQuery; agentName: (id: string) => string }) {
  const { client } = useStudio<AnalyticsManagerClient>();
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: keys.analytics('cost', query.agentId ?? '', query.days),
    queryFn: ({ signal }) => client.analytics.cost(query, signal),
  });
  if (!q.data) return <LoadState loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} />;
  const r = q.data;
  if (!r.samples)
    return (
      <Empty image={<IconCoinMoneyStroked aria-hidden size="extra-large" />} title="这段时间还没有运行记录" />
    );
  const money = (n: number) => n.toFixed(4);
  const breakdown = (title: string, data: Record<string, number>, label: (k: string) => string) => {
    const rows = Object.entries(data)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => ({ k, v }));
    const columns: TableColumn<{ k: string; v: number }>[] = [
      { key: 'k', title: '名称', ellipsis: true, render: ({ row }) => label(row.k) },
      {
        key: 'v',
        title: '花费',
        align: 'right',
        render: ({ row }) => <span className="axc-analytics-num">{money(row.v)}</span>,
      },
    ];
    return (
      <section className="axc-analytics-grow">
        <Typography.Title heading={6} className="axc-analytics-h">
          {title}
        </Typography.Title>
        <BaseTable rows={rows} rowKey="k" columns={columns} />
      </section>
    );
  };
  const findingColumns: TableColumn<Finding>[] = [
    {
      key: 'title',
      title: '发现',
      render: ({ row }) => <Typography.Text strong>{zh(row.title)}</Typography.Text>,
    },
    {
      key: 'impact',
      title: '影响',
      render: ({ row }) => <span className="axc-analytics-num">{money(row.impact)}</span>,
    },
    {
      key: 'recommendation',
      title: '建议',
      render: ({ row }) => <Typography.Text type="tertiary">{zh(row.recommendation)}</Typography.Text>,
    },
  ];
  return (
    <div className="axc-analytics-stack">
      <div className="axc-analytics-stats">
        <Stat label="运行次数" value={r.samples} />
        <Stat label="总 token" value={formatTokens(r.totalTokens)} />
        <Stat label="估算花费" value={money(r.totalCost)} />
        <Stat label="未配置价格的运行" value={r.unpricedSamples} />
      </div>
      {r.unpricedSamples > 0 && (
        <Typography.Paragraph type="tertiary">
          有 {r.unpricedSamples} 次运行使用的模型没有配置价格，花费按 0 计算。
          {navigate && (
            <Button theme="borderless" size="small" onClick={() => navigate({ section: 'models' })}>
              去「模型」填写每千 token 价格
            </Button>
          )}
        </Typography.Paragraph>
      )}
      <div className="axc-analytics-split">
        {breakdown('按 Agent', r.byAgent, agentName)}
        {breakdown('按模型', r.byModel, (k) => k)}
      </div>
      {r.findings.length > 0 && (
        <section>
          <Typography.Title heading={6} className="axc-analytics-h">
            优化建议
          </Typography.Title>
          <BaseTable<Finding> rows={r.findings} rowKey="title" columns={findingColumns} />
        </section>
      )}
    </div>
  );
}
