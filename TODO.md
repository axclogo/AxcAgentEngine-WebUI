# TODO

职责划分：引擎声明数据、执行操作；WebUI 只展示和发起操作，不读工作目录、不自己算差异、不推测状态。

## 待开发（等引擎完成后接入）

### 1. 文件改动差异预览

- 引擎（开发中）：`file_write` / `file_append` / `file_edit` 成功后在 `ToolOutput.metadata["file_changes"]` 给出 `FileChange` 列表（path、operation、before/after_sha256、unified diff、added/removed、truncated、binary）；`ToolDeclaration.produces_file_changes` 声明；HITL 审批请求带试运行算出的 `file_changes`；审批期间文件被改则拒绝执行。
- WebUI：
  - 差异组件，放在工具卡片和审批卡片里，只读；显示截断、二进制提示。
  - 只按 `produces_file_changes` 声明判断，不按工具名判断。
  - 界面注明"shell 造成的改动不在差异里"。
  - 前端测试：新建、修改、追加、截断、二进制、审批卡片展示。
- 已定：先做整体批准/拒绝；逐处接受（审批时修改参数）以后再做；shell 改动本次不覆盖。

### 2. 上下文压缩状态与手动压缩

- 引擎（开发中）：修复一个会话只摘要一次的问题（改为滚动摘要）；发出 `context_compacted` / `context_compaction_failed` 事件；`get_compaction_state(agent, session)` 查询；`compact_session(agent, session)` 手动压缩，运行中直接报错。
- WebUI：
  - 消息流插入"上下文已压缩（覆盖到第 N 轮，tokens 前 → 后）"分隔线，可展开查看摘要。
  - "压缩上下文"按钮：会话运行中、未加载 compress 插件时置灰；失败显示引擎给出的原因。
  - 压缩事件写入会话历史（需要存储迁移）。
  - 前后端测试：自动/手动事件展示、失败展示、运行中禁用、迁移。

## 待验收

### 3. 引擎 3.4.0 插件声明（WebUI 已接入，等引擎发版）

- 已通过：后端 190、前端 88、tsc、prettier、A2A 浏览器 13 个场景、A2A 真实模型协作（deepseek-flash，父子任务均 accepted，独立子进程 4 个用例通过）。
- 未做：真实模型下开启 collaboration 调用 agent_list / agent_call；开启 HITL + builtin_tools 并授予 shell，分别测 ask / auto / full 三种审批模式（只用 `echo hi`、`ls` 这类无害命令）。
- 引擎发版后：`server/requirements.txt` 改为发布版本，用 `uv pip install --python .venv/bin/python -r server/requirements.txt` 替换本地 editable 安装，重跑全部检查；README 中引擎版本和"本地 editable 安装"说明一起更新。

### 4. A2A 面向模型文本英文化、工具说明补全（引擎开发中）

- 引擎改动：`ToolDeclaration.description` 必填并作为模型看到的工具说明；任务提示、协议说明、持久工具结果标签统一英文；用户原文不翻译。
- WebUI 无需改代码（仍用 `displayName` 显示）。
- 验收：重跑全部测试、`scripts/a2a-browser-check.mjs`、`scripts/a2a_real_smoke.py`；确认工具名显示不变。

## 提交

- 以上验收通过后提交并推送 `main`，不 force push。
- 当前未提交内容：会话操作后续修复、消息队列、审批模式、归档摘要、3.4.0 插件声明接入（能力授权、前置插件、引擎声明的工具名）、输入框重新聚焦、A2A 工程任务、任务页 ID 截短与中文原因码。

## 暂缓（用户已确认以后再做）

- 长函数（`execute` 103 行、`run_chat` 71 行）、2 条旧 ruff 警告、前端覆盖率阈值 98%（实际约 62%）。
