"""Real HTTP host with deterministic tool requests, not fake retrieval. / 真实 HTTP 宿主，确定性工具请求不替代检索。"""
import json
import os
from axc_agent_engine.host import LLMStreamChunk
from server.app import create_app
from server.models import FixtureModel
from server.services.resources import HostService


class Reader(FixtureModel):
    async def stream(self, messages, tools=None, **options):
        tool_messages = [m for m in messages if m['role'] == 'tool']
        if not tool_messages:
            name, args = 'knowledge_search', {'query': '备份口令', 'include_trace': True}
        elif len(tool_messages) == 1 and any(t['function']['name'] == 'knowledge_read' for t in tools or []):
            line = next(line for line in tool_messages[0]['content'].splitlines() if line.strip().startswith('Citation: '))
            citation = json.loads(line.strip().removeprefix('Citation: '))
            name, args = 'knowledge_read', {'document_id': citation['document_id'], 'expected_sha256': citation['doc_sha256']}
        else:
            yield LLMStreamChunk(content_delta='已核对实际工具结果。', finish_reason='stop')
            return
        yield LLMStreamChunk(tool_call_delta={'index': 0, 'id': f'call-{len(tool_messages)}', 'type': 'function',
            'function': {'name': name, 'arguments': json.dumps(args, ensure_ascii=False)}}, finish_reason='tool_calls')


app = create_app(HostService(os.environ['AXC_DATA'], Reader()))
