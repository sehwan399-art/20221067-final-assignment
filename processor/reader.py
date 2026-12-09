import io
import os
import re
import signal
import struct
import subprocess
import tempfile
import zipfile
import zlib
from pathlib import Path


OFFICE_FORMATS = {'ppt', 'pptx', 'pps', 'ppsx', 'odp', 'doc', 'docx', 'rtf', 'odt', 'xls', 'ods'}
IMAGE_FORMATS = {'heic', 'heif', 'tiff', 'tif'}
SUPPORTED = OFFICE_FORMATS | IMAGE_FORMATS | {'hwp', 'hwpx'}
MAX_INPUT = 25 * 1024 * 1024
MAX_OUTPUT = 24 * 1024 * 1024
MAX_TEXT = 300_000
OLE_MAGIC = b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'
XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'


class ReadError(ValueError):
    pass


def hwp_section(data, compressed, limit):
    if not compressed:
        if len(data) > limit:
            raise ReadError('file_too_complex')
        return data
    decoder = zlib.decompressobj(-zlib.MAX_WBITS)
    try:
        result = decoder.decompress(data, limit + 1)
    except zlib.error:
        raise ReadError('file_unreadable') from None
    if len(result) > limit:
        raise ReadError('file_too_complex')
    if not decoder.eof:
        raise ReadError('file_unreadable')
    return result


def paragraph_text(payload):
    if len(payload) % 2:
        raise ReadError('file_unreadable')
    text = bytearray()
    i = 0
    while i < len(payload):
        unit = payload[i] | (payload[i + 1] << 8)
        if unit >= 32:
            text.extend(payload[i:i + 2])
        elif unit in (9, 10, 13, 24, 30, 31):
            text.extend({9: b'\t\0', 10: b'\n\0', 13: b'\n\0', 24: b'-\0', 30: b' \0', 31: b' \0'}[unit])
        i += 16 if 1 <= unit <= 23 and unit not in (10, 13) else 2
    return text.decode('utf-16le', errors='replace').strip()


def hwp_paragraphs(section):
    offset = 0
    while offset < len(section):
        if len(section) - offset < 4:
            raise ReadError('file_unreadable')
        header, = struct.unpack_from('<I', section, offset)
        offset += 4
        length = header >> 20
        if length == 0xfff:
            if len(section) - offset < 4:
                raise ReadError('file_unreadable')
            length, = struct.unpack_from('<I', section, offset)
            offset += 4
        end = offset + length
        if end > len(section):
            raise ReadError('file_unreadable')
        if header & 0x3ff == 67:
            text = paragraph_text(section[offset:end])
            if text:
                yield text
        offset = end


def read_hwp(data):
    import olefile

    with olefile.OleFileIO(io.BytesIO(data)) as doc:
        with doc.openstream('FileHeader') as source:
            header = source.read(40)
        if len(header) != 40 or not header.startswith(b'HWP Document File') or header[35] != 5:
            raise ReadError('file_unreadable')
        flags, = struct.unpack_from('<I', header, 36)
        if flags & ((1 << 1) | (1 << 2) | (1 << 4) | (1 << 8) | (1 << 10)):
            raise ReadError('file_protected')
        sections = sorted(
            (path for path in doc.listdir() if len(path) == 2 and path[0] == 'BodyText' and re.fullmatch(r'Section[0-9]{1,6}', path[1])),
            key=lambda path: int(path[1][7:]),
        )
        remaining = 40 * 1024 * 1024
        parts = []
        size = 0
        for path in sections:
            if doc.get_size(path) > MAX_INPUT:
                raise ReadError('file_too_complex')
            with doc.openstream(path) as source:
                section = hwp_section(source.read(), bool(flags & 1), remaining)
            remaining -= len(section)
            for paragraph in hwp_paragraphs(section):
                parts.append(paragraph)
                size += len(paragraph) + 2
                if size > MAX_TEXT:
                    return {'body': '\n\n'.join(parts)[:MAX_TEXT], 'location': '한글 문서 본문', 'partial': True}
        body = '\n\n'.join(parts)
        return {'body': body, 'location': '한글 문서 본문', 'partial': False}


