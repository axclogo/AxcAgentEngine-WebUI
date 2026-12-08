# TODO

职责划分：引擎声明数据、执行操作；WebUI 只展示和发起操作，不读工作目录、不自己算差异、不推测状态。

## 一、引擎新版接入（基本完成）

现状：服务端只用引擎公开接口（主门面、各插件 `host.py`、sidecar 包根）。执行策略按插件声明 `category == 'strategy'` 读取，需要 `program.executor` 的策略挂载 `LocalPythonProgramExecutor`。已切到的新契约：`list_tasks`、`agent_resolver`、`is_run_active`、`validate_agent_config`、`MessageDeliveryError.code`、`ModelCallContext.purpose`、审批 `risk_level` 必填。"工程任务"已删除，任务运行时只为推演发言和 Agent 委派保留。后端 149 通过；前端 76 通过、2 失败（Semi 试点，随迁移重写）。
剩余：

1. Agent 委派（collaboration 插件）没有端到端测试；做"代码"模式时补。
2. 边界检查只剩 1 处：`server/models.py` 的 `TASK_PROMPT_PREFIX`，等引擎需求（二.1）。
3. 完整验收：浏览器检查、真实模型对话与推演（等你在「模型」页加回提供商）；审批三档（只用 `echo hi`、`ls`）。
4. 引擎发版后：`server/requirements.txt` 改为发布版本 `axc-agent-engine[api,mcp,video-editing]`，用 uv 替换本地 editable 安装，README 同步。
5. 模型调用用途已传到适配器，按用途统计成本未做（新功能，需要时再做）。

## 二、给引擎的需求

已交付并验收：根任务核对、原异常保留、worker 失败隔离、任务列表、运行活跃查询、投递失败原因码、异步 Agent 解析器、静态配置校验、插件类别与资源要求、模型调用用途、审批风险必填、文本校验拆分、测试不写仓库。WebUI 已切到这些接口。
待提：

1. 任务运行的模型调用没有独立用途，也不带任务 ID，`ModelCallContext.purpose` 与普通对话同为 conversation。确定性夹具只能解析内部 `TASK_PROMPT_PREFIX` 拿任务契约（`server/models.py`，边界检查唯一违规）。期望任务尝试、任务分解各有用途，并带上 task_id，夹具即可经 `host.tasks.get_task` 读公开记录。

## 三、Semi UI + AxcUIKit 迁移（代码完成，待浏览器验收）

已定：全部换成 Semi；表单 Semi Form，UIKit 有的优先 UIKit；zod 只在数据契约边界；React 18；包名 `@axclogo/*`；样式不隔离（嵌入页共用 Semi 全局样式）；不用 Tailwind；图标 semi-icons；图谱 RelationGraph。
现状：所有页面、工作台（UIKit ChatThread）、推演改完；`src/ui`、`src/lib` 删除；移除 Tailwind、PostCSS、radix-ui、cmdk、sonner、lucide、class-variance-authority、clsx、tailwind-merge、react-hook-form、@hookform/resolvers、react-dropzone、@assistant-ui/react、streamdown；加 mermaid（对话里的 Mermaid 图）。组件 CSS 放在组件旁，只用 Semi token，tsup 输出 `dist/index.css`。前端 78 测试、typecheck、prettier、`build:app` 通过。
剩余：

1. UIKit 本地 HEAD `03e1271` 及之前 13 个提交推到 GitHub 后，依赖改成 `github:axclogo/AxcUIKit-TypeScript#<commit>`；之后 `test:package` 才能跑（现在指向 /tmp 里的本地包，打包测试找不到）。
2. 浏览器亮暗检查：Playwright 浏览器下载中断，需重装；`scripts/browser-check.mjs`、`real-check.mjs` 的选择器按新界面改。
3. 视觉核对：尺寸改为 Semi 默认（原来是 Tailwind 的 90%）；各页动作按钮位置有调整（新建按钮进表格工具栏、行操作分为常用按钮加「更多」）。
4. 文案随 UIKit 变化：审批「批准」（原「允许」）、提问「发送」（原「回答」）、「创建分支」（原「从这里开分支」）、用量「输入 1.2k · 输出 56」、编辑改为消息内编辑并确认「重新发送」。
5. 队列「编辑」原来把文本放回输入框；ChatThread 不能从外部设置输入框内容，现在是取消该项再按编辑后的文本重新排队。
6. 待做功能（UIKit 组件已具备）：文件改动差异预览（工具卡片和审批卡片里用 DiffViewer 只读显示，按 `produces_file_changes` 判断，注明 shell 的改动不在差异里，整体批准 / 拒绝）；上下文压缩（消息流里「上下文已压缩」分隔线可展开摘要，「压缩上下文」按钮，运行中或未加载 compress 插件时置灰）。并发工具调用分组已由 ChatThread 自带。

