"""Human-in-the-loop channels for conversation runs and manual tool calls.

Engine prompts share one consumer and reply implementation. Conversation prompts live in the resource snapshot;
manual-call prompts live on their persisted tool-call record. Both use the engine ``InteractionChannel`` and the
same approval policy, while only conversation runs can require an Agent self-check.
"""
from __future__ import annotations
import asyncio
from axc_agent_engine.host import InteractionChannel, InteractionRequestClosedError
from .common import now, uid

ACCESS_CHOICES = ('session', 'agent', 'deny')
APPROVAL_MODES = ('ask', 'auto', 'full')


def needs_user(mode: str, risk: str) -> bool:
    """ask = always, auto = only dangerous or worse, full = never."""
    if mode not in APPROVAL_MODES:
        raise ValueError(f'未知审批模式：{mode}')
    if risk not in ('safe', 'moderate', 'dangerous', 'blocked'):
        raise ValueError(f'未知风险等级：{risk}')
    return mode == 'ask' or (mode == 'auto' and risk in ('dangerous', 'blocked'))


class ResourcePromptStore:
    """Conversation prompts backed by one resource snapshot."""

    def __init__(self, host, key: str, run_id: str):
        self.host, self.key, self.run_id = host, key, run_id
        row = self.host.db.get('resource', self.key)
        agent_id = row['snapshot']['meta']['agentId']
        agent = self.host.agents_svc.items.find(agent_id)
        config = agent.get('plugins', {}).get('human_in_the_loop', {}).get('config', {}) if agent else {}
        self_check = config.get('self_check') if isinstance(config, dict) else None
        self._self_check_enabled = isinstance(self_check, dict) and self_check.get('enabled') is True

    def approval_mode(self) -> str:
        return self.host.db.get('resource', self.key)['snapshot']['meta']['approvalMode']

    def self_check_enabled(self) -> bool:
        return self._self_check_enabled

    def emit(self, prompt: dict) -> dict:
        seq = self.host.db.get('resource', self.key)['snapshot']['seq']
        value = {**prompt, 'order': seq + 1, 'runId': self.run_id}
        self.host.emit(self.key, 'prompt', value)
        return value

    def get(self, prompt_id: str) -> dict | None:
        row = self.host.db.get('resource', self.key)
        return next((p for p in row['snapshot']['prompts'] if p['id'] == prompt_id), None) if row else None

    def expire(self, prompt_id: str) -> None:
        prompt = self.get(prompt_id)
        if prompt and prompt['status'] == 'pending':
            self.host.emit(self.key, 'prompt', {**prompt, 'status': 'expired'})

    def answer(self, prompt: dict, value) -> dict:
        return self.host.emit(self.key, 'prompt', {**prompt, 'status': 'answered', 'answer': value})['value']

    def close(self) -> None:
        expire_pending(self.host, self.key, self.run_id)


class ToolCallPromptStore:
    """Manual-call prompts backed by the persisted call record; the initiator is always human."""

    def __init__(self, host, call_id: str, run_id: str):
        self.host, self.call_id, self.run_id = host, call_id, run_id

    def approval_mode(self) -> str:
        return 'ask'

    def self_check_enabled(self) -> bool:
        return False

    def emit(self, prompt: dict) -> dict:
        row = self.host.tool_calls.items.get(self.call_id)
        if row['status'] != 'running':
            raise ValueError('工具调用已结束，不能创建审批提示')
        value = {**prompt, 'runId': self.run_id}
        self.host.tool_calls.items.put({**row, 'approval': value})
        return value

    def get(self, prompt_id: str) -> dict | None:
        prompt = self.host.tool_calls.items.get(self.call_id).get('approval')
        return prompt if prompt and prompt['id'] == prompt_id else None

    def expire(self, prompt_id: str) -> None:
        row = self.host.tool_calls.items.get(self.call_id)
        prompt = row.get('approval')
        if prompt and prompt['id'] == prompt_id and prompt['status'] == 'pending':
            self.host.tool_calls.items.put({**row, 'approval': {**prompt, 'status': 'expired'}})

    def answer(self, prompt: dict, value) -> dict:
        row = self.host.tool_calls.items.get(self.call_id)
        current = row.get('approval')
        if not current or current['id'] != prompt['id'] or current['status'] != 'pending':
            raise ValueError('该提示不存在或已处理')
        answered = {**current, 'status': 'answered', 'answer': value}
        if current['kind'] == 'approval':
            answered['decidedBy'] = 'human'
        self.host.tool_calls.items.put({**row, 'approval': answered})
        return answered

    def close(self) -> None:
        row = self.host.tool_calls.items.get(self.call_id)
        prompt = row.get('approval') if row else None
        if prompt and prompt['status'] == 'pending':
            self.expire(prompt['id'])


