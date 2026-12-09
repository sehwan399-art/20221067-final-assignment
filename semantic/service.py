import json
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlsplit

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer


MODEL_VERSION = 'e5-small-int8-761b726'


class Embeddings:
    def __init__(self):
        ort.disable_telemetry_events()
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        self.model = ort.InferenceSession('/model/model.onnx', options, providers=['CPUExecutionProvider'])
        self.tokenizer = Tokenizer.from_file('/model/tokenizer.json')
        self.tokenizer.enable_truncation(max_length=512)
        self.tokenizer.enable_padding(pad_id=1, pad_token='<pad>')

    def encode(self, kind, texts):
        batch = self.tokenizer.encode_batch([f'{kind}: {text}' for text in texts])
        masks = np.asarray([item.attention_mask for item in batch], dtype=np.int64)
        inputs = {
            'input_ids': np.asarray([item.ids for item in batch], dtype=np.int64),
            'attention_mask': masks,
            'token_type_ids': np.asarray([item.type_ids for item in batch], dtype=np.int64),
        }
        states, *_ = self.model.run(None, {item.name: inputs[item.name] for item in self.model.get_inputs()})
        pooled = (states * masks[..., None].astype(np.float32)).sum(axis=1) / masks.sum(axis=1, keepdims=True)
        return (pooled / np.linalg.norm(pooled, axis=1, keepdims=True)).round(7).tolist()


class EmbeddingHandler(BaseHTTPRequestHandler):
    timeout = 10

    def log_message(self, *_args):
        pass

    def reply(self, status, payload):
        data = json.dumps(payload, separators=(',', ':'), allow_nan=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if self.path != '/api/local/embeddings':
            return self.reply(404, {'error': 'not_found'})
        origin = 'http://' + self.headers.get('Host', '')
        try:
            loopback = urlsplit(origin).hostname in ('127.0.0.1', 'localhost', '::1')
        except ValueError:
            loopback = False
        if not loopback or self.headers.get('Origin') != origin:
            return self.reply(403, {'error': 'origin'})
        if self.headers.get_content_type() != 'application/json':
            return self.reply(415, {'error': 'content_type'})
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 32 * 1024:
                return self.reply(413, {'error': 'size'})
            payload = json.loads(self.rfile.read(length))
            kind = payload['kind']
            texts = payload['texts']
            if kind not in ('query', 'passage') or not isinstance(texts, list):
                raise ValueError
            limit = 1 if kind == 'query' else 8
            if not 0 < len(texts) <= limit or any(not isinstance(text, str) or not text.strip() or len(text) > 600 for text in texts):
                raise ValueError
        except (KeyError, ValueError, TypeError):
            return self.reply(400, {'error': 'input'})
        try:
            vectors = self.server.embeddings.encode(kind, texts)
        except Exception:
            return self.reply(503, {'error': 'model_unavailable'})
        try:
            self.reply(200, {'model': MODEL_VERSION, 'vectors': vectors})
        except (BrokenPipeError, ConnectionResetError):
            pass


if __name__ == '__main__':
    embeddings = Embeddings()
    with HTTPServer(('0.0.0.0', 8090), EmbeddingHandler) as server:
        server.embeddings = embeddings
        print('Local embedding model ready', flush=True)
        server.serve_forever()
