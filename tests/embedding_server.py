"""Real local ONNX embeddings over the host's HTTP protocol. / 通过宿主 HTTP 协议提供真实本地 ONNX 向量。"""
import hashlib
import json
import os
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Event, Lock, Thread
from types import SimpleNamespace
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer


class BgeModel:
    def __init__(self):
        from axc_wensuo.embedder_meta import MODEL_FILES, MODEL_NAME
        folder = Path(os.environ.get('AXC_WENSUO_MODELS_DIR', Path.home() / '.cache/wensuo/models')) / MODEL_NAME
        for name, digest in MODEL_FILES.items():
            if hashlib.sha256((folder / name).read_bytes()).hexdigest() != digest:
                raise ValueError(f'BGE 模型校验失败：{name}')
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        self.session = ort.InferenceSession(str(folder / 'model.onnx'), options, providers=['CPUExecutionProvider'])
        self.tokenizer = Tokenizer.from_file(str(folder / 'tokenizer.json'))
        self.tokenizer.enable_truncation(max_length=512)
        self.tokenizer.enable_padding()
        self.lock = Lock()

    def embed(self, texts):
        with self.lock:
            tokens = self.tokenizer.encode_batch(texts)
            inputs = {'input_ids': np.array([t.ids for t in tokens], dtype=np.int64),
                      'attention_mask': np.array([t.attention_mask for t in tokens], dtype=np.int64),
                      'token_type_ids': np.array([t.type_ids for t in tokens], dtype=np.int64)}
            inputs = {k: v for k, v in inputs.items() if k in {i.name for i in self.session.get_inputs()}}
            output = self.session.run(None, inputs)[0]
            vectors = output[:, 0] if output.ndim == 3 else output
            return (vectors / np.linalg.norm(vectors, axis=1, keepdims=True)).tolist()


def start_server(model, port=0):
    state = SimpleNamespace(calls=[], fail=False, pause=None, entered=Event(), release=Event())
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps(state.calls).encode())

        def do_POST(self):
            data = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            state.calls.append(data)
            if state.pause and any(state.pause in t for t in data['input']):
                state.entered.set()
                state.release.wait(10)
            status = 503 if state.fail else 200
            payload = {'error': '模型验收故障'} if state.fail else {
                'data': [{'index': i, 'embedding': v} for i, v in enumerate(model.embed(data['input']))]}
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            try:
                self.wfile.write(json.dumps(payload).encode())
            except (BrokenPipeError, ConnectionResetError):
                pass
    server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    state.url = f'http://127.0.0.1:{server.server_port}/v1'
    return state, server, thread


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, required=True)
    args = parser.parse_args()
    state, server, thread = start_server(BgeModel(), args.port)
    print(state.url, flush=True)
    try:
        thread.join()
    finally:
        server.shutdown()
        server.server_close()