## 四、给 UIKit 的需求（接入中发现）

1. `graph` 子路径即使只用 RelationGraph 也会引入 GraphWorkbench 分块，`@xyflow/react`、`@dagrejs/dagre` 实际变成必装（WebUI 先装上）。
2. `Dialog` 没有只读信息模式（只要一个「关闭」）。

- ChatComposer：Semi 无边框 TextArea 悬停、聚焦时仍画边框和底色，和输入区外框叠成两层框（WebUI 在 `workbench.css` 临时覆盖，UIKit 修后删除）。

3. `notify` 不能带操作按钮（归档页「已恢复…去对话」改用 Semi Toast）。
4. `Drawer` 没有描述（副标题）属性。
5. ChatThread：不能从外部设置输入框内容；不透传 `placeholder`，输入框没有 `aria-label`；输入栏没有放控件的插槽（审批模式只能放在输入框上方）；确认卡片没有可访问的区域和名称，没有三选一类型（会话授权：拒绝 / 本 Agent / 本会话）；Esc 不能取消消息内编辑；内容块没有 `data-part-id`；`toolLabel` 映射后看不到原工具名；不能按消息隐藏发送者名称；Markdown 不解析链接引用定义。
6. ChatThread 的 `loadArtifact` 需要产物 id / 类型 / URL；宿主产物现在只有文本（WebUI 侧缺口，做产物下载接口时一并处理）。

## 五、工坊自管理插件（Agent 自制技能、知识库、Agent）

WebUI 自己写的引擎插件，注册进 WebUI 插件注册表，工具直接调用现有服务层；默认关闭；只能自制技能（含脚本）、知识库、Agent，不允许自制引擎插件，MCP 不做；自建技能所有 Agent 共用；不做历史版本和撤销，只记录来源并在界面标"由 Agent 创建"；技能本轮经 reload_skills 生效，Agent 与配置下次运行生效。

规则全部是插件配置项，风险由配置的人承担：
| 配置项 | 含义 | 默认 |
|---|---|---|
| `skills` / `knowledge` / `agents` | 允许维护的资源类型 | 全开 |
| `quota` | 每类资源上限 | 255 |
| `no_privilege_escalation` | 创建或修改出的资源，能力不超过创建者 | 开 |
| `own_only` | 只能修改自己创建的资源 | 开 |
| `protect_user_agents` | 不能修改用户手动建的 Agent | 开 |
| `protect_self` | 不能修改自己的配置 | 开 |
| `configured_models_only` | 新建 Agent 的模型只能从已配置提供商中选 | 开 |
| `scripts_dangerous` | Agent 写的技能脚本执行按危险操作审批 | 开 |
| `mark_knowledge_source` | 写入知识库的内容标注来源，检索结果带"由 Agent 写入" | 开 |

## 六、接入 RavenSystem（WebUI 替换其 agent 微服务页面）

硬冲突：Raven 锁定引擎 2.3.2；禁止在线 SQLite；接口约定 `{code,msg,data}`、对话走 WebSocket；前端第三方依赖只能用 Raven 主站 `web/package.json` 锁定的版本。页面挂载：manifest 声明页面，构建期收集 `microservices/*/web/**/*.tsx`，一页一个 export，菜单与权限由 manifest 管。

需要你定：

1. 后端：A WebUI 的 FastAPI 替换 agent 服务（基本重写 server/）；B 保留 agent 服务，WebUI 只出前端，Raven 写 StudioClient 适配层（建议 B）。
2. Raven 引擎升级到 3.4.x，`RavenLLMHubProvider` 与 Raven 自有插件跟着迁移。
3. 权威存储：`raven_agent` MySQL、llm_hub、file_asset、content_center。
4. WebUI 独有功能是否进平台：MCP、记忆、归档、分支、人工审批、分析（自制技能脚本、代码模式与 Raven"不在本地执行代码"冲突）。
5. 前端依赖加进 Raven 主站，react-query 版本对齐。
6. `AgentStudio` 拆成一页一个 export，菜单 code 沿用 `agent_*_view`。
7. 聊天统一用 UIKit chat，Raven 的 `AIConversation` 规则随之改。
8. 保留对外接口 `conversation_shortcut`、`agent_shortcut`。

