"""Independent, bounded host checks for structured output and pure functions. / 独立且有界的业务验收。"""
import ast
import operator

from axc_agent_engine.tasks import VerificationRecord
from axc_agent_engine.tasks.verification import result_hash
from axc_agent_engine.tasks.schema import canonical_json


def verification(request, passed, detail):
    result = request.record.attempts[-1].result
    return VerificationRecord(check_id=request.check.check_id, verifier_id=request.check.verifier_id,
                              contract_hash=request.record.contract.digest, result_hash=result_hash(result),
                              passed=passed, detail=detail)


async def expected_result(request):
    if set(request.check.rule) != {'expected'}:
        raise ValueError('expected_result 需要且仅接受 expected')
    actual = request.record.attempts[-1].result.output
    passed = canonical_json(actual) == canonical_json(request.check.rule['expected'])
    return verification(request, passed, '实际结果与用户确认的预期值相同' if passed else '实际业务结果不符合预期值')


def expression(node, values):
    """Interpret a small arithmetic AST, never execute model Python. / 解释受限算术 AST，不执行模型 Python。"""
    ops = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul}
    if isinstance(node, ast.Name) and node.id in values:
        return values[node.id]
    if isinstance(node, ast.Constant) and type(node.value) is int and abs(node.value) <= 10**9:
        return node.value
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
        return -expression(node.operand, values)
    if isinstance(node, ast.BinOp) and type(node.op) in ops:
        result = ops[type(node.op)](expression(node.left, values), expression(node.right, values))
        if abs(result) <= 10**18:
            return result
    raise ValueError('只允许有界整数、参数和加减乘表达式')


def validate_rule(verifier_id, rule):
    if verifier_id == 'expected_result':
        if set(rule) != {'expected'}:
            raise ValueError('expected_result 需要且仅接受 expected')
        return
    validate_function_rule(rule)


def validate_function_rule(rule):
    if set(rule) != {'function', 'cases'} or not isinstance(rule['function'], str):
        raise ValueError('python_function 需要 function 和 cases')
    cases = rule['cases']
    if not isinstance(cases, list) or not 1 <= len(cases) <= 100:
        raise ValueError('验收用例数量必须为 1–100')
    for case in cases:
        if not isinstance(case, dict) or set(case) != {'args', 'expected'}:
            raise ValueError('每个用例必须为 args 和 expected')
        if not isinstance(case['args'], list) or len(case['args']) > 20:
            raise ValueError('用例参数必须为最多 20 项的数组')
        if any(type(v) is not int or abs(v) > 10**9 for v in [*case['args'], case['expected']]):
            raise ValueError('用例只接受范围内的整数')


def check_function(source, rule):
    validate_function_rule(rule)
    cases = rule['cases']
    tree = ast.parse(source)
    if len(list(ast.walk(tree))) > 100 or len(tree.body) != 1 or not isinstance(tree.body[0], ast.FunctionDef):
        raise ValueError('产物只能定义一个纯算术函数，AST 不超过 100 节点')
    fn = tree.body[0]
    if fn.name != rule['function'] or fn.decorator_list or fn.returns or fn.type_params:
        raise ValueError('函数名不符或使用了不支持的修饰')
    args = fn.args
    if args.defaults or args.kwonlyargs or args.posonlyargs or args.vararg or args.kwarg:
        raise ValueError('函数只接受普通位置参数')
    if any(a.annotation for a in args.args) or len(fn.body) != 1 or not isinstance(fn.body[0], ast.Return):
        raise ValueError('函数体只能包含一个 return 表达式')
    for case in cases:
        if not isinstance(case, dict) or set(case) != {'args', 'expected'}:
            raise ValueError('每个用例必须为 args 和 expected')
        if not isinstance(case['args'], list) or len(case['args']) != len(args.args):
            raise ValueError('用例参数数量不符')
        if any(type(v) is not int or abs(v) > 10**9 for v in [*case['args'], case['expected']]):
            raise ValueError('用例只接受范围内的整数')
        values = dict(zip((a.arg for a in args.args), case['args'], strict=True))
        if expression(fn.body[0].value, values) != case['expected']:
            return False
    return True


async def python_function(request):
    result = request.record.attempts[-1].result
    refs = [ref for ref in result.artifacts if ref.media_type == 'text/x-python']
    if len(refs) != 1 or refs[0].size > 8192:
        return verification(request, False, '需要且仅接受一个不超过 8192 字节的 text/x-python 产物')
    payload = await request.artifacts.read(refs[0])
    try:
        source = payload.decode('utf-8')
        passed = check_function(source, request.check.rule)
    except (SyntaxError, ValueError, RecursionError) as exc:
        return verification(request, False, f'独立函数检查拒绝：{exc}')
    return verification(request, passed, '独立函数用例全部通过' if passed else '独立函数用例失败')


async def discussion_format(request):
    result = request.record.attempts[-1].result
    value = result.output
    passed = isinstance(value, dict) or (isinstance(value, str) and bool(value.strip()))
    return verification(request, passed, '仅验证讨论发言格式，不代表工程任务交付验收')
