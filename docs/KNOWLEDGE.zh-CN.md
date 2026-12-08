# 知识库模式与资源归属

知识库管理页的「检索模式」决定后端；默认 `WenSuo-BGE`。界面仍使用 Semi 与 UIKit。Agent 只绑定知识库，宿主生成声明配置 `plugins.knowledge.mode`，通过 `instantiate(..., mounts={"knowledge.index": index})` 注入对应索引。绑定多个知识库时，模式和向量模型必须一致，宿主只复制该 Agent 获准绑定的文档。

## 两种模式

| 模式               | 模型与查询                                                                                                                           | 持久化与阅读                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| WenSuo-BGE         | 文索内置 BGE，`dense.enabled=true`，与关键词融合；不提供外部模型选择                                                                 | 文索索引持久化；保留后端排名、状态、来源和带哈希的引用；支持 `knowledge_read`                                                                     |
| External-Embedding | 在「模型」页登记本地或远程 OpenAI-compatible `/embeddings` 服务，模型类型设为「向量」，再在知识库中选择；文档与查询使用同一个模型 ID | 使用引擎 `ExternalEmbeddingKnowledgeIndex`，内存 BM25/线性向量检索；重启后按保存的原文重新生成向量；不是持久向量数据库，也不提供 `knowledge_read` |

外部模式是另一种检索后端，不替换文索内部 BGE。模型异常、解析错误、缺模型、错误模式、错误绑定和存储失败都直接报错，不退回关键词或伪向量。

## 准备与启动

从仓库根目录安装 `server/requirements.txt`，其中锁定引擎 `codex/plugin-contract-unification` 分支 commit `abf432d3f207a9a02faf5c87560307d14cd392c6`，并启用 `knowledge` extra；不需要 editable 源码安装：

```sh
uv pip install --python .venv/bin/python -r server/requirements.txt
.venv/bin/ws models download
AXC_WENSUO_MODELS_DIR="$HOME/.cache/wensuo/models" .venv/bin/python -m uvicorn server.app:app --host 127.0.0.1 --port 8765
```

`AXC_WENSUO_MODELS_DIR` 指向模型父目录，其下应有 `bge-small-zh-v1.5/model.onnx` 和 `tokenizer.json`。运行时不自动下载。宿主的文索 factory 在适配器工作线程内创建新的 `KnowledgeBase`，不跨线程传入实例。默认初始化演示数据也使用真实 BGE；没有准备模型时启动会明确失败。`AXC_SEED=0` 只关闭演示数据创建，不改变已配置知识库的检索模式。

外部服务地址、模型选择和加密凭据在宿主管理；Agent YAML 中只有模式和其他声明参数，没有运行期对象、凭据或冒充挂载的路径。

## 更新、关闭与重启

- 原文在 `{AXC_DATA}/knowledge/{knowledgeId}`，配置和文档元数据在 `workbench.db`。
- 每次创建、切换模式/模型、增删文档，先复制独立文档快照，实际导入及检索验证，成功关闭校验资源后才原子提交相关元数据。失败不发布新配置/文档；校验资源和外部 HTTP 客户端归宿主。
- Agent 索引位于 `{AXC_DATA}/knowledge-indexes/agent-{agentId}/{内容及配置摘要}`。一个正在使用的索引版本不修改原文或向量。运行中的 Agent 使用原版本；下一次空闲装配先构建新索引，再卸载旧 Agent。更换外部模型会重新生成全部文档向量；配置验证和实际装配可能各调用一次模型，涉及真实费用。
- 停服先拒绝新的 Agent 装配，取消并等待运行和评估，关闭引擎消费者，再关闭宿主索引、模型及 MCP 测试客户端，最后关闭数据库。关闭失败返回异常并保留资源引用供重试；引擎关闭失败时不提前销毁借用资源。
- 文索可复用同一版本磁盘索引；外部向量只在内存，重启重建。历史快照保留以便审查，不自动回收；停服后可以删除派生的 `knowledge-indexes` 缓存，下一次装配会重建，不能删除原文目录或数据库。
- 搜索结果按后端顺序透传，不重新按分数排序。`knowledge_read` 必须传入该次引用中的文档 ID 和 SHA-256；版本不符明确失败，不用当前原文冒充旧引用。管理页「下载」是当前原文件下载，不是引用阅读接口。
- 对于请求被取消或断线，客户端应重新读取知识库及文档列表核实提交状态。已提交的持久写入不会因响应丢失而撤销。

## 旧宿主数据迁移

先停止旧宿主，再运行：

```sh
.venv/bin/python scripts/migrate_knowledge.py data/workbench.db
```

脚本先生成 SQLite 备份，再一次性写入模式：原先选择了向量模型的记录设为 `External-Embedding`，未选择的设为 `WenSuo-BGE`；删除 Agent 内已经由知识库绑定接管的旧 `plugins.knowledge` 配置。原文、知识库 ID 和 Agent 绑定不变。迁移不生成向量，首次实际装配仍须模型可用。没有 `mode` 的旧持久记录会明确提示迁移，不在运行时猜测或保留兼容分支。

已删除 `knowledge.documents/embedding/vector_store/reranker` 挂载及旧 HashEmbeddingClient、KnowledgeIndexStore 路径；不支持无模型的关键词模式。

## 其他资源边界

图谱实现公开 `GraphStore`，保持宿主已有 ID 和持久数据，不依赖引擎私有内存存储方法，也不接入文索。MCP 行为插件关闭自己打开的会话；管理页连接测试由宿主创建和关闭，关闭失败保留引用重试。SQLite 任务存储每次操作自行关闭连接，视频存储在引擎消费者停止后由宿主关闭。

工具失败仍保留实际事件正文和 `MessagePart.metadata`（含 artifacts、file_changes）；不会因失败把产物清空或宣称没有副作用。现有审批、未知写入阻止续跑、版本核对和显式重试流程不变。工具产物使用宿主实现公开 `ArtifactStore` 的 `PersistentArtifactStore`，文本、字节和引用在 `workbench.db` 的 `tool_artifacts` 表中原子保存，重启后 ID 不变，可继续调用 `artifact_read`。默认持久保留，不设缓存 TTL；显式传入的非持久 lifetime 按其 run_id、expires_at 清理。文件注册只保存绝对路径引用，不复制或删除借用的源文件，源文件消失时读取明确失败。旧内存缓存已经丢失的内容无法补回。存储借用宿主 SQLite 连接，消费者停止后才随数据库关闭；任务产物仍由独立的 `FileTaskArtifactStore` 持久化。

引擎公开工具事件只传出选定的元数据（如 `context_view`、`duration_ms`、`file_changes`、`artifacts`）；其他仅存在于 `ToolOutput.metadata` 的自定义字段无法由宿主恢复。如业务依赖这些字段，需要引擎先开放相应事件契约。宿主不访问私有结果对象补造回执。
