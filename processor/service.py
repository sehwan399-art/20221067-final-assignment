import json
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock
from uuid import uuid4

from reader import MAX_INPUT, ReadError, SUPPORTED, read_file


busy = Lock()


def hwp_parts(metadata, preview):
    boundary = uuid4().hex
    marker = f'--{boundary}\r\n'.encode()
    body = b''.join((
        marker, b'Content-Disposition: form-data; name="metadata"\r\n\r\n',
        json.dumps(metadata, ensure_ascii=False).encode(), b'\r\n',
        marker, b'Content-Disposition: form-data; name="preview"; filename="preview.pdf"\r\n',
        b'Content-Type: application/pdf\r\n\r\n', preview, f'\r\n--{boundary}--\r\n'.encode(),
    ))
    return f'multipart/form-data; boundary={boundary}', body


class FileHandler(BaseHTTPRequestHandler):
    timeout = 20

    def log_message(self, *_args):
        pass

    def reply(self, status, content, mime='application/json'):
        if mime == 'multipart/form-data':
            mime, body = hwp_parts(*content)
        else:
            body = json.dumps(content, ensure_ascii=False).encode() if mime == 'application/json' else content
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path != '/api/local/file':
            return self.reply(404, {'error': 'not_found'})
        host = self.headers.get('Host', '')
        if not re.fullmatch(r'(?:127\.0\.0\.1|localhost)(?::[0-9]{1,5})?', host) or self.headers.get('Origin') != 'http://' + host:
            return self.reply(403, {'error': 'forbidden'})
        extension = self.headers.get('X-Drop-Extension', '')
        try:
            size = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            size = 0
        if extension not in SUPPORTED or self.headers.get_content_type() != 'application/octet-stream' or not 0 < size <= MAX_INPUT:
            return self.reply(400, {'error': 'invalid_request'})
        if not busy.acquire(blocking=False):
            return self.reply(503, {'error': 'file_busy'})
        try:
            data = self.rfile.read(size)
            if len(data) != size:
                raise ReadError('invalid_request')
            mime, result = read_file(extension, data)
        except ReadError as error:
            return self.reply(422, {'error': str(error)})
        except (OSError, ValueError):
            return self.reply(422, {'error': 'file_unreadable'})
        finally:
            busy.release()
        return self.reply(200, result, mime)


if __name__ == '__main__':
    with ThreadingHTTPServer(('0.0.0.0', 8091), FileHandler) as server:
        server.serve_forever()
