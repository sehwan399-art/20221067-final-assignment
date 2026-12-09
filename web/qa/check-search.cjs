const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');

(async () => {
  const browser = await chromium.launch({ headless:true,
    executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const base = process.env.DROP_BASE_URL || 'http://127.0.0.1:3000';
    await page.goto(base+'/');
    await page.locator('#file-drop').waitFor();
    const bytes = Buffer.from([1,2,3]);
    const inputs = [
      ['세미나 발췌.txt','text/plain','워크숍에서 검토한 브랜드 사례 본문입니다. 신규 포장으로 반응이 달라졌습니다. 예산 보고서는 2쪽에 있습니다.'],
      ['브랜드 일정.txt','text/plain','시안 검토 날짜를 다음 주 수요일로 정했습니다.'],
      ['검토자료.bin','application/octet-stream',bytes],
    ];
    await page.locator('#file-input').setInputFiles(inputs.map(([name,mimeType,body]) => ({name,mimeType,buffer:Buffer.from(body)})));
    await page.waitForFunction(() => DropApp.state.records.length === 3 && DropApp.state.records.every(d => d.status !== 'reading'));
    await page.evaluate(async () => {
      const original = DropApp.state.records.find(d => d.filename === '검토자료.bin');
      await DropStore.patch(original.id,{title:'첨부 원본',notes:'청록상자에 넣어둔 사본입니다.'});
    });
    await page.reload();
    await page.locator('#file-drop').waitFor();
    await page.locator('.main-nav [data-view="find"]').click();
    await context.setOffline(true);
    const search = page.getByRole('searchbox',{name:'전체 기록 검색'});
    const cards = page.locator('.record-card');
    const titles = () => cards.locator('h3').allTextContents();

    await search.fill('지난번 저장한 브랜드 사례 찾아줘');
    assert.equal((await titles())[0],'세미나 발췌');
    assert.match(await cards.first().locator('.card-description').innerText(),/본문.*브랜드 사례/);
    await page.getByRole('button',{name:'검색',exact:true}).click();
    await search.fill('사례');
    assert.deepEqual(await titles(),['세미나 발췌']);
    await search.fill('예산보고서를 찾아줘');
    assert.deepEqual(await titles(),['세미나 발췌']);
    await search.fill('청록상자');
    assert.deepEqual(await titles(),['첨부 원본']);
    assert.match(await cards.first().locator('.card-description').innerText(),/내 메모.*청록상자/);
    await search.fill('검토자료.bin');
    assert.deepEqual(await titles(),['첨부 원본']);
    assert.match(await cards.first().locator('.card-description').innerText(),/파일명.*검토자료\.bin/);
    await page.setViewportSize({width:390,height:844});
    await cards.first().locator('.card-description mark').first().waitFor({timeout:3000});
    await page.setViewportSize({width:1280,height:720});
    await cards.first().click();
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button',{name:'원본 다운로드',exact:true}).click();
    assert.deepEqual(await readFile(await (await downloaded).path()),bytes);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+k');
    await page.getByRole('textbox',{name:'빠른 검색',exact:true}).fill('검토자료.bin');
    assert.equal(await page.locator('.quick-result strong').textContent(),'첨부 원본');
    console.log('자연어 문장에서 관련 자료 우선, 의미 있는 단어·조사·띄어쓰기, 파일명·내 메모 검색 근거, 오프라인 원본 다운로드와 빠른 검색 통과');
  } finally { await browser.close(); }
})().catch(error => { console.error(error);process.exitCode = 1; });
