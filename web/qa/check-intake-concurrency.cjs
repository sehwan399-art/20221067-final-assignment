const { chromium } = require('playwright');
const assert = require('node:assert/strict');

(async () => {
  const base = process.env.DROP_BASE_URL || 'http://127.0.0.1:3000';
  const browser = await chromium.launch({headless:true,
    executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(base+'/');
    await page.locator('#file-drop').waitFor();
    await page.locator('.main-nav [data-view="find"]').click();
    await page.evaluate(() => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File(['중복으로 드롭한 합성 자료입니다.'],'동시 드롭.txt',{type:'text/plain'}));
        window.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer}));
      }
    });
    await page.waitForFunction(() => DropApp.state.processing.length === 0 &&
      (DropApp.state.records.length === 2 || document.body.textContent.includes('이미 보관한 파일이에요.')));
    assert.equal(await page.evaluate(async () => (await DropStore.all()).length),1);
    assert.deepEqual(errors,[]);
    console.log('Global drop while searching and duplicate drops preserve one record without page errors.');

    await page.locator('.main-nav [data-view="add"]').click();
    await page.locator('#capture-input').fill('저장하면서 화면을 바꾼 메모입니다.');
    await page.evaluate(() => {
      document.querySelector('#capture-form').requestSubmit();
      DropApp.navigate('find');
    });
    await page.waitForFunction(() => DropApp.state.view==='find' &&
      DropApp.state.records.some(record => record.body==='저장하면서 화면을 바꾼 메모입니다.'));
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.deepEqual(errors,[]);
    console.log('Switching views while saving a note preserves the note without page errors.');

    const link = 'https://example.org/synthetic-delayed-link';
    const received = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route('**/api/local/link',async route => {
      received.resolve();
      await release.promise;
      await route.fulfill({json:{provider:'web',content:'text',title:'동시 탭',body:'다른 탭을 여는 동안 준비된 공개 본문입니다.'}});
    });
    await page.locator('.main-nav [data-view="add"]').click();
    await page.locator('#capture-input').fill(link);
    await page.getByRole('button',{name:'링크 또는 메모 저장'}).click();
    await received.promise;
    const second = await context.newPage();
    await second.goto(base+'/#find');
    await second.locator('#file-drop').waitFor();
    assert.equal(await second.evaluate(async url => (await DropStore.all()).find(record=>record.url===url)?.status,link),'reading');
    release.resolve();
    await page.waitForFunction(url => DropApp.state.records.some(record => record.url===url &&
      record.status==='ready' && record.body.includes('공개 본문')),link,{timeout:5000});
    assert.equal(await second.evaluate(async url => (await DropStore.all()).find(record=>record.url===url)?.status,link),'ready');
    console.log('Opening a second tab during a link read preserves the first tab’s result.');

    const retryUrl = 'https://example.org/synthetic-interrupted-link';
    const interrupted = await context.newPage();
    const started = Promise.withResolvers();
    await interrupted.route('**/api/local/link',() => { started.resolve(); });
    await interrupted.goto(base+'/');
    await interrupted.locator('#capture-input').fill(retryUrl);
    await interrupted.getByRole('button',{name:'링크 또는 메모 저장'}).click();
    await started.promise;
    await interrupted.close();
    await second.reload();
    await second.locator('#file-drop').waitFor();
    const recovered = await second.evaluate(url => DropApp.state.records.find(record=>record.url===url),retryUrl);
    assert.equal(recovered.status,'stored');
    await second.route('**/api/local/link',route=>route.fulfill({json:{provider:'web',content:'text',body:'다시 읽은 공개 본문입니다.'}}));
    await second.locator(`.tiny-card[data-open="${recovered.id}"]`).click();
    await second.getByRole('button',{name:'링크 본문 다시 읽기',exact:true}).click();
    await second.getByText('다시 읽은 공개 본문입니다.',{exact:true}).waitFor();
    console.log('An abandoned read keeps its original URL and can be retried.');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
