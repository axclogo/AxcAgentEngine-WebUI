"""Fail when WebUI code reaches past the engine's public host surface. / 检查 WebUI 是否越过引擎公开接口。

Rules (server, scripts and tests alike):
- engine imports come only from the frozen public surface: ``axc_agent_engine.host``, plugin host modules
  ``axc_agent_engine.plugins.<category path>.<plugin>.host`` and sidecar app package roots
  ``axc_agent_engine.sidecar.<app>``;
- no import of engine internals (``domain``, ``_support``, deeper sidecar modules and the like);
- no access to private engine attributes (``._name`` on engine objects such as host, agent, instance).
Run: ``.venv/bin/python scripts/check_engine_boundary.py``; exit code 1 lists every violation with file:line.
规则：引擎只从主门面、插件 host 模块和 sidecar 应用包根导入；不导入引擎内部模块；不访问引擎对象的私有属性。违规逐条列出并以 1 退出。
"""
import ast
import sys
from pathlib import Path

PUBLIC = 'axc_agent_engine.host'
ROOTS = ('server', 'scripts', 'tests')
def is_public(module: str) -> bool:
    parts = module.split('.')
    return (module == PUBLIC or (parts[1:2] == ['plugins'] and parts[-1] == 'host')
            or (parts[1:2] == ['sidecar'] and len(parts) == 3))
ENGINE_OBJECTS = {'engine', 'agent', 'instance', 'template', 'runtime', 'tasks'}


def violations(path: Path):
    tree = ast.parse(path.read_text(), str(path))
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module and node.module.startswith('axc_agent_engine'):
            if not is_public(node.module):
                yield node.lineno, f'import from {node.module}（不属于引擎公开接口）'
        elif isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name.startswith('axc_agent_engine'):
                    yield node.lineno, f'import {alias.name}（只允许 from {PUBLIC} import ...）'
        elif isinstance(node, ast.Attribute) and node.attr.startswith('_') and not node.attr.startswith('__'):
            owner = node.value
            name = owner.attr if isinstance(owner, ast.Attribute) else getattr(owner, 'id', '')
            if name in ENGINE_OBJECTS:
                yield node.lineno, f'私有属性 {name}.{node.attr}'


def main() -> int:
    found = []
    for root in ROOTS:
        for path in sorted(Path(root).rglob('*.py')):
            if path.name == Path(__file__).name:
                continue
            found += [f'{path}:{line}: {message}' for line, message in violations(path)]
    print('\n'.join(found) or '引擎边界检查通过')
    print(f'{len(found)} 处违规', file=sys.stderr)
    return 1 if found else 0


if __name__ == '__main__':
    sys.exit(main())
