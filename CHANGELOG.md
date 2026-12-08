# Changelog

## 0.2.0

- 接入统一插件声明与工具手动调用：目录按 `category` 分组，Agent 返回 `enabledPlugins` 与实际工具，工具抽屉支持 Agent/standalone 调试、审批、停止、结果与最近 20 条持久化记录；人工交互自检通过引擎公开通道接入。
- SDK 拆分为真实 tsup 子路径入口，管理页改用聚焦客户端契约；React Query 归为 peer，Workbench 不再导入 Agent 管理，SDK tarball 删除示例 Python 宿主；SSE 通过 fetch 携带宿主请求头并支持显式停止。
- 引擎依赖改为 `codex/plugin-contract-unification` Git 功能分支；UIKit 对齐 `0.11.1`，参数编辑器支持数值、数组长度与本地引用等 Schema 转换。
- 知识库提供默认 WenSuo-BGE 与 External-Embedding 两种明确模式，统一挂载 `knowledge.index`。外部模式实际调用所选模型生成文档和查询向量；更换模式或模型重建索引，失败保留原有效索引。
- 删除旧知识库资源挂载和关键词降级路径。模型缺失、配置错误及索引异常直接报告；旧数据通过显式备份迁移，启动时不自动改写。
- 停止命令等待实际消费者和模型流退出，避免取消、重复停止与关服相互打断清理；重启保留持久记录，不自动恢复执行。
- 失败工具结果保留真实退出码、输出和产物引用，宿主持有的产物可跨重启读取。
- 新增 `editQueued` 命令，原位编辑排队消息并保留标识、顺序及附件。取回经确认后取消队列项，完整恢复到输入栏；跨会话保留文字和附件草稿，迟到的发送回执不会删除后续编辑。
- 使用 UIKit 0.11.1 公开接口与 Semi 2.79。管理页面统一标题、操作与表单布局；短任务使用居中弹窗，长设置按容器重排。修复暗色原生滚动条、聊天双层聚焦框与开发 StrictMode 弹窗首次打开问题，保留键盘焦点提示。
- 关系图改用 `@axclogo/uikit/graph/relation`，消费端无需安装 React Flow 或 Dagre。删除重复表单辅助实现和旧样式覆盖，通用交互交由组件库维护。

知识库模式、资源归属与迁移见 [知识库接入](docs/KNOWLEDGE.zh-CN.md)；命令契约见 [API](docs/API.zh-CN.md)；验证范围和真实资源边界见 [测试说明](docs/TESTING.zh-CN.md)。
