# 宿主 HTTP 协议

SDK 默认的 `createHttpClient(base = '/api')` 按本协议访问宿主；自定义宿主不必走 HTTP。完整工坊实现 `StudioClient`，它由 `ConversationClient`、`SimulationClient`、`ManagementClient` 组合而成；独立页面只需实现对应接口。

- 类型的权威定义：会话/推演在 `src/core.ts`，管理端在 `src/studio/schema.ts`（zod）。业务字段使用 camelCase；`Scope.shortcut.shortcut_key` 保留引擎协议的 snake_case。
- `ConversationClient`：目录、会话列表、快照/事件、命令、新建会话、附件与归档摘要；归档摘要的模型目录通过可选的 `StudioProvider.modelCatalog` 注入，不要求实现管理 API。
- `SimulationClient`：目录、推演列表、快照/事件、命令与保存推演。
- 管理页分别依赖 `ProviderClient`、`PluginClient` / `ToolCatalogClient`、`AgentManagerClient`、`SkillClient`、`KnowledgeManagerClient`、`GraphClient`、`EvalManagerClient`、`McpClient`、`MemoryManagerClient`、`AnalyticsManagerClient`；`ManagementClient` 只作为完整组合，不再要求单页宿主实现全部管理 API。
- 错误：非 2xx，body 为 `{"error": "中文说明"}`（422 校验错误可为 FastAPI 默认格式，SDK 会尽量提取 `detail[].msg`）。
- 时间：ISO 8601 UTC 字符串。
- ID：服务端生成的不透明字符串。

## 模型提供商 `/api/providers`

