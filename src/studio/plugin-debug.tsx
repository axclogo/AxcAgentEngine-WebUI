import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Input, Select, Space, Tag, Typography } from '@douyinfe/semi-ui';
import {
  JsonObjectEditor,
  jsonSchemaToField,
  parseJsonContent,
  parseJsonValue,
  type JsonContent,
  type JsonValue,
} from '@axclogo/uikit/json-editor';
import '@axclogo/uikit/json-editor/styles.css';
import { notify } from '@axclogo/uikit/feedback';
import '@axclogo/uikit/feedback/styles.css';
import { useStudio } from '../provider';
import type { PluginDebugClient } from '../client';
import { keys } from '../query-keys';
import { errorText } from '../state';
import { useAgents } from './queries';
import { PluginConfigForm } from './plugin-form';
import type { PluginInfo, ToolCall, ToolDeclaration } from './schema';

type ReplyBody = { approved: boolean; answer?: never } | { answer: string; approved?: never };

const statusText: Record<ToolCall['status'], string> = {
  running: '运行中',
  succeeded: '成功',
  failed: '失败',
  cancelled: '已停止',
  interrupted: '已中断',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parameterRows(tool: Pick<ToolDeclaration, 'parameters'>) {
  const properties = isRecord(tool.parameters.properties) ? tool.parameters.properties : {};
  const required = Array.isArray(tool.parameters.required) ? tool.parameters.required : [];
  return Object.entries(properties).map(([name, raw]) => {
    const schema = isRecord(raw) ? raw : {};
    const constraints = [
      'minimum',
      'maximum',
      'exclusiveMinimum',
      'exclusiveMaximum',
      'multipleOf',
      'minLength',
      'maxLength',
      'pattern',
      'minItems',
      'maxItems',
      'uniqueItems',
      'default',
      'enum',
    ]
      .filter((key) => schema[key] !== undefined)
      .map((key) => `${key}=${JSON.stringify(schema[key])}`)
      .join('；');
    return {
      name,
      type: String(schema.type ?? (Array.isArray(schema.enum) ? 'enum' : 'any')),
      required: required.includes(name),
      description: String(schema.description ?? schema.title ?? ''),
      constraints,
    };
  });
}

export function selectableDebugTools(
  plugin: PluginInfo,
  agentTools: ToolDeclaration[],
  agentSelected: boolean,
  loading: boolean,
  error: unknown,
) {
  if (!agentSelected) {
    return plugin.tools.filter((item) => item.invocation === 'standalone' && item.loadable);
  }
  if (loading || error) return [];
  return agentTools.filter((item) => item.pluginName === plugin.name && item.capabilityAllowed !== false);
}

/** Host-side debugger for one plugin declaration. / 单个插件声明的宿主调试区。 */
export function PluginDebug({ plugin }: { plugin: PluginInfo }) {
  const { client } = useStudio<PluginDebugClient>();
  const agents = useAgents();
  const queryClient = useQueryClient();
  const eligibleAgents = (agents.data ?? []).filter(
    (agent) => agent.enabled && agent.enabledPlugins.includes(plugin.name),
  );
  const standalone = plugin.tools.some((tool) => tool.invocation === 'standalone');
  const agentLabelId = React.useId();
  const toolLabelId = React.useId();
  const [agentId, setAgentId] = React.useState('');
  const [toolName, setToolName] = React.useState(plugin.tools[0]?.name ?? '');
  const [config, setConfig] = React.useState<Record<string, unknown>>({});
  const [content, setContent] = React.useState<JsonContent>({ kind: 'value', value: {} });
  const [argumentError, setArgumentError] = React.useState('');
  const [answer, setAnswer] = React.useState('');
  const [activeId, setActiveId] = React.useState('');
  const request = React.useRef<{ key: string; id: string } | null>(null);
  const resetArguments = React.useCallback(() => {
    setContent({ kind: 'value', value: {} });
    setArgumentError('');
    setActiveId('');
  }, []);

  const actualTools = useQuery({
    queryKey: [...keys.plugins, 'agent-tools', agentId],
    queryFn: ({ signal }) => client.agents.tools(agentId, signal),
    enabled: !!agentId,
  });
  const tools = selectableDebugTools(
    plugin,
    actualTools.data ?? [],
    !!agentId,
    actualTools.isLoading,
    actualTools.error,
  );
  const tool = tools.find((item) => item.name === toolName);
  const actual = tools.find((item) => item.name === toolName);
  const form = React.useMemo(() => {
    if (!tool) return {};
    try {
      return { field: jsonSchemaToField(tool.parameters) };
    } catch (error) {
      return { error: errorText(error) };
    }
  }, [tool]);

  React.useEffect(() => {
    if (agentId && (actualTools.isLoading || actualTools.error)) return;
    if (plugin.dynamicTools && agentId && tools.length === 0) return;
    if (tool) return;
    const next = tools[0]?.name ?? '';
    if (next !== toolName) {
      setToolName(next);
      resetArguments();
    }
  }, [agentId, actualTools.isLoading, actualTools.error, plugin.dynamicTools, tool, tools, toolName, resetArguments]);

  const dynamicPending = plugin.dynamicTools && !!agentId && !!toolName && !actual && !actualTools.error;
  const unavailable =
    !tool && !dynamicPending
      ? agentId && !actualTools.isLoading && !actualTools.error && tools.length === 0
        ? '当前 Agent 未启用该插件工具或出现条件不满足'
        : '请选择工具'
      : agentId && actualTools.isLoading
        ? '正在读取 Agent 工具…'
        : agentId && actualTools.error
          ? `读取 Agent 工具失败：${errorText(actualTools.error)}`
          : agentId && !actual && !dynamicPending
            ? '当前 Agent 未启用该工具或出现条件不满足'
            : '';

  const active = useQuery({
    queryKey: [...keys.plugins, 'tool-call', activeId],
    queryFn: ({ signal }) => client.toolCalls.get(activeId, signal),
    enabled: !!activeId,
    refetchInterval: (query) => (query.state.data?.status === 'running' ? 500 : false),
  });
  const history = useQuery({
    queryKey: [...keys.plugins, 'tool-calls', plugin.name, toolName],
    queryFn: ({ signal }) => client.toolCalls.list(plugin.name, toolName, signal),
    enabled: !!toolName,
  });
  React.useEffect(() => {
    if (active.data && active.data.status !== 'running') {
      void queryClient.invalidateQueries({
        queryKey: [...keys.plugins, 'tool-calls', plugin.name, toolName],
      });
      if (agentId)
        void queryClient.invalidateQueries({ queryKey: [...keys.plugins, 'agent-tools', agentId] });
    }
  }, [active.data, agentId, plugin.name, toolName, queryClient]);

  const start = useMutation({
    mutationFn: () => {
      let value: JsonValue;
      try {
        value = parseJsonContent(content);
      } catch (error) {
        setArgumentError(errorText(error));
        throw error;
      }
      if (!isRecord(value)) {
        const error = new Error('工具参数必须是 JSON 对象');
        setArgumentError(error.message);
        throw error;
      }
      setArgumentError('');
      const key = JSON.stringify({ plugin: plugin.name, tool: toolName, agentId: agentId || null, value, config });
      const id = request.current?.key === key ? request.current.id : crypto.randomUUID();
      request.current = { key, id };
      return client.toolCalls.start({
        id,
        plugin: plugin.name,
        tool: toolName,
        agentId: agentId || null,
        arguments: value,
        config: agentId ? {} : config,
      });
    },
    onSuccess: (call) => {
      request.current = null;
      setActiveId(call.id);
    },
    onError: (error) => notify.error(errorText(error)),
  });
  const reply = useMutation({
    mutationFn: (body: ReplyBody) => client.toolCalls.reply(activeId, body),
    onError: (error) => notify.error(errorText(error)),
  });
  const stop = useMutation({
    mutationFn: () => client.toolCalls.stop(activeId),
    onError: (error) => notify.error(errorText(error)),
  });

  const running = active.data?.status === 'running';
  const prompt = active.data?.approval;
  const rows = parameterRows(tool ?? plugin.tools[0] ?? { parameters: {} });
  const agentOptions = eligibleAgents.map((agent) => ({ value: agent.id, label: agent.name }));
  if (standalone) agentOptions.unshift({ value: '', label: '不指定 Agent' });

  return (
    <section aria-label={`${plugin.displayName} 调试区`} className="axc-plugin-debug">
      <Typography.Title heading={6}>工具调试</Typography.Title>
      <div className="axc-plugin-debug-grid">
        <label>
          <Typography.Text id={agentLabelId} type="tertiary">Agent</Typography.Text>
          <Select
            aria-labelledby={agentLabelId}
            className="axc-plugin-debug-fill"
            value={agentId}
            optionList={agentOptions}
            onChange={(value) => {
              setAgentId(String(value));
              resetArguments();
            }}
            disabled={running}
          />
        </label>
        <label>
          <Typography.Text id={toolLabelId} type="tertiary">功能</Typography.Text>
          <Select
            aria-labelledby={toolLabelId}
            className="axc-plugin-debug-fill"
            value={toolName}
            optionList={tools.map((item) => ({ value: item.name, label: item.displayName || item.name }))}
            onChange={(value) => {
              setToolName(String(value));
              resetArguments();
            }}
            disabled={running || (!!agentId && (actualTools.isLoading || !!actualTools.error)) || !tools.length}
          />
        </label>
      </div>
      {agents.isLoading && <Typography.Text type="tertiary">正在读取 Agent…</Typography.Text>}
      {agents.error && (
        <Typography.Text type="danger">读取 Agent 失败：{errorText(agents.error)}</Typography.Text>
      )}
      {plugin.dynamicTools && !tools.length && (
        <label>
          <Typography.Text type="tertiary">动态工具名</Typography.Text>
          <Input
            aria-label="动态工具名"
            value={toolName}
            placeholder="输入 MCP 服务声明的工具名"
            onChange={(value) => {
              setToolName(value);
              resetArguments();
            }}
            disabled={running}
          />
        </label>
      )}
      {tool && (
        <div className="axc-plugin-debug-summary">
          <Space wrap>
            <Tag type="ghost">{tool.invocation === 'agent' ? '需要 Agent' : '可独立调用'}</Tag>
            <Tag
              color={tool.riskLevel === 'safe' ? 'green' : tool.riskLevel === 'moderate' ? 'orange' : 'red'}
            >
              {tool.riskLevel}
            </Tag>
            {tool.capability && <Tag type="ghost">{tool.capability}</Tag>}
            {tool.producesFileChanges && <Tag color="orange">产生文件改动</Tag>}
          </Space>
          <Typography.Paragraph type="tertiary">{tool.description}</Typography.Paragraph>
          {unavailable && <Typography.Text type="danger">{unavailable}</Typography.Text>}
        </div>
      )}
      {rows.length > 0 && (
        <div className="axc-plugin-debug-params">
          <Typography.Text strong>参数</Typography.Text>
          <table>
            <thead>
              <tr>
                <th>名称</th>
                <th>类型</th>
                <th>必填</th>
                <th>说明 / 约束</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.name}>
                  <td>
                    <code>{row.name}</code>
                  </td>
                  <td>{row.type}</td>
                  <td>{row.required ? '是' : '否'}</td>
                  <td>{[row.description, row.constraints].filter(Boolean).join('；')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!agentId && plugin.fields.some((field) => field.key !== 'enabled') && (
        <details>
          <summary>插件配置</summary>
          <PluginConfigForm fields={plugin.fields} value={config} onChange={setConfig} />
        </details>
      )}
      <Typography.Text strong>参数值</Typography.Text>
      {form.error && <Typography.Text type="danger">无法生成参数表单：{form.error}</Typography.Text>}
      <JsonObjectEditor
        key={toolName}
        content={content}
        rootField={form.field}
        defaultMode={form.field ? 'params' : 'json'}
        jsonHeight={180}
        disabled={running || (!tool && !dynamicPending)}
        onChange={(next) => {
          setContent(next);
          setArgumentError('');
        }}
      />
      {argumentError && <Typography.Text type="danger">{argumentError}</Typography.Text>}
      <Space wrap>
        <Button
          theme="solid"
          loading={start.isPending}
          disabled={running || !!unavailable}
          onClick={() => start.mutate()}
        >
          运行
        </Button>
        {running && (
          <Button loading={stop.isPending} onClick={() => stop.mutate()}>
            停止
          </Button>
        )}
      </Space>

      {active.data && (
        <div aria-label="调用结果" className="axc-plugin-debug-result">
          <Space wrap>
            <Tag
              color={
                active.data.status === 'succeeded'
                  ? 'green'
                  : active.data.status === 'running'
                    ? 'blue'
                    : 'red'
              }
            >
              {statusText[active.data.status]}
            </Tag>
            <Typography.Text type="tertiary">{active.data.durationMs} ms</Typography.Text>
            <Typography.Text code>{active.data.id}</Typography.Text>
          </Space>
          {prompt?.status === 'pending' && prompt.kind === 'approval' && (
            <div className="axc-plugin-debug-approval">
              <Typography.Text strong>审批：{prompt.toolName}</Typography.Text>
              {prompt.explanation && <Typography.Paragraph>{prompt.explanation}</Typography.Paragraph>}
              <Typography.Text type="tertiary">
                风险 {prompt.riskLevel}；自检 {prompt.selfChecked ? '已完成' : '不适用'}
              </Typography.Text>
              {prompt.arguments && (
                <pre className="axc-plugin-debug-output">{JSON.stringify(prompt.arguments, null, 2)}</pre>
              )}
              {!!prompt.fileChanges?.length && (
                <Typography.Text>文件改动 {prompt.fileChanges.length} 项</Typography.Text>
              )}
              {prompt.reconciliation && (
                <pre className="axc-plugin-debug-output">
                  {JSON.stringify(prompt.reconciliation, null, 2)}
                </pre>
              )}
              <Space wrap>
                <Button loading={reply.isPending} onClick={() => reply.mutate({ approved: true })}>
                  批准
                </Button>
                <Button
                  theme="borderless"
                  loading={reply.isPending}
                  onClick={() => reply.mutate({ approved: false })}
                >
                  拒绝
                </Button>
              </Space>
            </div>
          )}
          {prompt?.status === 'pending' && prompt.kind === 'question' && (
            <div className="axc-plugin-debug-approval">
              <Typography.Text strong>{prompt.question}</Typography.Text>
              {!!prompt.options?.length && (
                <Space wrap>
                  {prompt.options.map((option) => (
                    <Button key={option} size="small" onClick={() => reply.mutate({ answer: option })}>
                      {option}
                    </Button>
                  ))}
                </Space>
              )}
              <Input value={answer} onChange={setAnswer} placeholder="输入回答" />
              <Button
                loading={reply.isPending}
                disabled={!answer.trim()}
                onClick={() => reply.mutate({ answer })}
              >
                提交回答
              </Button>
            </div>
          )}
          {active.data.result && (
            <pre className="axc-plugin-debug-output">
              {typeof active.data.result.content === 'string'
                ? active.data.result.content
                : JSON.stringify(active.data.result.content, null, 2)}
            </pre>
          )}
          {!!active.data.result?.artifacts.length && (
            <div>
              <Typography.Text strong>产物</Typography.Text>
              {active.data.result.artifacts.map((artifact) => (
                <Typography.Text key={String(artifact.id)} code>
                  {String(artifact.id)}
                </Typography.Text>
              ))}
            </div>
          )}
          {active.data.result?.error && (
            <Typography.Text type="danger">
              {active.data.result.error.code}：{active.data.result.error.reason}
            </Typography.Text>
          )}
        </div>
      )}

      {toolName && (
        <div aria-label="最近调用" className="axc-plugin-debug-history">
          <Typography.Text strong>最近 20 条调用</Typography.Text>
          {history.isLoading && <Typography.Text type="tertiary">正在读取调用记录…</Typography.Text>}
          {history.error && (
            <Typography.Text type="danger">读取调用记录失败：{errorText(history.error)}</Typography.Text>
          )}
          {history.data?.length === 0 && <Typography.Text type="tertiary">还没有调用记录。</Typography.Text>}
          {history.data?.map((call) => (
            <details key={call.id} className="axc-plugin-debug-history-row">
              <summary>
                <div className="axc-plugin-debug-history-summary">
                  <Tag
                    color={call.status === 'succeeded' ? 'green' : call.status === 'running' ? 'blue' : 'red'}
                  >
                    {statusText[call.status]}
                  </Tag>
                  <Typography.Text type="tertiary">
                    {new Date(call.createdAt).toLocaleString()} · {call.durationMs} ms
                  </Typography.Text>
                  <Button
                    size="small"
                    theme="borderless"
                    disabled={running}
                    onClick={(event) => {
                      event.preventDefault();
                      if (call.agentId && !eligibleAgents.some((agent) => agent.id === call.agentId)) {
                        notify.error('原调用 Agent 已不可用，不能回填执行上下文');
                        return;
                      }
                      setAgentId(call.agentId ?? '');
                      setToolName(call.tool);
                      setContent({ kind: 'value', value: parseJsonValue(call.arguments) });
                      setConfig(call.config);
                      setArgumentError('');
                      setActiveId('');
                    }}
                  >
                    回填参数
                  </Button>
                </div>
              </summary>
              {call.result?.error && (
                <Typography.Text type="danger">
                  {call.result.error.code}：{call.result.error.reason}
                </Typography.Text>
              )}
              {call.result && (
                <pre className="axc-plugin-debug-output">
                  {typeof call.result.content === 'string'
                    ? call.result.content
                    : JSON.stringify(call.result.content, null, 2)}
                </pre>
              )}
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
