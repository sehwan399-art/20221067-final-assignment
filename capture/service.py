import json
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import BoundedSemaphore

from capture import CaptureError, collect


loading = BoundedSemaphore(3)


class LinkHandler(BaseHTTPRequestHandler):
    timeout = 10

    def log_message(self, *_args):
        pass

    def reply(self, status, value):
        data = json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if self.path != '/api/local/link':
            return self.reply(404, {'error': 'not_found'})
        host = self.headers.get('Host', '')
        if not re.fullmatch(r'(?:127\.0\.0\.1|localhost)(?::[0-9]{1,5})?', host) or self.headers.get('Origin') != 'http://' + host:
            return self.reply(403, {'error': 'forbidden'})
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if self.headers.get_content_type() != 'application/json' or not 0 < size <= 24_000:
                raise ValueError()
            body = json.loads(self.rfile.read(size))
            if not isinstance(body, dict):
                raise ValueError()
        except (ValueError, UnicodeError, OSError):
            return self.reply(400, {'error': 'link_invalid'})
        if not loading.acquire(blocking=False):
            return self.reply(503, {'error': 'link_busy'})
        try:
            answer = collect(body.get('url'))
        except CaptureError as error:
            return self.reply(422, {'error': str(error)})
        except (ValueError, OSError):
            return self.reply(422, {'error': 'link_unavailable'})
        finally:
            loading.release()
        return self.reply(200, answer)


if __name__ == '__main__':
    with ThreadingHTTPServer(('0.0.0.0', 8092), LinkHandler) as server:
        server.serve_forever()
