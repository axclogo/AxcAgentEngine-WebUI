"""Own single-user resources, commands and engine execution. / 管理本地单用户资源、命令和引擎执行。"""
import asyncio
import base64
from contextlib import AsyncExitStack, aclosing
from copy import deepcopy
import json
import logging
from pathlib import Path
import time
from axc_agent_engine.host import (HostServices, LLMMessage, NotFoundError, PolicyDecision, RunOptions,
                                   ToolCallOptions, WorkspaceCommandExecutor, create_host,
                                   task_runtime_plugin)
from axc_agent_engine.sidecar.multi_agent import MultiAgentSession, SessionMode, SessionConfig
from axc_agent_engine.sidecar.simulation import SIMULATION_MODE_ADAPTERS, AgentPolicyAdapter, AgentProfile
from ..crypto import SecretBox
from ..artifacts import PersistentArtifactStore
from ..db import Checkpoints, Database, KVStore, Messages
from ..models import LocalScope, configured_model, openai_client
from .agents import AgentService, agent_tool_declaration, build_registry, plugin_catalog
from .analytics import AnalyticsService
from .common import NotFound, now, safe_filename, suffix, uid
from .evals import EvalService
from .graphs import GraphServiceHost
from .interaction import PromptChannel, ToolCallPromptStore, expire_pending
from .knowledge import KnowledgeService
from .mcp import McpService
from .memories import MemoryService
from .providers import ProviderService
from .runs import RunLog, ToolCallLog, ToolFailures
from .sessions import SessionsService, new_conversation_fields
from .turns import Turn
from .seed import seed as seed_demo
from .skills import SkillService
from .task_runtime import HostTasks
from .video import VideoProjects

CAPS = ('send insert enqueue priority cancelRequest stop resume delete archive upload fork start pause interview '
        'report edit respond editMessage wake grants sendQueued approvalMode summarize').split()
MAX_ATTACHMENT = 20 * 1024 * 1024
MAX_ATTACHMENT_TEXT = 100_000
TEXT_TYPES = ('application/json', 'application/xml', 'application/yaml', 'application/x-yaml', 'application/toml',
              'application/javascript')
TEXT_EXTENSIONS = {'.txt', '.md', '.markdown', '.rst', '.csv', '.tsv', '.json', '.jsonl', '.yaml', '.yml', '.toml',
                   '.xml', '.html', '.htm', '.css', '.js', '.ts', '.tsx', '.jsx', '.py', '.java', '.go', '.rs', '.c',
                   '.h', '.cpp', '.sh', '.sql', '.log', '.ini', '.cfg'}
IMAGE_TYPES = ('image/png', 'image/jpeg', 'image/gif', 'image/webp')
RECEIPTED = ('send', 'interview', 'editMessage')
HALT_TIMEOUT = 10  # Seconds to wait for a cancelled run to settle during edit. / 编辑时等待被停止运行结束的秒数。
logger = logging.getLogger(__name__)

def scoped(scope):
    parsed = LocalScope.model_validate(scope)
    if parsed.shortcut:
        return f"topic:{parsed.shortcut.context.topic_id}"
    if parsed.key != 'local':
        raise ValueError('独立宿主只支持 local 或已登记专题')
    return 'local'


# The workbench is one local user: every run names that tenant and user, which the engine's default memory
# scope (tenant_id, user_id, agent_name) and forks require. / 工作台是单个本机用户：每次运行声明该租户与用户。
LOCAL_IDENTITY = {'tenant_id': 'local', 'user_id': 'local'}


class StandalonePolicy:
    """Authorize local human standalone calls only for declared capabilities.
    仅允许本地人工 standalone 调用使用注册表已声明的能力。"""

    def __init__(self, capabilities):
        self.capabilities = frozenset(capabilities)

    def evaluate(self, request):
        if not request.capability or request.capability in self.capabilities:
            return PolicyDecision(allowed=True)
        return PolicyDecision(allowed=False, reason=f"Capability '{request.capability}' is not declared",
                              code='policy.capability_not_allowed')


