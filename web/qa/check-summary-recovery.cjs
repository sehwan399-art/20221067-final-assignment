const { chromium } = require('playwright');
const assert = require('node:assert/strict');

function scanPdf(jpeg,width,height) {
  const drawing = Buffer.from('q 720 0 0 120 0 0 cm /Picture Do Q');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 720 120] /Resources << /XObject << /Picture 4 0 R >> >> /Contents 5 0 R >>',
    Buffer.concat([Buffer.from('<< /Type /XObject /Subtype /Image /Width '+width+' /Height '+height+
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+jpeg.length+' >>\nstream\n'),jpeg,Buffer.from('\nendstream')]),
    Buffer.concat([Buffer.from('<< /Length '+drawing.length+' >>\nstream\n'),drawing,Buffer.from('\nendstream')]),
  ];
  const parts = [Buffer.from('%PDF-1.4\n')];
  const offsets = [];
  let length = parts[0].length;
  objects.forEach((body,index) => {
    offsets.push(length);
    const object = Buffer.concat([Buffer.from((index+1)+' 0 obj\n'),Buffer.from(body),Buffer.from('\nendobj\n')]);
    parts.push(object);
    length += object.length;
  });
  parts.push(Buffer.from('xref\n0 6\n0000000000 65535 f \n'+offsets.map(offset =>
    String(offset).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+length+'\n%%EOF\n'));
  return Buffer.concat(parts);
}

(async () => {
  const browser = await chromium.launch({ headless:true,
    executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  try {
    const page = await browser.newPage({viewport:{width:1280,height:820}});
    const base = process.env.DROP_BASE_URL || 'http://127.0.0.1:3000';
    const sent = [];
    await page.route('**/api/ai/status',route => route.fulfill({json:{state:'ready'}}));
    await page.route('**/api/ai/organize',route => {
      sent.push(route.request().postDataJSON().text);
      return route.fulfill({json:{summary:'처리 검증용 요약',category:null,tags:[],evidence:[]}});
    });
    await page.goto(base+'/');
    await page.locator('#file-drop').waitFor();
    await page.locator('#file-input').setInputFiles({name:'자동 요약 전.txt',mimeType:'text/plain',buffer:Buffer.from('새 회의 검증 문장입니다.')});
    const captureStatus = page.locator('#capture-summary-status');
    const start = captureStatus.getByRole('button',{name:'자동 정리 켜고 요약',exact:true});
    await start.waitFor({timeout:4000});
    assert.equal(sent.length,0);
    await start.click();
    const consent = page.getByRole('dialog',{name:'ChatGPT 자동 정리 켜기'});
    assert.equal(sent.length,0);
    await consent.getByRole('button',{name:'켜고 요약 시작',exact:true}).click();
    await captureStatus.getByText('AI 정리 완료',{exact:true}).waitFor();
    assert.deepEqual(sent,['새 회의 검증 문장입니다.']);

    const jpeg = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1440;canvas.height = 240;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = 'white';ctx.fillRect(0,0,1440,240);
      ctx.fillStyle = 'black';ctx.font = '52px Arial';
      ctx.fillText('Scanned report: meeting at City Hall',70,142);
      return canvas.toDataURL('image/jpeg',0.95).split(',')[1];
    });
    let ocrEnabled = false;
    await page.route('**/api/local/ocr',route => ocrEnabled ? route.continue() : route.fulfill({status:503,json:{error:'ocr_unavailable'}}));
    await page.locator('#file-input').setInputFiles({name:'스캔 회의.pdf',mimeType:'application/pdf',
      buffer:scanPdf(Buffer.from(jpeg,'base64'),1440,240)});
    const retry = captureStatus.getByRole('button',{name:'본문 다시 읽고 요약',exact:true});
    await retry.waitFor({timeout:12000});
    assert.equal(sent.length,1);
    await page.evaluate(async () => {
      const record = DropApp.state.records.find(item => item.filename === '스캔 회의.pdf');
      await DropStore.patch(record.id,{status:'reading'});
    });
    await page.reload();
    await retry.waitFor({timeout:4000});
    await captureStatus.getByText('이전에 내용 읽기가 중단됐어요.',{exact:false}).waitFor();
    ocrEnabled = true;
    await retry.click();
    await page.waitForFunction(() => DropApp.state.records.some(record => record.filename === '스캔 회의.pdf' &&
      record.ocr && record.organization?.state === 'ready'),null,{timeout:25000});
    assert.equal(sent.length,2);
    assert.match(sent[1],/City Hall/i);
    await page.reload();
    await page.locator('#file-drop').waitFor();
    await captureStatus.getByText('AI 정리 완료',{exact:true}).waitFor();
    await page.locator('.history-link').click();
    await page.getByRole('button',{name:'스캔 회의 열기',exact:true}).click();
    await page.getByRole('textbox',{name:'현재 기록 본문 검색'}).fill('City Hall');
    await page.getByText('1 / 1 · 1쪽',{exact:true}).waitFor();
    assert.match(await page.locator('.pdf-find-excerpt').innerText(),/OCR로 읽은 본문.*City Hall/i);
    assert.equal(await page.locator('.pdf-find-highlight').count(),0);

    await page.keyboard.press('Escape');
    await page.getByRole('link',{name:'Drop 홈'}).click();
    await page.route('**/api/local/ocr',route => route.fulfill({json:{text:'서 울 시청 방 문 안 내'}}));
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      const image = await new Promise(resolve => canvas.toBlob(resolve));
      const data = new DataTransfer();
      data.items.add(new File([image],'캡처.png',{type:'image/png'}));
      document.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,cancelable:true,bubbles:true}));
    });
    await page.waitForFunction(() => DropApp.state.records.some(record => record.filename==='캡처.png' && record.ocr));
    await page.locator('.main-nav [data-view="find"]').click();
    await page.getByRole('searchbox',{name:'전체 기록 검색'}).fill('서울');
    const result = page.locator('.record-card').filter({hasText:'캡처'});
    await result.locator('.card-description mark').getByText('서 울',{exact:true}).waitFor({timeout:3500});
    await result.click();
    await page.getByRole('textbox',{name:'현재 기록 본문 검색'}).fill('서울 시청');
    await page.locator('#detail-view mark.is-current').getByText('서 울 시청',{exact:true}).waitFor({timeout:3500});
    console.log('자동 정리 복구, 실제 로컬 OCR과 요약 저장, 스캔 PDF의 OCR 구절, 한글 OCR 띄어쓰기 검색 통과');
  } finally { await browser.close(); }
})().catch(error => { console.error(error);process.exitCode = 1; });
