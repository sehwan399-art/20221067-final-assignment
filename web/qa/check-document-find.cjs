const { chromium } = require('playwright');
const assert = require('node:assert/strict');

function twoPagePdf() {
  const stream = text => {
    const commands = 'BT /F1 18 Tf 50 690 Td ('+text+') Tj ET';
    return '<< /Length '+commands.length+' >>\nstream\n'+commands+'\nendstream';
  };
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    ...[6,7].map(id => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents '+id+' 0 R >>'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('Opening paragraph'),stream('FOUND FIRST   then   FOUND AGAIN'),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object,index) => {
    const offset = pdf.length;
    pdf += (index+1)+' 0 obj\n'+object+'\nendobj\n';
    return offset;
  });
  const xref = pdf.length;
  pdf += 'xref\n0 8\n0000000000 65535 f \n'+offsets.map(value => String(value).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
  return Buffer.from(pdf);
}

(async () => {
  const browser = await chromium.launch({headless:true,
    executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try {
    const page = await browser.newPage({viewport:{width:1160,height:780}});
    const base = process.env.DROP_BASE_URL || 'http://127.0.0.1:3000';
    await page.goto(base+'/');
    await page.locator('#file-input').setInputFiles([
      {name:'한글 원문.txt',mimeType:'text/plain',buffer:Buffer.from('초안입니다.\n'+('여러 줄의 본문을 읽습니다.\n').repeat(36)+'한글 키워드 첫 문장\n'+('다른 줄입니다.\n').repeat(28)+'한글 키워드 두 번째 문장')},
      {name:'표 원문.csv',mimeType:'text/csv',buffer:Buffer.from('항목,상태\n포장,완료\n운송,대기')},
      {name:'PDF 원문.pdf',mimeType:'application/pdf',buffer:twoPagePdf()},
    ]);
    await page.waitForFunction(() => DropApp.state.records.length===3 && DropApp.state.records.every(record => record.status==='ready'));
    await page.locator('.history-link').click();
    const open = title => page.getByRole('button',{name:title+' 열기',exact:true}).click();
    const input = page.getByRole('textbox',{name:'현재 기록 본문 검색'});
    await open('한글 원문');
    await page.locator('.overlay-backdrop.visible + .detail-drawer').waitFor();
    await input.focus();
    await input.evaluate(field => {
      window.findField = field;
    });
    const ime = await page.context().newCDPSession(page);
    await ime.send('Input.imeSetComposition',{text:'ㅎ',selectionStart:1,selectionEnd:1});
    assert.equal(await input.inputValue(),'ㅎ');
    assert.ok(await input.evaluate(field => field===window.findField && field===document.activeElement));
    assert.equal(await page.locator('#detail-view mark').count(),0);
    await ime.send('Input.imeSetComposition',{text:'한글 키워ㄷ',selectionStart:6,selectionEnd:6});
    await ime.send('Input.insertText',{text:'한글 키워드'});
    await page.getByText('1 / 2',{exact:true}).waitFor({timeout:3000});
    assert.ok(await input.evaluate(field => field===window.findField && field===document.activeElement));
    assert.equal(await page.locator('#detail-view mark.is-current').textContent(),'한글 키워드');
    assert.ok(await page.locator('.drawer-content').evaluate(element => element.scrollTop > 0));
    await input.press('Enter');
    await page.getByText('2 / 2',{exact:true}).waitFor();
    assert.match(await page.locator('#detail-view mark.is-current').evaluate(mark=>mark.parentElement.textContent),/두 번째/);
    await page.getByRole('button',{name:'이전 일치 항목',exact:true}).click();
    await page.getByText('1 / 2',{exact:true}).waitFor();
    await page.keyboard.press('Escape');

    await open('표 원문');
    await input.fill('완료');
    assert.equal(await page.locator('.detail-table td mark.is-current').textContent(),'완료');
    await page.keyboard.press('Escape');

    await open('PDF 원문');
    const preview = page.locator('#detail-view iframe');
    await preview.waitFor();
    await input.fill('FOUND');
    await page.getByText('1 / 2 · 2쪽',{exact:true}).waitFor();
    await page.locator('.pdf-find-page canvas').waitFor();
    const highlights = page.locator('.pdf-find-highlight');
    assert.equal(await highlights.count(),2);
    const first = await page.locator('.pdf-find-highlight.is-current').boundingBox();
    await page.getByRole('button',{name:'다음 일치 항목',exact:true}).click();
    await page.getByText('2 / 2 · 2쪽',{exact:true}).waitFor();
    assert.ok((await page.locator('.pdf-find-highlight.is-current').boundingBox()).x > first.x);
    await input.fill('없는단어');
    await page.getByText('일치 항목 없음',{exact:true}).waitFor();
    await input.fill('');
    await preview.waitFor();
    console.log('한글 조합, 실제 본문·표 표시, 이전/다음 이동, PDF 2쪽 원본 하이라이트와 초기 미리보기 복귀 통과');
  } finally { await browser.close(); }
})().catch(error => { console.error(error);process.exitCode=1; });
