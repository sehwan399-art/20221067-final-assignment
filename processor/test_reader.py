import struct
import unittest
import zlib
from unittest.mock import patch

from reader import OLE_MAGIC, ReadError, hwp_paragraphs, hwp_section, read_file


def record(tag, payload):
    return struct.pack('<I', tag | (len(payload) << 20)) + payload


class HwpTests(unittest.TestCase):
    def test_reads_korean_paragraphs_and_skips_embedded_controls(self):
        text = '첫 문장'.encode('utf-16le') + struct.pack('<8H', 9, 500, 0, 0, 0, 0, 0, 9)
        text += '표 안의 글자'.encode('utf-16le')
        raw = record(66, b'abcd') + record(67, text) + record(67, '다음 문단'.encode('utf-16le'))
        compressed = zlib.compress(raw, wbits=-15)
        self.assertEqual(list(hwp_paragraphs(hwp_section(compressed, True, 10000))),
                         ['첫 문장\t표 안의 글자', '다음 문단'])

    def test_rejects_truncated_records_and_oversized_inflation(self):
        with self.assertRaises(ReadError):
            list(hwp_paragraphs(record(67, b'abcd')[:-1]))
        with self.assertRaises(ReadError):
            hwp_section(zlib.compress(b'z' * 100, wbits=-15), True, 25)

    def test_corrupt_compression_reports_an_unreadable_file(self):
        with self.assertRaisesRegex(ReadError, 'file_unreadable'):
            hwp_section(b'\xff\xff\xff\xff', True, 100)

    def test_hwp_keeps_native_text_and_adds_a_separate_page_preview(self):
        metadata = {'body': '표와 사진이 있는 원문', 'location': '한글 문서 본문'}
        pdf = b'%PDF-1.7\nfixture'
        with (patch('reader.read_hwp', return_value=metadata),
              patch('reader.render_hancom', return_value=pdf)):
            self.assertEqual(read_file('hwp', OLE_MAGIC), ('multipart/form-data', (metadata, pdf)))

    def test_hwp_can_still_read_the_text_if_the_page_preview_fails(self):
        metadata = {'body': '보관할 본문', 'location': '한글 문서 본문'}
        with (patch('reader.read_hwp', return_value=metadata),
              patch('reader.render_hancom', side_effect=ReadError('file_timeout'))):
            mime, result = read_file('hwp', OLE_MAGIC)
        self.assertEqual(mime, 'application/json')
        self.assertEqual(result['body'], metadata['body'])
        self.assertEqual(result['previewError'], 'file_timeout')


if __name__ == '__main__':
    unittest.main()
