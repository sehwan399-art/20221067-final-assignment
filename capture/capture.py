import http.client
import ipaddress
import json
import re
import socket
import ssl
import time
from html.parser import HTMLParser
from urllib.parse import parse_qs, quote, urlencode, urljoin, urlsplit, urlunsplit


MAX_BYTES = 2_000_000
MAX_BODY = 180_000
GOOGLE_ID = r'[A-Za-z0-9_-]{1,160}'
VIDEO_ID = r'[A-Za-z0-9_-]{11}'
POST_ID = r'[A-Za-z0-9_-]{1,32}'
CLIENT_HEADERS = {'User-Agent': 'Drop/1.0 (personal web archive)', 'Accept-Encoding': 'identity',
                  'Accept': 'text/html,text/plain,text/csv,application/json;q=0.9'}


class CaptureError(ValueError):
    pass


def checked_url(value):
    if not isinstance(value, str) or len(value) > 4096 or any(ch.isspace() or ord(ch) < 32 for ch in value):
        raise CaptureError('link_invalid')
    try:
        url = urlsplit(value)
        host = url.hostname
        if not host or url.scheme not in ('http', 'https') or url.username is not None or url.password is not None:
            raise CaptureError('link_invalid')
        if url.port not in (None, 443 if url.scheme == 'https' else 80):
            raise CaptureError('link_invalid')
        host = host.encode('idna').decode()
        if not re.fullmatch(r'[a-zA-Z0-9.-]+', host):
            raise CaptureError('link_invalid')
    except (UnicodeError, ValueError) as error:
        raise CaptureError('link_invalid') from error
    return url._replace(netloc=host)


def target_for(url):
    host = url.hostname
    path = url.path
    if host == 'docs.google.com':
        for section, kind in (('document', 'google_doc'), ('spreadsheets', 'google_sheet')):
            published = re.fullmatch(fr'/{section}/d/e/({GOOGLE_ID})/pub', path)
            gid = (parse_qs(url.query).get('gid') or parse_qs(url.fragment).get('gid') or [''])[0]
            gid = gid if re.fullmatch(r'[0-9]{1,16}', gid) else ''
            if published:
                options = {'output': 'csv', 'single': 'true'} if kind == 'google_sheet' else {}
                if gid and options:
                    options['gid'] = gid
                return kind, urlunsplit(('https', host, path, urlencode(options), '')), ''
            match = re.fullmatch(fr'/{section}/d/({GOOGLE_ID})(?:/(?:edit|view|preview|export|copy)(?:/.*)?)?/?', path)
            if match:
                params = {'format': 'csv' if kind == 'google_sheet' else 'txt'}
                if gid and kind == 'google_sheet':
                    params['gid'] = gid
                return kind, f'https://{host}/{section}/d/{match[1]}/export?{urlencode(params)}', ''
    if host in ('youtu.be', 'youtube.com', 'www.youtube.com', 'm.youtube.com'):
        if host == 'youtu.be':
            video_id = path.strip('/')
        elif path.rstrip('/') == '/watch':
            video_id = (parse_qs(url.query).get('v') or [''])[0]
        else:
            match = re.fullmatch(fr'/(?:shorts|live|embed)/({VIDEO_ID})/?', path)
            video_id = match[1] if match else ''
        if re.fullmatch(VIDEO_ID, video_id):
            watch = 'https://www.youtube.com/watch?v=' + video_id
            meta = 'https://www.youtube.com/oembed?' + urlencode({'url': watch, 'format': 'json'})
            return 'youtube', meta, watch
    if host in ('www.instagram.com', 'instagram.com'):
        match = re.fullmatch(fr'/(p|reel|tv)/({POST_ID})/?', path)
        if match:
            post = f'https://www.instagram.com/{match[1]}/{match[2]}/'
            metadata = 'https://graph.facebook.com/v27.0/instagram_oembed?' + urlencode({'url': post, 'omitscript': 'true'})
            return 'instagram', metadata, post
    return 'web', urlunsplit(url._replace(fragment='')), ''


