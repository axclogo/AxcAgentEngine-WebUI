# 工具手动调用与 Engine 接口约定

本文记录 WebUI 宿主使用的 Engine 公共接口。字段与当前 Engine 改动一一对应；宿主不保留旧字段别名或新旧接口兼容分支。

## 插件声明

- `PluginManifest` 提供 `name`、`name_en`、`description`、`description_en`、`version`。插件身份与用途只从 manifest 读取。
- `PluginDeclaration.category` 必填，取值为 `strategy | resource | capability`。宿主不再读取 `kind`。
- `PluginRegistry.get_plugin_declaration(name, config: dict | None = None)` 不构造 Agent，按给定插件配置返回声明。宿主显式传 `{}` 或调试区配置。
- 每个 `ToolDeclaration` 提供：
  - `name`、`display_name`、`display_name_en`、`description`
  - `capability`、`risk_level`、`produces_file_changes`
  - `parameters: dict`（完整参数 JSON Schema）
  - `invocation: "agent" | "standalone"`
  - `availability: ConfigAvailability | ResourceAvailability | None`；宿主用 dataclass 序列化为 JSON 对象或 `null`
  - `loadable: bool`
- `Agent.tools.list_tools()` 返回 `ToolDescription`：
  - `declaration: ToolDeclaration`（完整声明）
  - `capability_allowed: bool | None`
  - `deferred: bool`
  - `plugin_name: str`：实际注册该工具的插件 ID，动态工具也按注册来源返回

WebUI 的 `GET /api/plugins` 输出完整静态声明；`GET /api/agents/{id}/tools` 把 `ToolDescription.declaration` 与授权状态合并输出。`Agent.enabledPlugins` 由宿主最终渲染的 `agent.yaml` 的插件键计算。

## 手动调用

Engine 从 `axc_agent_engine.host` 提供：

```python
ToolCallOptions(
    run_id: str | None = None,
    interaction_channel: InteractionChannel | None = None,
    initiator: Literal["human"] = "human",
    metadata: dict = {},
)

ToolCallResult(
    run_id: str,
    tool_call_id: str,
    tool_name: str,
    arguments: dict,
    success: bool,
    content: str | dict | list | None,
    error: ToolCallError | None,   # ToolCallError.code / .reason
    duration_ms: int,
    artifacts: list[ToolArtifactRef],
)
```

`ToolCallResult.to_dict()` 是宿主持久化使用的权威序列化；WebUI 只把其中的 snake_case 键转为 camelCase。`metadata` 用于宿主可信身份，WebUI 传入 local tenant/user、本次调用 ID 作为会话身份及来源；引擎强制 `actor="human"`、`invocation_initiator="human"` 和本次 `run_id`。

公共入口：

```python
await agent.call_tool(name, arguments, *, options)
await host.call_tool(plugin, name, arguments, *, config, workspace, options)
```

约束：

- `agent.call_tool` 在指定 Agent 的正式实例上执行。
- `host.call_tool` 只接受 `invocation=standalone`；`agent` 工具必须指定 Agent。
- 两者都不进入推理循环、不调用模型，但共用参数校验、能力授权、审批、工具钩子、超时、回执与审计。
- `options.run_id` 是可由 `host.cancel_run(run_id, reason=...)` 停止的执行 ID。
- 人工发起者不触发询问/审批自检；手动审批仍由人回复。
- 停止指令到达后，Engine 应在 5 秒内终止调用及子进程并确认清理。宿主先等待完整 5 秒 Engine 预算；仅当 Engine 违反该契约时再强制取消并额外等待 1 秒收尾，超时返回明确错误，不伪造成功停止。
- 宿主将手动调用写入独立 `tool_call` 桶，不写入对话 `run` 桶；Engine 手动调用审计的 `actor=human`，`ToolFailures` 忽略这些事件，避免失败分析污染。

## 审批自检

Engine 的 `approval_request` 包含：

```python
{
    "type": "approval_request",
    "request_id": str,
    "tool_name": str,
    "arguments": dict,
    "risk_level": "safe | moderate | dangerous | blocked",
    "explanation": str,
    "self_checked": bool,
    # 可选现有字段
    "file_changes": list[dict],
    "reconciliation": dict,
}
```

`self_checked=true` 时 `explanation` 必须非空。宿主发送的审批回复：

```python
# 策略自动放行；不得要求 self_checked
{"approved": True, "decision_source": "strategy"}

# 人决定；Engine 在开启自检时检查 self_checked
{"approved": bool, "decision_source": "human", "reason": str?}

# 需要 Agent 自检；Engine 关闭请求并返回带本 Agent 准则的可纠正工具结果
{"approved": False, "decision_source": "strategy", "self_check_required": True}
```

Engine 负责：

- 自动放行绕过自检。
- 收到 `self_check_required` 后关闭当前审批请求，以可纠正错误把准则返回 Agent。
- 只接受带有效自检标记和非空 `explanation` 的重新发起。
- 校验人决定的回复；开启自检时，人不能批准未自检请求。
- 对 `initiator=human` 的手动调用跳过自检，但仍执行正常审批。

### ask_human 自检编号

Agent 开启自检后首次调用 `ask_human` 不会发布问题，而是得到 `status=self_check_required`、本 Agent 的 `guideline`、原问题与选项，以及仅本次运行有效的一次性 `self_check_token`。Agent 按准则处理后带编号重新提交；编号与问题、选项绑定，使用一次即失效，重复或跨运行使用返回 `tool.invalid_self_check_token`。WebUI 只把有效提交作为 `question` 提示发布，回复超时仍按引擎的 `skipped` 语义处理。
