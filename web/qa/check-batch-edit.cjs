const { chromium } = require('playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({
    headless:true,
    executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  });
  try {
    const page = await browser.newPage({ viewport:{ width:390, height:844 } });
    const base = process.env.DROP_BASE_URL || 'http://127.0.0.1:3000';
    const drafts = [
      ['선택 A', '브랜드 회의록 A'],
      ['선택 B', '브랜드 일정 B'],
      ['대조 자료', '브랜드 회의록 C'],
    ];
    await page.goto(base + '/');
    await page.locator('#file-drop').waitFor();
    await page.locator('#file-input').setInputFiles(drafts.map(([name,body]) => ({
      name:name+'.txt', mimeType:'text/plain', buffer:Buffer.from(body),
    })));
    await page.waitForFunction(() => DropApp.state.records.length === 3 && DropApp.state.records.every(record => record.status === 'ready'));
    await page.evaluate(async () => {
      const fixtureTags = { '선택 A':['브랜드','회의록','AI','회의, 검토'], '선택 B':['브랜드','일정','ai'],
        '대조 자료':['브랜드','회의록','대조 전용'] };
      for (const record of DropApp.state.records) await DropStore.patch(record.id,{tags:fixtureTags[record.title]});
    });
    await page.reload();
    await page.locator('#file-drop').waitFor();
    await page.locator('.history-link').click();
    const select = async () => {
      await page.getByRole('button',{name:'여러 자료 선택',exact:true}).click();
      for (const title of ['선택 A','선택 B']) {
        await page.getByRole('checkbox',{name:title+' 선택',exact:true}).check();
      }
    };
    const records = () => page.evaluate(async () => Object.fromEntries((await DropStore.all()).map(record => [record.title,record])));
    await select();
    await page.getByRole('button',{name:'일괄 편집',exact:true}).click({timeout:4000});
    assert.equal(await page.getByRole('button',{name:'선택 자료 요약',exact:true}).count(),0);
    const edit = page.getByRole('dialog',{name:'선택 자료 편집'});
    const tagRemovals = edit.getByRole('group',{name:'제거할 태그',exact:true});
    await tagRemovals.waitFor({timeout:4000});
    assert.deepEqual((await tagRemovals.getByRole('checkbox').all()).length,5);
    assert.equal(await tagRemovals.getByRole('checkbox',{ name:'대조 전용',exact:true }).count(),0);
    await edit.getByLabel('카테고리 변경',{exact:true}).selectOption('work');
    await edit.getByLabel('고정 상태').selectOption('pin');
    await edit.getByLabel('추가할 태그').fill('중요, 중요');
    for (const name of ['브랜드','회의, 검토']) await tagRemovals.getByRole('checkbox',{name,exact:true}).check();
    await tagRemovals.getByRole('checkbox',{name:/^ai$/i}).focus();
    await page.keyboard.press('Space');
    await edit.getByRole('button',{name:'변경 적용',exact:true}).click();
    await page.getByText('자료 2개를 수정했어요.',{exact:true}).waitFor();
    const edited = await records();
    assert.deepEqual(edited['선택 A'].tags,['회의록','중요']);
    assert.deepEqual(edited['선택 B'].tags,['일정','중요']);
    assert.equal(edited['선택 A'].starred,true);
    assert.equal(edited['선택 B'].starred,true);
    assert.equal(edited['선택 A'].category,'work');
    assert.equal(edited['선택 B'].categoryManual,true);
    assert.equal(edited['대조 자료'].starred,false);
    assert.equal(edited['대조 자료'].category,'brand');
    assert.deepEqual(edited['대조 자료'].tags,['브랜드','회의록','대조 전용']);

    const rejected = await page.evaluate(async () => {
      const rec = DropApp.state.records.find(record => record.title === '선택 A');
      try { await DropStore.editSelected([rec.id,'missing'],{ starred:false }); }
      catch { return (await DropStore.get(rec.id)).starred; }
      return false;
    });
    assert.equal(rejected,true);
    await select();
    await page.getByRole('button',{name:'일괄 편집',exact:true}).click();
    await edit.getByLabel('고정 상태').selectOption('unpin');
    await edit.getByRole('button',{name:'변경 적용',exact:true}).click();
    await edit.waitFor({state:'hidden'});
    const unpinned = await records();
    assert.equal(unpinned['선택 A'].starred,false);
    assert.equal(unpinned['선택 B'].starred,false);
    assert.deepEqual(unpinned['선택 A'].tags,['회의록','중요']);
    assert.equal(unpinned['선택 A'].category,'work');

    const trash = page.getByRole('button',{name:'휴지통으로 이동',exact:true});
    const confirmation = page.getByRole('dialog',{name:'선택 자료를 휴지통으로 이동'});
    await select();
    await trash.click();
    await confirmation.getByRole('button',{name:'취소',exact:true}).click();
    await confirmation.waitFor({state:'hidden'});
    assert.equal((await records())['선택 A'].deletedAt,null);
    await trash.click();
    await confirmation.getByRole('button',{name:'휴지통으로 이동',exact:true}).click();
    await page.getByRole('button',{name:'되돌리기',exact:true}).click();
    await page.getByText('자료 2개를 되돌렸어요.',{exact:true}).waitFor();
    assert.equal((await records())['선택 B'].deletedAt,null);

    await select();
    await trash.click();
    await confirmation.getByRole('button',{name:'휴지통으로 이동',exact:true}).click();
    await page.locator('.library-sidebar [data-scope="trash"]').click();
    await select();
    const toolbar = page.getByRole('group',{name:'여러 자료 선택'});
    assert.equal(await toolbar.getByRole('button',{name:'일괄 편집',exact:true}).count(),0);
    await toolbar.getByRole('button',{name:'복원',exact:true}).click();
    await page.getByText('자료 2개를 복원했어요.',{exact:true}).waitFor();
    const final = await records();
    assert.equal(final['선택 A'].deletedAt,null);
    assert.equal(final['선택 B'].deletedAt,null);
    const originalTexts = await page.evaluate(async () =>
      Promise.all((await DropStore.all()).map(async record => (await DropStore.asset(record.id)).text())));
    assert.deepEqual(originalTexts.sort(),drafts.map(([,body]) => body).sort());
    console.log('선택 태그·고정, 전체 변경 검증, 휴지통 이동·취소·되돌리기·복원, 원본 보존 통과');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