class HostService:
    def __init__(self, data, model=None, *, db=None, seed=False):
        # Absolute: skill symlinks and agent.yaml paths must not depend on the working directory.
        # 使用绝对路径：技能软链与 agent.yaml 中的路径不能依赖当前工作目录。
        self.data = Path(data).resolve()
        self.data.mkdir(parents=True, exist_ok=True)
        self.db = Database(str(db or self.data / 'workbench.db'))
        self.checkpoints = Checkpoints(self.db)
        self.registry = build_registry()
        self.kv = KVStore(self.db)
        self.tool_failures = ToolFailures()
        self.artifacts = PersistentArtifactStore(self.db)
        self.host_tasks = HostTasks(self.data)
        self.host_tasks.host = self
        self.video = None
        self.tool_engine = None
        self.engine = self.create_engine()
        # Shared model override (tests / fixture mode); None resolves each agent's providers.
        # 共享模型覆盖（测试或 fixture 模式）；None 表示按 Agent 解析提供商。
        self.model = model if model is not None else configured_model()
        secrets = SecretBox(self.data)
        self.providers = ProviderService(self.db, secrets)
        self.skills = SkillService(self.db, self.data)
        self.knowledge = KnowledgeService(self.db, self.data, self.providers)
        self.graphs = GraphServiceHost(self.db)
        self.mcp = McpService(self.db, secrets)
        self.runs = RunLog(self.db)
        self.tool_calls = ToolCallLog(self.db)
        self.sessions = SessionsService(self)
        self.agents_svc = AgentService(self.db, self.data, self.registry, self.providers, self.skills,
                                       self.knowledge, self.graphs, self.mcp, self.runs)
        self.agents_svc.sessions = self.sessions
        self.agents_svc.task_resources = self.host_tasks.resources
        self.agents_svc.runtime_plugins = lambda: (task_runtime_plugin(self.host_tasks.resources),
                                                   *self.video.runtime_plugins())
        self.evals = EvalService(self.db, self.agents_svc)
        self.analytics = AnalyticsService(self.runs, self.providers)
        self.memories = MemoryService(self.kv)
        self.tasks = {}
        self.tool_tasks: dict[str, asyncio.Task] = {}
        self.tool_channels: dict[str, PromptChannel] = {}
        self.stopping_tool_calls: set[str] = set()
        self.running: set[asyncio.Task] = set()
        self.stopping: set[asyncio.Task] = set()  # Consumers already cleaning after cancel_run. / 已取消、正在清理的消费者。
        self.replies: dict[str, _Reply] = {}  # Each conversation's current reply. / 各会话当前运行的回复。
        self.channels: dict[str, PromptChannel] = {}
        self.closing = False
        self.closed = False
        self.gates = {}
        self.listeners = {}
        self.locks = {}
        self.agent_lock = asyncio.Lock()
        self.restart_state()
        self.seed_requested = seed

    def create_engine(self, policy_evaluator=None):
        workspaces = self.data / 'workspaces'
        workspaces.mkdir(parents=True, exist_ok=True)
        if self.video is None:
            self.video = VideoProjects(self.db, self.data)
        return create_host(
            plugin_registry=self.registry,
            runtime_plugins=(task_runtime_plugin(self.host_tasks.resources), *self.video.runtime_plugins()),
            # Each agent runs commands in its workspace folder; this is not an OS sandbox.
            # 命令只在 {data}/workspaces 内执行，每个 Agent 的工作目录是其子目录。
            # Commands stay under {data}/workspaces; each Agent uses its own subdirectory.
            # 这不是系统级沙箱。 / This is not an OS sandbox.
            services=HostServices(checkpoint_store=self.checkpoints, message_store=Messages(self.db), kv_store=self.kv,
                                  audit_sink=self.tool_failures, artifact_store=self.artifacts,
                                  policy_evaluator=policy_evaluator,
                                  command_executor=WorkspaceCommandExecutor(str(workspaces))))

    def _tool_host(self):
        """Isolated standalone host whose local human calls still use the normal policy pipeline."""
        if self.tool_engine is None:
            capabilities = {capability.name
                            for name in self.registry.list_plugin_ids()
                            for capability in self.registry.get_plugin_declaration(name).capabilities}
            self.tool_engine = self.create_engine(StandalonePolicy(capabilities))
        return self.tool_engine

    # ---------- agents ----------
    def ensure_resource_unbound(self, kind, ident):
        """Reject resource deletion while any Agent still binds it. 资源仍被 Agent 绑定时拒绝删除。"""
        field = {'skill': 'skills', 'knowledge': 'knowledge', 'graph': 'graph', 'mcp': 'mcp'}[kind]
        for row in self.agents_svc.items.all():
            bound = row['bindings'][field]
            matches = ident in bound if isinstance(bound, list) else ident == bound
            if matches:
                raise ValueError(f'资源仍被 Agent 绑定：{self.display(row["id"])}，请先解绑')

    def ensure_resource_not_disabled(self, kind, ident, enabled):
        """Reject disabling a resource while any Agent still binds it. 资源仍被 Agent 绑定时拒绝停用。"""
        if enabled:
            return
        field = {'skill': 'skills', 'knowledge': 'knowledge', 'graph': 'graph', 'mcp': 'mcp'}[kind]
        for row in self.agents_svc.items.all():
            bound = row['bindings'][field]
            matches = ident in bound if isinstance(bound, list) else ident == bound
            if matches:
                raise ValueError(f'资源仍被 Agent 绑定：{self.display(row["id"])}，请先解绑')

    def agent_row(self, agent_id):
        row = self.agents_svc.items.find(agent_id)
        if row is None:
            raise ValueError('未知 Agent')
        return row

    def display(self, agent_id):
        row = self.agents_svc.items.find(agent_id)
        return row['name'] if row else agent_id

    def busy(self, agent_id, exclude_tool_call=None):
        for key, task in self.tasks.items():
            if task.done():
                continue
            row = self.db.get('resource', key)
            m = row['snapshot']['meta'] if row else {}
            if m.get('agentId') == agent_id or agent_id in (m.get('definition') or {}).get('agents', []):
                return True
        for ident, task in self.tool_tasks.items():
            if ident == exclude_tool_call:
                continue
            row = self.tool_calls.items.find(ident) if not task.done() else None
            if row and row['agentId'] == agent_id:
                return True
        for ident, task in self.evals.tasks.items():
            row = self.evals.items.find(ident) if not task.done() else None
            if row and row['agentId'] == agent_id:
                return True
        return False

    async def agent(self, agent_id, manual=False, exclude_tool_call=None):
        """Engine agent for an agent id, rebuilt when its definition changed. / 获取（必要时重建）引擎 Agent。"""
        self.agent_row(agent_id)
        await self.host_tasks.initialize()
        async with self.agent_lock:
            if self.closing:
                raise RuntimeError('宿主正在关闭')
            busy = self.busy(agent_id, exclude_tool_call) or await self.host_tasks.agent_busy(agent_id)
            return await self.agents_svc.instance(self.engine, agent_id, self.model, busy, manual=manual)

    async def unload_agent(self, agent_id):
        async with self.agent_lock:
            await self.agents_svc.unload(self.engine, agent_id)

    async def forget(self, memory_id):
        """Delete a memory. The memory plugin caches records per scope, so an idle owning agent is unloaded to
        reload from storage; a busy one keeps its cache until its next rebuild.
        删除记忆；memory 插件按作用域缓存，空闲的所属 Agent 会被卸载以便重新加载。"""
        agent_id = await self.memories.delete(memory_id)
        if agent_id and not self.busy(agent_id) and not await self.host_tasks.agent_busy(agent_id):
            await self.unload_agent(agent_id)

    def plugins(self):
        return plugin_catalog(self.registry, {})

    async def agent_tools(self, agent_id):
        """Complete declarations for the tools actually available on one Agent instance."""
        if not self.agent_row(agent_id)['enabled']:
            raise ValueError(f'Agent 已停用：{self.display(agent_id)}')
        row = self.agent_row(agent_id)
        cached = self.agents_svc.cache.get(agent_id)
        agent = (cached[1] if cached and cached[0] == self.agents_svc.fingerprint(row)
                 else await self.agent(agent_id, manual=True))
        return [agent_tool_declaration(tool) for tool in agent.tools.list_tools()]

    # ---------- manual tool calls ----------
    def start_tool_call(self, body: dict) -> dict:
        """Start one human-initiated call through the engine's normal tool pipeline."""
        plugin, tool = body['plugin'], body['tool']
        if plugin not in self.registry.list_plugin_ids():
            raise ValueError(f'未知插件：{plugin}')
        agent_id, config = body.get('agentId'), deepcopy(body.get('config', {}))
        workspace = None
        if agent_id is not None:
            row = self.agent_row(agent_id)
            if not row['enabled']:
                raise ValueError(f'Agent 已停用：{self.display(agent_id)}')
            path = self.agents_svc.runtime_dir / 'skills' / row['id']
            enabled = self.agents_svc.render(row, row['id'], path)['plugins']
            if plugin not in enabled:
                raise ValueError(f'Agent 未启用插件：{plugin}')
            declared = self.registry.get_plugin_declaration(plugin, config={})
            if not declared.dynamic_tools and all(item.name != tool for item in declared.tools):
                raise ValueError(f'插件 {plugin} 没有声明工具：{tool}')
        else:
            declared = self.registry.get_plugin_declaration(plugin, config=config)
            declaration = next((item for item in declared.tools if item.name == tool), None)
            if declaration is None:
                raise ValueError(f'插件 {plugin} 没有声明工具：{tool}')
            if declaration.invocation != 'standalone':
                raise ValueError(f'工具 {tool} 必须指定 Agent')
            workspace = self.data / 'workspaces' / '_tools'
            workspace.mkdir(parents=True, exist_ok=True)
        ident = body.get('id') or uid()
        existing = self.tool_calls.items.find(ident)
        if existing is not None:
            expected = dict(plugin=plugin, tool=tool, agentId=agent_id,
                            arguments=deepcopy(body.get('arguments', {})), config=config)
            if any(existing[key] != value for key, value in expected.items()):
                raise ValueError('工具调用 ID 已用于不同请求')
            return existing
        stamp = now()
        run_id = uid()
        record = dict(id=ident, runId=run_id, plugin=plugin, tool=tool, agentId=agent_id,
                      arguments=deepcopy(body.get('arguments', {})), config=config,
                      workspace=str(workspace) if workspace else None, initiator='human', status='running',
                      approval=None, result=None, createdAt=stamp, startedAt=stamp, completedAt=None, durationMs=0)
        self.tool_calls.items.put(record)
        self.tool_calls.prune(plugin, tool)
        task = asyncio.create_task(self._run_tool_call(record))
        self.tool_tasks[ident] = task
        self.running.add(task)
        task.add_done_callback(self._tool_finished)
        return self.tool_calls.items.get(ident)

    @staticmethod
    def _manual_options(run_id, tool, channel):
        return ToolCallOptions(
            run_id=run_id, initiator='human', interaction_channel=channel.engine,
            metadata={**LOCAL_IDENTITY, 'session_id': run_id, 'session_title': f'工具调用 {tool}',
                      'turn_origin': 'manual_tool_call', 'session_provenance': {'depth': 0, 'chain': []}})

    @staticmethod
    def _manual_outcome(outcome):
        raw = outcome.to_dict()
        return {'runId': raw['run_id'], 'toolCallId': raw['tool_call_id'], 'toolName': raw['tool_name'],
                'arguments': raw['arguments'], 'success': raw['success'], 'content': raw['content'],
                'error': raw['error'], 'durationMs': raw['duration_ms'], 'artifacts': raw['artifacts']}

    @staticmethod
    def _manual_failure(record, started, exc):
        code = getattr(exc, 'code', None)
        return {'runId': record['runId'], 'toolCallId': '', 'toolName': record['tool'],
                'arguments': deepcopy(record['arguments']), 'success': False, 'content': None,
                'error': {'code': code if isinstance(code, str) and code else 'tool.call_failed',
                          'reason': str(exc)},
                'durationMs': int((time.monotonic() - started) * 1000), 'artifacts': []}

    async def _run_tool_call(self, record: dict) -> None:
        ident = record['id']
        started = time.monotonic()
        channel = PromptChannel(self, None, record['runId'], prompts=ToolCallPromptStore(self, ident, record['runId']))
        self.tool_channels[ident] = channel
        status = 'failed'
        result = None
        try:
            options = self._manual_options(record['runId'], record['tool'], channel)
            if record['agentId'] is not None:
                agent = await self.agent(record['agentId'], manual=True, exclude_tool_call=ident)
                outcome = await agent.call_tool(record['tool'], deepcopy(record['arguments']), options=options)
            else:
                outcome = await self._tool_host().call_tool(
                    record['plugin'], record['tool'], deepcopy(record['arguments']), config=deepcopy(record['config']),
                    workspace=record['workspace'], options=options)
            result = self._manual_outcome(outcome)
            if outcome.success:
                status = 'succeeded'
            elif self.closing:
                status = 'interrupted'
            elif ident in self.stopping_tool_calls:
                status = 'cancelled'
            elif result['error'] is not None and result['error']['code'] == 'tool.call_cancelled':
                status = 'cancelled'
            else:
                status = 'failed'
        except asyncio.CancelledError:
            status = 'interrupted' if self.closing else 'cancelled'
            result = {'runId': record['runId'], 'toolCallId': '', 'toolName': record['tool'],
                      'arguments': deepcopy(record['arguments']), 'success': False, 'content': None,
                      'error': {'code': 'tool.interrupted' if self.closing else 'tool.cancelled',
                                'reason': ('宿主关闭，工具调用已中断' if self.closing
                                           else '工具调用已停止')},
                      'durationMs': int((time.monotonic() - started) * 1000), 'artifacts': []}
            raise
        except Exception as exc:
            result = self._manual_failure(record, started, exc)
            status = ('cancelled' if ident in self.stopping_tool_calls else
                      'interrupted' if self.closing else 'failed')
        finally:
            try:
                await channel.close()
            finally:
                self.tool_channels.pop(ident, None)
                current = self.tool_calls.items.get(ident)
                self.tool_calls.items.put({**current, 'status': status, 'result': result, 'completedAt': now(),
                                     'durationMs': int((time.monotonic() - started) * 1000)})

    def _tool_finished(self, task: asyncio.Task) -> None:
        self.running.discard(task)
        self.stopping.discard(task)
        ident = next((key for key, current in self.tool_tasks.items() if current is task), None)
        if ident is not None:
            self.tool_tasks.pop(ident, None)
        was_stopping = ident in self.stopping_tool_calls
        if ident is not None:
            self.stopping_tool_calls.discard(ident)
            row = self.tool_calls.items.get(ident)
            if row and row['status'] == 'running':
                self.tool_calls.items.put({**row, 'status': 'cancelled' if was_stopping else 'interrupted',
                                     'completedAt': now(), 'result': {
                                         'runId': row['runId'], 'toolCallId': '', 'toolName': row['tool'],
                                         'arguments': deepcopy(row['arguments']), 'success': False, 'content': None,
                                         'error': {'code': 'tool.cancelled' if was_stopping else 'tool.interrupted',
                                                   'reason': ('工具调用已停止' if was_stopping else '工具调用已中断')},
                                         'durationMs': 0, 'artifacts': []}})
        if not task.cancelled() and task.exception() is not None:
            logger.error('manual tool call task failed', exc_info=task.exception())

    def get_tool_call(self, ident: str) -> dict:
        row = self.tool_calls.items.get(ident)
        if row is None:
            raise NotFound('工具调用不存在')
        return row

    def list_tool_calls(self, plugin: str, tool: str) -> list[dict]:
        return self.tool_calls.list(plugin, tool)

    async def reply_tool_call(self, ident: str, body: dict) -> dict:
        approved, answer = body.get('approved'), body.get('answer')
        if (approved is None) == (answer is None):
            raise ValueError('审批回复需要 approved，提问回复需要 answer，且只能提供一种')
        row = self.get_tool_call(ident)
        channel = self.tool_channels.get(ident)
        prompt = row.get('approval')
        if row['status'] != 'running' or channel is None or not prompt or prompt['status'] != 'pending':
            raise ValueError('该工具调用没有待回复的审批或提问')
        await channel.respond(prompt, approved, answer)
        return self.get_tool_call(ident)

    async def stop_tool_call(self, ident: str) -> dict:
        row = self.get_tool_call(ident)
        if row['status'] != 'running':
            return row
        task = self.tool_tasks.get(ident)
        if task is None or task.done():
            raise ValueError('工具调用没有可停止的任务')
        self.stopping.add(task)
        self.stopping_tool_calls.add(ident)
        try:
            try:
                engine = self.engine if row['agentId'] is not None else self._tool_host()
                engine.cancel_run(row['runId'], reason='user_stop')
            except NotFoundError:
                task.cancel()

            async def wait_for_task(seconds):
                outcome, = await asyncio.wait_for(
                    asyncio.gather(asyncio.shield(task), return_exceptions=True), timeout=seconds)
                return outcome
            try:
                outcome = await wait_for_task(5)
            except TimeoutError:
                task.cancel()
                try:
                    outcome = await wait_for_task(1)
                except TimeoutError as exc:
                    raise RuntimeError('工具调用未能在 5 秒内停止') from exc
            if isinstance(outcome, BaseException) and not isinstance(outcome, asyncio.CancelledError):
                raise outcome
            return self.get_tool_call(ident)
        finally:
            self.stopping.discard(task)
            self.stopping_tool_calls.discard(ident)

    # ---------- resources ----------
    def key(self, kind, ident):
        return f'{kind}:{ident}'

    def get(self, kind, ident, scope):
        row = self.db.get('resource', self.key(kind, ident))
        if row is None:
            raise ValueError('任务或会话不存在')
        requested = scoped(scope)
        if row['scope'] != requested and not (kind == 'conversation' and requested == 'local'):
            raise ValueError('范围不匹配')
        return row

    async def delete_conversation_data(self, row):
        """Remove persisted conversation state, runs and session grants. 删除会话状态、运行记录与会话授权。"""
        meta = row['snapshot']['meta']
        session_id = meta['id']
        await self.engine.delete_session(meta['agentId'], session_id)
        run_ids = {run_id for run_id, value in self.db.items('run_provenance')
                   if value.get('sessionId') == session_id}
        run_ids.update(value['runId'] for value in row['snapshot']['messages'] if value.get('runId'))
        checkpoint_ids = {key for key, value in self.db.items('checkpoint') if value['run_id'] in run_ids}
        for bucket in ('checkpoint', 'cut', 'run', 'run_provenance'):
            for key, value in self.db.items(bucket):
                if (bucket in ('checkpoint', 'cut') and key in checkpoint_ids) or key in run_ids:
                    self.db.remove(bucket, key)
        for key, value in self.db.items('session_dispatch'):
            target_run, caller = json.loads(key)
            if caller == session_id or target_run in run_ids:
                self.db.remove('session_dispatch', key)
        for key, _ in self.db.items('session_watch'):
            watcher, target = json.loads(key)
            if watcher == session_id or target == session_id:
                self.db.remove('session_watch', key)
        for key, _ in self.db.items('session_grant'):
            caller, target_type, target_id, _ = json.loads(key)
            if caller == session_id or (target_type == 'session' and target_id == session_id):
                self.db.remove('session_grant', key)

    def capabilities(self, row, scope):
        m = row['snapshot']['meta']
        status = m['status']
        running = status == 'running'
        chat = row['kind'] == 'conversation'
        source_block = chat and row['scope'] != scoped(scope)
        resumable = bool(m['runId']) and self.resumable(m['runId'])
        queued = [q for q in row['snapshot']['queue'] if q.get('mode') == 'queue' and q['status'] == 'pending']
        active_chat = chat and not m.get('archived')
        values = dict(send=active_chat and not running and not source_block,
                      insert=active_chat and running and not source_block,
                      # Queue for the next turn (pending turn while running); priority = queue at the front.
                      # 排队到下一轮（运行中可用）；优先发送 = 排到队首。
                      enqueue=active_chat and running and not source_block,
                      priority=active_chat and running and not source_block,
                      cancelRequest=chat and bool(queued),
                      sendQueued=chat and not running and not source_block and bool(queued),
                      approvalMode=chat and not source_block,
                      summarize=chat and bool(m.get('archived')),
                      stop=status in ('running', 'paused'),
                      resume=(active_chat and resumable and not source_block and
                              status in ('cancelled', 'interrupted', 'forked')) or status == 'paused',
                      # Conversations are archived first and only archived ones can be deleted. / 会话须先归档才能删除。
                      delete=status not in ('running', 'paused') and (not chat or bool(m.get('archived'))),
                      # Archiving is list management, allowed for any visible conversation that is not running.
                      # 归档属于列表管理，任何可见且未运行的会话都可以归档。
                      archive=chat and status not in ('running', 'paused'),
                      fork=active_chat and not source_block and bool(m['checkpoints']),
                      upload=active_chat and not source_block,
                      start=not chat and status == 'idle', pause=not chat and running,
                      interview=not chat, report=not chat, edit=not chat and status == 'idle',
                      respond=any(p['status'] == 'pending' for p in row['snapshot']['prompts']),
                      editMessage=chat and not source_block and not m.get('archived') and
                                  status not in ('running', 'paused'),
                      wake=active_chat and not source_block and not running and
                           any(x.get('held') for x in row['snapshot']['messages']),
                      grants=chat)
        return {k: values.get(k, False) for k in CAPS}

    def resumable(self, run):
        """The run has a checkpoint and no write whose outcome is unknown; the engine refuses to resume those
        (a tool was cut off mid-write), so the user continues with a new message instead.
        有检查点且没有结果未知的写操作；引擎拒绝恢复这类运行（写操作被中途打断），用户改为发新消息继续。"""
        cps = [cp for _, cp in self.db.items('checkpoint') if cp['run_id'] == run]
        return bool(cps) and not max(cps, key=lambda cp: cp['sequence'])['state'].get('unsettled_writes')

    def snapshot(self, kind, ident, scope):
        row = self.get(kind, ident, scope)
        s = deepcopy(row['snapshot'])
        s['meta']['capabilities'] = self.capabilities(row, scope)
        self.decorate(row, s['meta'])
        return s

    def decorate(self, row, meta):
        """Derived, unstored meta fields. / 派生（不存储）的 meta 字段。"""
        if row['kind'] == 'conversation':
            agent = self.agents_svc.items.find(meta['agentId'])
            meta['maxWakeups'] = agent['runtime']['maxWakeups'] if agent else None

    def catalog(self, scope):
        scoped(scope)
        agents = [dict(id=a['id'], name=a['name'], avatar=a['avatar'])
                  for a in self.agents_svc.items.all() if a['enabled']]
        return dict(agents=agents, defaultAgentId=agents[0]['id'] if agents else '', create=bool(agents),
                    createSimulation=bool(agents))

    def list(self, kind, scope, filters):
        owner_key = scoped(scope)
        out = []
        for _, row in self.db.items('resource'):
            if row['kind'] != kind or (row['scope'] != owner_key and not (
                    kind == 'conversation' and owner_key == 'local')):
                continue
            m = row['snapshot']['meta']
            if filters.get('keyword', '').lower() not in m['title'].lower():
                continue
            if filters.get('mode') and filters['mode'] != (m.get('definition') or {}).get('mode'):
                continue
            if filters.get('status') and filters['status'] != m['status']:
                continue
            if kind == 'conversation' and not scope.get('shortcut') and filters.get(
                    'agentId') and filters['agentId'] != m['agentId']:
                continue
            out.append(self.snapshot(kind, m['id'], scope)['meta'])
        return sorted(out, key=lambda m: m.get('createdAt') or '', reverse=True)

    def check_agents(self, ids):
        for agent_id in ids:
            if not self.agent_row(agent_id)['enabled']:
                raise ValueError(f'Agent 已停用：{self.display(agent_id)}')

    def create(self, kind, scope, agent_id=None, definition=None, ident=None, parent_id=None):
        owner = scoped(scope)
        agent_id = definition['agents'][0] if definition else agent_id
        if not agent_id:
            raise ValueError('缺少 agentId')
        self.check_agents(definition['agents'] if definition else [agent_id])
        ident = ident or uid()
        meta = dict(id=ident, title=definition['name'] if definition else '未命名会话', status='idle', runId=None,
                    agentId=agent_id, source=(scope.get('shortcut') or {}).get('shortcut_key', ''),
                    creator='本地用户', round=0,
                    capabilities={k: False for k in CAPS}, checkpoints=[], parentId=parent_id,
                    createdAt=now(), archived=False)
        meta.update(new_conversation_fields() if kind == 'conversation' else {})
        if definition:
            meta['definition'] = definition
        row = dict(kind=kind, scope=owner, scopeObject=scope, snapshot=dict(
            seq=0, meta=meta, messages=[], activities=[], queue=[], prompts=[], report=None))
        self.db.put('resource', self.key(kind, ident), row)
        return self.snapshot(kind, ident, scope)['meta']

    def update_simulation(self, ident, scope, definition):
        row = self.get('simulation', ident, scope)
        if not self.capabilities(row, scope)['edit']:
            raise ValueError('运行中的任务不可编辑')
        self.check_agents(definition['agents'])
        return self.meta(self.key('simulation', ident), title=definition['name'], definition=definition,
                         agentId=definition['agents'][0])['value']

    def emit(self, key, kind, value):
        row = self.db.get('resource', key)
        s = row['snapshot']
        s['seq'] += 1
        if kind in ('message', 'activity', 'queue', 'prompt'):
            field = {'message': 'messages', 'activity': 'activities', 'queue': 'queue', 'prompt': 'prompts'}[kind]
            s[field] = sorted([v for v in s[field] if v['id'] != value['id']] + [value], key=lambda v: v['order'])
        elif kind == 'remove':
            # value: {messages|activities|queue|prompts: [ids]} / 按 id 移除条目（编辑重发）。
            for field, ids in value.items():
                s[field] = [v for v in s[field] if v['id'] not in set(ids)]
        else:
            s[kind] = value
        if kind == 'meta':
            s['meta']['capabilities'] = self.capabilities(row, row['scopeObject'])
            value = deepcopy(s['meta'])
            self.decorate(row, value)
        self.db.put('resource', key, row)
        event = dict(seq=s['seq'], kind=kind, value=deepcopy(value))
        for queue in self.listeners.get(key, set()):
            queue.put_nowait(event)
        if kind == 'prompt':
            # capabilities.respond depends on pending prompts; publish the new value. / respond 能力随待处理提示变化，需同步 meta。
            self.emit(key, 'meta', s['meta'])
        return event

    def edit_scope(self, key, message_id):
        """W1.3: everything an edit of ``message_id`` deletes or archives. / 编辑的影响范围。"""
        s = self.db.get('resource', key)['snapshot']
        m = s['meta']
        target = next((x for x in s['messages'] if x['id'] == message_id), None)
        if target is None or target['role'] != 'user' or target['kind'] != 'chat' or not target.get('startsRun') \
                or not target.get('runId'):
            raise ValueError('这条消息不能编辑')
        deleted = [x for x in s['messages'] if x['order'] >= target['order']]
        runs = {target['runId']} | {x['runId'] for x in deleted if x.get('runId')}
        voided = {cp['id'] for cp in m['checkpoints']
                  if (saved := self.db.get('checkpoint', cp['id'])) and saved['run_id'] in runs}
        branches, sessions = [], []
        for k, r in self.db.items('resource'):
            if r['kind'] != 'conversation':
                continue
            cm = r['snapshot']['meta']
            if cm['parentId'] == m['id'] and cm['forkCheckpointId'] in voided:
                branches += [k, *[d for d in self.descendants(k) if d not in branches]]
            p = cm['provenance']
            if p['parentSessionId'] == m['id'] and p['parentRunId'] in runs:
                sessions += [k, *self.descendants(k)]
        sessions += self.created_by(sessions)
        later = {field: [v['id'] for v in s[field] if v['order'] >= target['order']]
                 for field in ('activities', 'queue', 'prompts')}
        return dict(target=target, messages=[x['id'] for x in deleted], runs=runs, checkpoints=voided,
                    branches=list(dict.fromkeys(branches)), sessions=list(dict.fromkeys(sessions)), later=later)

    def created_by(self, keys):
        """Sessions created by the given ones, at any depth, with their branches. / 这些会话新建出的会话（任意层）。"""
        rows = [(k, r['snapshot']['meta']) for k, r in self.db.items('resource') if r['kind'] == 'conversation']
        out, frontier = [], [k.split(':', 1)[1] for k in keys]
        while frontier:
            parent = frontier.pop()
            for k, cm in rows:
                if cm['provenance']['parentSessionId'] == parent and k not in out and k not in keys:
                    found = [k, *[d for d in self.descendants(k) if d not in out]]
                    out += found
                    frontier += [d.split(':', 1)[1] for d in found]
        return out

    def descendants(self, key):
        """All fork descendants of a conversation (any depth). / 会话的所有分叉后代。"""
        rows = [(k, r) for k, r in self.db.items('resource') if r['kind'] == 'conversation']
        out, frontier = [], [key.split(':', 1)[1]]
        while frontier:
            parent = frontier.pop()
            for k, r in rows:
                if r['snapshot']['meta']['parentId'] == parent and k not in out:
                    out.append(k)
                    frontier.append(r['snapshot']['meta']['id'])
        return out
    def meta(self, key, **changes):
        m = self.db.get('resource', key)['snapshot']['meta']
        m.update(changes)
        return self.emit(key, 'meta', m)

    def message(self, key, text, actor, role='assistant', kind='chat', ident=None, **fields):
        s = self.db.get('resource', key)['snapshot']
        message_id = ident or uid()
        old = next((m for m in s['messages'] if m['id'] == message_id), None)
        m = dict(id=message_id, order=old['order'] if old else s['seq']+1, actor=actor, role=role, kind=kind, text=text,
                 createdAt=old['createdAt'] if old else now(), **{k: v for k, v in fields.items() if v is not None})
        return self.emit(key, 'message', m)

    # ---------- attachments ----------
    def upload(self, kind, ident, scope, filename, content_type, content):
        row = self.get(kind, ident, scope)
        if not self.capabilities(row, scope)['upload']:
            raise ValueError('动作不可用: upload')
        if len(content) > MAX_ATTACHMENT:
            raise ValueError('附件不能超过 20 MB')
        name = safe_filename(filename, 'attachment')
        att_id = uid()
        folder = self.data / 'attachments'
        folder.mkdir(parents=True, exist_ok=True)
        ext = suffix(name)
        (folder / f'{att_id}{ext}').write_bytes(content)
        public = dict(id=att_id, name=name, url=f'/api/attachments/{att_id}',
                      contentType=(content_type or 'application/octet-stream').split(';')[0].strip().lower(),
                      size=len(content))
        self.db.put('attachment', att_id, {**public, 'owner': self.key(kind, ident), 'ext': ext})
        return public

    def attachment(self, att_id):
        row = self.db.get('attachment', att_id)
        if row is None:
            raise NotFound('附件不存在')
        return row, self.data / 'attachments' / f"{att_id}{row['ext']}"

    def owned_attachments(self, key, items):
        out = []
        for item in items:
            row = self.db.get('attachment', str(item.get('id', ''))) if isinstance(item, dict) else None
            if row is None or row['owner'] != key:
                raise ValueError('附件不存在或不属于该会话')
            out.append({k: row[k] for k in ('id', 'name', 'url', 'contentType', 'size')})
        return out

    def content_parts(self, text, attachments):
        parts = [{'type': 'text', 'text': text}]
        for att in attachments:
            row, path = self.attachment(att['id'])
            data = path.read_bytes()
            ctype = row['contentType']
            if ctype in IMAGE_TYPES:
                parts.append({'type': 'image_base64', 'data': base64.b64encode(data).decode(), 'media_type': ctype})
            elif ctype.startswith('text/') or ctype in TEXT_TYPES or row['ext'] in TEXT_EXTENSIONS:
                body = data.decode('utf-8', errors='replace')
                cut = '\n…（已截断）' if len(body) > MAX_ATTACHMENT_TEXT else ''
                parts.append(
                    {'type': 'text', 'text': f"附件 {row['name']}：\n```\n{body[:MAX_ATTACHMENT_TEXT]}{cut}\n```"})
            else:
                parts.append({'type': 'text', 'text': f"[附件 {row['name']}（{ctype}，{row['size']} 字节）无法以文本读取]"})
        return parts

    # ---------- commands ----------
    async def command(self, kind, ident, scope, command):
        key = self.key(kind, ident)
        lock = self.locks.setdefault(key, asyncio.Lock())
        async with lock:
            row = self.get(kind, ident, scope)
            action = command['type']
            # Receipts dedupe commands that create something; cancel/steer name an existing request by its id.
            # 回执只用于会创建内容的命令去重；取消、插话等命令用 requestId 指向已有请求。
            request_id = command.get('requestId') if action in RECEIPTED else None
            receipt_key = json.dumps([key, request_id])
            if request_id and (saved := self.db.get('receipt', receipt_key)):
                return saved
            cap = {'generateReport': 'report', 'unarchive': 'archive', 'editPreview': 'editMessage',
                   'listGrants': 'grants', 'revokeGrant': 'grants', 'reorderQueue': 'cancelRequest',
                   'steerQueued': 'cancelRequest', 'editQueued': 'cancelRequest',
                   'setApprovalMode': 'approvalMode'}.get(action, action)
            if action == 'send':
                cap = command['mode']
            if not self.capabilities(row, scope).get(cap):
                raise ValueError(f'动作不可用: {action}')
            stopping = self.tasks.get(key) if action == 'stop' else None
            stopped_run = row['snapshot']['meta']['runId']
            result = await self.execute(key, row, command)
            if request_id:
                self.db.put('receipt', receipt_key, result)
        if stopping:
            # Release the command lock before joining: completed chat tails may drain their queue.
            # 收拢前释放命令锁，已完成聊天的收尾可能需要此锁处理队列。
            outcome, = await asyncio.gather(asyncio.shield(stopping), return_exceptions=True)
            if isinstance(outcome, BaseException) and not isinstance(outcome, asyncio.CancelledError):
                raise outcome
            if (not self.closed and self.owns(key, stopped_run)
                    and self.db.get('resource', key)['snapshot']['meta']['status'] in ('running', 'paused')):
                # Cancellation before coroutine entry cannot run its exception handler. / 入口前取消不会执行异常处理。
                status = 'interrupted' if kind == 'conversation' and self.closing else 'cancelled'
                self.meta(key, status=status)
                if kind == 'conversation' and not self.closing:
                    await self.sessions.settled(ident, stopped_run, 'cancelled', False)
        return result

    async def execute(self, key, row, c):
        action = c['type']
        m = row['snapshot']['meta']
        if action == 'send':
            return await self.send_command(key, row, c)
        if action in ('wake', 'editPreview', 'editMessage', 'listGrants', 'revokeGrant'):
            return await self.session_command(key, m, c)
        if action in ('cancelRequest', 'reorderQueue', 'steerQueued', 'sendQueued', 'editQueued'):
            return await self.queue_command(key, m, c)
        if action == 'setApprovalMode':  # Read at each approval, so it applies immediately. / 每次审批时读取，立即生效。
            return {'events': [self.meta(key, approvalMode=c['approvalMode'])]}
        if action in ('stop', 'resume', 'start', 'pause'):
            return await self.control_command(key, row, action)
        if action == 'fork':
            return await self.fork(row, c['checkpointId'])
        if action in ('archive', 'unarchive'):
            # Branches follow their parent so the fork tree stays intact in both views. / 分支随父会话一起归档或恢复。
            flag = action == 'archive'
            if flag:  # An archived conversation never sends its queue. / 归档的会话不再发送排队消息。
                for item in self.queued(key):
                    self.emit(key, 'queue', {**item, 'status': 'cancelled'})
            own = self.meta(key, archived=flag, archivedAt=now() if flag else None)
            for child_key in self.descendants(key):
                child = self.db.get('resource', child_key)['snapshot']['meta']
                if bool(child.get('archived')) != flag and child['status'] not in ('running', 'paused'):
                    self.meta(child_key, archived=flag, archivedAt=now() if flag else None)
            return {'events': [own]}
        if action == 'delete':
            if row['kind'] == 'conversation':
                await self.delete_conversation_data(row)
            self.db.remove('resource', key)
            for att_key, att in self.db.items('attachment'):
                if att['owner'] == key:
                    self.db.remove('attachment', att_key)
                    (self.data / 'attachments' / f"{att_key}{att['ext']}").unlink(missing_ok=True)
            return {}
        if action == 'interview':
            return await self.interview_command(key, m, c)
        if action == 'respond':
            prompt = next((p for p in row['snapshot']['prompts'] if p['id'] == c['promptId']), None)
            channel = self.channels.get(key)
            if prompt is None or prompt['status'] != 'pending' or channel is None:
                raise ValueError('该提示不存在或已处理')
            return {'events': [await channel.respond(prompt, c.get('approved'), c.get('answer'), c.get('choice'))]}
        if action == 'generateReport':
            content = render_report(m, row['snapshot']['messages'], self.display)
            return {'events': [self.emit(key, 'report', content)]}
        raise ValueError('未知命令')

    async def send_command(self, key, row, c):
        m = row['snapshot']['meta']
        text = c['text'].strip()
        if not text:
            raise ValueError('消息不能为空')
        attachments = self.owned_attachments(key, c.get('attachments') or [])
        if c['mode'] in ('enqueue', 'priority'):
            return {'events': [self.enqueue(key, c, text, attachments)]}
        if m['status'] == 'running':
            if attachments:
                raise ValueError('运行中插入的消息暂不支持附件')
            await (await self.agent(m['agentId'])).send_message(m['runId'], text, session_id=m['id'],
                                                                message_id=c['requestId'])
            self.emit(key, 'queue', dict(id=c['requestId'], order=row['snapshot']['seq'] + 1, text=text,
                                         status='accepted', runId=m['runId']))
            if m['autoWakeups']:
                self.meta(key, autoWakeups=0)
            return {'events': [self.live_message(key, text, '你', 'chat', ident=c['requestId'], runId=m['runId'])]}
        turn = Turn(personal=True, attachments=tuple(attachments), message=dict(ident=c['requestId']))
        return {'events': [(await self.start_turn(key, text, turn))['event']]}

    async def control_command(self, key, row, action):
        m = row['snapshot']['meta']
        if action == 'stop':
            if row['kind'] == 'conversation':
                task = self.tasks[key]
                if task not in self.stopping and not task.done() and not task.cancelling():
                    try:
                        self.engine.cancel_run(m['runId'], reason='user_stop')
                    except NotFoundError:
                        # The host owns the consumer even before the engine registers its run.
                        # 引擎登记运行前，消费者任务也由宿主持有并负责取消。
                        task.cancel()
                    self.stopping.add(task)
            else:
                if not self.tasks[key].cancelling():
                    self.tasks[key].cancel()
            return {}
        if action == 'resume':
            if row['kind'] == 'conversation':
                await self.agent(m['agentId'])
                self.meta(key, status='running')
                self.spawn(key, self.run_chat(key, None, m['runId']))
            else:
                self.gates[key].set()
                self.meta(key, status='running')
            return {}
        if action == 'start':
            for agent_id in m['definition']['agents']:
                await self.agent(agent_id)
            self.gates[key] = asyncio.Event()
            self.gates[key].set()
            self.meta(key, status='running', runId=uid())
            self.spawn(key, self.run_simulation(key))
            return {}
        if action == 'pause':
            self.gates[key].clear()
            return {'events': [self.meta(key, status='paused')]}

    async def interview_command(self, key, m, c):
        d = m['definition']
        if c['target'] != 'all' and c['target'] not in d['agents']:
            raise ValueError('采访对象不属于任务')
        if not c['question'].strip():
            raise ValueError('采访问题不能为空')
        targets = d['agents'] if c['target'] == 'all' else [c['target']]
        answers = []
        for target in targets:
            agent = await self.agent(target)
            answer = await agent.run(f"任务目标：{d['objective']}\n采访问题：{c['question']}",
                                     session_id=f"interview:{m['id']}:{target}")
            answers.append(f'{self.display(target)}: {answer}')
        event = self.message(key, '\n\n'.join(answers), '采访', kind='interview',
                             ident=c['requestId'], target=c['target'], question=c['question'])
        return {'events': [event]}

    @staticmethod
    def engine_provenance(provenance):
        """The plugin reads only depth and chain. / 插件只识别 depth 与 chain。"""
        return {'depth': provenance['depth'], 'chain': list(provenance['chain'])}

    def grant_title(self, grant):
        if grant['targetType'] == 'agent':
            return self.display(grant['targetId'])
        row = self.db.get('resource', self.key('conversation', grant['targetId']))
        return row['snapshot']['meta']['title'] if row else grant['targetId']

    async def start_turn(self, key, text, turn):
        """Start a new run on an idle conversation; the caller holds the conversation lock.
        在空闲会话上开启新一轮；调用方持有会话锁。"""
        row = self.db.get('resource', key)
        s, m = row['snapshot'], row['snapshot']['meta']
        await self.agent(m['agentId'])
        run = uid()
        held = [x for x in s['messages'] if x.get('held')] if turn.personal else []
        parts = [x['text'] for x in held] + ([text] if text else [])
        if not parts:
            raise ValueError('消息不能为空')
        self.sessions.record_run(run, m['id'], turn.provenance or m['provenance'])
        changes = dict(status='running', runId=run)
        if turn.personal:
            changes['autoWakeups'] = 0
        if not s['messages'] and text and not turn.keep_title:
            changes['title'] = text[:40]
        self.meta(key, **changes)
        for x in held:
            self.emit(key, 'message', {**{k: v for k, v in x.items() if k != 'held'}, 'runId': run})
        event = None
        if text is not None:
            fields = {'ident': None, 'actor': '你', 'kind': 'chat', 'startsRun': True, **(turn.message or {})}
            event = self.message(key, text, fields.pop('actor'), 'user', fields.pop('kind'), ident=fields.pop('ident'),
                                 attachments=list(turn.attachments) or None, runId=run, **fields)
        origin = 'notice' if turn.origin == 'notice' else 'user'
        self.spawn(key, self.run_chat(key, '\n\n'.join(parts), run, turn.attachments, origin))
        return {'run': run, 'event': event}

    async def halt(self, key, quiet_for):
        """Stop a running conversation for edit without notifying ``quiet_for``; wait until it settles.
        为编辑停止运行中的会话，不通知 quiet_for，并等待它结束。"""
        m = self.db.get('resource', key)['snapshot']['meta']
        if m['status'] != 'running':
            return
        self.sessions.suppress(m['runId'], quiet_for)
        for _ in range(int(HALT_TIMEOUT / 0.05)):
            if self.db.get('resource', key)['snapshot']['meta']['status'] != 'running':
                return
            task = self.tasks.get(key)
            if task not in self.stopping and not (task and task.cancelling()):
                try:
                    self.engine.cancel_run(m['runId'], reason='host_halt')
                except NotFoundError:
                    pass  # Not registered yet or already ended; re-check status. / 尚未登记或已结束，重新检查状态。
                else:
                    if task and not task.done():
                        self.stopping.add(task)
            await asyncio.sleep(0.05)
        raise RuntimeError(f'会话未能在 {HALT_TIMEOUT} 秒内停止：{m["title"]}')

    async def fork(self, row, checkpoint_id):
        """Branch a conversation at one stored cut. / 在一个切点开分支。"""
        m = row['snapshot']['meta']
        # Every send is its own run; fork from the run that owns the chosen checkpoint, not only the latest.
        # 每次发送都是一次独立运行；按切点所属的运行分叉，而不只是最近一次。
        saved = self.db.get('checkpoint', checkpoint_id)
        if saved is None or checkpoint_id not in {cp['id'] for cp in m['checkpoints']}:
            raise ValueError('分叉点不存在')
        # The engine writes the branch session history from the cut (3.3.0); provenance is the host's.
        # 引擎按切点写入分支会话历史；来源链由宿主注入。
        provenance = deepcopy(m['provenance'])
        child = await (await self.agent(m['agentId'])).fork_run(
            saved['run_id'], checkpoint_id,
            metadata={**LOCAL_IDENTITY, 'session_provenance': self.engine_provenance(provenance)})
        self.create('conversation', row['scopeObject'], m['agentId'], ident=child.session_id, parent_id=m['id'])
        child_key = self.key('conversation', child.session_id)
        cut = self.db.get('cut', checkpoint_id)
        child_row = self.db.get('resource', child_key)
        child_row['snapshot']['messages'] = cut['messages']
        # New messages are ordered by seq: start after the copied ones. / 新消息按 seq 排序，从复制的消息之后开始。
        child_row['snapshot']['seq'] = max((x['order'] for x in cut['messages']), default=0)
        self.db.put('resource', child_key, child_row)
        self.sessions.record_run(child.run_id, child.session_id, provenance)
        # The engine leaves the branch run stopped at the cut; 'forked' tells it apart from a run the user stopped.
        # 引擎让分支运行停在切点；用 forked 与用户停止的运行区分。
        self.meta(child_key, status='forked', runId=child.run_id, title=m['title']+' · 分支',
                  provenance=provenance, forkCheckpointId=checkpoint_id)
        return {'resource': {'kind': 'conversation', 'scope': row['scopeObject'], 'id': child.session_id}}

    def queued(self, key):
        """Requests waiting for a later turn, in queue order. / 等待后续轮次的请求（按队列顺序）。"""
        queue = self.db.get('resource', key)['snapshot']['queue']
        return [q for q in queue if q.get('mode') == 'queue' and q['status'] == 'pending']

    def enqueue(self, key, c, text, attachments):
        """Queue a message for the next turn; priority puts it first. / 排队到下一轮，优先发送排到队首。"""
        s = self.db.get('resource', key)['snapshot']
        pending = self.queued(key)
        order = pending[0]['order'] - 1 if c['mode'] == 'priority' and pending else s['seq'] + 1
        item = dict(id=c['requestId'], order=order, text=text, status='pending', mode='queue')
        if attachments:  # Optional field: absent rather than null. / 可选字段：不写 null。
            item['attachments'] = attachments
        return self.emit(key, 'queue', item)

    async def queue_command(self, key, m, c):
        """Cancel, reorder, steer into the running turn, or send the next queued message.
        取消、调整顺序、立即插话或发送下一条排队消息。"""
        action, pending = c['type'], self.queued(key)
        if action == 'sendQueued':
            await self.next_queued(key)
            return {}
        if action == 'reorderQueue':
            if sorted(c['ids']) != sorted(q['id'] for q in pending):
                raise ValueError('队列已变化，请刷新后重试')
            orders = sorted(q['order'] for q in pending)
            by_id = {q['id']: q for q in pending}
            moved = zip(c['ids'], orders, strict=True)
            return {'events': [self.emit(key, 'queue', {**by_id[i], 'order': o}) for i, o in moved]}
        item = next((q for q in pending if q['id'] == c['requestId']), None)
        if item is None:
            raise ValueError('该排队消息不存在或已发送')
        if action == 'editQueued':
            text = c['text'].strip()
            if not text:
                raise ValueError('消息不能为空')
            return {'events': [self.emit(key, 'queue', {**item, 'text': text})]}
        if action == 'cancelRequest':
            return {'events': [self.emit(key, 'queue', {**item, 'status': 'cancelled'})]}
        if m['status'] != 'running':
            raise ValueError('当前没有运行，不能插话')
        if item.get('attachments'):
            raise ValueError('运行中插入的消息暂不支持附件')
        await (await self.agent(m['agentId'])).send_message(m['runId'], item['text'], session_id=m['id'],
                                                            message_id=item['id'])
        self.emit(key, 'queue', {**item, 'mode': 'insert', 'status': 'accepted', 'runId': m['runId']})
        return {'events': [self.live_message(key, item['text'], '你', 'chat', ident=item['id'], runId=m['runId'])]}

    async def next_queued(self, key):
        """Start the next turn with the first queued message; the caller holds the conversation lock.
        用队首消息开启下一轮；调用方持有会话锁。"""
        item = self.queued(key)[0]
        turn = Turn(personal=True, attachments=tuple(item.get('attachments') or ()), message=dict(ident=item['id']))
        await self.start_turn(key, item['text'], turn)
        self.emit(key, 'queue', {**item, 'status': 'done'})

    def summary_messages(self, ident, scope, model_ref, prompt):
        """Validate a summary request of an archived conversation; return the model input.
        校验归档会话的摘要请求并返回模型输入。"""
        row = self.get('conversation', ident, scope)
        if not self.capabilities(row, scope)['summarize']:
            raise ValueError('只能为已归档的会话提取摘要')
        if not prompt.strip():
            raise ValueError('提示词不能为空')
        resolved = self.providers.resolve(model_ref)
        if resolved is None or resolved[1]['type'] != 'llm':
            raise ValueError('模型不可用，请在「模型」里检查提供商与模型')
        lines = [f"{'用户' if x['role'] == 'user' else '助手'}：{x['text']}" for x in row['snapshot']['messages']
                 if x['kind'] == 'chat' and x['role'] in ('user', 'assistant') and x['text'].strip()]
        if not lines:
            raise ValueError('会话没有可总结的内容')
        return [{'role': 'system', 'content': prompt}, {'role': 'user', 'content': '\n\n'.join(lines)}]

    async def summarize(self, ident, model_ref, prompt, messages):
        """Stream the summary text and store it on the conversation when complete. / 流式输出摘要，完成后保存。"""
        provider, entry, api_key = self.providers.resolve(model_ref)
        client = self.model if self.model is not None else openai_client(provider['baseUrl'], api_key, entry['id'])
        text = ''
        try:
            async for chunk in client.stream(messages):
                if chunk.content_delta:
                    text += chunk.content_delta
                    yield chunk.content_delta
        finally:
            if client is not self.model:
                await client.close()
        summary = dict(text=text, model=model_ref, prompt=prompt, createdAt=now())
        self.meta(self.key('conversation', ident), summary=summary)

    async def session_command(self, key, m, c):
        """Edit-and-resend, wake-up and grant commands. / 编辑重发、继续与授权命令。"""
        action = c['type']
        if action == 'wake':
            await self.start_turn(key, None, Turn(personal=True))
            return {}
        if action == 'editPreview':
            scope = self.edit_scope(key, c['messageId'])
            return {'preview': {k: len(scope[k]) for k in ('messages', 'branches', 'sessions')}}
        if action == 'editMessage':
            return await self.edit_message(key, c)
        if action == 'listGrants':
            return {'grants': [{**g, 'targetTitle': self.grant_title(g)} for g in self.sessions.grants(m['id'])]}
        self.sessions.revoke_grant(m['id'], c['grantId'])
        return {}

    async def edit_message(self, key, c):
        """W1.4: delete the edited message and everything after it, archive affected branches and created
        sessions, rewind the engine session, then resend. / 编辑重发。"""
        m = self.db.get('resource', key)['snapshot']['meta']
        text = (c.get('text') or '').strip()
        if not text:
            raise ValueError('消息不能为空')
        attachments = self.owned_attachments(key, c['attachments'])
        scope = self.edit_scope(key, c['messageId'])
        agent = await self.agent(m['agentId'])
        if not await agent.can_rewind(m['id'], before_run_id=scope['target']['runId']):
            raise ValueError('这条消息所在的运行无法回退，不能编辑')
        targets = [*scope['branches'], *scope['sessions']]
        edited = {'conversationId': m['id'], 'messageId': scope['target']['id']}
        # Hold every affected conversation's lock so nothing is sent to it between stop and archive; stop running
        # branches and created sessions without notifying this conversation (M3).
        # 持有所有受影响会话的锁，停止与归档之间不会被派发；停止运行中的分支与派生会话且不通知本会话。
        async with AsyncExitStack() as stack:
            for child_key in sorted(targets):
                await stack.enter_async_context(self.locks.setdefault(child_key, asyncio.Lock()))
            for child_key in targets:
                await self.halt(child_key, m['id'])
            await agent.rewind_session(m['id'], before_run_id=scope['target']['runId'])
            for child_key in targets:
                if not self.db.get('resource', child_key)['snapshot']['meta']['archived']:
                    self.meta(child_key, archived=True, archivedAt=now(), archivedReason='edited', editedFrom=edited)
        self.sessions.forget_runs(m['id'], scope['runs'])
        for cp in scope['checkpoints']:
            self.db.remove('cut', cp)
        self.emit(key, 'remove', {'messages': scope['messages'], **scope['later']})
        kept = [cp for cp in m['checkpoints'] if cp['id'] not in scope['checkpoints']]
        self.meta(key, checkpoints=kept, autoWakeups=0)
        turn = Turn(personal=True, attachments=tuple(attachments), message=dict(ident=c.get('requestId')))
        return {'events': [(await self.start_turn(key, text, turn))['event']]}

    async def run_chat(self, key, text, run, attachments=(), origin='user'):
        row = self.db.get('resource', key)
        m = row['snapshot']['meta']
        agent_row = self.agent_row(m['agentId'])
        actor = self.display(m['agentId'])
        reply = self.replies[key] = _Reply(self, key, actor, run)
        # Every run gets the prompt channel: engine approvals and questions, and host session-access prompts.
        # 每次运行都有提示通道：引擎的审批与提问，以及宿主的会话授权提示。
        channel = self.channels[key] = PromptChannel(self, key, run)
        options = RunOptions(run_id=run, interaction_channel=channel.engine, metadata=self.run_metadata(m, run, origin))
        settled_status = None  # Terminal status once the run settled. / 运行结束后的终态。
        task = text if text is not None else next(
            (x['text'] for x in reversed(row['snapshot']['messages']) if x['role'] == 'user'), '')
        record = dict(id=run, agentId=m['agentId'], conversationId=m['id'], task=task, success=False, error='',
                      toolCalls=[], inputTokens=0, outputTokens=0, durationMs=0,
                      model=agent_row['models']['main'] or '',
                      createdAt=now())
        started = time.monotonic()
        try:
            agent = await self.agent(m['agentId'])
            if text is None:
                stream = agent.stream_resume_run(run, options=options)
            else:
                prompt = [LLMMessage(role='user', content=self.content_parts(
                    text, attachments))] if attachments else text
                stream = agent.stream_run(prompt, session_id=m['id'], options=options)
            async with aclosing(stream):
                async for event in stream:
                    typ = self.fold_chat_event(reply, record, event)
                    if typ in ('done', 'cancelled', 'error'):
                        settled_status = self.terminal(reply, record, event, typ)
                    self.ack_queue(key, event)
                    if typ not in ('stream_delta', 'thinking_delta', 'tool_args_preview'):
                        await self.sync_checkpoints(key, run)
            if settled_status:
                await self.mark_rewindable(key, run)
            await self.sync_checkpoints(key, run, final=True)
        except asyncio.CancelledError as exc:
            settled_status = self.settle_chat_cancel(key, run, settled_status, exc)
        except Exception as exc:
            settled_status = self.failed(reply, record, exc, settled_status)
        finally:
            record['durationMs'] = int((time.monotonic() - started) * 1000)
            await self.close_run(channel, reply, record)
        if settled_status:
            await self.sessions.settled(m['id'], run, settled_status, self.closing)
            if settled_status == 'done' and not self.closing:
                await self.drain(key)

    def settle_chat_cancel(self, key, run, settled_status, error):
        if settled_status:
            # Cancelled during the tail: the run already finished; keep it and let startup notify.
            # 收尾阶段被取消：运行已结束，保留终态，由启动时补发通知。
            self.sessions.settle(run, settled_status)
            raise error
        elif asyncio.current_task() in self.stopping and not self.closing:
            settled_status = 'cancelled'
            if self.owns(key, run):
                self.meta(key, status='cancelled')
        else:
            if self.owns(key, run):
                self.meta(key, status='interrupted')
            raise error
        return settled_status

    def fold_chat_event(self, reply, record, event):
        typ = event.type.value
        tool_error = None
        if typ == 'cost_update':
            # Cumulative for the run (core/llm_caller.py). / 本次运行的累计值。
            record['inputTokens'] = event.metadata['input_tokens']
            record['outputTokens'] = event.metadata['output_tokens']
            reply.usage = {'inputTokens': record['inputTokens'], 'outputTokens': record['outputTokens']}
        elif typ == 'tool_result':
            tool_error = self.tool_failures.pop(record['conversationId'], event.tool_call_id)
            record['toolCalls'].append(dict(name=event.tool_name, success=tool_error is None, error=tool_error or ''))
        if reply.handle(event, typ, tool_error):
            pass
        elif typ in ('plan_created', 'step_start', 'step_completed', 'state_change'):
            kind = 'step' if typ.startswith('step_') else 'plan' if typ == 'plan_created' else 'round'
            stable = f'{reply.run}:step:{event.step_id}' if event.step_id else f'{reply.run}:{typ}'
            reply.activity(event, kind, stable, 'completed' if typ == 'step_completed' else typ)
        return typ

    async def close_run(self, channel, reply, record):
        """Release what a run held; a newer run may own the conversation by now.
        释放运行占用的通道与回复；此时新一轮可能已占用该会话。"""
        try:
            await channel.close()
        finally:
            if self.channels.get(reply.key) is channel:
                self.channels.pop(reply.key)
            if self.replies.get(reply.key) is reply:
                self.replies.pop(reply.key)
            self.runs.record(record)

    async def drain(self, key):
        """After a completed turn, the next queued message starts the following turn; a failed or stopped
        turn leaves the queue paused for the user. 一轮正常完成后由队首消息开启下一轮；失败或停止时队列暂停。"""
        async with self.locks.setdefault(key, asyncio.Lock()):
            row = self.db.get('resource', key)
            if row and row['snapshot']['meta']['status'] != 'running' and self.queued(key):
                await self.next_queued(key)

    def run_metadata(self, m, run, origin):
        """Run metadata the sessions plugin reads (W3.4). / sessions 插件读取的运行 metadata。"""
        provenance = self.sessions.run_record(run)
        return {**LOCAL_IDENTITY, 'session_title': m['title'], 'turn_origin': origin,
                'session_provenance': self.engine_provenance(provenance)}

    def terminal(self, reply, record, event, typ):
        """Apply a terminal engine event; return the settled status, or None when shutdown interrupted the run.
        处理终止事件；返回终态，关闭服务导致的中断返回 None。"""
        reply.flush()
        if self.closing and typ == 'cancelled':
            # Shutdown stops a run at the event boundary: interrupted, no notice. / 关闭服务时记为已中断，不通知。
            self.meta(reply.key, status='interrupted')
            record['error'] = '宿主关闭'
            return None
        self.meta(reply.key, status={'done': 'completed', 'cancelled': 'cancelled', 'error': 'failed'}[typ])
        record['success'] = typ == 'done'
        if typ == 'error':
            record['error'] = str(event.content)
            reply.activity(event, 'error', uid(), 'failed')
        return typ

    def failed(self, reply, record, exc, settled_status):
        """A host-side failure. After the run settled it keeps its terminal status, and a newer run's status is
        never overwritten (N2). 宿主侧失败：运行已结束时保留原终态，且不覆盖新一轮的状态。"""
        reply.flush()
        self.message(reply.key, str(exc), '运行错误', 'system', 'phase', runId=reply.run)
        record['error'] = str(exc)
        if settled_status is not None:
            return settled_status
        record['success'] = False
        if self.owns(reply.key, reply.run):
            self.meta(reply.key, status='failed')
        return 'error'

    def ack_queue(self, key, event):
        """Mark live inputs the engine consumed. / 标记引擎已处理的插话。"""
        for request in event.metadata.get('processed_message_ids', []):
            current = self.db.get('resource', key)['snapshot']
            queued = next((q for q in current['queue'] if q['id'] == request), None)
            if queued:
                self.emit(key, 'queue', {**queued, 'status': 'done'})

    def live_message(self, key, text, actor, kind, **fields):
        """Record a live input (user insertion, dispatched text, injected notice). The engine reads it before the
        next model call, so the running reply splits there and the input moves to that point (``_Reply.read``).
        记录运行中的输入；引擎在下一次调用模型前读取它，回复在那里切分，输入移到该位置。"""
        event = self.message(key, text, actor, 'user', kind, **fields)
        if (reply := self.replies.get(key)) is not None:
            reply.inputs.append(event['value']['id'])
        return event

    async def mark_rewindable(self, key, run):
        """Flag the user message that started ``run`` as editable when the engine can rewind it.
        引擎能回退该轮时，把开启它的用户消息标记为可编辑。"""
        row = self.db.get('resource', key)
        if row is None:
            return
        starter = next((x for x in row['snapshot']['messages'] if x.get('runId') == run and x.get('startsRun')), None)
        if starter is None or starter.get('rewindable'):
            return
        agent = await self.agent(row['snapshot']['meta']['agentId'])
        if await agent.can_rewind(row['snapshot']['meta']['id'], before_run_id=run):
            self.emit(key, 'message', {**starter, 'rewindable': True})

    async def sync_checkpoints(self, key, run, final=False):
        """Record forkable cuts with the transcript and the reply they end on.
        Mid-run cuts are seen before the reply finishes, so at the end of a run the latest cut is re-anchored
        to the finished assistant reply: every reply then offers 「从这里分叉」.
        记录切点及其对应的回复；运行结束时把最后一个切点绑定到刚完成的助手回复，使每条回复都能分叉。"""
        cuts = [cp for cp in await self.checkpoints.list_checkpoints(run) if cp.forkable]
        listed = []
        for i, cp in enumerate(cuts):
            cut = self.db.get('cut', cp.id)
            if final and i == len(cuts) - 1:
                messages = self.run_view(self.db.get('resource', key)['snapshot'], run)
                replies = [msg for msg in messages if msg['role'] == 'assistant' and msg.get('kind') == 'chat']
                if replies:
                    cut = {'messages': messages, 'messageId': replies[-1]['id']}
                    self.db.put('cut', cp.id, cut)
            if cut is None:
                messages = self.run_view(self.db.get('resource', key)['snapshot'], run)
                cut = {'messages': messages, 'messageId': messages[-1]['id'] if messages else None}
                self.db.put('cut', cp.id, cut)
            item = dict(id=cp.id, label=f'{cp.sequence} · {cp.kind}')
            if cut.get('messageId'):
                item['messageId'] = cut['messageId']
            listed.append(item)
        meta = self.db.get('resource', key)['snapshot']['meta']
        previous = [c for c in meta['checkpoints'] if c['id'] not in {i['id'] for i in listed}]
        if previous + listed != meta['checkpoints']:
            self.meta(key, checkpoints=previous + listed)

    @staticmethod
    def run_view(snapshot, run):
        """Committed messages up to and including ``run``; a newer run's messages are excluded (N1).
        截至本轮（含）的已提交消息，排除之后新一轮的消息。"""
        own = [x['order'] for x in snapshot['messages'] if x.get('runId') == run]
        start = min(own) if own else None
        return [x for x in snapshot['messages'] if not x.get('streaming')
                and (start is None or x['order'] < start or x.get('runId') == run)]

    async def run_discussion(self, key, agents, d, task_ids):
        m = self.db.get('resource', key)['snapshot']['meta']
        factory = await self.host_tasks.discussion(f"{m['id']}-{uid()}", d, task_ids)
        session = MultiAgentSession(
            agents=agents[1:] if d['mode'] == 'supervisor' else agents,
            runtime=self.engine.tasks, contract_factory=factory,
            config=SessionConfig(mode=SessionMode(d['mode']),
                                 topic=f"{d['topic']}\n目标：{d['objective']}\n{d['background']}\n{d['persona']}",
                                 max_rounds=d['maxRounds'],
                                 supervisor=agents[0] if d['mode'] == 'supervisor' else None))
        async for event in session.stream():
            await self.gates[key].wait()
            typ = str(event.type)
            self.meta(key, round=event.round_num)
            if typ == 'message':
                self.message(key, event.content, self.display(event.agent_name))
            elif typ in ('round_start', 'round_end', 'system'):
                self.message(key, event.content or typ, '系统阶段', 'system', 'phase')
            elif typ == 'error':
                raise RuntimeError(event.content)
            elif typ == 'done':
                self.meta(key, status='completed')

    async def run_simulation(self, key):
        row = self.db.get('resource', key)
        m, d = row['snapshot']['meta'], row['snapshot']['meta']['definition']
        task_ids = []
        try:
            agents = [await self.agent(agent_id) for agent_id in d['agents']]
            if d['mode'] in ('group_chat', 'supervisor'):
                await self.run_discussion(key, agents, d, task_ids)
            else:
                adapter = SIMULATION_MODE_ADAPTERS[d['mode']]
                profiles = [AgentProfile(name=a.name, role=d['persona'] or adapter.default_agents[i %
                                         len(adapter.default_agents)].role) for i, a in enumerate(agents)]
                background = d['background'] + \
                    (f"\n红方目标：{d['redObjective']}\n蓝方目标：{d['blueObjective']}" if d['mode'] == 'redblue' else '')
                scenario = adapter.build_scenario(d['topic'], d['objective'], id=m['id'],
                                                  max_steps=d['maxSteps'], background=background, agents=profiles)
                runner = adapter.build_runner({a.name: AgentPolicyAdapter(
                    a, session_id=f"simulation:{m['id']}:{a.name}") for a in agents})
                async for event in runner.stream(scenario):
                    await self.gates[key].wait()
                    typ = str(event.type)
                    if typ == 'error':
                        raise RuntimeError(event.content)
                    if event.step is not None:
                        self.meta(key, round=event.step.step_id)
                        if typ == 'step_completed':
                            self.message(key, event.step.action.intent, self.display(event.step.actor))
                    else:
                        self.message(key, event.content or typ, '系统阶段', 'system', 'phase')
                    if typ == 'done':
                        self.meta(key, status='completed')
        except asyncio.CancelledError:
            try:
                if task_ids and not self.closing:
                    await self.host_tasks.stop_discussion(task_ids)
            except Exception as exc:
                self.meta(key, status='failed')
                self.message(key, str(exc), '运行错误', 'system', 'phase')
                raise
            self.meta(key, status='cancelled')
            raise
        except Exception as exc:
            self.meta(key, status='failed')
            self.message(key, str(exc), '运行错误', 'system', 'phase')

    def restart_state(self):
        """Nothing runs at startup: running work becomes interrupted or failed, open prompts expire.
        启动时没有任何运行：运行中的工作记为中断或失败，未答提示过期。"""
        for key, row in self.db.items('resource'):
            if row['snapshot']['meta']['status'] in ('running', 'paused'):
                row['snapshot']['meta']['status'] = 'interrupted' if row['kind'] == 'conversation' else 'failed'
                row['snapshot']['seq'] += 1
                self.db.put('resource', key, row)
            self.clear_streaming(key)
            expire_pending(self, key)
        for row in self.evals.items.all():
            if row['status'] == 'running':
                self.evals.items.put({**row, 'status': 'failed', 'error': '宿主重启，评估已中断'})
        for row in self.tool_calls.items.all():
            if row['status'] == 'running':
                approval = row.get('approval')
                if approval and approval['status'] == 'pending':
                    row = {**row, 'approval': {**approval, 'status': 'expired'}}
                self.tool_calls.items.put({**row, 'status': 'interrupted', 'completedAt': now(), 'result': {
                    'runId': row['runId'], 'toolCallId': '', 'toolName': row['tool'],
                    'arguments': deepcopy(row['arguments']), 'success': False, 'content': None,
                    'error': {'code': 'tool.interrupted', 'reason': '宿主重启，工具调用已中断'},
                    'durationMs': 0, 'artifacts': []}})

    async def recover(self):
        """Initialize demo resources and replay settled notices. / 初始化演示资源并补发已完成通知。"""
        if self.seed_requested:
            await seed_demo(self)
            self.seed_requested = False
        await self.host_tasks.start()
        await self.sessions.replay()

    def clear_streaming(self, key):
        """Nothing streams at startup: close stale streaming replies (N6). / 启动时关闭残留的流式回复。"""
        for m in self.db.get('resource', key)['snapshot']['messages']:
            if m.get('streaming'):
                fields = {'streaming': False}
                if 'parts' in m:
                    fields['parts'] = [{**p, 'status': 'interrupted'} if p.get('status') == 'running' else p
                                       for p in m['parts']]
                self.emit(key, 'message', {**m, **fields})

    def spawn(self, key, coro):
        """Start and track a run task; a displaced task stays tracked until it ends (N3). / 启动并跟踪运行任务。"""
        task = asyncio.create_task(coro)
        self.tasks[key] = task
        self.running.add(task)
        task.add_done_callback(self._finished)
        return task

    def _finished(self, task):
        self.running.discard(task)
        self.stopping.discard(task)
        if not task.cancelled() and task.exception() is not None:
            logger.error('run task failed', exc_info=task.exception())

    def owns(self, key, run):
        """Whether ``run`` is still the conversation's current run. / run 是否仍是会话当前运行。"""
        row = self.db.get('resource', key)
        return row is not None and row['snapshot']['meta']['runId'] == run

    async def close(self):
        if self.closed:
            return
        self.closing = True
        errors = []
        while tasks := [t for t in [*self.running, *self.evals.tasks.values()] if not t.done()]:
            for task in tasks:
                if task not in self.stopping and not task.cancelling():
                    self.stopping.add(task)
                    task.cancel()
            results = await asyncio.gather(*tasks, return_exceptions=True)
            errors.extend(e for e in results if isinstance(e, BaseException)
                          and not isinstance(e, asyncio.CancelledError))
        # Do not release borrowed resources if engine shutdown fails. / 引擎未停止时不得释放其借用资源。
        async with self.agent_lock:
            await self.engine.close()
            if self.tool_engine is not None:
                await self.tool_engine.close()
            await self.agents_svc.close_validation_hosts()
        try:
            await self.agents_svc.close_clients(list(self.agents_svc.owned_clients))
            await self.knowledge.close()
            await self.mcp.close()
        except BaseException as exc:
            errors.append(exc)
        if errors:
            raise BaseExceptionGroup('宿主关闭失败，可重试', errors)
        self.agents_svc.cache.clear()
        self.video.close()
        self.agents_svc.runtime_directory.cleanup()
        if self.model is not None:
            await self.model.close()
        self.db.close()
        self.closed = True



