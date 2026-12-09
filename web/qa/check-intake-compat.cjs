const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
  const fixtures = process.env.DROP_LEGACY_FIXTURES;
  assert.ok(fixtures, 'Set DROP_LEGACY_FIXTURES to the directory of binary document fixtures.');
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  });
  try {
    const page = await browser.newPage({ acceptDownloads: true });
    const base = process.env.DROP_BASE_URL || 'http://127.0.0.1:3000';
    await page.goto(base + '/#find');
    await page.locator('#file-drop').waitFor();
    const input = page.locator('#file-input');

    const upload = async (filename, expected, status = 'ready') => {
      const file = path.join(fixtures, filename);
      const original = await fs.readFile(file);
      if (/\.(pptx|hwpx)$/.test(filename)) assert.equal(original.subarray(0, 4).toString('hex'), '504b0304', filename);
      else assert.equal(original.subarray(0, 8).toString('hex'), 'd0cf11e0a1b11ae1', filename);
      await input.setInputFiles(file);
      await page.waitForFunction(({ filename, status }) => DropApp.state.records.some(record =>
        record.filename === filename && record.status === status), { filename, status }, { timeout: 70000 });
      const record = await page.evaluate(filename => DropApp.state.records.find(record => record.filename === filename), filename);
      if (expected) assert.ok(record.body.includes(expected), `${filename}: ${record.body}`);
      await page.locator(`.tiny-card[data-open="${record.id}"]`).click();
      await page.getByRole('button', { name: '원문', exact: true }).click();
      return { record, original };
    };

    const { original } = await upload('legacy-odp.ppt', '공개구형발표본문');
    await page.locator('iframe[title$="PDF 변환 미리보기"]').waitFor();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('.drawer-toolbar [data-action="download"]').click(),
    ]);
    assert.deepEqual(await fs.readFile(await download.path()), original);
    await page.keyboard.press('Escape');
    console.log('Binary PPT: searchable Korean body, inline PDF and original-byte download.');
    await upload('legacy-odp.pptx', '공개구형발표본문');
    await page.locator('iframe[title$="PDF 변환 미리보기"]').waitFor();
    await page.keyboard.press('Escape');
    console.log('PPTX: original text and inline slide preview.');

    await upload('legacy-odt.doc', '구형워드문서');
    await page.locator('iframe[title$="PDF 변환 미리보기"]').waitFor();
    await page.keyboard.press('Escape');
    await upload('legacy-ods.xls', '구형엑셀자료');
    await page.locator('.detail-table').getByText('구형엑셀자료', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    console.log('Binary DOC and XLS: inline preview and table.');

    async function checkHancomPages(id, withPictures = true) {
      await page.locator('iframe[title$="PDF 변환 미리보기"]').waitFor();
      const rendered = await page.evaluate(async id => {
        const preview = await DropStore.preview(id);
        const { task, api } = await DropStore.openPdf(new Uint8Array(await preview.arrayBuffer()));
        const pdf = await task.promise;
        try {
          const imageOps = new Set([api.OPS.paintImageXObject, api.OPS.paintInlineImageXObject, api.OPS.paintImageXObjectRepeat]);
          let pictures = 0;
          for (let index = 1; index <= pdf.numPages; index++) {
            const page = await pdf.getPage(index);
            const { fnArray } = await page.getOperatorList();
            pictures += fnArray.filter(operator => imageOps.has(operator)).length;
          }
          return { pages: pdf.numPages, pictures };
        } finally { await pdf.destroy(); }
      }, id);
      assert.ok(rendered.pages >= 1);
      if (withPictures) assert.ok(rendered.pictures >= 1, 'The preview must contain the embedded pictures.');
    }

    const { record: hwpText } = await upload('sample-5017.hwp', '한글 2005 예제 파일입니다.');
    assert.match(hwpText.body, /표\s+2x2짜리표/);
    await checkHancomPages(hwpText.id, false);
    await page.locator('#body-search').fill('각주이지요');
    await page.locator('.pdf-find-highlight.is-current, #document-find-fallback mark.is-current').first().waitFor();
    await page.keyboard.press('Escape');
    const { record: hwpPictures, original: hwpOriginal } = await upload('sample-5017-pics.hwp', '글자취급');
    await checkHancomPages(hwpPictures.id);
    const [hwpDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('.drawer-toolbar [data-action="download"]').click(),
    ]);
    assert.deepEqual(await fs.readFile(await hwpDownload.path()), hwpOriginal);
    await page.keyboard.press('Escape');
    const { record: hwpxPictures } = await upload('test-image.hwpx');
    await checkHancomPages(hwpxPictures.id);
    await page.keyboard.press('Escape');
    await upload('password-12345.hwp', '', 'stored');
    await page.getByText(/암호/).first().waitFor();
    await page.keyboard.press('Escape');
    console.log('HWP and HWPX: rendered pictures, searchable body and preserved originals. Protected HWP is preserved.');

    const oldName = '예전에 올린 한글.hwp';
    const olderRecord = await page.evaluate(async ({ oldName, bytes, originalBody }) => {
      const old = {
        id: 'fixture-old-hwp', filename: oldName, title: oldName, mime: 'application/octet-stream', kind: 'document',
        status: 'ready', body: originalBody, size: bytes.length, createdAt: Date.now() + 1000, updatedAt: Date.now(), summary: [],
        tags: ['문서'], category: 'uncategorized', cover: 'document', notes: '', readAt: 0,
      };
      await DropStore.put(old, new Blob([new Uint8Array(bytes)]));
      return old.id;
    }, { oldName, bytes: Array.from(hwpOriginal), originalBody: hwpPictures.body });
    await page.reload();
    await page.locator('#file-drop').waitFor();
    await page.locator(`.tiny-card[data-open="${olderRecord}"]`).click();
    await page.getByRole('button', { name: '원문', exact: true }).click();
    await page.getByRole('button', { name: '미리보기 만들기' }).click();
    await checkHancomPages(olderRecord);
    await page.keyboard.press('Escape');

    const chatName = '카카오톡_대화내보내기.txt';
    await input.setInputFiles({ name: chatName, mimeType: 'text/plain',
      buffer: Buffer.from('\ufeff[테스트 친구] 발표 준비는 목요일 오후입니다.\r\n', 'utf16le') });
    await page.waitForFunction(chatName => DropApp.state.records.some(record =>
      record.filename === chatName && record.body.includes('발표 준비는 목요일')), chatName);
    await page.locator('.main-nav [data-view="find"]').click();
    await page.getByRole('searchbox', { name: '전체 기록 검색' }).fill('공개구형발표본문');
    await page.locator('#find-results [data-open]').first().waitFor();
    console.log('Saved HWP reread, exported KakaoTalk TXT and global search.');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
