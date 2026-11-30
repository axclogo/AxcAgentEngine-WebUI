"""Authenticated local-project task API, separate from chat. / 独立于聊天的本地项目任务接口。"""
import secrets
import json
from hashlib import sha256
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from axc_agent_engine.tasks import Constraint, ExecutionPolicy, RequirementRevision
from axc_agent_engine.tasks.errors import TaskError, TaskErrorCode
from ..origins import ALLOWED_ORIGINS
from ..services.task_projects import SCOPE
from . import host_of

router = APIRouter(prefix='/api/tasks', tags=['tasks'])


class ConstrainedBody(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    constraints: list[Constraint] = Field(default_factory=list)

    @field_validator('constraints', mode='before')
    @classmethod
    def parse_constraints(cls, value):
        if not isinstance(value, list):
            raise ValueError('constraints 必须为数组')
        return [Constraint.model_validate_json(json.dumps(item, ensure_ascii=False)) for item in value]


class RootBody(ConstrainedBody):
    model_config = ConfigDict(extra='forbid', strict=True)
    idempotency_key: str = Field(min_length=1, max_length=100, pattern=r'^[A-Za-z0-9_.:-]+$')
    requirement_task_id: str | None = None
    requirement_revision: int | None = Field(default=None, ge=1)
    agent_id: str = Field(min_length=1)
    collaborators: list[str] = Field(default_factory=list, max_length=20)
    source_text: str = Field(min_length=1, max_length=32000)
    objective: str = Field(min_length=1, max_length=16000)
    output_schema: dict
    verifier_id: Literal['expected_result', 'python_function']
    rule: dict
    constraints: list[Constraint] = Field(default_factory=list)
    policy: ExecutionPolicy = Field(default_factory=ExecutionPolicy)

    @model_validator(mode='after')
    def paired_revision(self):
        if (self.requirement_task_id is None) != (self.requirement_revision is None):
            raise ValueError('复用需求必须同时提供原根任务和需求版本')
        return self


class VersionBody(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    expected_version: int = Field(ge=1)
    reason: str = Field(min_length=1, max_length=2000)


class RevisionBody(ConstrainedBody):
    model_config = ConfigDict(extra='forbid', strict=True)
    expected_revision: int = Field(ge=1)
    source_text: str = Field(min_length=1, max_length=32000)
    constraints: list[Constraint] = Field(default_factory=list)


def local_request(request):
    if request.url.hostname not in ('localhost', '127.0.0.1', 'testserver'):
        raise HTTPException(403, '仅允许本机宿主')
    if request.client and request.client.host not in ('127.0.0.1', '::1', 'testclient'):
        raise HTTPException(403, '仅允许本机用户')
    if request.headers.get('sec-fetch-site') in ('cross-site',):
        raise HTTPException(403, '禁止跨站任务请求')
    if set(request.query_params) - {'after_sequence'}:
        raise HTTPException(403, '项目作用域由宿主确定，不接受客户端指定')


@router.post('/session')
def session(request: Request, response: Response):
    local_request(request)
    origin = request.headers.get('origin')
    if origin not in ALLOWED_ORIGINS:
        raise HTTPException(403, '任务会话必须由同源页面建立')
    host = host_of(request)
    token = host.providers.secrets.encrypt(session_identity(host))
    response.set_cookie('axc_task_session', token, httponly=True, samesite='strict', path='/api/tasks')
    return {'project': '本地项目'}


def session_identity(host):
    project = sha256(str(host.data).encode()).hexdigest()
    return f'a2a-session:{SCOPE}:{project}'


async def authorized(request: Request):
    local_request(request)
    cookie = request.cookies.get('axc_task_session', '')
    host = host_of(request)
    try:
        identity = host.providers.secrets.decrypt(cookie)
    except ValueError as exc:
        raise HTTPException(401, '任务会话无效，请重新建立') from exc
    if not secrets.compare_digest(identity, session_identity(host)):
        raise HTTPException(401, '请从本地工坊建立任务会话')
    api = host.project_tasks
    await api.initialize()
    return api


@router.get('')
async def list_tasks(api=Depends(authorized)):
    return await api.list()


@router.post('')
async def create(body: RootBody, api=Depends(authorized)):
    return await api.create(body)


@router.get('/health')
def health(api=Depends(authorized)):
    return api.health()


@router.get('/{task_id}')
async def get(task_id: str, api=Depends(authorized)):
    return await api.public(await api.runtime.get(task_id))


@router.get('/{task_id}/events')
async def events(task_id: str, after_sequence: int = Query(default=0, ge=0), api=Depends(authorized)):
    await api.runtime.get(task_id)
    values = [e.model_dump(mode='json') for e in await api.runtime.events(task_id, after_sequence)]
    return [{**v, 'reason': api.public_error(v['reason'])} for v in values]


@router.post('/{task_id}/cancel')
async def cancel(task_id: str, body: VersionBody, api=Depends(authorized)):
    return await api.public(await api.runtime.cancel(task_id, body.expected_version, body.reason))


@router.post('/{task_id}/revision')
async def revise(task_id: str, body: RevisionBody, api=Depends(authorized)):
    record = await api.runtime.get(task_id)
    if record.contract.parent_task_id is not None or len(record.contract.requirements) != 1:
        raise TaskError(TaskErrorCode.FORBIDDEN, '从原始根任务发布需求版本')
    ref = record.contract.requirements[0]
    current = await api.runtime.requirements.get(ref.requirement_id)
    constraints = tuple(body.constraints) if 'constraints' in body.model_fields_set else current.constraints
    revision = RequirementRevision(scope_id=SCOPE, requirement_id=ref.requirement_id,
                                  revision=body.expected_revision + 1, source_text=body.source_text,
                                  constraints=constraints)
    result = await api.runtime.requirements.revise(revision, body.expected_revision)
    return result.model_dump(mode='json')


@router.get('/{task_id}/artifacts/{artifact_id}')
async def artifact(task_id: str, artifact_id: str, api=Depends(authorized)):
    payload = await api.artifact(task_id, artifact_id)
    return Response(payload, media_type='application/octet-stream', headers={
        'Content-Disposition': f'attachment; filename="{artifact_id}.txt"', 'X-Content-Type-Options': 'nosniff'})
