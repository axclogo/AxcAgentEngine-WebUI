# 测试与验收

从仓库根目录运行，先按 README 安装固定依赖并准备真实 BGE 模型。`AXC_PYTHON` 指向该虚拟环境；最终验收不通过 `PYTHONPATH` 引用相邻引擎源码。

```sh
npm run typecheck
npm run lint
npm test
node --test tests/sdk-boundary.test.mjs tests/package-check-version.test.mjs
.venv/bin/python scripts/check_engine_boundary.py
.venv/bin/python -m pytest tests/ -q
npm run build:app
AXC_PYTHON=.venv/bin/python npm run test:browser
AXC_PYTHON=.venv/bin/python npm run test:knowledge
npm run test:package
```

浏览器检查使用 Playwright Chromium；可执行 `npx playwright install chromium`，或用 `AXC_BROWSER_PATH` 指定已安装的浏览器。`test:browser` 默认检查生产构建，`AXC_TEST_MODE=development` 检查保留 StrictMode 的开发入口。`AXC_SHOTS` 指定截图目录；`AXC_TEST_WEB_PORT` / `AXC_TEST_API_PORT` 调整整站验收端口，前端端口须在 `server/origins.py` 的允许列表中。

各脚本创建并保留独立业务数据，路径写入证据目录，不改写正在使用的宿主数据。显式使用 pytest `--basetemp` 时，每轮指定新目录，不重置已有数据。

## 自动检查