| 方法   | 路径                  | 说明                                                                                                                                                                                       |
| ------ | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/api/providers`      | `Provider[]`                                                                                                                                                                               |
| POST   | `/api/providers`      | body `ProviderInput`，返回 `Provider`                                                                                                                                                      |
| PUT    | `/api/providers/{id}` | body `ProviderInput`；`apiKey` 为空字符串时保留原密钥                                                                                                                                      |
| DELETE | `/api/providers/{id}` | 204；被 Agent 引用时仍允许删除，Agent 的 `modelStatus` 变为 `missing`                                                                                                                      |
| POST   | `/api/providers/test` | body `{id?: string, baseUrl: string, apiKey?: string}`，请求 `{baseUrl}/models`，返回 `ProviderTest`（`models` 为远端模型 ID 列表，便于一键导入）。`apiKey` 为空且给了 `id` 时用已存密钥。 |

密钥：服务端用 `AXC_SECRET_KEY`（Fernet）加密落库；任何响应只给 `apiKeyMasked`（如 `sk-••••abcd`）与 `hasKey`。

`ModelRef = "{providerId}:{modelId}"`。Agent 的 `models.main/utility/vision` 存 ModelRef。前端按提供商 → 模型级联选择：main/utility 选 `type=llm`，vision 选 `type=llm && vision`。

## 插件目录 `/api/plugins`

GET 返回 `PluginInfo[]`，来自引擎 `PluginRegistry`、manifest 与各插件 `config_schema`。宿主不维护插件分组、工具名、能力或风险清单。

| 字段                                                           | 含义                                                                                                                                            |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `category`                                                     | 引擎类别：`strategy`（执行循环）、`resource`（由宿主为 Agent 绑定资源）、`capability`（其余插件）                                               |
| `requiredServices` / `requiredResources` / `optionalResources` | 引擎声明的完整服务与资源要求；前端不维护第二份名单                                                                                              |
| `displayName` / `displayNameEn`                                | manifest 中的中英文插件名                                                                                                                       |
| `description` / `descriptionEn`                                | manifest 中的中英文用途说明；不再使用配置说明代替                                                                                               |
| `tools[]`                                                      | 完整工具声明：`name/displayName/displayNameEn/description/capability/riskLevel/producesFileChanges/parameters/invocation/availability/loadable` |
| `capabilities[]`                                               | `{name, riskLevel}`；风险为 `safe / moderate / dangerous`                                                                                       |
| `dependsOn: string[]`                                          | 引擎计算的完整前置插件闭包，已去重并排序                                                                                                        |
| `dynamicTools: boolean`                                        | 工具是否动态发现；MCP 为 true，静态空清单不表示无权限要求                                                                                       |

`invocation=agent` 必须指定 Agent，`invocation=standalone` 可不指定 Agent。`availability` 是引擎生成的结构化条件或 `null`，`parameters` 是完整参数 JSON Schema；目录使用默认配置，Agent 工具接口使用该 Agent 的实际配置。工具风险与能力风险分别来自引擎声明，不能互相替代。目录不返回 `kind` 或 `managed`。

审批、会话操作和资源绑定仍在后端渲染 `agent.yaml` 时接线：审批始终开启，会话操作取运行开关，skill/knowledge/graph/mcp 取实际绑定。Agent 响应新增 `enabledPlugins: string[]`，由后端按最终渲染结果计算，前端不重复插件与绑定的对应关系。

开启缺少前置插件的插件时，界面显示“开启「X」需要同时开启：A、B。是否一起打开？”，确认“一起打开”后一起启用；关闭被依赖插件时显示“「Y」依赖「X」，是否一起关闭？”，确认后同时关闭依赖方。取消不改变开关或授权。插件行显示“前置：A”。内置插件目前没有前置依赖，交互用声明夹具验收。

## Agent `/api/agents`

| 方法           | 路径                      | 说明                                                                               |
| -------------- | ------------------------- | ---------------------------------------------------------------------------------- |
| GET            | `/api/agents`             | `Agent[]`                                                                          |
| POST           | `/api/agents`             | body `AgentInput` → `Agent`                                                        |
| GET/PUT/DELETE | `/api/agents/{id}`        | 详情 / 更新 / 删除（204）                                                          |
| GET            | `/api/agents/{id}/tools`  | 该 Agent 实例实际可用工具的完整声明，含 `capabilityAllowed/deferred/pluginName`    |
| POST           | `/api/agents/validate`    | body `AgentInput` → `Validation`：渲染 agent.yaml 并用引擎加载校验，返回 YAML 预览 |
| GET            | `/api/agents/{id}/export` | `text/yaml` 附件                                                                   |

Agent 名称唯一。宿主以 Agent ID 作为引擎内名称，定义变更后卸载旧实例。运行时：

- `models.main` → `AgentModels.default`，`models.utility` → `AgentModels.utility`；vision 在消息含图片时替代 main。
- `bindings.skills` → 启用 skill 插件，`paths` 指向该 Agent 专属目录（软链接所选技能）。
- `bindings.knowledge` → 启用 knowledge 插件，声明与宿主索引一致的 `mode`，只挂载 `knowledge.index`。
- `bindings.graph` → 启用 graph 插件并挂载该图谱的持久化存储。
- `human_in_the_loop` 始终以 `enabled=true`、`ask_human=true`、`risk_threshold=moderate`、`auto_approve=[]` 启用；`plugins.human_in_the_loop.config.self_check` 原样保留。开启自检但 `guideline` 为空白时保存和校验失败。
- `AXC_MODEL_MODE=fixture` 时全部使用确定性夹具模型，忽略模型配置（用于测试与演示）。

`AgentInput.capabilityGrants: Record<string, string[]>`（默认 `{}`）按插件名保存用户选择的能力，例如 `{"builtin_tools":["shell"]}`。保存和更新都会校验引擎声明；未声明能力或未知插件下的能力返回 HTTP 400，形如 `{"error":"插件 collaboration 没有声明能力：shell"}`、`{"error":"插件 nope 没有声明能力：x"}`；校验接口在 `errors[].path=capabilityGrants` 返回同样的原因。

未知插件即使授权列表为空也被拒绝，错误为 `未知插件：nope`。

- `safe`：插件启用即自动授予，不显示授权开关，也不要求写入 `capabilityGrants`。
- `moderate`：编辑器在插件从关闭变为开启时默认勾选，用户可以取消；API 调用者需显式提供授权。
- `dangerous`：默认不勾选，用户明确打开后写入 `capabilityGrants`。
- 后端仅汇总实际启用插件的 safe 能力及用户授予的声明能力，写入引擎 `runtime.allowed_capabilities`。能力授权与会话审批模式是独立的控制。

宿主为每个 Agent 配置绝对路径 `{AXC_DATA}/workspaces/{agentId}` 到引擎 `runtime.workspace`，在实例化时创建目录；导出/预览不创建目录。目录随 Agent 重载保留，删除 Agent 时一并清理。它是独立工作目录，不是操作系统级沙箱。`builtin_tools` 的工具加载仍由引擎插件配置控制：执行 shell 既需要加载该工具，也需要授予对应能力。

## Skills `/api/skills`

| 方法           | 路径                 | 说明                                                                                        |
| -------------- | -------------------- | ------------------------------------------------------------------------------------------- |
| GET/POST       | `/api/skills`        | `Skill[]` / 新建（body `SkillInput`）                                                       |
| GET/PUT/DELETE | `/api/skills/{id}`   |                                                                                             |
| POST           | `/api/skills/import` | multipart `file`：`SKILL.md`（YAML frontmatter + 正文）或含 `SKILL.md` 的 zip；返回 `Skill` |

磁盘布局 `{data}/skills/{id}/SKILL.md`，frontmatter 字段 `name/description/when_to_use/trigger_keywords`，与引擎 skill 插件一致。

## 知识库 `/api/knowledge`

| 方法           | 路径                                    | 说明                                                                         |
| -------------- | --------------------------------------- | ---------------------------------------------------------------------------- |
| GET/POST       | `/api/knowledge`                        | `KnowledgeBase[]` / 新建                                                     |
| GET/PUT/DELETE | `/api/knowledge/{id}`                   |                                                                              |
| GET            | `/api/knowledge/{id}/documents`         | `KnowledgeDocument[]`                                                        |
| POST           | `/api/knowledge/{id}/documents`         | multipart `file`（md/txt/pdf/json/yaml…）或 JSON `{title, content}` 文本文档 |
| GET            | `/api/knowledge/{id}/documents/{docId}` | 原文件下载                                                                   |
| DELETE         | `/api/knowledge/{id}/documents/{docId}` | 204                                                                          |

`KnowledgeInput` / `KnowledgeBase` 的模式、向量模型约束及失败语义见下文「向量检索」。

## 图谱 `/api/graphs`

| 方法           | 路径                                      | 说明                                                                                                 |
| -------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| GET/POST       | `/api/graphs`                             | `Graph[]` / 新建                                                                                     |
| GET/PUT/DELETE | `/api/graphs/{id}`                        |                                                                                                      |
| GET            | `/api/graphs/{id}/data`                   | `GraphData`（实体与关系）                                                                            |
| POST           | `/api/graphs/{id}/entities`               | `EntityInput`，同名实体合并 → `GraphEntity`                                                          |
| DELETE         | `/api/graphs/{id}/entities/{entityId}`    | 同时删除相连关系                                                                                     |
| POST           | `/api/graphs/{id}/relations`              | `RelationInput` → `GraphRelation`                                                                    |
| DELETE         | `/api/graphs/{id}/relations/{relationId}` |                                                                                                      |
| POST           | `/api/graphs/{id}/import`                 | multipart `file`：JSONL（引擎格式，每行实体或关系）或 JSON `{entities, relations}`；返回 `GraphData` |

存储与 Agent 共用：Agent 运行中通过图谱工具写入的实体也会出现在管理页。

skill、knowledge、graph 与 MCP 资源仍被任意 Agent 绑定时，更新为 `enabled=false` 或删除均返回 400；需先解除所有绑定。Provider 不属于这一门禁，删除后 Agent 的 `modelStatus` 变为 `missing`。

## 评估 `/api/evals`

| 方法           | 路径                             | 说明                                            |
| -------------- | -------------------------------- | ----------------------------------------------- |
| GET/POST       | `/api/evals`                     | `EvalTask[]` / 新建                             |
| GET/PUT/DELETE | `/api/evals/{id}`                |                                                 |
| GET/POST       | `/api/evals/{id}/cases`          | `EvalCase[]` / 新增 `EvalCaseInput`             |
| DELETE         | `/api/evals/{id}/cases/{caseId}` |                                                 |
| POST           | `/api/evals/{id}/run`            | 异步执行，立即返回 `EvalTask`（status=running） |
| POST           | `/api/evals/{id}/stop`           | 停止运行，返回 `EvalTask`（status=failed）      |
| GET            | `/api/evals/{id}/results`        | `EvalResult[]`（最近一次运行）                  |

使用引擎 `EvalRunner`；裁判模型为该 Agent 的 utility 模型（未配置时用 main），通过线为 6 分（0–10）。

`stop` 取消运行中的任务：`error` 为“评估被中断”，不保存本次结果，之后可重新运行；任务未在运行时返回 400。客户端的 `evals.stop` 是可选方法，未实现时页面不显示停止。

## 会话与推演

保持资源 + 快照 + SSE 事件协议（见 `src/core.ts`）：

| 方法 | 路径                                             | 说明                                                                                      |
| ---- | ------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| GET  | `/api/catalog?scope=`                            | `{agents:[{id,name,avatar}], defaultAgentId, create, createSimulation}`，只含启用的 Agent |
| GET  | `/api/{conversation\|simulation}?scope=&filter=` | `Meta[]`                                                                                  |
| POST | `/api/conversation`                              | `{scope, agentId}` → `Meta`                                                               |
| POST | `/api/simulation`                                | `{scope, definition, id?}` → `Meta`；`definition.agents` 为 Agent ID                      |
| GET  | `/api/{kind}/{id}?scope=[&events=1]`             | 快照或 SSE                                                                                |
| POST | `/api/{kind}/{id}?scope=`                        | 命令                                                                                      |
| POST | `/api/conversation/{id}/attachments?scope=`      | multipart `file` → `Attachment`                                                           |
| GET  | `/api/attachments/{attachmentId}`                | 附件内容                                                                                  |

0.2 新增字段：

- `Meta.parentId: string | null`：分叉来源会话；侧栏据此渲染不限深度的分支树。`Meta.createdAt`。
- `Meta.checkpoints[].messageId?: string`：该切点时最后一条消息 ID，UI 在对应消息下提供「从这里分叉」。
- `Message.attachments?: Attachment[]`：用户消息携带的附件。图片以多模态 `image_base64` 传给引擎；文本类文件抽取为文本片段；其他文件以 `file_ref` 传递。
- `Meta.archived`、`Meta.archivedAt`；命令 `archive` / `unarchive` 连同全部分叉后代一起归档或恢复。示例宿主的 `capabilities.delete` 仅在会话已归档时为 true，未归档会话的 `delete` 命令返回 400。SDK 只按 `capabilities.delete` 显示删除入口，不要求先归档；没有归档流程的宿主可以直接对未归档会话返回 `delete: true`。
- `Meta.capabilities.archive`：任何未运行的可见会话都可归档。
- `fork` 命令：`checkpointId` 必须来自该会话的 `meta.checkpoints`；可以是任意一次运行的切点。引擎（3.3.0）把切点的完整历史（含工具调用与结果）写入分支会话；分支 meta 记录 `forkCheckpointId`，并继承父会话的 `provenance`。
- `Message.parts`：宿主把 `thinking_*`、`tool_call/tool_result`、`sub_agent_*` 事件归并到助手消息的分段中（kind=thinking/tool/agent），工具结果为 JSON 时原样放在 text。

## 工具手动调用 `/api/plugins`

| 方法 | 路径                                       | 说明                                                                                      |
| ---- | ------------------------------------------ | ----------------------------------------------------------------------------------------- |
| POST | `/api/plugins/tool-calls`                  | body `{id?, plugin, tool, arguments, agentId?, config?}`，立即返回 `status=running` 的调用记录；`id` 仅接受路由安全字符 `[A-Za-z0-9._-]`，同一 ID 的相同请求幂等返回 |
| GET  | `/api/plugins/tool-calls/{id}`             | 读取一条调用记录，包括待回复审批和最终结果                                                |
| GET  | `/api/plugins/{plugin}/tools/{tool}/calls` | 该工具最近 20 条记录，新的在前                                                            |
| POST | `/api/plugins/tool-calls/{id}/reply`       | body `{approved}` 或 `{answer}`，回复当前审批或提问                                       |
| POST | `/api/plugins/tool-calls/{id}/stop`        | 通过引擎停止并等待调用结束，返回最终记录                                                  |

指定 `agentId` 时使用该 Agent 的正式实例和 `agent.call_tool`，不能同时传 `config`。不指定 Agent 时只允许 `invocation=standalone`，使用 `host.call_tool`，文件与命令在 `{AXC_DATA}/workspaces/_tools` 执行。所有调用都标记 `initiator=human`，经过与模型调用相同的参数校验、授权、审批、钩子、超时、回执和审计管线，不调用模型。

调用记录保存在独立的 `tool_call` 存储桶，不写入对话 `run` 记录，因此不计入 token 用量、失败分析或蒸馏。记录字段包括 `id/runId/plugin/tool/agentId/arguments/config/workspace/initiator/status/approval/result/createdAt/startedAt/completedAt/durationMs`；`id` 是宿主幂等键，`runId` 是内部生成的 Engine 运行 ID，二者隔离，避免客户端 ID 命中其他运行。`status` 为 `running/succeeded/failed/cancelled/interrupted`，`result` 为 `{runId, toolCallId, toolName, arguments, success, content, error:{code,reason}|null, durationMs, artifacts}`。待回复审批保存在 `approval`，人回复后记录 `decidedBy=human`。宿主重启时将残留运行中记录置为 `interrupted`，并把未回答审批置为 `expired`。历史裁剪只删除已结束记录，运行中调用始终可读取、回复和停止。

工具目录抽屉在策略类和无工具插件之外显示调试区：选择已启用且可用的 Agent（存在 standalone 工具时可选“不指定 Agent”）、功能并填写 JSON/参数表单；运行中可停止，待审批时显示参数、文件改动和核对说明。结果展示状态、耗时、内容、错误与产物；每个工具保留最近 20 条已结束记录并支持回填参数，运行中记录不裁剪。MCP 动态工具在首次调用发现后可继续选择，也支持在发现前输入远端工具名。

完整 Engine 接口假设见 [工具手动调用与引擎接口约定](TOOL_CALLS.zh-CN.md)。

## 人工交互（审批与提问）

宿主始终为 Agent 启用引擎 `human_in_the_loop`（含 `ask_human`），并在每次运行时提供 `InteractionChannel`。审批是否交给人由会话审批模式决定；插件不再由前端开关托管。

- 快照包含 `prompts: Prompt[]`，事件包含 `kind: 'prompt'`（同 id upsert）。
  - `approval`：带 `toolName/arguments/riskLevel/selfChecked`；已自检时还带 `explanation`，文件改动与核对信息分别保留为 `fileChanges/reconciliation`。
  - `question`：模型调用 `ask_human`，带 `question/options`。
- 命令 `{type:'respond', promptId, approved?, answer?}`：approval 用 `approved`，question 用 `answer`。只能回答 `pending` 的提示，回答后 `status='answered'`、`answer` 为回答值。能力位 `capabilities.respond` 在存在待处理提示时为 true。
- 自动放行不触发自检，回复引擎时注明 `decision_source=strategy`。需要人决定的未自检审批不会被展示，宿主回复 `self_check_required=true`，由引擎把本 Agent 的准则作为可纠正工具结果返回；已自检审批连同说明展示。人回复注明 `decision_source=human`，是否接受未自检请求由引擎校验。
- 运行结束（完成 / 停止 / 失败）或宿主重启时，未回答的提示变为 `expired`。

## 运行中发送：排队与插话

- 发送命令的 `mode`：`send`（空闲时）；运行中 `enqueue`（排队到下一轮，默认）、`priority`（排到队首）、`insert`（立即插话，模型下一步读到）。
- 排队消息在快照 `queue` 中，`mode='queue'`、`status='pending'`，可带 `attachments`（无附件时不写该字段）。这一轮正常完成后，宿主用队首消息开启下一轮；失败或被停止时队列暂停，`capabilities.sendQueued` 为真。
- 命令：`{type:'reorderQueue', ids}`（ids 为全部排队消息的新顺序）、`{type:'cancelRequest', requestId}`、`{type:'editQueued', requestId, text}`（原位修改待发送消息，保留 ID、顺序和附件）、`{type:'steerQueued', requestId}`（转为插话，仅文本）、`{type:'sendQueued'}`。能力位 `enqueue`、`priority` 运行中为真，`cancelRequest` 有排队消息时为真，也控制队列编辑。编辑与发送共用会话锁；已发送项拒绝编辑，写入失败保留原项。归档、编辑重发会清除排队消息。
- 插话以 `mode='insert'` 出现在 `queue` 中直到被处理；对话里插话移到模型读到它的位置，之后的回复另起一条消息。

## 审批模式

- `Meta.approvalMode`：`ask`（需要审批：中等及以上风险的工具调用都问你）、`auto`（自动审批，默认：只问危险及以上的调用）、`full`（完全访问：工具调用全部放行，会话授权不再弹窗；你对某个会话的明确拒绝仍然生效）。
- 命令 `{type:'setApprovalMode', approvalMode}`，从下一次审批起生效。能力位 `capabilities.approvalMode` 在可见会话中为真。
- 宿主始终以 `risk_threshold: moderate` 启用引擎审批插件，由会话审批模式决定哪些审批交给用户；自动放行绕过人工交互自检。

## 归档会话摘要

- `POST /api/conversation/{id}/summary?scope=`，body `{model, prompt}`：只对已归档会话可用（`capabilities.summarize`），以 `text/plain` 流式返回摘要，完成后保存到 `Meta.summary {text, model, prompt, createdAt}`。会话未归档、提示词为空、模型不可用或没有可总结内容时返回 400，不开始流式输出。

## 编辑重发

- `Message.runId`：消息所属的运行；`Message.startsRun`：该用户消息开启了这一轮；`Message.rewindable`：引擎能回退到这一轮之前（运行结束后由宿主按 `Agent.can_rewind` 标记）。三者都为真、且 `capabilities.editMessage` 为真时，前端在这条用户消息上显示「编辑」。
- `capabilities.editMessage`：会话未归档、未运行、不是来源页受限的会话。
- 命令 `{type:'editPreview', messageId}` → `{preview:{messages, branches, sessions}}`：删除的消息数、要归档的分支数（含后代）、要归档的派生会话数（含其分支），不做修改。
- 命令 `{type:'editMessage', messageId, requestId, text, attachments}`：
  1. 停止被删轮次里 `session_create` 出的、仍在运行的会话，且不给本会话发通知；
  2. 调用引擎 `rewind_session(session_id, before_run_id)`，失败时报错、快照不变；
  3. 归档从被删部分分叉出的分支、被删轮次派生的会话（`archivedReason='edited'`、`editedFrom={conversationId, messageId}`）；
  4. 撤销被删轮次产生的派发与订阅；删除被编辑消息及之后的消息、执行进度、队列、提示和作废切点；`autoWakeups` 清零；
  5. 以新文本开启新一轮。返回新用户消息事件。
- 事件 `kind:'remove'`，`value: {messages?, activities?, queue?, prompts?: string[]}`：按 id 移除条目。
- 旧数据（没有 `runId`，或产生于 3.3.0 之前的运行）不可编辑。

## 会话操作（sessions 插件）

Agent 运行参数 `runtime.sessionOperations=true` 时，宿主在渲染 `agent.yaml` 时启用引擎 `sessions` 插件（`max_wakeups` 取 `runtime.maxWakeups`；`max_active`、`max_depth`、`allow_create`、`allow_operate`、`cross_agent` 取 Agent 的 `plugins.sessions.config`，未设置时用引擎默认值；Agent 编辑页「运行参数」在打开开关后可设置），授予 `session_read`、`session_operate` 能力，并把 `SessionsService`（`server/services/sessions.py`）挂载为 `sessions.service`。目录仍按引擎 `category` 展示该插件。

- `runtime.maxWakeups`：0–100000，默认 100，0 为不限制。通知新开一轮（start）或送入当前这一轮（inject）都计一次；到达上限后，运行中和空闲时都只写入积压通知（hold）。
- `runtime.maxRounds`：1–100000，默认 500（与引擎 3.3.1 一致）。
- `runtime.sessionGrants: [{target, level}]`：预先授权，用于无人值守的长任务。`target` 为 `'*'`（全部会话）或 Agent ID（该 Agent 的全部会话），`level` 为 `read` 或 `operate`（含读取）。命中时不弹授权提示、不写会话级记录；用户对某个会话的明确拒绝仍然优先；`cross_agent=false` 时仍拒绝其他 Agent 的会话。`target` 指向不存在的 Agent 时保存报错。
- 列表接口返回的会话 meta 用于工具卡片与通知卡片显示目标会话的标题和实时状态（其中有运行中的会话时每 5 秒刷新）。
- 授权提示 `Prompt.kind='session_access'`，字段 `level`（`read`/`operate`）、`targetSessionId`、`targetTitle`、`targetAgentId`、`targetAgentName`、`targetScope`。回答命令 `{type:'respond', promptId, choice}`，`choice` 为 `session`（仅这个会话）、`agent`（该 Agent 的全部会话）或 `deny`。120 秒内未回答视为拒绝；运行结束或重启时仍未回答，返回 `unavailable` 且不记录。
- 授权命令（`capabilities.grants`）：`{type:'listGrants'}` → `{grants:[{id, targetType, targetId, targetTitle, level, decision, reason, createdAt}]}`；`{type:'revokeGrant', grantId}` 删除一条记录，下一次运行生效。
- 完成通知消息：`kind='notice'`、`role='user'`、`actor='后台会话通知'`、`id='notice:{目标会话}:{目标运行}'`（同一运行停止后恢复再结束，第 N 次结束为 `notice:{目标会话}:{目标运行}.N`）、`sourceSessionId`。
- `capabilities.resume`：运行最新检查点里有结果未知的写操作（工具被中途打断）时为 false，引擎拒绝恢复这类运行；用户发新消息继续。达到唤醒上限时 `held=true`，`capabilities.wake` 为真；命令 `{type:'wake'}` 以全部积压通知开启新一轮并清零计数。
- 派发来的用户消息带 `originSessionId`，`actor` 为「会话「发起方标题」」。
- `Meta.provenance {depth, chain, parentSessionId, parentRunId, rootSessionId}`、`Meta.autoWakeups`、`Meta.maxWakeups`（派生字段，取 Agent 配置）、`Meta.forkCheckpointId`、`Meta.archivedReason`、`Meta.editedFrom`。

## Token 用量

- 助手消息 `Message.usage = {inputTokens, outputTokens}`：生成该回复的那次运行的累计用量（引擎 `cost_update` 事件）。
- `Agent.usage = {inputTokens, outputTokens, runs}`：该 Agent 全部对话运行的累计值。
- 宿主对 OpenAI 兼容服务的流式请求带 `stream_options.include_usage=true`。

## 向量检索

知识库新增 `mode: 'WenSuo-BGE' | 'External-Embedding'`，创建时默认 WenSuo-BGE。BGE 模式要求 `embeddingModel=null`；外部模式必须选择宿主有效的 `type=embedding` 模型。模式切换、模型切换、增删文档先真实构建验证，再提交；失败返回明确错误并保留原配置与文档。同一 Agent 的绑定知识库必须具有相同模式及模型。具体资源、重建与迁移边界见 [知识库接入](KNOWLEDGE.zh-CN.md)。

工具消息内容块新增可选 `metadata: Record<string, unknown>`，保留公开引擎事件的产物引用和文件变化等证据，成功与失败均保留；正文仍为 `text`，状态仍由实际结果决定。

## MCP 服务 `/api/mcp`

| 方法           | 路径                 | 说明                                                                     |
| -------------- | -------------------- | ------------------------------------------------------------------------ |
| GET/POST       | `/api/mcp`           | `McpServer[]` / 新建（body `McpInput`）                                  |
| GET/PUT/DELETE | `/api/mcp/{id}`      | 更新时 `env`、`headers` 中值为空字符串的键保留原值；不在 body 中的键删除 |
| POST           | `/api/mcp/{id}/test` | 连接并列出工具 → `McpTest`                                               |

`env`、`headers` 的值加密保存，响应只返回键名。Agent `bindings.mcp` 绑定 MCP 服务后，宿主在渲染 `agent.yaml` 时启用引擎 `mcp` 插件并写入这些服务；目录仍按引擎 `category` 展示该插件。

## 记忆 `/api/memories`

宿主为引擎提供持久化 KV 存储，引擎 `memory` 插件写入的记忆可在这里查看和删除。

| 方法   | 路径                     | 说明                        |
| ------ | ------------------------ | --------------------------- |
| GET    | `/api/memories?agentId=` | `Memory[]`，可按 Agent 过滤 |
| DELETE | `/api/memories/{id}`     | 删除一条记忆                |

## 视频项目 `/api/video`

项目、版本和编辑事务由引擎 `video_project` 定义，协议 `axc.video.edit/1`，补丁为 RFC 6902 JSON Patch。界面与 Agent（`video_editing` 插件工具）提交到同一个编辑服务，共用一条线性撤销历史。命令字段以 `GET /api/video/protocol` 返回的 schema 为准，序列化保留 `from`。

| 方法 | 路径                                             | 说明                                                                     |
| ---- | ------------------------------------------------ | ------------------------------------------------------------------------ |
| GET  | `/api/video/protocol`                            | 引擎协议：项目、命令、回执、状态 schema 与单位约定                       |
| GET  | `/api/video/projects`                            | `{id,title,createdAt}[]`，新的在前                                       |
| POST | `/api/video/projects`                            | `{title}` → 201，首次保存为版本 1                                        |
| GET  | `/api/video/projects/{id}/state`                 | `EditState`：当前版本与 `undo_command_id` / `redo_command_id`            |
| GET  | `/api/video/projects/{id}/history?after=&limit=` | 已提交回执，版本严格大于 `after`；不含普通保存，发现版本缺口时读 `state` |
| POST | `/api/video/projects/{id}/edits`                 | `EditCommand` → `EditReceipt`；`project_id` 必须与路径一致               |
| GET  | `/api/video/projects/{id}/events`                | SSE，每条为任一来源提交的 `EditReceipt`（重放命令会再次推送原回执）      |

错误：版本过期、`test` 失败、同 ID 不同请求 → 409，刷新 `state` 后重新构造命令，不盲目重试；非法补丁或引用 → 400；项目不存在 → 404。响应丢失时重发原命令（同 ID 同内容返回原回执），再读 `state`。客户端只在本地版本等于回执 `base_revision` 时增量应用，否则重读 `state`。

## 分析 `/api/analytics`

数据来自宿主记录的每次对话运行（Agent、任务文本、工具调用及成败、错误、token、耗时、模型），由引擎旁路模块生成报告。查询参数 `agentId`（可选）、`days`（默认 30）。

| 方法 | 路径                      | 说明                                                                                |
| ---- | ------------------------- | ----------------------------------------------------------------------------------- |
| GET  | `/api/analytics/failures` | `FailureReport`（`failure_miner`）                                                  |
| GET  | `/api/analytics/distill`  | `DistillReport`（`distiller`）                                                      |
| GET  | `/api/analytics/cost`     | `CostReport`（`cost_optimizer`，价格来自模型的 `inputPricePer1k/outputPricePer1k`） |

## 评估：人工标注与报告

- `EvalResult` 新增 `inputTokens/outputTokens/manualPassed/note`。任务的通过率按 `manualPassed ?? passed` 计算。
- `PUT /api/evals/{id}/results/{caseId}`，body `EvalReview` → `EvalResult`。
- `GET /api/evals/{id}/report` → `text/markdown` 附件：汇总（引擎 `generate_report`）、逐条结果、人工标注。

## 聊天、推演停止与任务取消

普通聊天的 `stop` 会等待原运行的流消费者完成清理后返回；等待在会话命令锁之外，不阻塞运行尾部处理。尚未登记到引擎的消费者也由宿主取消并收拢。重复停止、停止与关服交叠不会再次打断同一清理；旧停止请求不会覆盖新一轮状态。清理失败保留 `failed` 和实际错误，成功取消为 `cancelled`；停服导致的聊天中断仍为 `interrupted`，重启不自动续跑。`session_stop` 使用相同宿主流程，返回实际停止后的状态。

群聊及主持人推演的 `stop` 会显式取消该次推演提交的引擎任务，通过 `cancel_task(expected_version=None)` 原子提交停止意图，再等待这些任务及其后代的执行清理；取消上层等待协程本身不算停止引擎任务。清理异常返回错误、推演记为失败，不伪装为成功取消。停服与已有停止操作并发时，不重复打断正在进行的清理。

界面的 `cancelled` 表示推演已停止，不表示外部效果已回滚。引擎任务可能仍为 `blocked`，并保存 `outcome_unknown`、`reconciliation_required` 和实际错误；这些记录跨宿主关闭与重启保留，不能据此自动重试或声明效果安全。
