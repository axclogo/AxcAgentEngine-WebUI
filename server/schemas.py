"""Request models mirroring ``src/studio/schema.ts`` (camelCase on the wire). / 与 schema.ts 对齐的请求模型。

Python attributes are snake_case; ``dump()`` returns the camelCase JSON document stored and served.
Unknown keys are dropped like zod's default object parsing.
"""
import re
from typing import Annotated, Any, Literal
from urllib.parse import urlparse
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_validator
from pydantic.alias_generators import to_camel


def _non_empty(message):
    def check(value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError(message)
        return value
    return AfterValidator(check)


Name = Annotated[str, _non_empty('名称不能为空')]
RouteIdentifier = Annotated[str, _non_empty('ID 不能为空'), Field(pattern=r'^[A-Za-z0-9][A-Za-z0-9._-]*$')]


def _http_url(value: str, message: str) -> str:
    value = value.strip()
    try:
        parsed = urlparse(value)
        _ = parsed.port
    except ValueError as exc:
        raise ValueError(message) from exc
    if (parsed.scheme not in ('http', 'https') or not parsed.hostname
            or parsed.query or parsed.fragment):
        raise ValueError(message)
    return value.rstrip('/')


class Input(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, strict=True, extra='ignore')

    def dump(self) -> dict[str, Any]:
        return self.model_dump(by_alias=True)


# ---------- Providers ----------
class ModelEntry(Input):
    id: Annotated[str, _non_empty('模型 ID 不能为空')]
    label: str = ''
    type: Literal['llm', 'embedding'] = 'llm'
    vision: bool = False
    context_window: int | None = Field(default=None, gt=0)
    input_price_per1k: float | None = Field(default=None, ge=0, alias='inputPricePer1k')
    output_price_per1k: float | None = Field(default=None, ge=0, alias='outputPricePer1k')


class ProviderInput(Input):
    name: Name
    base_url: str
    api_key: str = ''
    enabled: bool = True
    models: list[ModelEntry] = Field(max_length=500)

    @field_validator('base_url')
    @classmethod
    def url(cls, value: str) -> str:
        return _http_url(value, '请输入完整 URL，例如 https://api.openai.com/v1')

    @field_validator('models')
    @classmethod
    def unique(cls, value: list[ModelEntry]) -> list[ModelEntry]:
        ids = [m.id for m in value]
        if len(set(ids)) != len(ids):
            raise ValueError('模型 ID 不得重复')
        return value


class ProviderTestInput(Input):
    id: str | None = None
    base_url: str
    api_key: str = ''

    @field_validator('base_url')
    @classmethod
    def url(cls, value: str) -> str:
        return _http_url(value, '请输入完整 HTTP(S) URL，例如 https://api.openai.com/v1')


# ---------- Agents ----------
Timeout = Annotated[float, Field(gt=0)] | None


class SessionGrantInput(Input):
    """Pre-authorization of this agent's conversations: target '*' (every conversation) or an agent id.
    预先授权本 Agent 的会话访问：target 为 '*'（全部会话）或某个 Agent ID。"""
    target: Annotated[str, _non_empty('授权目标不能为空')]
    level: Literal['read', 'operate']


class RuntimeInput(Input):
    max_rounds: int = Field(default=500, ge=1, le=100000)  # Long runs; engine 3.3.1 range. / 长任务，对齐引擎。
    thinking: Literal['auto', 'always', 'never'] = 'auto'
    stream_idle_timeout: Timeout = None
    step_timeout: Timeout = None
    total_timeout: Timeout = None
    parallel_tool_calls: bool = True
    # sessions plugin: operate other conversations; automatic wake-ups per caller (0 = unlimited).
    # 允许操作其他会话；自动唤醒上限（0 为不限制）。
    session_operations: bool = False
    max_wakeups: int = Field(default=100, ge=0, le=100000)
    session_grants: list[SessionGrantInput] = Field(default=[], max_length=100)


class ModelsInput(Input):
    # Fixed slot set: a removed slot such as ``image`` is an error, not silently dropped. / 槽位固定，未知槽位报错。
    model_config = ConfigDict(extra='forbid')
    main: str | None = None
    utility: str | None = None
    vision: str | None = None


class PluginSetting(Input):
    enabled: bool
    config: dict[str, Any]


class BindingsInput(Input):
    skills: list[str] = []
    knowledge: list[str] = []
    graph: str | None = None
    mcp: list[str] = []


class AgentInput(Input):
    name: Annotated[str, _non_empty('名称不能为空'), Field(max_length=80)]
    avatar: str = '🤖'
    description: str = ''
    enabled: bool = True
    system_prompt: str = ''
    strategy: str = Field(default='react', min_length=1)  # checked against engine strategies / 按引擎策略校验
    runtime: RuntimeInput
    models: ModelsInput
    plugins: dict[str, PluginSetting]
    bindings: BindingsInput
    # Moderate and dangerous capabilities the user granted, by plugin. / 用户授予的中高风险能力，按插件。
    capability_grants: dict[str, list[str]] = {}


# ---------- Manual tool calls ----------
class ToolCallInput(Input):
    model_config = ConfigDict(extra='forbid')
    id: RouteIdentifier | None = None
    plugin: Name
    tool: Name
    agent_id: Name | None = None
    arguments: dict[str, Any] = {}
    config: dict[str, Any] = {}

    @model_validator(mode='after')
    def agent_config(self):
        if self.agent_id is not None and self.config:
            raise ValueError('指定 Agent 时不能同时提供插件 config')
        return self


class ToolCallReplyInput(Input):
    model_config = ConfigDict(extra='forbid')
    approved: bool | None = None
    answer: str | None = None

    @model_validator(mode='after')
    def one_reply(self):
        if (self.approved is None) == (self.answer is None):
            raise ValueError('审批回复需要 approved，提问回复需要 answer，且只能提供一种')
        return self


# ---------- Skills ----------
class SkillInput(Input):
    name: Annotated[str, _non_empty('名称不能为空'), Field(pattern=r'^[\w\-\u4e00-\u9fa5]+$')]
    description: str = ''
    when_to_use: str = ''
    trigger_keywords: list[str] = Field(default=[], max_length=50)
    instructions: Annotated[str, _non_empty('指令内容不能为空')]
    enabled: bool = True


# ---------- Knowledge ----------
class KnowledgeInput(Input):
    name: Name
    description: str = ''
    enabled: bool = True
    mode: Literal['WenSuo-BGE', 'External-Embedding'] = 'WenSuo-BGE'
    embedding_model: str | None = None

    @model_validator(mode='after')
    def check_model(self):
        if self.mode == 'External-Embedding' and not self.embedding_model:
            raise ValueError('外部向量模式必须选择向量模型')
        if self.mode == 'WenSuo-BGE' and self.embedding_model is not None:
            raise ValueError('文索模式使用内置 BGE，不能选择外部向量模型')
        return self


class TextDocumentInput(Input):
    title: Annotated[str, _non_empty('标题不能为空')]
    content: str


# ---------- Graphs ----------
class GraphInput(Input):
    name: Name
    description: str = ''
    enabled: bool = True
    entity_types: list[str] = []
    relation_types: list[str] = []


class EntityInput(Input):
    name: Annotated[str, _non_empty('实体名称不能为空')]
    type: str = 'concept'
    description: str = ''
    aliases: list[str] = []


class RelationInput(Input):
    source: Annotated[str, Field(min_length=1)]
    target: Annotated[str, Field(min_length=1)]
    relation_type: Annotated[str, _non_empty('关系类型不能为空')]
    description: str = ''


# ---------- Evaluation ----------
class EvalInput(Input):
    name: Name
    agent_id: Annotated[str, Field(min_length=1)]
    description: str = ''


class EvalCaseInput(Input):
    input: Annotated[str, _non_empty('输入不能为空')]
    expected_output: str = ''
    expected_tools: list[str] = []
class EvalReview(Input):
    manual_passed: bool | None
    note: str = ''
# ---------- MCP servers ----------
class McpInput(Input):
    name: Annotated[str, _non_empty('名称不能为空'), Field(pattern=r'^[A-Za-z][\w-]*$')]
    description: str = ''
    enabled: bool = True
    transport: Literal['stdio', 'http']
    command: str = ''
    args: list[str] = []
    env: dict[str, str] = {}
    url: str = ''
    headers: dict[str, str] = {}
    @model_validator(mode='after')
    def transport_fields(self):
        if self.transport == 'stdio' and not self.command.strip():
            raise ValueError('stdio 需要启动命令')
        if self.transport == 'http' and not re.match(r'^https?://', self.url):
            raise ValueError('请输入 http(s) 地址')
        return self
