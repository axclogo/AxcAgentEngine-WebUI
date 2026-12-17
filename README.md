# Axc Agent Studio

基于 [AxcAgentEngine](https://github.com/axclogo/AxcAgentEngine) 的 Agent 工坊：一个可独立运行的应用，同时也是一套可嵌入其他业务页面的 React SDK。

功能：

- **对话**：多轮对话、附件（拖入 / 粘贴 / 选择）、思考与工具调用分段展示、运行中插话 / 排队、停止与恢复、从任意回复开分支（分支树不限深度）、归档。
- **归档**：按 Agent 分组的分叉树，只读预览、恢复（连同分支）、永久删除。会话须先归档才能删除。
- **推演**：十种模式（群聊、主持调度、辩论、红蓝对抗、讨论、访谈、社会模拟、复盘、逆向推演、沙盘），按轮次阅读过程，采访，生成报告。
- **评估**：用例管理，用 Agent 的辅助模型当裁判打分（0–10，6 分及格），人工复核改判，导出 Markdown 报告。
- **人工交互**：开启「人工审批」后，高风险工具调用要你确认，Agent 也能用 ask_human 向你提问，在对话里直接回答。
- **用量与分析**：每条回复显示 token 用量，Agent 列表显示累计；「分析」页用引擎的失败分析、经验蒸馏、成本分析模块生成报告（成本按模型的每千 token 价格估算）。
- **Agent**：提示词、推理策略、三个模型槽位（主 / 辅助 / 视觉，按「提供商 → 模型」级联选择）、运行参数、引擎插件配置（按插件自带的 config_schema 生成表单）、绑定技能 / 知识库 / 图谱 / MCP 服务，YAML 校验与导出。
- **模型**：OpenAI 兼容提供商，API Key 在服务端加密存储，页面只显示掩码；可测试连接并导入远端模型列表。
- **Skills / 知识库 / 图谱 / MCP 服务 / 记忆 / 工具目录**：SKILL.md 编辑与导入；文档上传，默认 WenSuo-BGE 或显式选择 External-Embedding；实体关系画布与 JSONL 导入；MCP Server（本地命令或 HTTP）管理与连通测试，密钥只写不读；查看和删除 Agent 记下的记忆；引擎插件及配置项一览。

| 对话（分支树、工具调用）                    | 归档                                     | 推演报告                                        |
| ------------------------------------------- | ---------------------------------------- | ----------------------------------------------- |
| ![对话](docs/screenshots/chat.png)          | ![归档](docs/screenshots/archive.png)    | ![推演](docs/screenshots/simulation-report.png) |
| **Agent 模型级联**                          | **模型提供商**                           | **图谱**                                        |
| ![Agent](docs/screenshots/agent-models.png) | ![提供商](docs/screenshots/provider.png) | ![图谱](docs/screenshots/graph.png)             |

## 发布与安装包

`@axclogo/agent-workbench` 发布到 npm，安装使用 `npm install @axclogo/agent-workbench@0.5.0`。源码仓库不创建 GitHub Release；发布前完成构建、测试和打包检查。

## 目录

以下是[源码仓库](https://github.com/axclogo/AxcAgentEngine-WebUI)的目录。npm 包只含 `dist`、文档与嵌入示例；`server/` 参考宿主实现只在源码仓库中。
```
app/        独立应用入口（工坊、嵌入示例、富文本回归页）
src/        SDK 源码
  core.ts       会话 / 推演协议、快照与事件合并（无 React 依赖）
  client.ts     聚焦页面契约、ManagementClient 组合与默认 HTTP 实现
  provider.tsx  StudioProvider：Semi 主题与语言、数据缓存
  studio.tsx    AgentStudio：完整工坊（导航 + 各分区）
  workbench.tsx 对话工作台（整页与窄抽屉共用）
  simulation-view.tsx 推演列表 / 表单 / 详情
  studio/       管理分区：agents、providers、skills、knowledge、graphs、mcp、memory、tools、evals、analytics、archive
  select.tsx    基于 Semi Select 的可搜索单选 / 多选
  styles.css    SDK 基础样式（只用 Semi token）；各组件的 CSS 放在组件旁
server/     示例宿主（FastAPI + SQLite），直接使用引擎公开 API
  routers/      HTTP 路由
  services/     业务逻辑：会话与推演、人工交互、运行记录、Agent、提供商、技能、知识库、图谱、MCP、记忆、评估、分析、示例数据
examples/   嵌入示例（专题抽屉、独立推演详情）
tests/      前端（vitest）与服务端（pytest）测试
scripts/    浏览器端到端检查、真实模型验收、打包检查
docs/       协议与架构说明
```

## 启动

需要 Node 22.18+ 和 Python 3.11+。引擎固定为 PyPI 正式版 `axc-agent-engine==4.0.3`，按 requirements 安装，不依赖相邻源码仓库。本地验收使用 Python 3.13。Python 依赖统一用 [uv](https://docs.astral.sh/uv/) 安装：

```sh
npm ci
uv venv .venv --python 3.13
uv pip install --python .venv/bin/python -r server/requirements.txt
.venv/bin/ws models download
```

启动服务端与前端（两个终端）：

```sh
AXC_DATA=./data .venv/bin/python -m uvicorn server.app:app --host 127.0.0.1 --port 8765
npm run dev        # http://127.0.0.1:5173 ，嵌入示例 /embed.html
```

首次启动会生成示例 Agent、技能、知识库和图谱（`AXC_SEED=0` 关闭），示例知识库也需要真实 BGE。旧知识库数据须先停服并按[知识库接入](docs/KNOWLEDGE.zh-CN.md)迁移。在「模型」里添加提供商，在「Agent」里选好主模型即可对话。环境变量见 `server/.env.example`：

- `AXC_MODEL_MODE=openai`（默认）：每个 Agent 使用界面里配置的模型。`fixture`：所有 Agent 用确定性的离线模型，供测试。
- `AXC_SECRET_KEY`：加密 API Key 的 Fernet 密钥；未设置时生成 `$AXC_DATA/secret.key`（权限 0600）。

## 宿主界面设计

UIKit 以 `0.14.0` 开发与验收，宿主可使用任意 0.14.x 补丁版本；继续使用 Semi 2.79.0；完整草稿和队列取回使用新版公开接口；队列编辑保留原项 ID、顺序与附件，跨会话保留当前工作台内的文字和附件草稿。宿主负责业务字段、数据状态和页面组合，通用控件、浮层、表格与聊天交互由 Semi / UIKit 提供；样式不覆盖组件库内部类名。

- 管理页以标题 → 用途说明 → 操作与筛选 → 数据为阅读顺序，标题与正文统一对齐；同一任务区域优先突出一个主操作。
- 使用现有 Semi 字体、颜色和圆角变量；页面标题 20px、正文 14px、辅助信息 12px。保留用户选择的 Agent 头像，不把头像当成功能图标。
- 表单按可用宽度重排，模型配置的二维网格只在局部横向滚动；Agent、模型、Skills、MCP 与推演的编辑使用定宽居中弹窗，查看上下文的详情保留抽屉。Agent 的运行参数按执行、超时、会话协作分组，权限逐行排列。
- 区分无数据、筛选无结果和加载失败，提供清除筛选或重试；合法的 0 值不显示为缺失。长文本可在详情查看，分析样例与会话通知允许完整换行。
- 宿主行操作在触屏下常显，动效由宿主与组件属性显式控制，不读取系统减少动态效果设置；校验错误关联到字段，异步创建共用防重复提交入口。

## 作为 SDK 使用

```tsx
import { AgentStudio } from '@axclogo/agent-workbench';
import { createHttpClient } from '@axclogo/agent-workbench/client';
import '@axclogo/agent-workbench/styles.css';

const client = createHttpClient({ base: '/api', headers: () => ({ Authorization: `Bearer ${token}` }) });

<AgentStudio client={client} theme="light" sections={['chat', 'archive', 'agents', 'models']} />;
```

导航默认收起，仅展示已接入的功能；`sections` 按传入顺序显示。Agent、模型、Skills、MCP、推演新建与编辑使用居中弹窗；独立嵌入 `SimulationForm` 时由宿主提供容器标题。`StudioProvider` 自带全高根布局，宿主容器须有明确高度。

根入口用于完整工坊及公共契约；单个页面从同名子路径导入，不会静态加载全部管理页：

```tsx
import { StudioProvider } from '@axclogo/agent-workbench/provider';
import { Workbench } from '@axclogo/agent-workbench/workbench';
import { SimulationDetail } from '@axclogo/agent-workbench/simulation';

<StudioProvider client={client} Link={BusinessLink}>
  <Workbench
    scope={{ key: 'topic:1', shortcut: { shortcut_key: 'example.topic', context: { topic_id: 1 } } }}
  />
</StudioProvider>;
```

`Link` 只接收通过 `safeHref` 的网址；`raven-ref:` 这类自定义协议链接要通过 `protocolLinks` 注册，否则只显示文字。键为不含冒号的小写协议名，组件收到原始 `href`，须自行校验实体与权限，拒绝时返回 `children`。请在模块级定义该对象，保持引用稳定。对话、归档与推演消息都会使用它：
```tsx
const protocolLinks: ProtocolLinks = { 'raven-ref': EntityLink }; // ProtocolLinks 从 markdown 子路径导入
<StudioProvider client={client} Link={BusinessLink} protocolLinks={protocolLinks}>
```
其他独立入口为 `agents`、`providers`、`skills`、`knowledge`、`graphs`、`tools`、`evals`、`archive`、`analytics`、`mcp`、`memory`、`markdown`、`schema` 和 `nav`。根入口不再导出这些页面，避免兼容导出把完整依赖图重新带回单页应用。

- 宿主按页面实现最小契约即可：`ConversationClient`（Workbench / Archive）、`SimulationClient`（推演），或 `ProviderClient`、`SkillClient`、`KnowledgeManagerClient`、`GraphClient`、`EvalManagerClient`、`McpClient`、`MemoryManagerClient`、`AnalyticsManagerClient`、`AgentManagerClient`、`ToolCatalogClient` 等聚焦管理接口；完整工坊使用组合后的 `StudioClient`。类型分别从 `core` 与 `client` 子路径导入，zod schema 从 `schema` 子路径导入，协议见 [docs/API.zh-CN.md](docs/API.zh-CN.md)。
- Workbench 不导入 AgentEditor，也不要求插件目录。需要 Agent 管理时由宿主通过 `renderAgentActions` 注入；需要引擎工具显示名与会话工具声明时，通过 `StudioProvider` 的可选 `toolCatalog` 注入；归档摘要需要模型选择时注入 `modelCatalog`。完整工坊会组合这些能力，独立对话页可以完全不实现管理 API。
- 运行环境为 Node ≥ 22.18、React 18.3 与 React DOM 18，不支持 React 19。Semi UI / Semi Icons 固定 `2.79.0`；`@axclogo/uikit ^0.14.0`（兼容 0.14.x 补丁版本）、`@tanstack/react-query` 及关系图依赖 `@antv/g6 ^5.1.1` 是 peer 依赖，由宿主安装一份，与宿主共用；`mermaid ^12.4.1` 可选，用于对话中的 Mermaid 图。
- 关系图从 `@axclogo/uikit/graph/relation` 导入，本项目不使用 GraphWorkbench，无需安装 `@xyflow/react 12.11.1`、`@dagrejs/dagre 3.1.4` 或 `@axclogo/eval`。条件模拟函数由宿主按需注入。
- 界面基于 Semi UI 2.79.0 与 `@axclogo/uikit`。宿主引入一次 `@douyinfe/semi-ui/dist/css/semi.min.css` 和 `@axclogo/agent-workbench/styles.css`；各 SDK 入口自行引入所使用包的样式。主题由宿主控制：宿主负责设置或移除 `body[theme-mode="dark"]`，Provider 只设置自身 `data-theme`，绝不修改 `document.body`；`locale` 属性可注入 Semi Locale，默认中文，同样不安装全局语言。SDK 不提供自己的样式变量，外观通过 Semi 主题与组件 props 调整；宿主不覆盖 `.axc-*` / `.semi-*` 内部类。
- React Query 缓存统一位于 `axc-studio` 命名空间；宿主复用 QueryClient 时不会与业务键或旧版 SDK 键互相失效。
- `exportUrl`、`documentUrl`、`reportUrl` 返回普通 URL，不携带 `HttpClientOptions.headers`；仅使用 Cookie 鉴权的宿主可直接打开，Bearer 鉴权宿主应通过自己的受控下载入口转发。
- SDK tarball 只包含 `dist`、文档与嵌入示例，不包含 `server/` Python 宿主、依赖清单或环境配置。
- 组件按自身容器宽度响应，窄抽屉里会把会话列表收成可打开的面板。
- 下拉框、气泡等浮层渲染在根节点内的视口层，与 SDK 的抽屉和弹窗一样按视口定位；宿主容器设置 `overflow: hidden` 也不会裁掉它们。宿主若给 SDK 的祖先元素设置 `transform`，按 CSS 规则这些视口定位会改为相对该元素。

## 测试

见 [docs/TESTING.zh-CN.md](docs/TESTING.zh-CN.md)。

知识库默认使用真实 WenSuo-BGE，也可选择外部向量模型。模型准备、索引生命周期和旧数据迁移见 [知识库接入](docs/KNOWLEDGE.zh-CN.md)。
