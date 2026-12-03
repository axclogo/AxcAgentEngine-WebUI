"""Human-in-the-loop channel for one conversation run. / 单次对话运行的人工交互通道。

Engine prompts. The run gets an engine ``InteractionChannel`` (run option ``interaction_channel``). Its outbound
stream carries ``approval_request`` / ``question`` (each with a request_id), ``request_closed`` (timeout, run
cancelled or finished) and finally ``run_closed``. Requests become prompts whose id is the request_id;
``request_closed`` expires the prompt; answers go back through ``channel.reply``.
引擎提示：运行获得引擎 InteractionChannel，出站流依次给出带 request_id 的审批或提问、request_closed 与 run_closed；
请求转为提示（id 即 request_id），request_closed 使提示过期，应答经 channel.reply 送回。

Host prompts. ``session_access`` is raised by the host itself (``SessionService.authorize``), never through the
engine channel: the host holds a future, the prompt shares the snapshot, ``respond`` and expiry paths.
宿主提示（session_access）由宿主自己持有 future，不经过引擎通道，复用提示快照、respond 与过期处理。
"""
from __future__ import annotations
import asyncio
import logging
from axc_agent_engine.host import InteractionChannel, InteractionRequestClosedError
from .common import now, uid

logger = logging.getLogger(__name__)

ACCESS_CHOICES = ('session', 'agent', 'deny')
APPROVAL_MODES = ('ask', 'auto', 'full')


def needs_user(mode: str, risk: str) -> bool:
    """Whether a tool approval reaches the user: ask = always, auto = only dangerous or worse, full = never.
    审批是否交给用户：需要审批 = 总是，自动审批 = 仅危险及以上，完全访问 = 从不。"""
    return mode == 'ask' or (mode == 'auto' and risk in ('dangerous', 'blocked'))


class PromptChannel:
    def __init__(self, host, key: str, run_id: str):
        self.host, self.key, self.run_id = host, key, run_id
        self.engine = InteractionChannel()
        self.waiting: dict[str, asyncio.Future] = {}
        self.task = asyncio.create_task(self._consume())

    async def _consume(self) -> None:
        async for item in self.engine:
            kind = item['type']
            if kind == 'approval_request':
                risk = str(item['risk_level'])
                mode = self.host.db.get('resource', self.key)['snapshot']['meta']['approvalMode']
                if needs_user(mode, risk):
                    self._emit(dict(id=item['request_id'], kind='approval', toolName=item['tool_name'],
                                    arguments=dict(item.get('arguments', {})), riskLevel=risk))
                else:
                    self.engine.reply_to_request(item['request_id'], reply={'approved': True})
            elif kind == 'question':
                self._emit(dict(id=item['request_id'], kind='question', question=item['question'],
                                options=list(item.get('options', []))))
            elif kind == 'request_closed':
                self.expire(item['request_id'])

    def _emit(self, prompt: dict) -> dict:
        seq = self.host.db.get('resource', self.key)['snapshot']['seq']
        value = {**prompt, 'order': seq + 1, 'status': 'pending', 'createdAt': now(), 'runId': self.run_id}
        self.host.emit(self.key, 'prompt', value)
        return value

    def ask(self, prompt: dict) -> tuple[dict, asyncio.Future]:
        """Raise a host prompt; the future resolves to a choice or ``unavailable``. / 发出宿主提示。"""
        value = self._emit({**prompt, 'id': uid()})
        future = asyncio.get_running_loop().create_future()
        self.waiting[value['id']] = future
        return value, future

    def expire(self, prompt_id: str) -> None:
        """Expire one prompt: a host prompt that timed out or an engine request that closed. / 将提示置为过期。"""
        self.waiting.pop(prompt_id, None)
        row = self.host.db.get('resource', self.key)
        prompt = next((p for p in row['snapshot']['prompts'] if p['id'] == prompt_id), None) if row else None
        if prompt and prompt['status'] == 'pending':
            self.host.emit(self.key, 'prompt', {**prompt, 'status': 'expired'})

    async def respond(self, prompt: dict, approved: bool | None, answer: str | None, choice: str | None = None) -> dict:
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
            self._reply(prompt['id'], {'approved': approved})
            value = approved
        else:
            if answer is None or not answer.strip():
                raise ValueError('回答不能为空')
            self._reply(prompt['id'], {'answer': answer})
            value = answer
        return self.host.emit(self.key, 'prompt', {**prompt, 'status': 'answered', 'answer': value})

    def _reply(self, request_id: str, payload: dict) -> None:
        try:
            self.engine.reply_to_request(request_id, reply=payload)
        except InteractionRequestClosedError as exc:
            raise ValueError('该提示已过期') from exc

    async def close(self) -> None:
        self.task.cancel()
        await asyncio.gather(self.task, return_exceptions=True)
        for future in self.waiting.values():  # Answered prompts already left. / 已回答的提示已移除。
            future.set_result('unavailable')
        self.waiting.clear()
        expire_pending(self.host, self.key, self.run_id)


def expire_pending(host, key: str, run_id: str | None = None) -> None:
    """Mark unanswered prompts expired; ``run_id`` narrows it to one run.
    未回答的提示置为过期；给了 run_id 时只处理该次运行的提示。"""
    row = host.db.get('resource', key)
    for prompt in row['snapshot']['prompts'] if row else []:
        if prompt['status'] == 'pending' and (run_id is None or prompt.get('runId') == run_id):
            host.emit(key, 'prompt', {**prompt, 'status': 'expired'})
