const { chromium } = require('playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({
    headless:true,
    executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  });
  try {
    const page = await browser.newPage({ viewport:{ width:1180, height:860 } });
    const base = process.env.DROP_BASE_URL || 'http://127.0.0.1:3000';
    await page.goto(base + '/');
    await page.locator('#file-drop').waitFor();
    const names = [...Array.from({ length:19 }, (_,index) => '제거대상 '+(index+1)), '보호 자료'];
    await page.locator('#file-input').setInputFiles(names.map(name => ({
      name:name+'.txt', mimeType:'text/plain', buffer:Buffer.from(name+' 원본'),
    })));
    await page.waitForFunction(() => DropApp.state.records.length === 20 && DropApp.state.records.every(record => record.status === 'ready'));
    const toolbar = page.getByRole('group',{name:'여러 자료 선택'});
    const all = toolbar.getByRole('button',{name:'전체 선택',exact:true});
    const unselect = toolbar.getByRole('button',{name:'전체 선택 해제',exact:true});
    await page.locator('.history-link').click();
    const regular = toolbar.getByRole('button',{name:'여러 자료 선택',exact:true});
    await all.waitFor({timeout:4000});
    assert.ok((await all.boundingBox()).x > (await regular.boundingBox()).x);
    await all.click();
    await toolbar.getByText('20개 선택',{exact:true}).waitFor();
    await unselect.click();
    await toolbar.getByText('0개 선택',{exact:true}).waitFor();

    await page.locator('.main-nav [data-view="find"]').click();
    await page.locator('#find-input').fill('제거대상');
    await page.locator('#find-results .record-card').first().waitFor();
    assert.equal(await page.locator('#find-results .record-card').count(),18);
    await all.click();
    await toolbar.getByText('19개 선택',{exact:true}).waitFor();
    assert.equal(await toolbar.getByRole('button',{name:'영구 삭제',exact:true}).count(),0);
    await toolbar.getByRole('button',{name:'휴지통으로 이동',exact:true}).click();
    await page.getByRole('dialog',{name:'선택 자료를 휴지통으로 이동'})
      .getByRole('button',{name:'휴지통으로 이동',exact:true}).click();
    await page.getByText('자료 19개를 휴지통으로 옮겼어요.',{exact:true}).waitFor();
    const purging = await page.evaluate(async () => (await DropStore.all()).filter(record => record.deletedAt)
      .map(({ id,title }) => ({ id,title })));
    assert.equal(purging.length,19);
    await page.getByRole('button',{name:'더보기'}).click();
    await page.locator('#app-menu').getByRole('link',{name:'휴지통'}).click();
    await all.click();
    await toolbar.getByText('19개 선택',{exact:true}).waitFor();
    const purge = toolbar.getByRole('button',{name:'영구 삭제',exact:true});
    const dialog = page.getByRole('dialog',{name:'선택 자료 영구 삭제'});
    await purge.click();
    await dialog.getByText('선택한 자료 19개',{exact:true}).waitFor();
    await dialog.getByRole('button',{name:'취소',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    const remaining = ids => page.evaluate(async ids => Promise.all(ids.map(async id =>
      [Boolean(await DropStore.get(id)), Boolean(await DropStore.asset(id))])),ids);
    assert.deepEqual(await remaining(purging.map(item => item.id)),purging.map(() => [true,true]));

    const saved = purging.at(-1);
    await purge.click();
    await page.evaluate(id => DropStore.patch(id,{deletedAt:null}),saved.id);
    await dialog.getByRole('button',{name:'영구 삭제',exact:true}).click();
    await dialog.locator('[role="alert"]').filter({ hasText:'상태가 바뀌었어요' }).waitFor();
    assert.deepEqual(await remaining(purging.map(item => item.id)),purging.map(() => [true,true]));
    await dialog.getByRole('button',{name:'취소',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    await purge.click();
    await dialog.getByText('선택한 자료 18개',{exact:true}).waitFor();
    await dialog.getByRole('button',{name:'영구 삭제',exact:true}).click();
    await page.getByText('자료 18개의 기록과 원본을 영구 삭제했어요.',{exact:true}).waitFor();
    await page.getByRole('heading',{name:'휴지통이 비어 있어요.'}).waitFor();
    await page.reload();
    await page.locator('#file-drop').waitFor();
    assert.deepEqual(await remaining(purging.slice(0,-1).map(item => item.id)),purging.slice(0,-1).map(() => [false,false]));
    const retained = await page.evaluate(async () => Promise.all((await DropStore.all()).map(async record =>
      [record.title,await (await DropStore.asset(record.id)).text()])));
    assert.deepEqual(retained.sort(),[saved.title,'보호 자료'].sort().map(title => [title,title+' 원본']));
    console.log('찾기·기록·휴지통 전체 선택, 페이지 밖 항목 포함, 영구 삭제 취소·상태 변경 보호·기록과 원본 제거 통과');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
