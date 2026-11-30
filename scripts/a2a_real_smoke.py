"""Real model collaboration in disposable host storage. / 使用临时宿主存储的真实模型协作烟测。"""
import asyncio
import json
import os
import sqlite3
import sys
import tempfile
from pathlib import Path

from cryptography.fernet import Fernet
from axc_agent_engine.tasks.errors import TaskError
from server.routers.tasks import RootBody
from server.schemas import AgentInput
from server.services.resources import HostService


def provider_from(data):
    with sqlite3.connect(f'file:{data / "workbench.db"}?mode=ro', uri=True) as db:
        rows = [json.loads(row[0]) for row in db.execute("SELECT value FROM records WHERE bucket='provider'")]
    provider = next(p for p in rows if p['enabled'] and p['apiKeyEncrypted'])
    key = os.environ.get('AXC_SECRET_KEY') or (data / 'secret.key').read_text().strip()
    secret = Fernet(key.encode()).decrypt(provider['apiKeyEncrypted'].encode()).decode()
    return provider, secret


async def run(folder):
    provider, secret = provider_from(Path('data').resolve())
    host = HostService(folder, seed=False)
    if host.model is not None:
        raise ValueError('真实烟测禁止 AXC_MODEL_MODE=fixture')
    provider['apiKeyEncrypted'] = host.providers.secrets.encrypt(secret)
    host.providers.items.put(provider)
    model = next(m['id'] for m in provider['models'] if m['type'] == 'llm')
    reference = f"{provider['id']}:{model}"
    for ident in ('lead', 'coder'):
        host.agents_svc.save(AgentInput.model_validate({'name': ident, 'strategy': 'react',
            'systemPrompt': ('只使用任务协作工具。严格保留原始需求；最终按任务契约返回 JSON 候选。'
                'artifacts 中的引用必须逐字段完整复制工具返回值，禁止手算、更改或猜测 artifact_id、sha256、'
                'size、producer_task_id、producer_attempt_id。父任务转交子产物也必须保留子生产者信息。'),
            'models': {'main': reference}, 'runtime': {'maxRounds': 12, 'totalTimeout': 150},
            'plugins': {'collaboration': {'enabled': True, 'config': {}}}, 'bindings': {}}), fixed_id=ident)
    rule = {'function': 'add', 'cases': [{'args': [2, 3], 'expected': 5}, {'args': [-2, 3], 'expected': 1},
                                      {'args': [0, 0], 'expected': 0}, {'args': [100, -100], 'expected': 0}]}
    source = ('实现 Python 纯函数 add(a, b)，返回 a+b；仅允许普通参数和一个 return 算术表达式，'
              '禁止类型注解、docstring、导入、网络和外部写入。通过 publish_task_artifact 发布 text/x-python 源文件。'
              '必须委派给 coder，子任务使用 python_function 验收器和相同四个用例，等待子任务 accepted，'
              '根任务转交子产物，再由宿主独立执行集成验收。输出为 {"function":"add"}。')
    payload = RootBody(idempotency_key='real-collaboration', agent_id='lead', collaborators=['coder'],
        source_text=source, objective=source + ' 验收规则：' + json.dumps(rule),
        output_schema={'type': 'object', 'properties': {'function': {'const': 'add'}},
                       'required': ['function'], 'additionalProperties': False},
        verifier_id='python_function', rule=rule)
    try:
        record = await host.project_tasks.create(payload)
        failure = None
        try:
            result = await asyncio.wait_for(host.engine.tasks.execute(record['contract']['task_id']), 180)
        except (TaskError, TimeoutError, ValueError, RuntimeError) as exc:
            failure = {'type': type(exc).__name__, 'code': getattr(exc, 'code', None), 'message': str(exc)}
            result = await host.engine.tasks.get(record['contract']['task_id'])
        records = await host.project_tasks.list()
        python_check = 'not run'
        if result.status == 'accepted':
            ref = result.attempts[-1].result.artifacts[0]
            source = await host.project_tasks.artifact(result.contract.task_id, ref.artifact_id)
            target = folder / 'workspaces' / 'verified_add.py'
            target.write_bytes(source)
            check = ('import runpy,sys; f=runpy.run_path(sys.argv[1])["add"]; '
                     'assert [f(2,3),f(-2,3),f(0,0),f(100,-100)] == [5,1,0,0]; print("4 cases passed")')
            process = await asyncio.create_subprocess_exec(sys.executable, '-I', '-c', check, str(target),
                        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
            stdout, stderr = await asyncio.wait_for(process.communicate(), 10)
            if process.returncode:
                raise RuntimeError('独立 Python 子进程用例失败：' + stderr.decode())
            python_check = stdout.decode().strip()
        report = {'model': model, 'status': result.status, 'records': records, 'python_subprocess': python_check, 'failure': failure}
        Path('/tmp/a2a-real-smoke.json').write_text(json.dumps(report, ensure_ascii=False, indent=2))
        print(json.dumps({'model': model, 'status': result.status, 'tasks': len(records), 'python_subprocess': python_check}, ensure_ascii=False))
        assert result.status == 'accepted', result.reason
        assert len(records) >= 2 and all(r['status'] == 'accepted' for r in records)
    finally:
        await host.close()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='axc-a2a-real-') as directory:
        asyncio.run(run(Path(directory)))
