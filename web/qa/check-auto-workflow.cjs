const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');

(async () => {
  const browser = await chromium.launch({
    headless:true,
    executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args:['--enable-webgl','--use-angle=swiftshader','--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage({ viewport:{width:1200,height:850} });
    const base = process.env.DROP_BASE_URL || 'http://127.0.0.1:3000';
    const sent = [];
    await page.route('**/api/ai/status', route => route.fulfill({ json:{state:'ready'} }));
    await page.route('**/api/ai/organize', async route => {
      const body = route.request().postDataJSON();
      sent.push(body);
      await route.fulfill({ json:{summary:'인쇄 조건 요약',category:'work',tags:['인쇄'],evidence:[]} });
    });
    await page.goto(base + '/');
    await page.locator('#file-drop').waitFor();
    const goto = view => page.locator('.main-nav [data-view="'+view+'"]').click();
    const upload = async (name, body) => {
      await page.locator('#file-input').setInputFiles({name,mimeType:'text/plain',buffer:Buffer.from(body)});
      await page.waitForFunction(filename => DropApp.state.records.some(d => d.filename === filename && d.status === 'ready'),name);
    };
    const quote = '회의 장소는 시청 본관 3층 대회의실이며 현장 등록은 오전에 시작합니다.';
    await upload('시청 인쇄 견적.txt','금액: 180만원\n납기: 10일\n'+quote);
    assert.equal(sent.length,0);
    await page.getByRole('button',{name:'더보기'}).click();
    await page.locator('#app-menu').getByRole('button',{name:'설정',exact:true}).click();
    await page.getByRole('switch',{name:'ChatGPT 자동 정리'}).click({timeout:4000});
    await page.getByRole('dialog',{name:'설정'}).getByRole('button',{name:'닫기'}).click();
    assert.equal(sent.length,0);

    await page.getByRole('button',{name:/시청 인쇄 견적/}).first().click();
    await page.getByRole('button',{name:'활용',exact:true}).click();
    await page.getByLabel('내가 내린 결정').fill('이 납기로 진행하기');
    await page.getByLabel('근거 문장').fill('납기: 10일');
    await page.getByRole('button',{name:'결정 저장',exact:true}).click();
    await page.getByText('결정과 근거를 저장했어요.').waitFor();
    await page.keyboard.press('Escape');
    await goto('find');
    await page.getByRole('searchbox',{name:'전체 기록 검색'}).fill('최종안내');
    await page.getByRole('button',{name:'자료가 들어오면 알려줘'}).click();
    await goto('add');

    await upload('시청 인쇄 견적 수정.txt','금액: 210만원\n납기: 14일\n최종안내\n'+quote);
    await page.getByText('AI 정리 완료',{exact:true}).first().waitFor();
    assert.equal(sent.length,1);
    assert.equal(sent[0].consent,true);
    assert.match(sent[0].text,/210만원/);
    await page.getByRole('button',{name:'변경점 확인',exact:true}).first().click();
    await page.getByText('재검토 후보',{exact:true}).waitFor();
    await page.getByText('금액: 210만원',{exact:true}).waitFor();
    await page.getByRole('button',{name:'이전 버전으로 연결',exact:true}).click();
    await page.getByText('이전 버전을 연결했어요.').waitFor();
    await page.getByRole('button',{name:'요약',exact:true}).click();
    await page.getByText('인쇄 조건 요약',{exact:true}).waitFor();
    await page.getByRole('button',{name:'활용',exact:true}).click();
    await page.getByRole('button',{name:'근거를 3D 공간에서 보기'}).click();
    await page.locator('.evidence-banner').waitFor();
    await page.waitForFunction(() => DropApp.state.map?.records.length === 2);
    await goto('add');
    await page.getByText('새 자료가 들어온 검색',{exact:true}).waitFor();

    await page.locator('#capture-input').fill(quote);
    await page.getByRole('button',{name:'링크 또는 메모 저장'}).click();
    await page.getByRole('button',{name:'원본 후보 확인',exact:true}).first().click();
    await page.getByRole('button',{name:'원본으로 연결',exact:true}).first().click();
    await page.getByText('원본을 연결했어요.').waitFor();
    await page.reload();
    await page.locator('#file-drop').waitFor();
    const persisted = await page.evaluate(async () => {
      const all = await DropStore.all();
      return {decision:all.some(record => record.decision?.text === '이 납기로 진행하기'),
        version:all.some(record => record.versionOf), source:all.some(record => record.sourceMatch),
        summary:all.some(record => record.organization?.summary === '인쇄 조건 요약')};
    });
    assert.deepEqual(persisted,{decision:true,version:true,source:true,summary:true});
    const statement = 'Event registration opens tomorrow at City Hall.';
    await upload('행사 회의 안내.txt','Meeting details\n'+statement+'\nAdditional instructions');
    const png = await page.evaluate(text => {
      const canvas = document.createElement('canvas');
      canvas.width = 1200;
      canvas.height = 200;
      const context = canvas.getContext('2d');
      context.fillStyle = 'white';
      context.fillRect(0,0,canvas.width,canvas.height);
      context.fillStyle = 'black';
      context.font = '36px Arial, sans-serif';
      context.fillText(text,35,105);
      return canvas.toDataURL('image/png').split(',')[1];
    },statement);
    await page.locator('#file-input').setInputFiles({
      name:'행사 화면 캡처.png',mimeType:'image/png',buffer:Buffer.from(png,'base64'),
    });
    await page.waitForFunction(() => DropApp.state.records.some(record =>
      record.filename === '행사 화면 캡처.png' && record.ocr === true && record.body.includes('City Hall')));
    const newSource = await page.evaluate(() => {
      const capture = DropApp.state.records.find(record => record.filename === '행사 화면 캡처.png');
      return DropIntelligence.sourceMatches(capture,DropApp.state.records).some(result => result.record.filename === '행사 회의 안내.txt');
    });
    assert.equal(newSource,true);
    await page.getByRole('button',{name:'더보기'}).click();
    await page.locator('#app-menu').getByRole('button',{name:'설정',exact:true}).click();
    const downloading = page.waitForEvent('download');
    await page.getByRole('button',{name:'내보내기',exact:true}).click();
    const download = await downloading;
    const restored = await browser.newPage();
    await restored.route('**/api/ai/organize',() => { throw new Error('Backup asked for inference'); });
    await restored.goto(base + '/');
    await restored.locator('#file-drop').waitFor();
    await restored.locator('#backup-input').setInputFiles({
      name:download.suggestedFilename(),mimeType:'application/zip',buffer:await fs.readFile(await download.path()),
    });
    await restored.waitForFunction(() => DropApp.state.records.some(record => record.ocr));
    const restoredState = await restored.evaluate(() => {
      const records = DropApp.state.records;
      return {decision:records.some(record => record.decision), version:records.some(record => record.versionOf),
        source:records.some(record => record.sourceMatch), summary:records.some(record => record.organization?.state === 'ready'),
        pending:records.some(record => record.organization && record.organization.state !== 'ready')};
    });
    assert.deepEqual(restoredState,{decision:true,version:true,source:true,summary:true,pending:false});
    console.log('자동 정리 동의 및 저장, 변경 비교, 결정 재검토와 3D, 원본 연결, 검색 알림, 로컬 OCR 및 ZIP 복원 통과');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