| 入口                               | 覆盖内容                                                                                                                                                                                                                                               |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tests/*.test.ts(x)`               | 事件合并、订阅清理、IME、错误反馈、附件取消与重试、队列原位编辑、取回确认、跨会话草稿、慢发送回执、新编辑保护、表单校验与弹窗焦点、Provider 主题/语言、Query 命名空间                                                                                  |
| `tests/test_*.py`                  | 范围与权限、幂等、持久化、分叉、人工审批、插件装配、知识库模式、索引原子更新、资源关闭、取消及重启                                                                                                                                                     |
| `scripts/browser-check.mjs`        | 实际 HTTP 宿主、全部 13 个已接入导航页、Agent 五个页签与自检配置、工具调试/审批/停止/重启后持久化历史、弹窗成功与注入失败、附件对话、分叉、推演/采访/报告、评估（含宿主容器截断时抽屉下拉的鼠标点选、运行中停止）、表格搜索与筛选、JSON 参数/源码往返、队列拖动排序、图谱选择与缩放及关系字段命名、亮暗/375px 窄屏嵌入 |
| `scripts/knowledge-check.mjs`      | 真实 BGE 检索、引用与阅读；真实 HTTP 文档/查询向量；模式与模型切换重建；停服重启及页面模式选择                                                                                                                                                         |
| `scripts/package-check.mjs`        | 打包后干净消费端安装、全部 focused entry、共享 peer、公开类型、ToolCatalog 实际浏览器挂载、tarball 不含 server；指定本地 UIKit 制品时验证复杂 Schema 转换；不安装 React Flow/Dagre 的 RelationGraph + 样式 Vite 7 生产构建                             |
| `tests/sdk-boundary.test.mjs`      | 包版本与 lockfile 依赖归属、逐页 export/entry、根入口无兼容页面导出、Workbench 无管理/插件硬依赖、管理页聚焦客户端契约、Provider 不改 body                                                                                                             |
| `scripts/check_engine_boundary.py` | 服务端、脚本与测试只导入引擎公开门面、插件 host 或 sidecar 包根，不访问引擎私有属性                                                                                                                                                                    |

安装检查默认采用根 `package.json` 的 `devDependencies['@axclogo/uikit']`（当前为正式版 0.14.0）；发布前可用 `AXC_UIKIT_PACKAGE=file:/absolute/package.tgz` 指定待验收制品。脚本从消费端实际安装的 `@axclogo/uikit/package.json` 读取版本，用于 lockfile 一致性断言和验收日志；这个变量只影响测试消费端，不参与运行时装配。版本读取可运行 `node --test tests/package-check-version.test.mjs` 自检，不安装依赖或启动浏览器；SDK 边界可运行 `node --test tests/sdk-boundary.test.mjs`，只读取清单与源码，不构建、不安装。

jsdom 不计算虚拟列表尺寸，`tests/geometry.ts` 只提供宿主测试环境的尺寸桩，卸载后恢复原始 DOM 属性，不进入运行时包。CodeMirror 的 Range 测量桩同样只用于测试；几何布局、颜色和焦点由真实浏览器检查。

## 界面设计验收

采用现有 Semi / UIKit 的工具型界面：管理页按标题、用途、操作、数据组织；短任务使用居中弹窗，长设置在弹窗内分组，窄屏按容器重排。没有增加第二套设计系统、`.semi-*` 样式覆盖或 `!important`。

检查亮暗主题、1920 / 1360 / 768 / 390 / 375 / 320px、680×450 CSS px 的 200% 缩放等效可用空间、长文本、表格局部横向滚动及行操作可达性。单独验证 Tab / Shift+Tab、Esc 关闭与焦点返回、触屏操作；静态边界检查确认组件不读取系统动效设置，浏览器在减少动态效果/强制颜色仿真下做抽样截图。聊天 textarea 不叠加宿主 outline，外层圆角焦点与工具栏键盘焦点均保留。

视觉与行为分别验收：逐页查看标题层级、对齐、密度、文字换行和弹窗边界；自动断言用于确认实际操作可完成。颜色检查只对实际抽样色对负责，不宣称整站 WCAG 认证。设计脚本使用 `--scale off --tailwind off --strict` 复用 Semi 刻度；41 个 CSS/TSX 文件为 0 错误、0 警告，7 个提示均为可选 Agent 头像 emoji。脚本不覆盖动态计算样式、TS 数据对象、真实移动设备或读屏软件。

Semi 2.79 的首次可见 Modal 在开发 StrictMode 下存在 Portal 问题。宿主让编辑弹窗初始隐藏并保持挂载，通过 Semi 的 `visible` 或 UIKit 的 `open` 控制，打开时重置表单数据；没有关闭 StrictMode 或修改依赖源码。

## 知识库与资源归属验收

两种模式统一挂载 `knowledge.index`。默认 WenSuo-BGE 必须使用真实模型；外部模式通过实际 HTTP `/embeddings` 生成文档和查询向量。测试记录请求的模型 ID 与输入；两个外部测试模型 ID 使用同一套真实 BGE 权重，证明路由、调用与重建，不证明不同供应商的检索质量。

覆盖缺模型、错误配置、模型异常、并发查询与更新、取消、重建失败保留原有效索引、关闭失败与再次关闭。支持阅读的索引执行版本绑定的 `knowledge_read`；外部参考索引不伪造原文阅读能力。持久文档在重启后重建索引，宿主先等待使用者退出，再关闭自己拥有的资源。

`tests/test_cancellation_lifecycle.py` 使用执行/清理屏障，验证取消响应等待清理、重复停止、停止与关服两种顺序、流登记前取消、循环体持久化时取消、旧停止请求不覆盖新运行、清理异常不伪装成功。权限事务延迟后实际提交取消，避免用伪造结果代替竞态复现。

## 历史最终候选记录（2026-12-05，非当前功能分支）

- UIKit 0.9.0：提交 `7caba719c090fdc2c421dcf9db92f35a688062c6`，包 SHA-256 `b4d405aa19b49d0187ee32a60def77a3153619863ad2b46d64fce830dd2312b0`。
- 引擎 4.0.0：wheel SHA-256 `ab1e3eb32a09a6d8fd6c815af1a29470ec1772239dc5e85572c8c169b487b8ea`，从宿主虚拟环境 `site-packages` 导入。
- 前端 99 项、Python 181 项及 TypeScript 检查通过；干净 React 18.3.1 / Semi 2.79 消费端安装和 RelationGraph 构建通过。
- 新 UIKit 的开发与生产整站浏览器检查通过；引擎 4.0.0 与 UIKit 0.9.0 的完整生产组合再次通过。最终引擎的真实知识库、HTTP 资源及生命周期验收通过。关闭竞态修复后再次运行宿主 181 项与真实 HTTP 取消、关服、产物及重启检查，结果均通过。
- 10 条同时进入模型流执行的会话批量停止约 0.055 秒；10 条运行中会话的进程关服约 0.262 秒，均低于预先设定的 5 秒。另验收 10 个持久推演任务取消；推演容量仍为 1，不将它描述为 10 个并行执行任务。
- 重启不自动恢复已停止工作；真实失败 shell 的退出码、70 KB 输出与产物引用持久保留，重启后由 `artifact_read` 读取。队列原位编辑、无效输入保留、附件取回不重复上传也经真实 HTTP 核对。
- 浏览器延迟实际发送响应后切换会话，已发送草稿正确清空；用户后续编辑及附件草稿仍保留。

最终格式收尾逐文件核对宿主与引擎 AST、字符串常量不变；行为验收证据继续有效，并补做静态和制品安装检查。宿主 Python 行长不超过 120，函数不超过 50 行。


生成回复和工具请求由确定性模型驱动；向量计算、引擎执行、数据库和网络入口真实运行。这不代表公网 LLM 输出质量或远程供应商计算被强制终止。真实模型验收可对已配置的服务运行 `node scripts/real-check.mjs http://127.0.0.1:5173`，它会创建以「验收」开头的资源，不应混同为本次离线夹具结果。
