const { chromium } = require('playwright');
const assert = require('node:assert/strict');

const base = process.env.DROP_BASE_URL || 'http://127.0.0.1:3000';

async function withBrowser(test) {
  const browser = await chromium.launch({
    headless:true,
    executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  });
  try {
    const context = await browser.newContext({ viewport:{ width:390, height:844 } });
    await test(await context.newPage());
  } finally {
    await browser.close();
  }
}

async function checkHome(page) {
  await page.addInitScript(() => localStorage.setItem('dmi.startView', 'find'));
  await page.goto(base + '/#library');
  await page.locator('#file-drop').waitFor({ timeout:3500 });
  assert.equal(await page.locator('.main-nav [aria-current="page"]').innerText(), '넣기');
  await page.locator('.main-nav [data-view="find"]').click();
  await page.locator('#find-input').waitFor();
  await page.reload();
  await page.locator('#file-drop').waitFor({ timeout:3500 });
  await page.locator('.main-nav [data-view="find"]').click();
  await page.locator('#find-input').waitFor();
  await page.getByRole('link', { name:'Drop 홈' }).click();
  await page.locator('#file-drop').waitFor({ timeout:3500 });
  await page.getByRole('button', { name:'더보기' }).click();
  await page.locator('#app-menu').getByRole('button', { name:'설정', exact:true }).click();
  const settings = page.getByRole('dialog', { name:'설정' });
  await settings.getByRole('heading', { name:'나만의 보관함' }).waitFor();
  assert.equal(await settings.getByLabel('처음 여는 화면').count(), 0);
  await page.goto(base + '/?settings=ai&ai=signed_in#find');
  await page.locator('#file-drop').waitFor({ timeout:3500 });
  await page.getByText(/ChatGPT 로그인 완료/).waitFor({ timeout:3500 });
  assert.equal(await page.getByRole('dialog').count(), 0);
}

async function checkDeletion(page) {
  await page.goto(base + '/#add');
  for (const [name, contents] of [
    ['삭제할 자료.txt', '삭제 검증용 본문'],
    ['남겨둘 자료.txt', '보존 검증용 본문'],
  ]) {
    await page.locator('#file-input').setInputFiles({
      name, mimeType:'text/plain', buffer:Buffer.from(contents),
    });
    await page.waitForFunction(file => DropApp.state.records.some(d => d.filename === file && d.status === 'ready'), name);
  }
  await page.locator('.history-link').click();
  const open = () => page.getByRole('button', { name:'삭제할 자료 열기' }).click();
  await open();
  const detail = page.getByRole('dialog', { name:'기록 상세' });
  await detail.getByRole('button', { name:'휴지통으로 이동' }).waitFor();
  assert.equal(await detail.getByRole('button', { name:'영구 삭제' }).count(), 0);
  const id = await page.evaluate(() => DropApp.state.detail);
  const stored = () => page.evaluate(async id => ({
    record:!!await DropStore.get(id),
    original:!!await DropStore.asset(id),
  }), id);
  await detail.getByRole('button', { name:'휴지통으로 이동' }).click();
  await page.locator('.overlay-backdrop').waitFor({ state:'hidden' });
  await page.goto(base + '/#trash');
  await open();
  await detail.getByRole('button', { name:'영구 삭제', exact:true }).click({ timeout:3500 });
  const confirmation = page.getByRole('dialog', { name:'기록 영구 삭제' });
  await confirmation.getByText('삭제할 자료', { exact:true }).waitFor();
  await confirmation.getByRole('button', { name:'취소', exact:true }).click();
  await detail.getByRole('button', { name:'기록 복원' }).waitFor();
  assert.deepEqual(await stored(), { record:true, original:true });
  await detail.getByRole('button', { name:'영구 삭제', exact:true }).click();
  const anotherTab = await page.context().newPage();
  await anotherTab.goto(base + '/');
  await anotherTab.locator('#file-drop').waitFor();
  await anotherTab.getByRole('button', { name:'더보기' }).click();
  await anotherTab.locator('#app-menu').getByRole('link', { name:'휴지통' }).click();
  await anotherTab.getByRole('button', { name:'삭제할 자료 열기' }).click();
  await anotherTab.getByRole('button', { name:'기록 복원' }).click();
  await anotherTab.getByRole('heading', { name:'휴지통이 비어 있어요.' }).waitFor();
  await anotherTab.close();
  await confirmation.getByRole('button', { name:'영구 삭제', exact:true }).click();
  await page.getByRole('heading', { name:'휴지통이 비어 있어요.' }).waitFor();
  assert.deepEqual(await stored(), { record:true, original:true });
  await page.locator('.overlay-backdrop').waitFor({ state:'hidden' });
  await page.locator('.history-link').click();
  await open();
  await detail.getByRole('button', { name:'휴지통으로 이동' }).click();
  await page.locator('.overlay-backdrop').waitFor({ state:'hidden' });
  await page.goto(base + '/#trash');
  await open();
  await detail.getByRole('button', { name:'영구 삭제', exact:true }).click();
  await confirmation.getByRole('button', { name:'영구 삭제', exact:true }).click();
  await page.getByRole('heading', { name:'휴지통이 비어 있어요.' }).waitFor();
  assert.deepEqual(await stored(), { record:false, original:false });
  await page.reload();
  await page.locator('#file-drop').waitFor();
  await page.getByRole('button', { name:'더보기' }).click();
  await page.locator('#app-menu').getByRole('link', { name:'휴지통' }).click();
  await page.getByRole('heading', { name:'휴지통이 비어 있어요.' }).waitFor();
  await page.locator('.history-link').click();
  await page.getByRole('button', { name:'남겨둘 자료 열기' }).waitFor();
  const keptOriginal = await page.evaluate(async () => {
    const kept = DropApp.state.records.find(d => d.filename === '남겨둘 자료.txt');
    return (await DropStore.asset(kept.id)).text();
  });
  assert.equal(keptOriginal, '보존 검증용 본문');
}

(async () => {
  await withBrowser(checkHome);
  await withBrowser(checkDeletion);
  console.log('넣기 첫 화면, 영구 삭제 확인·취소, 기록·원본 삭제 및 다른 자료 보존 통과');
})().catch(error => { console.error(error); process.exitCode = 1; });
