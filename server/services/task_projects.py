"""Durable local-project task adapter; network authorization stays in the router. / 持久项目任务适配层。"""
import asyncio
import json
import re
from hashlib import sha256

from axc_agent_engine.storage.sqlite_tasks import SQLiteTaskStore
from axc_agent_engine.storage.task_artifacts import FileTaskArtifactStore
from axc_agent_engine.tasks import (AcceptanceCheck, Constraint, RequirementRef, RequirementRevision, TaskContract,
                                   TaskResources, TaskSubmission, VerifierRegistry)
from axc_agent_engine.tasks.errors import TaskError, TaskErrorCode
from axc_agent_engine.tasks.requirements import check_requirements
from .task_checks import expected_result, python_function, discussion_format, validate_rule

SCOPE = 'local-project'
AGENTS_CONSTRAINT = 'host.execution_agents'
ACTIVE = frozenset(('draft', 'ready', 'running', 'submitted', 'verifying', 'cancel_requested'))


class ProjectTasks:
    def __init__(self, data):
        folder = data / 'tasks'
        folder.mkdir(parents=True, exist_ok=True)
        artifacts = folder / 'artifacts'
        artifacts.mkdir(exist_ok=True)
        self.store = SQLiteTaskStore(folder / 'tasks.sqlite')
        checks = VerifierRegistry()
        for name, fn in [('expected_result', expected_result), ('python_function', python_function),
                         ('discussion_format', discussion_format)]:
            checks.register(name, fn)
        self.resources = TaskResources(SCOPE, self.store, FileTaskArtifactStore(artifacts), checks, max_concurrent=1)
        self.host = None
        self.worker = None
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

    async def start(self):
        await self.initialize()
        await self.runtime.recover()
        records = await self.runtime.service.list_tasks()
        names = {name for record in records if record.status in ACTIVE for name in self.agent_names(record)}
        for name in sorted(names):
            await self.host.agent(name)
        if self.worker is None:
            self.worker = asyncio.create_task(self.serve())

    async def serve(self):
        """Hydrate resources on every worker before competing for leases. / 各 worker 先加载资源再竞争租约。"""
        pending = {}
        try:
            while not self.host.closing:
                await self.runtime.recover()
                records = await self.runtime.service.list_tasks()
                accepted = {r.contract.task_id for r in records if r.status == 'accepted'}
                for record in records:
                    ready = record.status == 'ready' or (record.reason == 'dependencies_pending'
                            and set(record.contract.dependencies) <= accepted)
                    ident = record.contract.task_id
                    if not ready or record.cancellation_requested or ident in pending:
                        continue
                    for name in sorted(self.agent_names(record)):
                        await self.host.agent(name)
                    if self.host.closing:
                        break
                    pending[ident] = asyncio.create_task(self.runtime.execute(ident))
                if pending:
                    done, _ = await asyncio.wait(pending.values(), timeout=.1)
                    for ident, task in list(pending.items()):
                        if task in done:
                            del pending[ident]
                            await task
                else:
                    await asyncio.sleep(.1)
        finally:
            for task in pending.values():
                task.cancel()
            results = await asyncio.gather(*pending.values(), return_exceptions=True)
            for result in results:
                if isinstance(result, Exception):
                    raise result

    @staticmethod
    def agent_names(record):
        names = {record.contract.agent_name}
        for constraint in record.contract.constraints:
            if constraint.constraint_id == AGENTS_CONSTRAINT:
                names.update(constraint.values)
        return names

    async def agent_busy(self, name):
        await self.initialize()
        return any((r.status in ACTIVE or any(a.reconciliation_required for a in r.attempts))
                   and name in self.agent_names(r) for r in await self.runtime.service.list_tasks())

    def healthy(self):
        if self.worker and self.worker.done():
            self.worker.result()
            raise RuntimeError('任务 worker 已停止')

    def health(self):
        error = ''
        running = self.worker is not None and not self.worker.done()
        if self.worker and self.worker.done():
            error = '任务 worker 已停止，请检查宿主日志；禁止自动重试'
            if not self.worker.cancelled() and (exc := self.worker.exception()) is not None:
                code = getattr(exc, 'code', type(exc).__name__)
                error += f'：{code}: {self.public_error(str(exc))}'
        return {'running': running, 'error': error}

    async def requirement(self, revision):
        try:
            await self.runtime.requirements.create(revision)
        except TaskError as exc:
            if exc.code != TaskErrorCode.REVISION_CONFLICT:
                raise
            previous = await self.runtime.requirements.get(revision.requirement_id, revision.revision)
            if previous != revision:
                raise TaskError(TaskErrorCode.IDEMPOTENCY_CONFLICT, '同一提交不能修改原始需求') from exc

    async def original_requirement(self, body, ident):
        if body.requirement_task_id is None:
            return RequirementRevision(scope_id=SCOPE, requirement_id=f'R-{ident}', revision=1,
                                       source_text=body.source_text, constraints=tuple(body.constraints))
        root = await self.runtime.get(body.requirement_task_id)
        if root.contract.parent_task_id or len(root.contract.requirements) != 1:
            raise TaskError(TaskErrorCode.FORBIDDEN, '只能从原根任务创建新版交付任务')
        ref = root.contract.requirements[0]
        if body.requirement_revision <= ref.revision:
            raise TaskError(TaskErrorCode.REVISION_CONFLICT, '需要显式选择更新的需求版本')
        revision = await self.runtime.requirements.get(ref.requirement_id, body.requirement_revision)
        if revision.source_text != body.source_text or revision.constraints != tuple(body.constraints):
            raise TaskError(TaskErrorCode.REVISION_CONFLICT, '原始需求或约束与选定版本不一致')
        for record in await self.runtime.service.list_tasks():
            stale = any(r.requirement_id == ref.requirement_id and r.revision < revision.revision
                        for r in record.contract.requirements)
            unsettled = record.status in ACTIVE or any(a.reconciliation_required for a in record.attempts)
            if stale and unsettled:
                raise TaskError(TaskErrorCode.OUTCOME_UNKNOWN, '先结算或核对旧版本任务，再创建新版交付')
        return revision

    async def create(self, body):
        await self.initialize()
        self.healthy()
        validate_rule(body.verifier_id, body.rule)
        required_bytes = len((body.source_text + body.objective).encode('utf-8'))
        if required_bytes > body.policy.required_input_bytes:
            raise TaskError(TaskErrorCode.REQUIRED_INPUT_OVERFLOW, '原始需求与目标已超过 UTF-8 字节预算')
        ident = sha256(body.idempotency_key.encode()).hexdigest()
        requirement = await self.original_requirement(body, ident)
        check = AcceptanceCheck(check_id='business', verifier_id=body.verifier_id,
                                requirement_ids=(requirement.requirement_id,), rule=body.rule)
        names = tuple(dict.fromkeys([body.agent_id, *body.collaborators]))
        if any(c.constraint_id == AGENTS_CONSTRAINT for c in body.constraints):
            raise TaskError(TaskErrorCode.FORBIDDEN, '宿主执行资源声明不能由客户端覆盖')
        resources = Constraint(constraint_id=AGENTS_CONSTRAINT, values=names,
                               text='宿主已配置执行 Agent：' + json.dumps(names, ensure_ascii=False))
        contract = TaskContract(scope_id=SCOPE, task_id=ident, agent_name=body.agent_id, objective=body.objective,
                                requirements=(RequirementRef(requirement_id=requirement.requirement_id, revision=requirement.revision),),
                                constraints=(*body.constraints, resources), output_schema=body.output_schema,
                                checks=(check,), policy=body.policy)
        for name in names:
            self.host.check_agents([name])
            await self.host.agent(name)
        self.resources.verifiers.require(body.verifier_id)
        if body.requirement_task_id is None:
            await self.requirement(requirement)
        record = await self.runtime.submit(contract, body.idempotency_key)
        return await self.public(record)

    def public_error(self, value):
        """Do not publish internal filesystem paths in failures. / 错误不暴露内部文件路径。"""
        return re.sub(r'(?:/Users/|/private/|/tmp/|/home/|[A-Za-z]:\\)[^\s\'\"<>]+', '[内部路径]', value)

    async def public(self, record):
        current = True
        try:
            await self.store.transact(SCOPE, lambda tx: check_requirements(tx, record.contract))
        except TaskError as exc:
            if exc.code != TaskErrorCode.REVISION_CONFLICT:
                raise
            current = False
        value = record.model_dump(mode='json')
        value['reason'] = self.public_error(value['reason'])
        for attempt in value['attempts']:
            for field in ('workspace', 'worker_id', 'lease_until', 'fence'):
                attempt.pop(field, None)
            attempt['session_id'] = attempt['attempt_id']
            attempt['error'] = self.public_error(attempt['error'])
            for check in attempt['verifications']:
                check['detail'] = self.public_error(check['detail'])
        requirements = [await self.runtime.requirements.get(ref.requirement_id, ref.revision)
                        for ref in record.contract.requirements]
        value['requirements'] = [r.model_dump(mode='json') for r in requirements]
        latest = [await self.runtime.requirements.get(ref.requirement_id) for ref in record.contract.requirements]
        value['latest_requirements'] = [r.model_dump(mode='json') for r in latest]
        value['purpose'] = 'discussion' if all(r.requirement_id.startswith('discussion-') for r in requirements) else 'engineering'
        value['current'] = current
        return value

    async def list(self):
        await self.initialize()
        return [await self.public(r) for r in await self.runtime.service.list_tasks()]

    async def artifact(self, task_id, artifact_id):
        record = await self.runtime.get(task_id)
        refs = [ref for a in record.attempts if a.result for ref in a.result.artifacts]
        refs += [ref for a in record.attempts for v in a.verifications for ref in v.evidence]
        ref = next((r for r in refs if r.artifact_id == artifact_id), None)
        if ref is None:
            raise TaskError(TaskErrorCode.FORBIDDEN, '产物不属于该任务的交付或验收记录')
        return await self.resources.artifacts.read(ref)

    async def discussion(self, ident, definition):
        await self.initialize()
        requirement_id = f'discussion-{ident}'
        await self.requirement(RequirementRevision(scope_id=SCOPE, requirement_id=requirement_id, revision=1,
                              source_text=f"{definition['topic']}\n{definition['objective']}\n{definition['background']}"))
        def factory(turn):
            from axc_agent_engine.sidecar.multi_agent.scheduler.supervisor import SupervisorCommand
            supervisor = definition['agents'][0] if definition['mode'] == 'supervisor' else None
            schema = SupervisorCommand.model_json_schema() if turn.agent_name == supervisor else {'type': 'string', 'minLength': 1}
            key = f'{turn.session_id}-{turn.index}'
            contract = TaskContract(scope_id=SCOPE, task_id=key, agent_name=turn.agent_name, objective=turn.prompt,
                requirements=(RequirementRef(requirement_id=requirement_id, revision=1),), output_schema=schema,
                constraints=(Constraint(constraint_id=AGENTS_CONSTRAINT, text='宿主讨论执行 Agent',
                                        values=tuple(definition['agents'])),),
                checks=(AcceptanceCheck(check_id='format', verifier_id='discussion_format', requirement_ids=(requirement_id,)),))
            return TaskSubmission(contract=contract, idempotency_key=key)
        return factory
