from fastapi import APIRouter, Request
from ..schemas import ToolCallInput, ToolCallReplyInput
from . import host_of

router = APIRouter(prefix='/api/plugins', tags=['plugins'])


@router.get('')
async def list_plugins(request: Request):
    return host_of(request).plugins()


@router.post('/tool-calls')
async def start_tool_call(request: Request, body: ToolCallInput):
    return host_of(request).start_tool_call(body.dump())


@router.get('/tool-calls/{ident}')
async def get_tool_call(request: Request, ident: str):
    return host_of(request).get_tool_call(ident)


@router.get('/{plugin}/tools/{tool}/calls')
async def list_tool_calls(request: Request, plugin: str, tool: str):
    return host_of(request).list_tool_calls(plugin, tool)


@router.post('/tool-calls/{ident}/reply')
async def reply_tool_call(request: Request, ident: str, body: ToolCallReplyInput):
    return await host_of(request).reply_tool_call(ident, body.model_dump(exclude_none=True))


@router.post('/tool-calls/{ident}/stop')
async def stop_tool_call(request: Request, ident: str):
    return await host_of(request).stop_tool_call(ident)
