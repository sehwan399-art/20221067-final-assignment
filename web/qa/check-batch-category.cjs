const { chromium } = require('playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({
    headless:true,
    executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  });
  try {
    const page = await browser.newPage({ viewport:{ width:1100, height:820 } });
    const base = process.env.DROP_BASE_URL || 'http://127.0.0.1:3000';
    await page.goto(base + '/');
    await page.locator('#file-drop').waitFor();
    await page.locator('#file-input').setInputFiles([
      ...Array.from({ length:9 }, (_, index) => ({
        name:'선택자료 '+(index+1)+'.txt', mimeType:'text/plain', buffer:Buffer.from('브랜드 원본 '+(index+1)),
      })),
      { name:'원본 전용.bin', mimeType:'application/octet-stream', buffer:Buffer.from([1,2,3]) },
    ]);
    await page.waitForFunction(() => DropApp.state.records.length === 10 && DropApp.state.records.every(record => record.status !== 'reading'));
    const find = () => page.locator('.main-nav [data-view="find"]').click();
    const checkbox = title => page.getByRole('checkbox', { name:title+' 선택', exact:true });
    const edit = page.getByRole('button', { name:'일괄 편집', exact:true });
    await page.locator('.history-link').click();
    await page.getByRole('button', { name:'여러 자료 선택', exact:true }).click();
    await checkbox('선택자료 1').check();
    await find();
    await page.locator('#find-input').fill('선택자료');
    for (let index = 2; index <= 8; index++) await checkbox('선택자료 '+index).check();
    await page.getByRole('button', { name:'검색어 지우기' }).click();
    await edit.waitFor({ timeout:4000 });
    await checkbox('원본 전용').check();
    await page.getByText('9개 선택', { exact:true }).waitFor();
    assert.equal(await page.getByRole('button', { name:'선택 자료 요약' }).count(), 0);

    const snapshot = () => page.evaluate(async () =>
      (await DropStore.all()).map(({ title, category }) => [title,category]).sort());
    const before = await snapshot();
    await edit.click();
    const dialog = page.getByRole('dialog', { name:'선택 자료 편집' });
    const category = dialog.getByLabel('카테고리 변경', { exact:true });
    await category.selectOption({ label:'일 · 프로젝트' },{ timeout:4000 });
    assert.equal(await page.getByRole('button', { name:'카테고리 변경', exact:true }).count(),0);
    await dialog.getByRole('button', { name:'취소', exact:true }).click();
    await dialog.waitFor({ state:'hidden' });
    assert.deepEqual(await snapshot(), before);

    const rolledBack = await page.evaluate(async () => {
      const valid = DropApp.state.records.find(record => record.title === '선택자료 1');
      try {
        await DropStore.editSelected([valid.id, 'missing-id'], { category:'work', starred:true, addTags:'새 태그' });
        return false;
      } catch {
        const record = await DropStore.get(valid.id);
        return record.category === 'brand' && !record.starred && !record.tags.includes('새 태그');
      }
    });
    assert.equal(rolledBack, true);
    await edit.click();
    await category.selectOption({ label:'일 · 프로젝트' });
    await dialog.getByRole('button', { name:'변경 적용', exact:true }).click();
    await page.getByText('자료 9개를 수정했어요.', { exact:true }).waitFor();
    await page.reload();
    await page.locator('#file-drop').waitFor();
    const stored = await page.evaluate(async () => {
      const records = await DropStore.all();
      const original = await DropStore.asset(records.find(record => record.title === '원본 전용').id);
      return {
        selected:records.filter(record => record.category === 'work' && record.categoryManual).length,
        untouched:records.find(record => record.title === '선택자료 9').category,
        original:[...new Uint8Array(await original.arrayBuffer())],
      };
    });
    assert.deepEqual(stored, { selected:9, untouched:'brand', original:[1,2,3] });
    await find();
    await page.locator('.collection-card[data-category="work"]').click();
    assert.equal(await page.locator('.record-card').count(), 9);
    console.log('자료 9개 일괄 분류, 필터 이동, 취소, 부분 저장 방지, 원본 보존 및 새로고침 후 넣기 통과');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
