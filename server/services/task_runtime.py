"""Task runtime resources the engine requires: simulation turns are tasks, and delegated work runs as tasks.
WebUI has no task page of its own; it only supplies the store, artifacts and the discussion-format verifier.
引擎任务运行时所需资源：推演每次发言是任务，委派工作也以任务运行。WebUI 没有任务页面，只提供存储、产物与发言格式验收器。"""
import asyncio

from axc_agent_engine.host import (AcceptanceCheck, Constraint, FileTaskArtifactStore, RequirementRef,
                                   RequirementRevision, SQLiteTaskStore, TaskContract,
                                   TaskQuery, TaskResources, TaskSubmission, VerificationRecord,
                                   VerifierRegistry, result_hash)
from axc_agent_engine.sidecar.multi_agent import SupervisorCommand

SCOPE = 'local-project'
AGENTS_CONSTRAINT = 'host.execution_agents'
ACTIVE = frozenset(('draft', 'ready', 'running', 'submitted', 'verifying', 'cancel_requested'))
FORMAT = {'description': 'Check only that a discussion response is a JSON object or non-empty string; '
                         'this is not engineering delivery acceptance.',
          'rule_schema': {'type': 'object', 'additionalProperties': False}}


async def discussion_format(request):
    """A turn is a JSON object or non-empty text. / 发言是 JSON 对象或非空文本。"""
    result = request.record.attempts[-1].result
    value = result.output
    passed = isinstance(value, dict) or (isinstance(value, str) and bool(value.strip()))
    return VerificationRecord(check_id=request.check.check_id, verifier_id=request.check.verifier_id,
                              contract_hash=request.record.contract.digest, result_hash=result_hash(result),
                              passed=passed, detail='仅验证讨论发言格式')


class HostTasks:
    def __init__(self, data):
        folder = data / 'tasks'
        (folder / 'artifacts').mkdir(parents=True, exist_ok=True)
        self.store = SQLiteTaskStore(folder / 'tasks.sqlite')
        checks = VerifierRegistry()
        checks.register_verifier('discussion_format', discussion_format, **FORMAT)
        self.resources = TaskResources(SCOPE, self.store, FileTaskArtifactStore(folder / 'artifacts'), checks,
                                       max_concurrent=1, agent_resolver=self.resolve_agent)
        self.host = None
        self.initialized = False
        self.lock = asyncio.Lock()

    @property
    def runtime(self):
        return self.host.engine.tasks

    async def initialize(self):
        async with self.lock:
            if not self.initialized:
                await self.store.initialize()
                self.initialized = True

    async def resolve_agent(self, name):
        return await self.host.agent(name)

    async def records(self):
        page = await self.runtime.list_tasks(TaskQuery(limit=1000))
        records = list(page.items)
        while page.next_cursor:
            page = await self.runtime.list_tasks(TaskQuery(after=page.next_cursor, limit=1000))
            records += page.items
        return records

    async def start(self):
        """Let the engine recover expired leases; executors resolve on demand. / 由引擎恢复租约，执行者按需解析。"""
        await self.initialize()
        await self.runtime.recover_tasks()

    async def agent_busy(self, name):
        await self.initialize()
        return any((r.status in ACTIVE or any(a.reconciliation_required for a in r.attempts))
                   and name in agent_names(r) for r in await self.records())

    async def discussion(self, ident, definition, task_ids):
        """Turn-contract factory for a group discussion. / 群聊推演的发言契约工厂。"""
        await self.initialize()
        requirement_id = f'discussion-{ident}'
        await self.runtime.requirements.create(RequirementRevision(
            scope_id=SCOPE, requirement_id=requirement_id, revision=1,
            source_text=f"{definition['topic']}\n{definition['objective']}\n{definition['background']}"))
        supervisor = definition['agents'][0] if definition['mode'] == 'supervisor' else None

        def factory(turn):
            schema = SupervisorCommand.model_json_schema() if turn.agent_name == supervisor else {
                'type': 'string', 'minLength': 1}
            key = f'{turn.session_id}-{turn.index}'
            contract = TaskContract(
                scope_id=SCOPE, task_id=key, agent_name=turn.agent_name, objective=turn.prompt, output_schema=schema,
                requirements=(RequirementRef(requirement_id=requirement_id, revision=1),),
                constraints=(Constraint(constraint_id=AGENTS_CONSTRAINT, text='宿主讨论执行 Agent',
                                        values=tuple(definition['agents'])),),
                checks=(AcceptanceCheck(check_id='format', verifier_id='discussion_format',
                                        requirement_ids=(requirement_id,)),))
            task_ids.append(key)
            return TaskSubmission(contract=contract, idempotency_key=key)
        return factory

    async def stop_discussion(self, task_ids):
        """Cancel persisted turns and join their descendants without declaring effects safe. / 取消发言并收拢后代，不伪造效果核对。"""
        async def cancel(ident):
            record = await self.runtime.find_task(ident)
            # Cancellation may precede submission; only persisted tasks need stopping.
            # 取消可能先于提交，只有已持久化任务需要停止。
            if record:
                await self.runtime.cancel_task(ident, expected_version=None, reason='simulation_stopped')
        for ident in task_ids:
            await cancel(ident)
        # Re-read after root cancellation until no new descendants appear. / 根任务取消后反复读取，直到没有新后代。
        owned = set(task_ids)
        while True:
            records = await self.records()
            children = {r.contract.task_id for r in records if r.contract.parent_task_id in owned} - owned
            if not children:
                break
            owned.update(children)
            for ident in sorted(children):
                await cancel(ident)
        for ident in sorted(owned - set(task_ids)):
            await cancel(ident)
        records = await self.records()
        outcomes = await asyncio.gather(*(self.runtime.execute_task(r.contract.task_id)
                                          for r in records if r.contract.task_id in owned), return_exceptions=True)
        errors = [outcome for outcome in outcomes if isinstance(outcome, BaseException)]
        if len(errors) == 1:
            raise errors[0]
        if errors:
            raise BaseExceptionGroup('推演任务清理失败', errors)


def agent_names(record):
    names = {record.contract.agent_name}
    for constraint in record.contract.constraints:
        if constraint.constraint_id == AGENTS_CONSTRAINT:
            names.update(constraint.values)
    return names