def command(args, timeout=48):
    with subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, start_new_session=True) as process:
        try:
            if process.wait(timeout) != 0:
                raise ReadError('file_unreadable')
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()
            raise ReadError('file_timeout') from None


def read_output(path):
    if not path.is_file() or not path.stat().st_size:
        raise ReadError('file_unreadable')
    if path.stat().st_size > MAX_OUTPUT:
        raise ReadError('file_too_complex')
    return path.read_bytes()


def render_hancom(source, work):
    if source.suffix == '.hwpx':
        try:
            with zipfile.ZipFile(source) as archive:
                entries = archive.infolist()
                if len(entries) > 4000 or sum(entry.file_size for entry in entries) > 120 * 1024 * 1024:
                    raise ReadError('file_too_complex')
                if any(entry.flag_bits & 1 for entry in entries):
                    raise ReadError('file_protected')
        except zipfile.BadZipFile:
            raise ReadError('file_unreadable') from None
    target = work / 'preview.pdf'
    command(['/opt/rhwp/rhwp', 'export-pdf', str(source), '-o', str(target), '--profile', 'print'], timeout=40)
    pdf = read_output(target)
    if not pdf.startswith(b'%PDF-'):
        raise ReadError('file_unreadable')
    return pdf


def convert_office(source, work, extension):
    profile = work / 'profile'
    user = profile / 'user'
    user.mkdir(parents=True)
    (user / 'registrymodifications.xcu').write_text(
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<oor:items xmlns:oor="http://openoffice.org/2001/registry">'
        '<item oor:path="/org.openoffice.Office.Common/Security/Scripting">'
        '<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>'
        '</item></oor:items>', encoding='utf-8',
    )
    table = extension in ('xls', 'ods')
    target = 'xlsx' if table else 'pdf'
    command(['soffice', '-env:UserInstallation=' + profile.as_uri(), '--headless',
             '--norestore', '--nodefault', '--convert-to', target, '--outdir', str(work), str(source)])
    return (XLSX_MIME if table else 'application/pdf'), read_output(work / ('input.' + target))


def convert_photo(source, work, extension):
    from PIL import Image, ImageOps

    Image.MAX_IMAGE_PIXELS = 55_000_000
    if extension in ('heic', 'heif'):
        command(['heif-convert', str(source), str(work / 'decoded.jpg')], timeout=20)
        source = next(iter(sorted(work.glob('decoded*.jpg'))), None)
        if source is None:
            raise ReadError('file_unreadable')
    try:
        with Image.open(source) as original:
            if original.width * original.height > 55_000_000:
                raise ReadError('file_too_complex')
            photo = ImageOps.exif_transpose(original)
            photo.thumbnail((2400, 2400))
            dest = io.BytesIO()
            photo.convert('RGB').save(dest, 'JPEG', quality=90)
            return 'image/jpeg', dest.getvalue()
    except Image.DecompressionBombError:
        raise ReadError('file_too_complex') from None


def read_file(extension, data):
    if extension not in SUPPORTED or not data or len(data) > MAX_INPUT:
        raise ReadError('invalid_request')
    native_text = None
    if extension == 'hwp' and data.startswith(OLE_MAGIC):
        native_text = read_hwp(data)
    elif extension == 'hwp' and not data.startswith(b'HWP Document File'):
        raise ReadError('file_unreadable')
    with tempfile.TemporaryDirectory(prefix='drop-file-') as directory:
        work = Path(directory)
        source = work / ('input.' + extension)
        source.write_bytes(data)
        if native_text is not None:
            try:
                preview = render_hancom(source, work)
            except (ReadError, OSError) as error:
                if not native_text['body']:
                    raise
                code = str(error) if isinstance(error, ReadError) else 'file_unreadable'
                return 'application/json', {**native_text, 'previewError': code}
            return 'multipart/form-data', (native_text, preview)
        if extension == 'hwpx':
            return 'application/pdf', render_hancom(source, work)
        if extension in IMAGE_FORMATS:
            return convert_photo(source, work, extension)
        return convert_office(source, work, extension)