WebUI 侧准备：SDK 只通过注入的 client 访问网络；按页面导出组件；主题跟随 `body[theme-mode]`；页面内部管理滚动。

## 七、工作模式

侧边菜单按工作模式组织：对话、视频、代码、游戏、推演、归档、评估、分析。每个模式对应一个业务域（sessions 插件里会话的业务域：Agent 创建、读取会话限定在同一业务域），装载不同的插件组合。所有实现按引擎提供的方式调用，不自建。
初步对应：对话 = 现有通用插件；视频 = 引擎 `video/*`、`media/*`（见八）；代码 = CodeAct / PTC、`general/development/app_*`；游戏 = 引擎 `game/*`；推演 = 现有推演。
引擎事实：视频、媒体、游戏插件都声明会话不可分叉（共享项目在会话之外），装了它们的会话没有「从这里分叉」。对话演示 Agent 因此不开视频插件。
已定：Agent 属于一个模式（A）——模式只列自己的 Agent，装自己的插件，会话在自己的业务域内。
菜单已按「对话、视频、代码、游戏、推演、归档、评估、分析」排好；视频、代码、游戏暂时只显示「尚未接入」。
待做：Agent 增加所属模式字段，各模式页面按模式过滤 Agent 与会话；菜单之后再定细节。

## 八、视频工作模式（引擎 codex/video-workbench-experiment @ 65e260d）

上半 Twick 编辑器，下半 Agent 聊天；人和 Agent 操作同一份项目，共用编辑服务和撤销历史。
已完成（后端，确定性模型）：

- `server/services/video.py`：宿主持有 `SQLiteProjectStore`（`{data}/video/projects.db`），挂载 `project_plugin` 与 `project_editing_plugin`；编辑端口包一层，任何来源（界面或 Agent 工具）提交的回执都推给订阅者。引擎关闭后再关存储。注册 `VideoEditingPlugin`，读写能力由 Agent 配置显式授予。
- `/api/video`：`protocol`、项目列表与创建（`save(project, 0)`）、`state`、`history`、`edits`（`axc.video.edit/1` 命令，按引擎契约校验）、`events`（SSE 回执）。引擎 `StateConflictError` → 409、`NotFoundError` → 404。
- `tests/test_video.py` 覆盖验收 1（Agent 工具编辑进共享历史并推送）、2（5–12 秒静音放 V2 第 20 秒，时长 27）、3（批量部分非法整体不写）、4（撤销重做、不越过后来的人工修改、新 apply 清 redo）、5（冲突、重放原回执、同 ID 不同请求、响应丢失重发）、6（重启后项目、回执、撤销恢复）。
  发现：`SQLiteProjectStore` 的连接绑定打开它的线程（文档未写），宿主在首次使用时于服务线程打开。可作为引擎文档补充提出。
  待做：

1. 前端（等 UIKit）：视频模式入口；`client.video`；Twick 适配器（先核对实际安装版本、许可证、与 React 18 / Semi 的兼容，再写 Project ↔ Twick 映射、拖拽结束提交一条命令、回执按 base_revision 增量应用否则重读、断线重连后重发原命令再读状态、无法映射的功能明确提示）；字段适配说明文档。
2. 素材：导入与归档（`media_assets`），播放 URL 由宿主映射，历史版本引用的素材不清理。
3. 处理与制作：`media_processing`、`media_transforms`、`video_production`（固定项目版本后制作）、`media_review`；本机 ffmpeg。验收 7（真实预览与输出的时长、轨道、音频）。
4. 生成：只注册 `MediaGenerationPlugin`，同一个 `GenerationService` 挂 `generation_plugin` 与 `generation_batches_plugin`；预算授权只由宿主 `authorize` / `authorize_batch` 完成，界面需要授权入口。验收 9（报价不扣费、授权后才提交、未知状态不重复提交）。需要你定：接哪家生成服务、预算从哪里授权。
5. `media_workflow`、`video_creative` 按需装配。
6. 验收 8（取消后已提交结果保留、资源释放），真实供应商验证，Twick 浏览器联调。三种验收分别说明覆盖范围。

## 九、提交

- 一、三的验收通过后整批提交并推送 `main`，不 force push。
- 当前未提交：会话操作后续修复、消息队列、审批模式、归档摘要、插件声明接入、输入框重新聚焦、交互通道、引擎新版接入、删除工程任务、Semi 试点、视频后端。

## 暂缓（你已确认以后再做）

- 长函数（`execute`、`run_chat`）、2 条旧 ruff 警告、前端覆盖率阈值。
