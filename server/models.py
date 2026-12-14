"""Strict configuration and deterministic real-engine fixture. / 严格配置及真实引擎确定性模型夹具。"""
from copy import deepcopy
from dataclasses import replace
import asyncio
import json
import math
import os
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator
import httpx
from axc_agent_engine.host import LLMConfig, LLMMessage, LLMResponse, LLMStreamChunk, LLMUsage, OpenAIClient
MODES = dict(group_chat=2, supervisor=2, debate=2, redblue=2, discussion=1,
             interview=1, social=1, retrospective=1, backcast=1, sandbox=1)

class TopicContext(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    topic_id: int = Field(ge=1)

class Shortcut(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    shortcut_key: Literal['example.topic']
    context: TopicContext

class LocalScope(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    key: str = Field(min_length=1)
    shortcut: Shortcut | None = None

class Definition(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    name: str = Field(min_length=1)
    mode: Literal['group_chat', 'supervisor', 'debate', 'redblue', 'discussion',
                  'interview', 'social', 'retrospective', 'backcast', 'sandbox']
    objective: str = Field(min_length=1)
    topic: str = Field(min_length=1)
    background: str
    persona: str
    agents: list[str]
    maxRounds: int = Field(ge=1, le=200)
    maxSteps: int = Field(ge=1, le=200)
    redObjective: str
    blueObjective: str

    @model_validator(mode='after')
    def validate_fields(self):
        if any(not getattr(self, k).strip() for k in ('name', 'objective', 'topic')):
            raise ValueError('名称、目标和议题不能为空')
        if len(set(self.agents)) != len(self.agents) or len(self.agents) < MODES[self.mode]:
            raise ValueError('参与者重复或人数不足')
        if self.mode == 'redblue' and (not self.redObjective.strip() or not self.blueObjective.strip()):
            raise ValueError('红蓝目标不能为空')
        return self

class ManualCallModel:
    """Model binding that makes accidental model use a hard failure. / 误用模型时立即失败的绑定。"""
    model = 'manual-tool-call-forbidden'
    tool_name_mapping = None

    async def chat(self, messages, tools=None, *, context=None, **options):
        raise RuntimeError('手动工具调用不得调用模型')

    async def stream(self, messages, tools=None, *, context=None, **options):
        raise RuntimeError('手动工具调用不得调用模型')
        yield  # pragma: no cover

class FixtureModel:
    model = 'deterministic-fixture'
    tool_name_mapping = None

    async def chat(self, messages, tools=None, *, context=None, **options):
        purpose = context.purpose if context else ''
        text = json.dumps({'goal': '验证工作台', 'steps': [
            {'step_id': 1, 'description': '检查输入', 'depends_on': []},
            {'step_id': 2, 'description': '核对范围', 'depends_on': []},
        ]}, ensure_ascii=False)
        if '结构化仿真场景' in str(messages):
            text = json.dumps({'type': 'communicate', 'intent': '已核对场景约束',
                              'parameters': {}, 'rationale': '确定性验收'}, ensure_ascii=False)
        prompt = str(messages[-1]['content'])
        if purpose == 'memory.plugin':
            text = '[]'  # Memory extraction: no facts. / 记忆抽取：没有事实。
        elif purpose == 'planning.observer':
            last = prompt.split('剩余步骤数：')[1].split('\n')[0].strip() == '0'
            text = json.dumps({'step_ok': True, 'goal_achieved': last, 'action': 'done' if last else 'continue',
                               'reason': '确定性验收'})
        return LLMResponse(message=LLMMessage(content=text))

    async def stream(self, messages, tools=None, *, context=None, **options):
        prompt = str(messages[-1]['content'])
        if '#hold' in prompt:
            # Keep browser queue acceptance inside a real running turn. / 浏览器队列验收保持真实运行中。
            await asyncio.sleep(10)
        if '结构化仿真场景' in prompt:
            text = json.dumps({'type': 'communicate', 'intent': '已核对场景约束',
                              'parameters': {}, 'rationale': '确定性验收'}, ensure_ascii=False)
        else:
            text = '真实引擎已执行：中文流式输出。\n\n|检查|结果|\n|---|---|\n|状态|通过|'
        if prompt.startswith('将当前任务分解为可独立验收的子任务') or any(
                t.get('function', {}).get('name') == 'submit_task_result' for t in tools or []):
            contract = self.task_contract(messages)
            refs = [r['requirement_id'] for r in contract['requirements']]
            if prompt.startswith('将当前任务分解为可独立验收的子任务'):
                text = json.dumps({'tasks': [{'task_id': contract['task_id'] + '-child',
                                   'idempotency_key': contract['task_id'] + '-child', 'agent_name': 'agent-general',
                                   'objective': '独立讨论发言', 'requirement_ids': refs, 'output_schema': {'type': 'string'},
                                   'checks': [{'check_id': 'format', 'verifier_id': 'discussion_format',
                                               'requirement_ids': refs}]}]})
            else:
                output = {'action': 'stop'} if contract['output_schema'].get('title') == 'SupervisorCommand' else text
                text = json.dumps({'output': output, 'completed_requirements': refs,
                                   'unfulfilled_requirements': [], 'artifacts': []}, ensure_ascii=False)
                yield LLMStreamChunk(tool_call_delta={'index': 0, 'id': 'submit', 'type': 'function',
                                                      'function': {'name': 'submit_task_result', 'arguments': text}},
                                     finish_reason='tool_calls')
                yield LLMStreamChunk(usage=LLMUsage(input_tokens=len(prompt), output_tokens=len(text)))
                return
        for i in range(0, len(text), 8):
            await asyncio.sleep(0.02)
            yield LLMStreamChunk(content_delta=text[i:i+8])
        # Deterministic usage so token accounting is exercised end to end. / 确定性用量，便于验证 token 统计。
        yield LLMStreamChunk(usage=LLMUsage(input_tokens=len(prompt), output_tokens=len(text)))

    def task_contract(self, messages):
        """The fixture reads model input, without importing private prompt constants. / 夹具读取模型输入，不导入私有提示常量。"""
        from axc_agent_engine.host import TaskContract
        for message in messages:
            text = message.get('content')
            if not isinstance(text, str) or '{' not in text:
                continue
            try:
                payload, _ = json.JSONDecoder().raw_decode(text[text.index('{'):])
            except json.JSONDecodeError:
                continue
            if isinstance(payload, dict) and 'contract' in payload:
                return TaskContract.model_validate_json(json.dumps(payload['contract'])).model_dump(mode='json')
        raise ValueError('夹具模型没有收到任务契约')

    async def ask(self, prompt, **options):
        return '{"action":"done","step_ok":true,"goal_achieved":true}'

    async def close(self):
        pass

def model_mode():
    mode = os.environ.get('AXC_MODEL_MODE', 'openai')
    if mode not in ('openai', 'fixture'):
        raise ValueError('AXC_MODEL_MODE 必须为 openai 或 fixture')
    return mode
def configured_model():
    """Shared model override: FixtureModel in fixture mode, else None (each agent resolves its own providers).
    共享模型覆盖：fixture 模式返回夹具模型，否则返回 None（按 Agent 配置解析提供商）。"""
    return FixtureModel() if model_mode() == 'fixture' else None
class ProviderClient:
    """Provider wire options via public LLMConfig, never private payload hooks. / 通过公开配置设置提供商参数。"""
    def __init__(self, config, thinking):
        self.config, self.thinking = config, thinking
        self.model, self.tool_name_mapping = config.model, config.tool_name_mapping
        self.clients = {}

    def prepare(self, streaming, messages, options):
        mode = options.pop('thinking', self.thinking)
        budget = options.pop('thinking_budget', 10000)
        extra = {'stream_options': {'include_usage': True}} if streaming else {}
        if mode == 'always':
            extra['thinking'] = {'type': 'enabled', 'budget_tokens': budget}
        elif mode == 'never':
            extra['thinking'] = {'type': 'disabled'}
        elif mode != 'auto':
            raise ValueError(f'未知思考模式：{mode}')
        key = json.dumps(extra, sort_keys=True)
        if key not in self.clients:
            self.clients[key] = OpenAIClient(replace(self.config, extra_params=extra))
        messages = deepcopy(messages)
        for message in messages:
            for call in message.get('tool_calls') or []:
                call.setdefault('type', 'function')
        return self.clients[key], messages

    async def chat(self, messages, tools=None, **options):
        client, messages = self.prepare(False, messages, options)
        return await client.chat(messages, tools, **options)

    async def stream(self, messages, tools=None, **options):
        client, messages = self.prepare(True, messages, options)
        async for chunk in client.stream(messages, tools, **options):
            yield chunk

    async def close(self):
        errors = []
        for key, client in list(self.clients.items()):
            try:
                await client.close()
            except BaseException as exc:
                errors.append(exc)
            else:
                del self.clients[key]
        if errors:
            raise BaseExceptionGroup('提供商客户端关闭失败', errors)


def openai_client(base_url, api_key, model, thinking='auto'):
    return ProviderClient(LLMConfig(base_url=base_url, api_key=api_key, model=model), thinking)

class EmbeddingClient:
    """Host-owned embedding client borrowed by the external index. / 外部索引借用的宿主向量客户端。"""
    def __init__(self, base_url, api_key, model):
        self.model = model
        headers = {'Authorization': f'Bearer {api_key}'} if api_key else {}
        self.client = httpx.AsyncClient(base_url=base_url.rstrip('/') + '/', headers=headers, timeout=60)
    async def embed(self, texts):
        response = await self.client.post('embeddings', json={'model': self.model, 'input': list(texts)})
        response.raise_for_status()
        rows = sorted(response.json()['data'], key=lambda row: row['index'])
        if [row['index'] for row in rows] != list(range(len(texts))):
            raise ValueError('向量服务返回的输入序号或数量不匹配')
        vectors = [row['embedding'] for row in rows]
        size = len(vectors[0]) if vectors else 0
        if not size or any(not isinstance(v, list) or len(v) != size or
                           any(type(x) not in (int, float) or not math.isfinite(x) for x in v) for v in vectors):
            raise ValueError('向量服务必须返回有限、非空且等维的向量')
        return vectors
    async def close(self):
        await self.client.aclose()
def has_images(messages):
    for message in messages or []:
        content = message.get('content') if isinstance(message, dict) else None
        if isinstance(content, list) and any(
                isinstance(p, dict) and p.get('type') in ('image_url', 'image_base64') for p in content):
            return True
    return False
class VisionRouter:
    """Routes model calls whose messages carry images to the vision model. / 含图片的调用转给视觉模型。"""
    def __init__(self, main, vision):
        self.main, self.vision = main, vision
    def __getattr__(self, name):
        return getattr(self.main, name)
    def _pick(self, messages):
        return self.vision if has_images(messages) else self.main
    async def chat(self, messages, tools=None, **options):
        return await self._pick(messages).chat(messages, tools, **options)
    async def stream(self, messages, tools=None, **options):
        async for chunk in self._pick(messages).stream(messages, tools, **options):
            yield chunk
    async def close(self):
        await self.main.close()
        await self.vision.close()
