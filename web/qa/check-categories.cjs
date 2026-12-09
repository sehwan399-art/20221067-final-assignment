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
    const base = process.env.DROP_BASE_URL || 'http://127.0.0.1:3000';
    const page = await browser.newPage({ viewport:{ width:1280, height:860 } });
    const find = async (tab = page) => {
      await tab.locator('.main-nav [data-view="find"]').click();
      await tab.locator('#find-input').waitFor();
    };
    await page.goto(base + '/');
    await page.locator('#file-drop').waitFor();
    await page.locator('#file-input').setInputFiles({
      name:'브랜드 문서.txt', mimeType:'text/plain', buffer:Buffer.from('브랜드 디자인 원본'),
    });
    await page.waitForFunction(() => DropApp.state.records[0]?.status === 'ready');
    await page.locator('.main-nav [data-view="find"]').click();
    await page.locator('#find-input').waitFor();
    assert.equal(await page.getByText('이런 기억은 어때요', { exact:true }).count(), 0);
    const manage = () => page.getByRole('button', { name:'카테고리 관리', exact:true }).click({ timeout:4000 });
    const categoryDialog = page.getByRole('dialog', { name:'카테고리 관리' });
    const name = categoryDialog.getByLabel('새 카테고리 이름');
    const categoryRow = label => categoryDialog.locator('.category-manager-row').filter({ has:page.getByText(label, { exact:true }) });
    await page.setViewportSize({ width:390, height:844 });
    await manage();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await name.fill('계약');
    await categoryDialog.getByRole('button', { name:'추가', exact:true }).click();
    await categoryRow('계약').waitFor();
    assert.equal(await page.evaluate(async () => {
      const categories = await DropStore.getCategories();
      const classified = DropStore.classify('회의와 프로젝트 계약 확인','document',categories);
      return categories.find(group => group.id === classified.category)?.name;
    }), '계약');
    await page.keyboard.press('Escape');
    const open = () => page.getByRole('button', { name:'브랜드 문서 열기', exact:true }).click();
    await open();
    const select = page.getByLabel('자료 카테고리');
    assert.equal(await select.locator('option:checked').innerText(), '브랜드 · 디자인');
    await select.selectOption({ label:'계약' });
    await page.getByText('자료 카테고리를 저장했어요.').waitFor();
    await page.keyboard.press('Escape');
    await manage();
    await categoryRow('계약').getByRole('button', { name:'이름 변경' }).click();
    await categoryDialog.getByLabel('카테고리 이름', { exact:true }).fill('거래 문서');
    await categoryDialog.getByRole('button', { name:'저장', exact:true }).click();
    await categoryRow('거래 문서').waitFor();
    await page.keyboard.press('Escape');
    await page.reload();
    await find();
    await page.locator('.collection-card').filter({ hasText:'거래 문서' }).click();
    await open();
    assert.equal(await select.locator('option:checked').innerText(), '거래 문서');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name:'더보기' }).click();
    await page.locator('#app-menu').getByRole('button', { name:'설정', exact:true }).click();
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name:'내보내기', exact:true }).click();
    const download = await downloading;
    const restored = await browser.newPage();
    await restored.goto(base + '/');
    await find(restored);
    await restored.locator('#backup-input').setInputFiles({
      name:download.suggestedFilename(), mimeType:'application/zip', buffer:await fs.readFile(await download.path()),
    });
    await restored.locator('.collection-card').filter({ hasText:'거래 문서' }).waitFor();
    await restored.getByRole('button', { name:'브랜드 문서 열기', exact:true }).click();
    assert.equal(await restored.getByLabel('자료 카테고리').locator('option:checked').innerText(), '거래 문서');
    await restored.close();
    await page.keyboard.press('Escape');

    await page.locator('.main-nav [data-view="space"]').click();
    await page.locator('.space-node-label').filter({ hasText:'거래 문서' }).waitFor();
    await page.locator('.main-nav [data-view="find"]').click();
    const search = page.getByRole('searchbox', { name:'전체 기록 검색' });
    for (const query of ['브랜드', '디자인', '브랜드']) {
      await search.fill(query);
      await search.press('Enter');
    }
    await page.reload();
    await find();
    const frequent = page.locator('#frequent-searches');
    await frequent.getByRole('button', { name:'브랜드', exact:true }).waitFor();
    assert.equal(await frequent.getByRole('button').first().innerText(), '브랜드');
    await frequent.getByRole('button', { name:'브랜드', exact:true }).click();
    assert.equal(await search.inputValue(), '브랜드');

    await manage();
    await categoryRow('거래 문서').getByRole('button', { name:'삭제', exact:true }).click();
    const deletion = page.getByRole('dialog', { name:'카테고리 삭제' });
    await deletion.getByRole('button', { name:'카테고리 삭제', exact:true }).click();
    await categoryDialog.waitFor();
    assert.equal(await categoryRow('거래 문서').count(), 0);
    await page.keyboard.press('Escape');
    await page.reload();
    await find();
    await page.locator('.collection-card').filter({ hasText:'미분류' }).click();
    await open();
    assert.equal(await select.locator('option:checked').innerText(), '미분류');
    assert.equal(await page.evaluate(async () => (await DropStore.asset(DropApp.state.detail)).text()), '브랜드 디자인 원본');
    console.log('카테고리 자동 분류·추가·변경·이름 변경·삭제, 3D, 백업 복원, 원본 보존 및 자주 찾는 검색어 통과');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