def resolve_ipv4(host):
    return list(dict.fromkeys(row[4][0] for row in socket.getaddrinfo(host, None, socket.AF_INET, socket.SOCK_STREAM)))


def is_public(address):
    addr = ipaddress.IPv4Address(address)
    return addr.is_global and not (addr.is_multicast or addr.is_reserved or addr.is_loopback or addr.is_link_local)


class PinnedHTTPS(http.client.HTTPSConnection):
    def __init__(self, host, address, timeout):
        super().__init__(host, timeout=timeout, context=ssl.create_default_context())
        self.address = address

    def connect(self):
        raw = socket.create_connection((self.address, self.port), self.timeout)
        try:
            self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
        except BaseException:
            raw.close()
            raise


def request_pinned(url, address, timeout):
    via_tls = url.scheme == 'https'
    connection = PinnedHTTPS(url.hostname, address, timeout) if via_tls else http.client.HTTPConnection(address, timeout=timeout)
    try:
        path = quote(url.path or '/', safe="/:@!$&'()*+,;=-._~%")
        if url.query:
            path += '?' + quote(url.query, safe="/?:@!$&'()*+,;=-._~%[]")
        connection.request('GET', path, headers={**CLIENT_HEADERS, 'Host': url.hostname})
        with connection.getresponse() as result:
            headers = {key.lower(): value for key, value in result.getheaders()}
            if result.status != 200:
                return result.status, headers, b''
            mime = headers.get('content-type', '').split(';')[0].strip().lower()
            if mime not in ('text/html', 'application/xhtml+xml', 'text/plain', 'text/csv', 'application/json'):
                raise CaptureError('link_type')
            if headers.get('content-encoding', 'identity').lower() != 'identity':
                raise CaptureError('link_unavailable')
            body = bytearray()
            stop = time.monotonic() + timeout
            while len(body) <= MAX_BYTES:
                if time.monotonic() >= stop:
                    raise CaptureError('link_timeout')
                chunk = result.read1(min(64_000, MAX_BYTES + 1 - len(body)))
                if not chunk:
                    break
                body.extend(chunk)
            if len(body) > MAX_BYTES:
                raise CaptureError('link_large')
            return result.status, headers, bytes(body)
    finally:
        connection.close()


def fetch(source, resolve=resolve_ipv4, request=request_pinned, budget=12):
    stop = time.monotonic() + budget
    url = checked_url(source)
    for _ in range(5):
        remaining = stop - time.monotonic()
        if remaining <= 0:
            raise CaptureError('link_timeout')
        try:
            found = [str(ipaddress.IPv4Address(url.hostname))]
        except ipaddress.AddressValueError:
            found = resolve(url.hostname)
        if not found or any(not is_public(address) for address in found):
            raise CaptureError('link_restricted')
        error = None
        for address in found[:3]:
            remaining = stop - time.monotonic()
            if remaining <= 0:
                raise CaptureError('link_timeout')
            try:
                status, headers, body = request(url, address, min(remaining, 6))
                break
            except (OSError, http.client.HTTPException) as failure:
                error = failure
        else:
            raise CaptureError('link_unavailable') from error
        if status in (301, 302, 303, 307, 308) and headers.get('location'):
            url = checked_url(urljoin(url.geturl(), headers['location']))
            continue
        if status in (401, 403, 429, 451) or url.hostname == 'accounts.google.com':
            raise CaptureError('link_restricted')
        if status != 200:
            raise CaptureError('link_unavailable')
        return headers, body
    raise CaptureError('link_unavailable')


def normalize(text):
    return '\n'.join(line.strip() for line in re.sub(r'[ \t\f\r]+', ' ', text).splitlines() if line.strip())