class _Reply:
    """Folds one run's stream events into a single assistant message with parts. / 把一次运行归并为一条助手消息。"""

    def __init__(self, host, key, actor, run=None):
        self.host, self.key, self.actor, self.run = host, key, actor, run
        self.id = uid()
        self.parts = []
        self.counter = 0
        self.text_part = None
        self.thinking_part = None
        self.agent_parts = {}
        self.usage = None
        self.inputs = []  # Live inputs the engine reads before its next model call. / 下次调用模型前读取的输入。

    def _part(self, kind, text='', **extra):
        self.read()  # New output after live inputs starts a new message. / 插话之后的新输出另起一条。
        self.counter += 1
        part = dict(id=f'{self.id}:{kind}:{self.counter}', kind=kind, text=text, **extra)
        self.parts.append(part)
        return part

    def read(self):
        """A new model call began: inputs sent meanwhile are now in its context. Close the reply so far and move
        those inputs here, so later output shows after them. 新的模型调用开始：期间送入的输入已进入上下文，
        结束已有回复并把输入移到此处，之后的输出显示在它们之后。"""
        if not self.inputs:
            return
        self.split()
        for ident in self.inputs:
            s = self.host.db.get('resource', self.key)['snapshot']
            message = next(x for x in s['messages'] if x['id'] == ident)
            self.host.emit(self.key, 'message', {**message, 'order': s['seq'] + 1})
        self.inputs = []

    def handle(self, event, typ, tool_error=None):
        """``tool_error``: failure message of a ``tool_result`` (from the audit sink). / 工具失败信息。"""
        if typ == 'stream_start':
            self.text_part = None
        elif typ == 'stream_delta':
            if self.text_part is None:
                self.text_part = self._part('text')
            self.text_part['text'] += event.content
            self.emit(True)
        elif typ == 'stream_end':
            self.text_part = None
            self.emit(True)
        elif typ == 'thinking_start':
            self.thinking_part = self._part('thinking', status='running')
            self.emit(True)
        elif typ == 'thinking_delta':
            if self.thinking_part is None:
                self.thinking_part = self._part('thinking', status='running')
            self.thinking_part['text'] += event.content
            self.emit(True)
        elif typ == 'thinking_end':
            if self.thinking_part is not None:
                self.thinking_part['status'] = 'completed'
                self.thinking_part = None
            self.emit(True)
        elif typ == 'tool_call':
            part = self._part('tool', json.dumps(event.arguments, ensure_ascii=False, default=str),
                              title=event.tool_name, status='running')
            if event.tool_call_id:
                part['id'] = f'{self.id}:tool:{event.tool_call_id}'
            self.text_part = None
            self.emit(True)
        elif typ == 'tool_result':
            self.tool_result(event, tool_error)
        elif typ == 'sub_agent_start':
            name = str(event.metadata.get('agent_name') or event.tool_name or '子 Agent')
            self.agent_parts[name] = self._part('agent', event.content, title=self.host.display(name), status='running')
            self.emit(True)
        elif typ == 'sub_agent_complete':
            name = str(event.metadata.get('agent_name') or event.tool_name or '子 Agent')
            part = self.agent_parts.pop(name, None) or self._part('agent', title=self.host.display(name))
            part['text'] = event.content or part['text']
            part['status'] = 'failed' if event.metadata.get('error') else 'completed'
            self.emit(True)
        else:
            return False
        return True

    def tool_result(self, event, tool_error):
        ident = f'{self.id}:tool:{event.tool_call_id}'
        part = next((p for p in self.parts if p['id'] == ident), None) or self._part('tool', title=event.tool_name)
        part['text'] = event.content if isinstance(event.content, str) else json.dumps(
            event.content, ensure_ascii=False, default=str)
        part['status'] = 'failed' if tool_error is not None else 'completed'
        part['metadata'] = deepcopy(event.metadata)
        self.emit(True)

    def activity(self, event, kind, ident, status):
        """Upsert one progress item of this run. / 更新本轮的一条执行进度。"""
        s = self.host.db.get('resource', self.key)['snapshot']
        old = next((a for a in s['activities'] if a['id'] == ident), None)
        detail = {'content': event.content, 'steps': event.steps, 'arguments': event.arguments,
                  'metadata': event.metadata}
        self.host.emit(self.key, 'activity', dict(
            id=ident, order=old['order'] if old else s['seq'] + 1, kind=kind, runId=self.run,
            title=event.tool_name or event.content[:80] or event.type.value, status=status,
            detail=json.dumps(detail, ensure_ascii=False, default=str)))

    def emit(self, streaming):
        if not self.parts:
            return
        text = '\n\n'.join(p['text'] for p in self.parts if p['kind'] == 'text' and p['text'])
        self.host.message(self.key, text, self.actor, ident=self.id, streaming=streaming, parts=deepcopy(self.parts),
                          usage=self.usage, runId=self.run)

    def flush(self):
        for part in self.parts:
            if part.get('status') == 'running':
                part['status'] = 'completed'
        self.emit(False)

    def split(self):
        """Close the current message; later output starts a new one. / 结束当前消息，之后的输出另起一条。"""
        if self.parts:
            self.flush()
            self.id, self.parts, self.agent_parts = uid(), [], {}
            self.text_part = self.thinking_part = None