class PromptChannel:
    def __init__(self, host, key: str | None, run_id: str, *, prompts=None):
        self.host, self.key, self.run_id = host, key, run_id
        self.prompts = prompts if prompts is not None else ResourcePromptStore(host, key, run_id)
        self.engine = InteractionChannel()
        self.waiting: dict[str, asyncio.Future] = {}
        self.task = asyncio.create_task(self._consume())

    async def _consume(self) -> None:
        async for item in self.engine:
            kind = item['type']
            if kind == 'approval_request':
                risk = str(item['risk_level'])
                if not needs_user(self.prompts.approval_mode(), risk):
                    self._strategy_reply(item['request_id'], {'approved': True, 'decision_source': 'strategy'})
                    continue
                if self.prompts.self_check_enabled() and not item['self_checked']:
                    self._strategy_reply(item['request_id'], {
                        'approved': False, 'decision_source': 'strategy', 'self_check_required': True})
                    continue
                prompt = dict(id=item['request_id'], kind='approval', toolName=item['tool_name'],
                              arguments=dict(item.get('arguments', {})), riskLevel=risk,
                              selfChecked=item['self_checked'])
                if item['self_checked']:
                    prompt['explanation'] = item['explanation']
                if 'file_changes' in item:
                    prompt['fileChanges'] = item['file_changes']
                if 'reconciliation' in item:
                    prompt['reconciliation'] = item['reconciliation']
                self._emit(prompt)
            elif kind == 'question':
                self._emit(dict(id=item['request_id'], kind='question', question=item['question'],
                                options=list(item.get('options', []))))
            elif kind == 'request_closed':
                self.expire(item['request_id'])

    def _strategy_reply(self, request_id, payload):
        try:
            self.engine.reply_to_request(request_id, reply=payload)
        except InteractionRequestClosedError:
            pass

    def _emit(self, prompt: dict) -> dict:
        return self.prompts.emit({**prompt, 'status': 'pending', 'createdAt': now()})

    def ask(self, prompt: dict) -> tuple[dict, asyncio.Future]:
        """Raise a host prompt; the future resolves to a choice or ``unavailable``."""
        value = self._emit({**prompt, 'id': uid()})
        future = asyncio.get_running_loop().create_future()
        self.waiting[value['id']] = future
        return value, future

    def expire(self, prompt_id: str) -> None:
        self.waiting.pop(prompt_id, None)
        self.prompts.expire(prompt_id)

    async def respond(self, prompt: dict, approved: bool | None, answer: str | None,
                      choice: str | None = None) -> dict:
        if prompt['kind'] == 'session_access':
            if choice not in ACCESS_CHOICES:
                raise ValueError('会话授权需要 choice：session、agent 或 deny')
            future = self.waiting.pop(prompt['id'], None)
            if future is None or future.done():
                raise ValueError('该提示不存在或已处理')
            future.set_result(choice)
            value = choice
        elif prompt['kind'] == 'approval':
            if approved is None:
                raise ValueError('审批需要 approved')
            self._reply(prompt['id'], {'approved': approved, 'decision_source': 'human'})
            value = approved
        else:
            if answer is None or not answer.strip():
                raise ValueError('回答不能为空')
            self._reply(prompt['id'], {'answer': answer})
            value = answer
        return self.prompts.answer(prompt, value)

    def _reply(self, request_id: str, payload: dict) -> None:
        try:
            self.engine.reply_to_request(request_id, reply=payload)
        except InteractionRequestClosedError as exc:
            raise ValueError('该提示已过期') from exc

    async def close(self) -> None:
        self.task.cancel()
        await asyncio.gather(self.task, return_exceptions=True)
        for future in self.waiting.values():
            future.set_result('unavailable')
        self.waiting.clear()
        self.prompts.close()


def expire_pending(host, key: str, run_id: str | None = None) -> None:
    """Mark unanswered conversation prompts expired, optionally for only one run."""
    row = host.db.get('resource', key)
    for prompt in row['snapshot']['prompts'] if row else []:
        if prompt['status'] == 'pending' and (run_id is None or prompt.get('runId') == run_id):
            host.emit(key, 'prompt', {**prompt, 'status': 'expired'})