class PageText(HTMLParser):
    excluded = {'script', 'style', 'noscript', 'template', 'svg', 'nav', 'header', 'footer', 'aside', 'form', 'iframe'}
    block = {'p', 'div', 'section', 'article', 'main', 'br', 'li', 'h1', 'h2', 'h3', 'h4', 'td', 'th', 'tr', 'pre', 'blockquote'}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.skip = []
        self.page = []
        self.focus = []
        self.main = []
        self.head = False
        self.titling = False
        self.title = []
        self.meta = {}

    def append(self, value):
        self.page.append(value)
        if self.focus:
            self.main.append(value)

    def handle_starttag(self, name, attrs):
        if name in self.excluded:
            self.skip.append(name)
            return
        if self.skip:
            return
        if name == 'head':
            self.head = True
        if name == 'title':
            self.titling = True
        if name == 'meta':
            attrs = dict(attrs)
            key = (attrs.get('property') or attrs.get('name') or '').lower()
            value = attrs.get('content')
            if key in ('og:title', 'og:description', 'description') and value:
                self.meta.setdefault(key, value)
        if name in ('article', 'main'):
            self.focus.append(name)
        if name in self.block:
            self.append('\n')

    def handle_endtag(self, name):
        if self.skip:
            if name == self.skip[-1]:
                self.skip.pop()
            return
        if name == 'head':
            self.head = False
        if name == 'title':
            self.titling = False
        if name in self.block:
            self.append('\n')
        if self.focus and self.focus[-1] == name:
            self.focus.pop()

    def handle_data(self, data):
        if self.skip:
            return
        if self.titling:
            self.title.append(data)
        elif not self.head:
            self.append(data)


def extract_html(text):
    parser = PageText()
    parser.feed(text)
    title = normalize(parser.meta.get('og:title') or ''.join(parser.title))
    description = normalize(parser.meta.get('og:description') or parser.meta.get('description') or '')
    return title, normalize(''.join(parser.main)) or normalize(''.join(parser.page)), description


def decode(headers, data):
    mime = headers.get('content-type', '')
    encoding = re.search(r'charset\s*=\s*["\']?([\w-]+)', mime, re.I)
    aliases = ('utf-8', 'utf8', 'utf-8-sig', 'euc-kr', 'cp949', 'iso-8859-1', 'windows-1252')
    claimed = encoding[1].lower() if encoding else 'utf-8-sig'
    return data.decode(claimed if claimed in aliases else 'utf-8-sig', errors='replace')


def collect(source, fetch_source=fetch):
    url = checked_url(source)
    kind, target, fallback = target_for(url)
    title, body, content = '', '', 'text'
    if kind in ('youtube', 'instagram'):
        try:
            headers, data = fetch_source(target)
            meta = json.loads(decode(headers, data))
            if not isinstance(meta, dict) or meta.get('error'):
                raise ValueError()
            title = str(meta.get('title') or '').strip()
            if kind == 'youtube':
                author = str(meta.get('author_name') or '').strip()
                body = '\n'.join(part for part in (title, '채널: ' + author if author else '') if part)
            elif isinstance(meta.get('html'), str):
                _, body, _ = extract_html(meta['html'])
                body = '\n'.join(line for line in body.splitlines() if not line.startswith(
                    ('View this post on Instagram', 'A post shared by', 'Instagram에서 이 게시물 보기')))
            if not body.strip():
                raise CaptureError('link_no_text')
        except (CaptureError, OSError, ValueError, http.client.HTTPException):
            headers, data = fetch_source(fallback)
            title, _, description = extract_html(decode(headers,data))
            body = description or title
        if kind == 'instagram' and body.strip().casefold() in ('instagram', '로그인', 'log in', 'instagram 로그인'):
            raise CaptureError('link_no_text')
        content = 'metadata'
    else:
        headers, data = fetch_source(target)
        decoded = decode(headers, data)
        mime = headers.get('content-type', '').split(';')[0].strip().lower()
        if mime in ('text/html', 'application/xhtml+xml'):
            title, body, description = extract_html(decoded)
            body = body or description
            if kind != 'web' and '/d/e/' not in url.path:
                raise CaptureError('link_restricted')
        elif mime in ('text/plain', 'text/csv'):
            body = decoded.strip()
            if mime == 'text/csv':
                content = 'csv'
        else:
            raise CaptureError('link_type')
    if not body.strip():
        raise CaptureError('link_no_text')
    return {'title': title[:180], 'body': body[:MAX_BODY], 'provider': kind, 'content': content, 'partial': len(body) > MAX_BODY}
