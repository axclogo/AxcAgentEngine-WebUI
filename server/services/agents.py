"""Agent definitions, agent.yaml rendering/validation and engine instantiation.
Agent 定义、agent.yaml 渲染与校验、引擎实例化。

The host uses the agent id as the engine agent name; a changed definition (or any bound resource)
unloads the old instance on next use. 宿主以 Agent ID 作为引擎内名称，定义或绑定资源变化后下次使用时重建实例。
"""
from __future__ import annotations
import hashlib
import json
import math
import os
from copy import deepcopy
from dataclasses import asdict
from pathlib import Path
import shutil
import tempfile
from typing import Any
from pydantic import ValidationError
import yaml
from axc_agent_engine.host import (BUILTIN_PLUGINS, AgentModels, LocalPythonProgramExecutor, Host, PluginRegistry,
                                   create_host, task_runtime_plugin)
from axc_agent_engine.plugins.general.context.graph.host import InMemoryGraphStore
from axc_agent_engine.plugins.video.video_editing.host import VideoEditingPlugin
from ..models import FixtureModel, ManualCallModel, VisionRouter, openai_client
from ..schemas import AgentInput
from .common import Collection, NotFound, now, uid

CATEGORY_ORDER = {'strategy': 0, 'resource': 1, 'capability': 2}


def is_strategy(registry: PluginRegistry, name: str) -> bool:
    """Execution strategies are identified by the engine category. / 执行策略由引擎类别标识。"""
    return registry.get_plugin_declaration(name, config={}).category == 'strategy'


def needs_program_executor(registry: PluginRegistry, name: str) -> bool:
    """Code strategies declare the program loop; they run on the host's program executor. / 代码类策略需要程序执行器。"""
    return 'program.executor' in registry.get_plugin_declaration(name, config={}).required_resources


def build_registry() -> PluginRegistry:
    registry = PluginRegistry()
    registry.register_plugins((*BUILTIN_PLUGINS.values(), VideoEditingPlugin))
    return registry


def _field(f) -> dict:
    return {'key': f.key, 'label': f.label or f.key, 'labelEn': f.label_en, 'type': f.type,
            'description': f.description, 'default': f.default, 'required': f.required, 'enum': list(f.enum),
            'children': [_field(c) for c in f.children],
            'itemSchema': _field(f.item_schema) if f.item_schema else None, 'advanced': f.advanced}


def tool_declaration(tool) -> dict:
    """Serialize the complete engine declaration; the host does not recreate tool metadata."""
    return {'name': tool.name, 'displayName': tool.display_name, 'displayNameEn': tool.display_name_en,
            'description': tool.description, 'capability': tool.capability, 'riskLevel': tool.risk_level,
            'producesFileChanges': tool.produces_file_changes, 'parameters': deepcopy(tool.parameters),
            'invocation': tool.invocation,
            'availability': asdict(tool.availability) if tool.availability is not None else None,
            'loadable': tool.loadable}


def agent_tool_declaration(tool) -> dict:
    """Agent.tools wraps the same complete declaration with runtime authorization state."""
    return {**tool_declaration(tool.declaration), 'capabilityAllowed': tool.capability_allowed,
            'deferred': tool.deferred, 'pluginName': tool.plugin_name}


def plugin_catalog(registry: PluginRegistry, configs: dict[str, dict]) -> list[dict]:
    """Read configured declarations without constructing an Agent."""
    out = []
    for name in registry.list_plugin_ids():
        schema = registry.get_plugin_config_schema(name)
        manifest = registry.get_plugin_manifest(name)
        declared = registry.get_plugin_declaration(name, config=configs.get(name, {}))
        out.append({
            'name': name,
            'displayName': manifest.name,
            'displayNameEn': manifest.name_en,
            'description': manifest.description,
            'descriptionEn': manifest.description_en,
            'version': manifest.version,
            'category': declared.category,
            'requiredServices': list(declared.required_services),
            'requiredResources': list(declared.required_resources),
            'optionalResources': list(declared.optional_resources),
            'fields': [_field(f) for f in schema.fields],
            'tools': [tool_declaration(t) for t in declared.tools],
            'capabilities': [{'name': c.name, 'riskLevel': c.risk_level} for c in declared.capabilities],
            'dependsOn': registry.get_plugin_dependencies(name),
            'dynamicTools': declared.dynamic_tools,
        })
    return sorted(out, key=lambda p: (CATEGORY_ORDER[p['category']], p['name']))


