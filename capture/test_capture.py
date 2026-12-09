import unittest

from capture import CaptureError, checked_url, collect, extract_html, fetch, target_for


class CaptureTests(unittest.TestCase):
    def test_converts_google_links_to_public_text_exports(self):
        source = checked_url('https://docs.google.com/document/d/A1234/edit?usp=sharing')
        self.assertEqual(target_for(source)[1], 'https://docs.google.com/document/d/A1234/export?format=txt')
        source = checked_url('https://docs.google.com/spreadsheets/d/A1234/edit#gid=278')
        self.assertEqual(target_for(source)[1], 'https://docs.google.com/spreadsheets/d/A1234/export?format=csv&gid=278')

    def test_keeps_article_and_ignores_navigation_and_executable_content(self):
        title, body, description = extract_html('''<title>강의 정리</title><meta name="description" content="설명">
            <nav>사용자 메뉴</nav><main><article><h1>학습 목표</h1><p>개념을 찾아봅니다.</p>
            <script>실행 코드</script></article></main>''')
        self.assertEqual(title, '강의 정리')
        self.assertIn('개념을 찾아봅니다.', body)
        self.assertNotIn('사용자 메뉴', body)
        self.assertNotIn('실행 코드', body)
        self.assertEqual(description, '설명')

    def test_rechecks_redirect_addresses_and_pins_public_address(self):
        calls = []

        def request(url, address, _timeout):
            calls.append(address)
            return 302, {'location': 'http://127.0.0.1/'}, b''

        with self.assertRaises(CaptureError):
            fetch('https://example.com/', resolve=lambda _: ['93.184.216.34'], request=request)
        self.assertEqual(calls, ['93.184.216.34'])
        with self.assertRaises(CaptureError):
            fetch('https://example.com/', resolve=lambda _: ['93.184.216.34', '192.168.0.1'], request=request)
        self.assertEqual(len(calls), 1)
        with self.assertRaises(CaptureError):
            checked_url('https://user:pw@example.com/')

    def test_instagram_generic_placeholder_is_not_a_post(self):
        def public_page(url):
            if url.startswith('https://graph.facebook.com/'):
                raise CaptureError('link_restricted')
            return {'content-type': 'text/html'}, b'<title>Instagram</title>'

        with self.assertRaisesRegex(CaptureError, 'link_no_text'):
            collect('https://www.instagram.com/p/ExamplePost/', fetch_source=public_page)


if __name__ == '__main__':
    unittest.main()
