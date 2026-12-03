"""Video projects: create, read state/history, submit ``axc.video.edit/1`` commands, watch committed receipts.
视频项目：创建、读状态与历史、提交编辑命令、订阅已提交回执。"""
import asyncio
import json
from fastapi import APIRouter, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from . import host_of
router = APIRouter(prefix='/api/video', tags=['video'])


class ProjectBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    title: str = Field(min_length=1, max_length=200)


@router.get('/protocol')
async def protocol(request: Request):
    return host_of(request).video.protocol()


@router.get('/projects')
async def list_projects(request: Request):
    return host_of(request).video.list()


@router.post('/projects', status_code=201)
async def create_project(request: Request, body: ProjectBody):
    return host_of(request).video.create(body.title.strip())


@router.get('/projects/{ident}/state')
async def project_state(request: Request, ident: str):
    return host_of(request).video.state(ident)


@router.get('/projects/{ident}/history')
async def project_history(request: Request, ident: str, after: int = Query(0, ge=0),
                          limit: int = Query(100, ge=1, le=1000)):
    return host_of(request).video.history(ident, after, limit)


@router.post('/projects/{ident}/edits')
async def edit_project(request: Request, ident: str):
    # The command is validated by the engine contract, not a host copy of it. / 命令按引擎契约校验，宿主不复制 schema。
    return host_of(request).video.edit(ident, await request.json())


@router.get('/projects/{ident}/events')
async def project_events(request: Request, ident: str):
    video = host_of(request).video
    queue = video.subscribe(ident)

    async def stream():
        try:
            yield ': subscribed\n\n'
            while True:
                try:
                    receipt = await asyncio.wait_for(queue.get(), timeout=15)
                    yield f'data: {json.dumps(receipt, ensure_ascii=False)}\n\n'
                except asyncio.TimeoutError:
                    yield ': heartbeat\n\n'
        finally:
            video.unsubscribe(ident, queue)
    return StreamingResponse(stream(), media_type='text/event-stream',
                             headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'})