def _errors(exc: ValidationError, prefix: str = '') -> list[dict]:
    return [{'path': '.'.join(str(p) for p in (prefix, *e['loc']) if p != ''),
             'message': e['msg'].removeprefix('Value error, ')} for e in exc.errors()]


class AgentService:
    def __init__(self, db, data: Path, registry: PluginRegistry, providers, skills, knowledge, graphs, mcp, runs):
        self.items = Collection(db, 'agent', 'Agent')
        self.data = data
        self.runtime_directory = tempfile.TemporaryDirectory(prefix='axc-agent-runtime-')
        self.runtime_dir = Path(self.runtime_directory.name)
        self.registry = registry
        self.providers, self.skills, self.knowledge, self.graphs = providers, skills, knowledge, graphs
        self.mcp, self.runs = mcp, runs
        self.task_resources = None
        self.runtime_plugins = None
        self.program_executor = LocalPythonProgramExecutor()
        self.sessions = None  # Set by the host; mounted as sessions.service. / 由宿主设置，挂载为 sessions.service。
        self.cache: dict[str, tuple[str, Any, list, bool]] = {}
        self.owned_clients = []
        self.validation_hosts = []

    # ---------- CRUD ----------
    def model_status(self, row: dict) -> str:
        main = row['models']['main']
        if not main:
            return 'unset'
        resolved = self.providers.resolve(main)
        return 'ok' if resolved and resolved[1]['type'] == 'llm' else 'missing'

    def public(self, row: dict) -> dict:
        enabled = sorted(self.render(row, row['id'], self.runtime_dir / 'skills' / row['id'])['plugins'])
        return {**row, 'enabledPlugins': enabled, 'modelStatus': self.model_status(row),
                'usage': self.runs.usage(row['id'])}

    def list(self) -> list[dict]:
        return [self.public(r) for r in self.items.all()]

    def get(self, ident: str) -> dict:
        return self.public(self.items.get(ident))

    def save(self, body: AgentInput, ident: str | None = None, fixed_id: str | None = None) -> dict:
        data = body.dump()
        self.items.unique_name(data['name'], ident)
        errors = self.definition_errors(data)
        if errors:
            raise ValueError(errors[0]['message'])
        old = self.items.get(ident) if ident else None
        stamp = now()
        row = {**data, 'id': ident or fixed_id or uid(),
               'createdAt': old['createdAt'] if old else stamp,
               'updatedAt': stamp}
        return self.public(self.items.put(row))

    def delete(self, ident: str) -> None:
        self.items.remove(ident)
        shutil.rmtree(self.runtime_dir / 'skills' / ident, ignore_errors=True)
        workspace = self.data / 'workspaces' / ident
        if workspace.exists():
            shutil.rmtree(workspace)

    def definition_errors(self, row: dict) -> list[dict]:
        """Host-side checks the engine cannot make. / 引擎无法校验的宿主侧检查。"""
        if row['strategy'] not in self.registry.list_plugin_ids() or not is_strategy(self.registry, row['strategy']):
            return [{'path': 'strategy', 'message': f"未知推理策略：{row['strategy']}"}]
        errors = [{'path': 'plugins', 'message': f'未知插件：{p}'}
                  for p in sorted(set(row['plugins']) - set(self.registry.list_plugin_ids()))]
        hitl = row['plugins'].get('human_in_the_loop', {}).get('config', {})
        self_check = hitl.get('self_check') if isinstance(hitl, dict) else None
        if self_check is not None:
            if not isinstance(self_check, dict):
                errors.append({'path': 'plugins.human_in_the_loop.config.self_check',
                               'message': '人工交互自检配置必须是对象'})
            else:
                enabled = self_check.get('enabled', False)
                guideline = self_check.get('guideline', '')
                if type(enabled) is not bool or not isinstance(guideline, str):
                    errors.append({'path': 'plugins.human_in_the_loop.config.self_check',
                                   'message': '人工交互自检需要布尔 enabled 和字符串 guideline'})
                elif enabled and not guideline.strip():
                    errors.append({'path': 'plugins.human_in_the_loop.config.self_check.guideline',
                                   'message': '开启人工交互自检时，询问准则不能为空'})
        for path, identifiers, items in (
                ('bindings.skills', row['bindings']['skills'], self.skills.items),
                ('bindings.knowledge', row['bindings']['knowledge'], self.knowledge.items),
                ('bindings.graph', [row['bindings']['graph']] if row['bindings']['graph'] else [], self.graphs.items),
                ('bindings.mcp', row['bindings']['mcp'], self.mcp.items)):
            if len(identifiers) != len(set(identifiers)):
                errors.append({'path': path, 'message': '绑定 ID 不得重复'})
            for ident in identifiers:
                resource = items.find(ident)
                if resource is None:
                    errors.append({'path': path, 'message': f'绑定资源不存在：{ident}'})
                elif not resource['enabled']:
                    errors.append({'path': path, 'message': f'绑定资源已停用：{ident}'})
        if 'knowledge' in row['plugins']:
            errors.append({'path': 'plugins.knowledge', 'message': '知识库模式与后端只通过知识库绑定配置'})
        try:
            self.knowledge.binding_mode(row['bindings']['knowledge'])
        except (ValueError, NotFound) as exc:
            errors.append({'path': 'bindings.knowledge', 'message': str(exc)})
        for plugin, caps in row['capabilityGrants'].items():
            if plugin not in self.registry.list_plugin_ids() and not caps:
                errors.append({'path': 'capabilityGrants', 'message': f'未知插件：{plugin}'})
            declared = ({c.name for c in self.registry.get_plugin_declaration(plugin, config={}).capabilities}
                        if plugin in self.registry.list_plugin_ids() else set())
            errors += [{'path': 'capabilityGrants', 'message': f'插件 {plugin} 没有声明能力：{c}'}
                       for c in caps if c not in declared]
        errors += [{'path': 'runtime.sessionGrants', 'message': f"授权目标 Agent 不存在：{g['target']}"}
                   for g in row['runtime']['sessionGrants'] if g['target'] != '*' and self.items.find(
                       g['target']) is None]
        return errors
    # ---------- agent.yaml ----------
    def render(self, row: dict, name: str, skill_dir: Path, secrets: bool = False) -> dict:
        """AgentInput document -> engine AgentConfig dict; MCP secrets are masked unless ``secrets``.
        转换为引擎 YAML 结构；除非 secrets=True，MCP 密钥以掩码呈现。"""
        rt = row['runtime']
        runtime = {'strategy': row['strategy'], 'max_rounds': rt['maxRounds'], 'thinking': rt['thinking'],
                   'parallel_tool_calls': rt['parallelToolCalls'],
                   'workspace': str(self.data / 'workspaces' / row['id'])}
        for key, field in (('stream_idle_timeout', 'streamIdleTimeout'), ('step_timeout', 'stepTimeout'),
                           ('total_timeout', 'totalTimeout')):
            if rt[field] is not None:
                runtime[key] = max(1, math.ceil(rt[field]))  # Engine timeouts are integer seconds. / 引擎超时为整数秒。
        settings = row['plugins']
        plugins: dict[str, dict] = {}
        for plugin, setting in settings.items():
            if not is_strategy(self.registry, plugin) and setting['enabled']:
                plugins[plugin] = {**setting['config'], 'enabled': True}
        # Host-owned wiring is resolved only here, never as a catalog grouping or a second enablement source.
        # 宿主接线只在此处解析，不作为目录分组，也不维护第二套启用来源。
        for plugin in ('skill', 'knowledge', 'graph', 'human_in_the_loop', 'mcp', 'sessions'):
            plugins.pop(plugin, None)
        plugins[row['strategy']] = {**settings.get(row['strategy'], {}).get('config', {}), 'enabled': True}
        bound = self._bound_skills(row)
        if bound:
            plugins['skill'] = {**settings.get('skill', {}).get('config', {}),
                                'enabled': True, 'paths': [str(skill_dir)]}
        mode = self.knowledge.binding_mode(row['bindings']['knowledge'])
        if mode:
            plugins['knowledge'] = {'enabled': True, 'mode': mode}
        if self._bound_graph(row):
            plugins['graph'] = {**settings.get('graph', {}).get('config', {}), 'enabled': True, 'sources': []}
        # Approval is always on: every moderate or riskier call is raised, and the conversation's approval mode
        # decides which ones reach the user (interaction.py). / 审批始终开启：中等风险以上都提交审批，由会话的审批模式决定是否问用户。
        plugins['human_in_the_loop'] = {
            **settings.get('human_in_the_loop', {}).get('config', {}),
            'enabled': True, 'ask_human': True, 'risk_threshold': 'moderate', 'auto_approve': []}
        # Session operations: stored plugin config (e.g. max_active) plus the runtime wake-up limit.
        # 会话操作：保存的插件配置（如 max_active）加运行参数里的唤醒上限。
        if rt['sessionOperations']:
            plugins['sessions'] = {**settings.get('sessions', {}).get('config', {}), 'enabled': True,
                                   'max_wakeups': rt['maxWakeups']}
        servers = self._mcp_servers(row, secrets)
        if servers:
            plugins['mcp'] = {'enabled': True, 'servers': servers}
        capabilities = self.granted_capabilities(row, plugins)
        if rt['sessionOperations'] and 'session_operate' not in capabilities:
            capabilities.append('session_operate')
        if capabilities:
            runtime['allowed_capabilities'] = capabilities
        config = {'name': name, 'description': row['description'], 'runtime': runtime, 'plugins': plugins}
        if row['systemPrompt'].strip():
            config['system_prompt'] = row['systemPrompt']
        return config

    def granted_capabilities(self, row: dict, plugins: dict) -> list[str]:
        """Capabilities of the enabled plugins: safe ones are granted with the plugin, moderate and dangerous ones
        only when the user granted them (``capabilityGrants``). MCP tools take capabilities from their own config.
        已启用插件的能力：safe 随插件授予，moderate 与 dangerous 需用户在 capabilityGrants 中授予；MCP 按其配置。"""
        out = []
        for plugin in plugins:
            granted = row['capabilityGrants'].get(plugin, [])
            for cap in self.registry.get_plugin_declaration(plugin, config={}).capabilities:
                if (cap.risk_level == 'safe' or cap.name in granted) and cap.name not in out:
                    out.append(cap.name)
        return out

    def _bound_skills(self, row: dict) -> list[dict]:
        rows = []
        for ident in row['bindings']['skills']:
            skill = self.skills.items.find(ident)
            if skill is None or not skill['enabled']:
                raise ValueError(f'技能绑定不可用：{ident}')
            rows.append(skill)
        return rows

    def _mcp_servers(self, row: dict, secrets: bool) -> list[dict]:
        rows = []
        for ident in row['bindings']['mcp']:
            server = self.mcp.items.find(ident)
            if server is None or not server['enabled']:
                raise ValueError(f'MCP 绑定不可用：{ident}')
            rows.append(server)
        return [self.mcp.engine_config(server, secrets) for server in rows]

    def _bound_graph(self, row: dict) -> str | None:
        ident = row['bindings']['graph']
        if not ident:
            return None
        graph = self.graphs.items.find(ident)
        if graph is None or not graph['enabled']:
            raise ValueError(f'图谱绑定不可用：{ident}')
        return graph['id']

    def link_skills(self, row: dict, folder: Path) -> None:
        shutil.rmtree(folder, ignore_errors=True)
        folder.mkdir(parents=True, exist_ok=True)
        for skill in self._bound_skills(row):
            target = self.skills.dir(skill['id'])
            try:
                os.symlink(target, folder / skill['id'], target_is_directory=True)
            except OSError:
                shutil.copytree(target, folder / skill['id'])

    def yaml_text(self, row: dict) -> str:
        config = self.render(row, row['name'], self.runtime_dir / 'skills' / row['id'])
        return yaml.safe_dump(config, allow_unicode=True, sort_keys=False)

    async def validate(self, raw: Any) -> dict:
        try:
            body = AgentInput.model_validate(raw)
        except ValidationError as exc:
            return {'ok': False, 'errors': _errors(exc), 'yaml': '', 'enabledPlugins': []}
        row = {**body.dump(), 'id': 'validate'}
        errors = self.definition_errors(row)
        if errors:
            return {'ok': False, 'errors': errors, 'yaml': '', 'enabledPlugins': []}
        with tempfile.TemporaryDirectory() as tmp:
            skill_dir = Path(tmp) / 'skills'
            self.link_skills(row, skill_dir)
            config = self.render(row, row['name'], skill_dir)
            text = yaml.safe_dump(config, allow_unicode=True, sort_keys=False)
            enabled_plugins = sorted(config['plugins'])
            engine_config = self.render(row, row['name'], skill_dir, secrets=True)
            runtime_plugins = self.runtime_plugins() if self.runtime_plugins else ()
            engine = create_host(plugin_registry=self.registry, runtime_plugins=runtime_plugins)
            self.validation_hosts.append(engine)
            resource = None
            try:
                errors = [{'path': '.'.join(map(str, issue.path)), 'message': issue.message}
                          for issue in engine.validate_agent_config(engine_config)]
                if errors:
                    return {'ok': False, 'errors': errors, 'yaml': text, 'enabledPlugins': enabled_plugins}
                path = Path(tmp) / 'agent.yaml'
                path.write_text(text, encoding='utf-8')
                resource = await self.knowledge.acquire(row['bindings']['knowledge'], 'validate-' + uid(),
                                                        temporary=True)
                mounts = {'graph.store': InMemoryGraphStore()}
                if resource:
                    mounts['knowledge.index'] = resource.index
                if needs_program_executor(self.registry, row['strategy']):
                    mounts['program.executor'] = self.program_executor
                if row['runtime']['sessionOperations']:
                    mounts['sessions.service'] = self.sessions
                await engine.load_agent_template(path).instantiate(models=AgentModels(default=FixtureModel()),
                                                                   mounts=mounts)
            except Exception as exc:
                return {'ok': False, 'errors': [{'path': 'plugins', 'message': str(exc)}], 'yaml': text,
                        'enabledPlugins': enabled_plugins}
            finally:
                await engine.close()
                self.validation_hosts.remove(engine)
                if resource:
                    await resource.close()
        return {'ok': True, 'errors': [], 'yaml': text, 'enabledPlugins': enabled_plugins}

    # ---------- runtime ----------
    def fingerprint(self, row: dict) -> str:
        related = [row,
                   [(s['id'], s['updatedAt']) for s in self._bound_skills(row)],
                   [(k['id'], k['updatedAt'], k['enabled'])
                    for i in row['bindings']['knowledge'] if (k := self.knowledge.items.find(i))],
                   self.graphs.items.find(row['bindings']['graph'] or '') or {},
                   [(p['id'], p['updatedAt']) for p in self.providers.items.all()],
                   [(m['id'], m['updatedAt']) for i in row['bindings']['mcp'] if (m := self.mcp.items.find(i))]]
        return hashlib.sha256(json.dumps(related, sort_keys=True, ensure_ascii=False).encode()).hexdigest()

    def _models(self, row: dict, override) -> tuple[AgentModels, list]:
        if override is not None:
            return AgentModels(default=override), []
        main = self.providers.resolve(row['models']['main'])
        if not main or main[1]['type'] != 'llm':
            raise ValueError('Agent 未配置可用的主模型')
        clients = []

        def client(resolved):
            provider, entry, key = resolved
            value = openai_client(provider['baseUrl'], key, entry['id'], row['runtime']['thinking'])
            clients.append(value)
            return value
        default = client(main)
        vision = self.providers.resolve(row['models']['vision'])
        if vision and vision[1]['type'] == 'llm' and vision[1]['vision']:
            default = VisionRouter(default, client(vision))
        utility = self.providers.resolve(row['models']['utility'])
        utility = client(utility) if utility and utility[1]['type'] == 'llm' else None
        return AgentModels(default=default, utility=utility), clients
    def judge_model(self, ident: str, override):
        """Utility model, else main; None in fixture mode. / 裁判模型。"""
        if override is not None:
            return None
        row = self.items.get(ident)
        for ref in (row['models']['utility'], row['models']['main']):
            resolved = self.providers.resolve(ref)
            if resolved and resolved[1]['type'] == 'llm':
                provider, entry, key = resolved
                return openai_client(provider['baseUrl'], key, entry['id'])
        raise ValueError('Agent 未配置可用的主模型')

    async def instance(self, engine: Host, ident: str, override, busy: bool, manual: bool = False):
        row = self.items.get(ident)
        version = self.fingerprint(row)
        cached = self.cache.get(ident)
        if cached and busy and cached[3] != manual:
            raise ValueError('Agent 正在运行，不能切换手动调试实例')
        reusable = cached and (cached[0] == version or busy) and cached[3] == manual
        if reusable:
            return cached[1]
        errors = self.definition_errors(row)
        if errors:
            raise ValueError(errors[0]['message'])
        # Prepare the new index before releasing a working Agent. / 新索引准备成功后才卸载有效 Agent。
        resource = await self.knowledge.acquire(row['bindings']['knowledge'], 'agent-' + ident)
        clients = [resource] if resource else []
        self.owned_clients.extend(clients)
        try:
            models, model_clients = self._models(row, ManualCallModel() if manual else override)
            clients.extend(model_clients)
            self.owned_clients.extend(model_clients)
            path, mounts, overrides = self._assembly(row, resource)
            if cached:
                await self.unload(engine, ident)
        except BaseException as error:
            try:
                await self.close_clients(clients)
            except BaseException as cleanup:
                raise BaseExceptionGroup('Agent 准备及资源清理失败', [error, cleanup]) from None
            raise
        # Failed plugin rollback may retain borrowers; keep their clients until Host.close succeeds.
        # 插件回滚失败可能保留使用者；宿主关闭成功后才释放这些客户端。
        agent = await engine.load_agent_template(path).instantiate(models=models, mounts=mounts, overrides=overrides)
        self.cache[ident] = (version, agent, clients, manual)
        return agent

    def _assembly(self, row, resource):
        ident = row['id']
        (self.data / 'workspaces' / ident).mkdir(parents=True, exist_ok=True)
        folder = self.runtime_dir / 'skills' / ident
        self.link_skills(row, folder)
        agents = self.runtime_dir / 'agents'
        agents.mkdir(parents=True, exist_ok=True)
        path = agents / f'{ident}.yaml'
        path.write_text(yaml.safe_dump(self.render(row, ident, folder),
                        allow_unicode=True, sort_keys=False), encoding='utf-8')
        servers = self._mcp_servers(row, secrets=True)
        mounts = {'knowledge.index': resource.index} if resource else {}
        graph = self._bound_graph(row)
        if graph:
            mounts['graph.store'] = self.graphs.store(graph)
        if row['runtime']['sessionOperations']:
            if self.sessions is None:
                raise ValueError('宿主未提供会话服务，不能启用会话操作')
            mounts['sessions.service'] = self.sessions
        if needs_program_executor(self.registry, row['strategy']):
            mounts['program.executor'] = self.program_executor
        return path, mounts, {'plugins.mcp.servers': servers} if servers else None

    async def close_validation_hosts(self):
        """Keep failed validation consumers until their cleanup succeeds. / 校验消费者清理失败时保留所有权。"""
        for engine in list(self.validation_hosts):
            await engine.close()
            self.validation_hosts.remove(engine)

    async def close_clients(self, clients):
        errors = []
        for client in list(clients):
            try:
                await client.close()
            except BaseException as exc:
                errors.append(exc)
            else:
                clients.remove(client)
                if client in self.owned_clients:
                    self.owned_clients.remove(client)
        if errors:
            raise BaseExceptionGroup('宿主资源关闭失败，可重试', errors)

    async def unload(self, engine: Host, ident: str) -> None:
        cached = self.cache.get(ident)
        if cached:
            if engine.find_agent(ident) is not None:
                await engine.unload_agent(ident)
            await self.close_clients(cached[2])
            del self.cache[ident]
