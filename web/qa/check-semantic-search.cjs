const { chromium } = require('playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({headless:true,
    executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try {
    const page = await browser.newPage();
    const base = process.env.DROP_BASE_URL || 'http://127.0.0.1:3000';
    const external = [];
    let passageRequests = 0;
    page.on('request',request => {
      if (request.url().startsWith('http') && !request.url().startsWith(base+'/')) external.push(request.url());
      if (request.url() === base+'/api/local/embeddings' && request.postDataJSON()?.kind === 'passage') passageRequests++;
    });
    await page.goto(base+'/');
    await page.locator('#file-drop').waitFor();
    const files = [
      ['현장 점검','강수량이 크게 늘면서 하천 수위가 상승했다. 지하차도의 차량 통행을 제한하고 주민을 언덕 위 대피소로 안내한다.'],
      ['업무 계획','신규 디자인의 로고 글꼴을 비교하고 상표 출원 일정을 확정한다.'],
      ['동호회 추천','설탕과 소금을 섞고 양파에 뿌려 채소 절임을 만들었다.'],
    ];
    await page.locator('#file-input').setInputFiles(files.map(([name,body]) => ({
      name:name+'.txt',mimeType:'text/plain',buffer:Buffer.from(body),
    })));
    await page.waitForFunction(() => DropApp.state.records.length === 3 && DropApp.state.records.every(record => record.status === 'ready'));
    await page.locator('.main-nav [data-view="find"]').click();
    const input = page.getByRole('searchbox',{name:'전체 기록 검색'});
    const cards = page.locator('.record-card');
    const submit = async query => {
      await input.fill(query);
      await page.getByRole('button',{name:'검색',exact:true}).click();
    };
    const completed = () => page.getByText('키워드와 의미 검색을 적용했어요.',{exact:true}).waitFor({timeout:30000});
    await submit('폭우 침수 대응');
    await completed();
    assert.equal(await cards.first().locator('h3').textContent(),'현장 점검');
    assert.match(await cards.first().locator('.card-description').innerText(),/의미 일치.*강수량/);
    assert.ok(passageRequests > 0);

    await page.reload();
    await page.locator('#file-drop').waitFor();
    await page.locator('.main-nav [data-view="find"]').click();
    const initialRequests = passageRequests;
    await input.fill('폭우 침수 대응');
    await input.press('Enter');
    await completed();
    assert.equal(await cards.first().locator('h3').textContent(),'현장 점검');
    assert.equal(passageRequests,initialRequests);

    await cards.first().click();
    await page.getByRole('button',{name:'내 메모',exact:true}).click();
    await page.getByRole('textbox',{name:'이 기록의 내 메모'}).fill('오븐에서 밀가루 반죽을 부풀려 바삭한 빵을 굽는다.');
    await page.getByText('저장됐어요.',{exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await submit('제과제빵 기초');
    await completed();
    assert.equal(await cards.first().locator('h3').textContent(),'현장 점검');
    assert.match(await cards.first().locator('.card-description').innerText(),/의미 일치.*내 메모.*오븐/);
    assert.equal(passageRequests,initialRequests+1);

    await page.route('**/api/local/embeddings',route => route.fulfill({status:503,json:{error:'unavailable'}}));
    await submit('업무 계획.txt');
    await page.getByText(/의미 검색을 사용할 수 없어 키워드 결과를 표시해요/).waitFor();
    assert.equal(await cards.first().locator('h3').textContent(),'업무 계획');
    assert.equal(await page.evaluate(async () => {
      const library = await DropStore.all();
      const targetIds = library.slice(0,2).map(record => record.id);
      if (!(await Promise.all(targetIds.map(DropStore.getSemanticIndex))).every(Boolean)) return false;
      const [single,batch] = await DropStore.trashSelected(targetIds);
      await DropStore.removeTrashed(single.id,single.deletedAt);
      await DropStore.removeSelectedTrashed([{id:batch.id,deletedAt:batch.deletedAt}]);
      return (await Promise.all(targetIds.map(DropStore.getSemanticIndex))).every(index => !index);
    }),true);
    assert.deepEqual(external,[]);
    console.log('한국어 의미 검색, 원문·메모 근거, 색인 재사용·갱신·영구 삭제, 모델 중단 시 키워드 검색 통과');
  } finally { await browser.close(); }
})().catch(error => { console.error(error);process.exitCode = 1; });
