"""First-start demo data (idempotent; skipped with ``AXC_SEED=0``). / 首次启动演示数据。"""
from ..schemas import AgentInput, EntityInput, GraphInput, KnowledgeInput, RelationInput, SkillInput
from .agents import plugin_catalog
from .video import PLUGINS as VIDEO_PLUGINS

GENERAL_ID = 'agent-general'
PLANNER_ID = 'agent-planner'

DEMO_DOC = """# AxcAgentEngine 工作台

工作台是 AxcAgentEngine 的示例宿主，提供 Agent 管理、技能、知识库、图谱、评估、对话与推演。

- 模型提供商的密钥在服务端加密保存。
- 每个 Agent 可绑定技能、知识库和一个图谱。
"""


def _agent(catalog, name, avatar, strategy, description, prompt, bindings):
    """A chat demo agent with every chat plugin on and every declared capability granted, so the workbench shows all
    of it; the conversation approval mode still decides what asks the user. MCP stays off: no server is seeded.
    Video-mode plugins stay off: they make conversations non-forkable.
    对话演示 Agent：对话插件全开、声明能力全授予；是否询问用户仍由会话审批模式决定。未预置 MCP 服务；视频模式插件不开，
    它们会让会话不可分叉。"""
    catalog = [p for p in catalog if p['name'] not in VIDEO_PLUGINS]
    plugins = {p['name']: {'enabled': True, 'config': {}}
               for p in catalog if p['category'] == 'capability'}
    builtin = next(p for p in catalog if p['name'] == 'builtin_tools')
    plugins['builtin_tools']['config'] = {'load': [t['name'] for t in builtin['tools'] if t['loadable']]}
    grants = {p['name']: [c['name'] for c in p['capabilities']] for p in catalog
              if p['capabilities'] and p['name'] not in ('mcp', 'human_in_the_loop')}
    return AgentInput.model_validate({
        'name': name, 'avatar': avatar, 'description': description, 'systemPrompt': prompt, 'strategy': strategy,
        'runtime': {'sessionOperations': True}, 'models': {}, 'plugins': plugins, 'capabilityGrants': grants,
        'bindings': bindings,
    })


def _named(rows, name):
    return next((row for row in rows if row['name'] == name and row.get('enabled', True)), None)


def _seed_name(rows, base):
    """Reuse an enabled demo resource, otherwise choose a free demo name. 复用已启用的演示资源，否则选择空闲演示名称。"""
    enabled = {row['name'] for row in rows if row.get('enabled', True)}
    if base in enabled:
        return base
    used = {row['name'] for row in rows}
    candidate, index = base, 0
    while candidate in used:
        index += 1
        candidate = f'{base}-demo{index}'
    return candidate


async def seed(host) -> None:
    db = host.db
    if db.get('meta', 'seeded'):
        return
    existing_agents = host.agents_svc.items.all()
    if existing_agents and not any(row['id'] in (GENERAL_ID, PLANNER_ID) for row in existing_agents):
        return
    skills = host.skills.items.all()
    skill_name = _seed_name(skills, 'concise-answer')
    skill = _named(skills, skill_name)
    if skill is None:
        skill = host.skills.save(SkillInput.model_validate({
            'name': skill_name, 'description': '用简洁的要点回答问题', 'whenToUse': '用户希望快速得到结论时',
            'triggerKeywords': ['简洁', '要点'], 'instructions': '先给出一句话结论，再用不超过三条要点说明理由。'}))
    knowledge = host.knowledge.items.all()
    kb_name = _seed_name(knowledge, '工作台说明')
    kb = _named(knowledge, kb_name)
    if kb is None:
        kb = await host.knowledge.save(KnowledgeInput(name=kb_name, description='示例知识库'))
    if not any(doc['title'] == '工作台简介' for doc in host.knowledge.documents(kb['id'])):
        await host.knowledge.add_text(kb['id'], '工作台简介', DEMO_DOC)
    graphs = host.graphs.items.all()
    graph_name = _seed_name(graphs, '示例图谱')
    graph = _named(graphs, graph_name)
    if graph is None:
        graph = host.graphs.save(GraphInput(name=graph_name, description='工作台组成', entity_types=['system', 'feature'],
                                            relation_types=['HAS_FEATURE']))
    for name, kind, text in (('AxcAgentEngine', 'system', 'Agent 执行引擎'), ('工作台', 'system', '示例宿主'),
                             ('知识库', 'feature', '文档检索'), ('知识图谱', 'feature', '实体与关系')):
        host.graphs.upsert_entity(graph['id'], EntityInput(name=name, type=kind, description=text))
    for source, target, rel in (('工作台', 'AxcAgentEngine', 'USES'), ('工作台', '知识库', 'HAS_FEATURE'),
                                ('工作台', '知识图谱', 'HAS_FEATURE')):
        host.graphs.upsert_relation(graph['id'], RelationInput(source=source, target=target, relation_type=rel))
    catalog = plugin_catalog(host.registry, {})
    bindings = {'skills': [skill['id']], 'knowledge': [kb['id']], 'graph': graph['id']}
    if host.agents_svc.items.find(GENERAL_ID) is None:
        host.agents_svc.save(_agent(catalog, '通用助手', '🤖', 'react', '可直接对话的通用 Agent', '你是一个乐于助人的中文助手。',
                                    bindings), fixed_id=GENERAL_ID)
    if host.agents_svc.items.find(PLANNER_ID) is None:
        host.agents_svc.save(_agent(catalog, '规划助手', '🧭', 'por', '先规划再执行的 Agent', '你擅长拆解任务并按步骤执行。',
                                    bindings), fixed_id=PLANNER_ID)
    db.put('meta', 'seeded', True)
