# 架构

本文的文件路径（`src/`、`server/`、`tests/` 等）均指[源码仓库](https://github.com/axclogo/AxcAgentEngine-WebUI)，不是 npm 包的目录；npm 包只含编译后的 `dist` 与文档。

## 分层

```
宿主页面 ─┬─ AgentStudio（完整工坊）
          └─ StudioProvider + 单个界面（Workbench / SimulationDetail / *Manager）
                 │
            StudioClient = ConversationClient + SimulationClient + ManagementClient
                  │
             createHttpClient ── server/（示例宿主，不在 SDK tarball 中）── AxcAgentEngine
```

- **SDK 不执行工具、不保存凭据、不启动引擎。** 所有数据经 `StudioClient` 读写；宿主负责鉴权、存储与引擎调用。完整契约由 `ConversationClient`、`SimulationClient`、`ManagementClient` 组合，管理页各自依赖 `ProviderClient`、`AgentManagerClient`、`PluginDebugClient` 等聚焦接口，单页无需实现全部管理 API。
- **`core.ts`**：会话 / 推演的快照 + 事件协议。快照覆盖到自身水位，之后的事件按 `seq` 重放，旧快照不回退。不依赖 React。
- **`state.ts`**：单个资源的订阅生命周期与命令提交锁。
- **管理分区**用 TanStack Query 缓存列表与详情，变更后按 key 失效；界面用 Semi UI 与 `@axclogo/uikit`（表格、抽屉、弹窗、通知、参数编辑器、关系图、对话）；表单用 Semi Form，提交时按 zod 校验（`studio/schema.ts` 同时是 HTTP 协议的类型定义）。
- **`provider.tsx`**：Semi `ConfigProvider`（浮层渲染在根节点内的视口层 `.axc-popup-layer`，与按视口固定的 Semi 弹窗、抽屉同一坐标系，宿主容器的 `overflow` 不会裁剪抽屉或弹窗里的下拉框）、可注入 `locale` 的 `LocaleProvider`、QueryClient。主题由宿主控制；Provider 只标记自身 `data-theme`，不修改 `document.body`。可选的 `toolCatalog` / `modelCatalog` 让对话与归档页面按需消费引擎声明或模型目录，不强迫实现完整管理 API。通知用 UIKit `notify`。
- **包入口**：根入口仅导出完整工坊及公共契约；Workbench、推演和每个管理页都有独立 tsup entry 与 package export。共享查询集中在 `studio/queries.ts`，单页入口不会因 barrel export 或跨页 hook 静态加载全部管理器。
- **React Query**：所有 SDK 键与失效前缀统一位于 `axc-studio` 命名空间，避免复用宿主 QueryClient 时与业务缓存互相覆盖。

## 样式

不用 Tailwind。组件只用 Semi / UIKit；剩余布局写在组件旁的 CSS 文件里，类名以 `axc-` 开头，取值只用 Semi token（`--semi-color-*` 等），因此自动跟随深浅主题。tsup 把这些 CSS 与 `src/styles.css` 一起输出到 `dist/index.css`（包导出 `./styles.css`）；UIKit 各子路径的样式保持为外部引用。样式不做隔离，嵌入页与 SDK 共用 Semi 全局样式。宿主负责 `body[theme-mode]`，SDK 的 `theme` 只作为根节点的视觉提示；在浅色宿主中需要局部暗色时可使用 Provider 添加的 `semi-always-dark`。

## 对话

- UIKit `ChatThread` 负责消息列表、滚动跟随、输入框、IME 与附件；消息、排队与运行状态始终来自宿主快照，插话 / 排队直接作为命令提交给宿主。会话树、分支、会话授权卡、跨会话通知和审批模式选择留在 WebUI，经 ChatThread 的插槽与自定义内容接入。
- 发送失败抛 `MessageNotSentError` 恢复草稿；同内容同附件重试复用 `requestId`，宿主按回执幂等。
- 附件适配器从首帧起存在，上传能力到达前的粘贴会被拒绝而不是丢失。
- 分支：每条完成的助手回复都绑定一个引擎切点（`checkpoints[].messageId`）。开分支用该切点所属的那次运行调用 `fork_run`，子会话记录 `parentId`，侧栏和归档页据此建树。

## 示例宿主（server/）

- `routers/` 只做 HTTP 解析与校验，`services/` 承担业务；`resources.py` 管理会话、推演与手动工具调用，其余各管一个分区。
- SQLite 是权威状态；引擎的会话消息与检查点也存在同一数据库。
- Agent 定义渲染成 agent.yaml 交给 `Engine.load_agent_template`；定义或其绑定资源变化后，下次使用时重建实例。
- 技能按 Agent 软链到专属目录作为 skill 插件的 `paths`；知识库由宿主构建 WenSuo-BGE 或 External-Embedding 索引，通过 `knowledge.index` 挂载；图谱用持久化的 `GraphStore` 挂载为 `graph.store`，管理页与 Agent 共用同一份数据。
- 插件与工具显示名、能力风险及前置依赖由固定的引擎公开契约声明提供；`services/agents.py` 将声明映射到 `/api/plugins`，前端工具卡片读取其 `tools[].displayName`。前置依赖使用引擎计算的完整闭包，WebUI 负责标签、一起开启/关闭的确认与状态更新，不维护工具名或能力表。
- 能力授权保存在 Agent 的 `capabilityGrants: {插件名: [能力名]}`。safe 随启用自动授予；编辑器在插件刚开启时默认勾选 moderate，用户可取消；dangerous 需手动勾选。后端校验声明并仅汇总启用插件的有效授权到 `runtime.allowed_capabilities`。未声明能力返回 400（`插件 X 没有声明能力：c`），不静默忽略。工具调用风险和能力风险各有声明，审批模式独立于能力授权。
- `models.py` 的 `ProviderClient` 通过公开 `LLMConfig` 配置提供商请求参数，并补齐回放 `tool_calls` 的 `type`，不覆盖引擎私有请求方法。
- 分叉：引擎 3.3.0 的 `fork_run` 同时写入分支会话的历史（含工具调用与结果）；宿主只负责分支树、`forkCheckpointId` 和来源链。
- 编辑重发：每条消息记录 `runId`。编辑时按 run 计算影响范围，用引擎 `rewind_session(before_run_id)` 回退会话历史；宿主删除对应消息与切点，归档受影响的分支和派生会话，再重新发送。

- 人工交互：宿主在渲染 agent.yaml 时始终启用 `human_in_the_loop` 插件，并为每次运行提供审批通道；审批模式决定自动放行还是交给人，开启自检时未自检请求先退回 Agent。待处理提示随快照与事件下发，回答后插件继续执行。
- 会话操作（`services/sessions.py`，契约见引擎 `docs/SESSIONS.md`）：
  - `SessionsService` 实现引擎 `SessionService` 的 7 个方法。存储：`session_grant`（授权）、`session_watch`（订阅）、`session_dispatch`（派发：哪个会话的哪一轮把任务送进了哪次运行）、`run_provenance`（每次运行开始时的来源链）。
  - 来源链：派发时子来源链为「发起方本轮的 depth+1、chain+[发起方]」。`session_create` 新建的会话把它存进会话 meta；发给已有空闲会话只影响那一轮。每次 `stream`/`resume_stream`/`fork_run` 都在 metadata 注入 `session_provenance={depth, chain}`、`session_title`、`turn_origin`；resume 取该运行记录的来源链。
  - 上级集合：本轮 chain，加上往本轮里送过 live input 的发起方及其 chain。引擎拦截 chain；宿主在每个方法里复核整个集合。
  - 授权：先查记录与调用方 Agent 的预先授权（`runtime.sessionGrants`；任何明确拒绝优先；拒绝读取会阻断操作；操作授权包含读取），没有记录时通过 `PromptChannel` 的宿主提示询问用户。宿主提示自己持有 future，不经过引擎审批队列；只开会话操作时不把审批队列交给引擎。
  - `max_active`：全局派发锁内统计发起方派发且仍在运行的会话数，达到上限直接拒绝，不排队。
  - 完成通知：运行结束（完成、停止、失败）后，给本轮的派发方和订阅方投递通知，文案、幂等 id 和投递方式由引擎 `notices` 模块决定（`start` 开新一轮、`inject` 作为 live input，两者都计一次唤醒；`hold` 只写记录、`drop` 丢弃）。`interrupted` 不通知；编辑时被停止的运行不通知被编辑的会话。终态先持久化再投递，关闭期间结束的运行在启动时补发（通知 id 幂等）。旧运行收尾时只写属于自己的状态和切点，不影响已经开始的新一轮；收尾阶段被取消的运行保留终态，由启动时补发通知。运行中的发起方 60 秒内仍不能接收通知时，投递直接报错、不标记已通知，下次启动补发。编辑的影响范围包含派生会话再新建出的会话（任意层）。用户亲自发消息、点「继续」、编辑时清零唤醒计数，并把积压通知带进新的一轮。
- 工具产物：公开 `ArtifactStore` 由宿主 SQLite 实现，原始字节与引用原子保存，重启可读；借用的源文件只存引用，不接管删除。默认不设缓存过期，关闭顺序见 [知识库与资源归属](KNOWLEDGE.zh-CN.md)。
- 排队与插话：排队消息由宿主保存在会话快照中，一轮正常完成后按顺序开启下一轮，不经过引擎；插话走引擎 live input，回复在模型读到插话时切分。
- 回执仅去重 `send / interview / editMessage`；取消与转插话命令中的 `requestId` 指向队列项。分支快照的 seq 从已复制消息最大 order 起步，保证后续消息排在历史之后。
- 审批模式：引擎人工审批插件以中等风险为阈值提交全部审批，宿主按会话的审批模式自动放行或交给用户；完全访问同时跳过会话授权弹窗，但不覆盖用户的明确拒绝。
- 协议契约：`tests/test_contract.py` 把宿主各状态下的快照和事件交给 `scripts/validate-snapshots.ts`，用前端的 zod schema 校验，避免前后端字段格式不一致导致页面无法打开。
- 运行记录（`services/runs.py`）是 token 累计、失败分析、经验蒸馏、成本分析的唯一数据来源；工具成败取自引擎审计回调（`tool_result` 事件本身不带成败）。
- 记忆：宿主给引擎提供 SQLite 版 KV 存储，记忆插件的数据因此持久化并可在「记忆」页查看。
- MCP：服务的环境变量和请求头值加密保存；写入 agent.yaml 时显示为 `••••`，真实值只通过实例化覆盖传给引擎。

## 已知限制

- 引擎任务运行时：推演每次发言与 Agent 委派都以任务运行。宿主只提供任务存储（SQLite）、产物目录和推演发言格式验收器（`server/services/task_runtime.py`），没有独立的任务页面与接口。
- `builtin_tools` 的能力授权不等于工具加载；shell 需在插件的 `load` 配置中启用。宿主现已提供 `runtime.workspace={data}/workspaces/{agentId}`，实例化时创建、重载保留、删除 Agent 时清理。独立工作目录不提供操作系统级沙箱隔离。
- 非文本、非图片附件以文字说明（文件名、类型、大小）传给模型；引擎的 `file_ref` 会原样转发给模型，OpenAI 兼容接口不接受。
- 评估在真实模型下使用引擎 `LLMJudge`；它在无法解析裁判输出时返回 0.5 分（即 5 分，判为不及格），这一行为来自引擎。
- 推演暂停是在事件边界停止消费，当前模型调用会完成；服务重启后未结束的推演标记为失败，不可恢复。
- 引擎记忆插件默认只保留 50 字以上的事实（`min_content_length`），中文对话里提取出的事实大多更短，需要在插件配置里调小。
- 引擎分叉后，分支运行停在切点。示例宿主把新分支的状态记为 `forked`（界面显示「待继续」），与用户停止的 `cancelled` 区分；分支提供「恢复运行」从切点继续，也可直接发消息。