STATUS_ZH = {'idle': '未开始', 'running': '运行中', 'paused': '已暂停', 'completed': '已完成', 'cancelled': '已取消', 'failed': '失败',
             'forked': '待继续'}


def render_report(meta, messages, display):
    """Readable Markdown report: rounds of speeches, then interviews. Engine phase markers become headings only.
    可读的 Markdown 报告：按轮次整理发言，最后附采访；引擎阶段标记只用作分节。"""
    d = meta['definition']
    names = '、'.join(display(a) for a in d['agents'])
    lines = [f"# {meta['title']}", '', f"- 目标：{d['objective']}"]
    if d.get('topic') and d['topic'] != d['objective']:
        lines.append(f"- 议题：{d['topic']}")
    lines += [f"- 参与者：{names}",
              f"- 状态：{STATUS_ZH.get(meta['status'], meta['status'])}，共 {meta.get('round') or 0} 轮", '']
    rounds, interviews, current = [], [], None
    for v in messages:
        if v['kind'] == 'interview':
            interviews.append(v)
        elif v['kind'] == 'phase':
            if v['text'].strip() == 'round_start':
                current = []
                rounds.append(current)
            elif v['actor'] == '运行错误':
                if current is None:
                    current = []
                    rounds.append(current)
                current.append(v)
        else:
            if current is None:
                current = []
                rounds.append(current)
            current.append(v)
    for i, items in enumerate(rounds, 1):
        if not items:
            continue
        lines += [f'## 第 {i} 轮' if len(rounds) > 1 else '## 过程', '']
        for v in items:
            lines += [f"**{v['actor']}**", '', v['text'].strip(), '']
    if interviews:
        lines += ['## 采访', '']
        for v in interviews:
            who = '全体参与者' if v.get('target') == 'all' else display(v.get('target') or '')
            lines += [f"### 问 {who}：{v.get('question', '')}", '', v['text'].strip(), '']
    return '\n'.join(lines).rstrip() + '\n'
