const { chromium } = require('playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  });
  try {
    const page = await browser.newPage();
    const base = process.env.DROP_BASE_URL || 'http://127.0.0.1:3000';
    const openSettings = async () => {
      await page.getByRole('button', { name:'더보기' }).click();
      await page.locator('#app-menu').getByRole('button', { name:'설정', exact:true }).click();
    };
    await page.setViewportSize({ width:390, height:640 });
    await page.goto(base + '/');
    await page.locator('#file-drop').waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
    await page.locator('.more-button').click();
    const menu = page.locator('#app-menu');
    assert.equal(await menu.getByRole('button', { name:'AI 연결', exact:true }).count(), 0);
    assert.equal(await menu.getByRole('button', { name:'보관 설정', exact:true }).count(), 0);
    assert.equal(await menu.getByRole('button', { name:'설정', exact:true }).count(), 1);
    await menu.getByRole('button', { name:'설정', exact:true }).click({ timeout:4000 });
    const settings = page.getByRole('dialog', { name:'설정', exact:true });
    await settings.getByRole('heading', { name:'나만의 보관함' }).waitFor();
    await settings.getByRole('heading', { name:'AI와 연결' }).waitFor();
    await page.getByRole('button', { name:'Continue with ChatGPT', exact:true }).waitFor();
    const loginBounds = await page.getByRole('button', { name:'Continue with ChatGPT', exact:true }).boundingBox();
    assert.ok(loginBounds && loginBounds.y >= 0 && loginBounds.y + loginBounds.height <= 640);
    await page.getByRole('button', { name:'닫기', exact:true }).click();
    await page.setViewportSize({ width:1280, height:720 });
    let connectStatus = { state:'disconnected' };
    const statusRoute = route => route.fulfill({ json:connectStatus });
    await page.route('**/api/ai/status', statusRoute);
    await page.route('**/api/ai/connect', async route => {
      connectStatus = { state:'awaiting_login' };
      await route.fulfill({ json:{ authorize:'https://auth.openai.com/api/accounts/authorize?state=test' } });
    });
    await page.goto(base + '/?settings=ai#add');
    await page.locator('#file-drop').waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
    await openSettings();
    await page.getByRole('button', { name:'Continue with ChatGPT', exact:true }).click();
    const openLogin = page.getByRole('link', { name:'ChatGPT 로그인 열기' });
    await openLogin.waitFor({timeout:4000});
    assert.equal(await openLogin.getAttribute('target'), '_blank');
    assert.equal(new URL(page.url()).origin, base);
    connectStatus = { state:'unverified' };
    await page.getByRole('button', { name:'연결 상태 확인' }).click();
    await page.getByRole('button', { name:'구독 연결 확인' }).waitFor();
    await page.getByRole('button', { name:'닫기', exact:true }).click();
    await page.unroute('**/api/ai/status', statusRoute);
    let planStatus = { state:'unverified' };
    await page.route('**/api/ai/status', route => route.fulfill({ json:planStatus }));
    await page.route('**/api/ai/verify', async route => {
      assert.deepEqual(route.request().postDataJSON(), { creditsDisabled:true });
      planStatus = { state:'ready', model:'test-model' };
      await route.fulfill({ json:planStatus });
    });
    await page.route('**/api/ai/summary', async route => {
      assert.equal(route.request().postDataJSON().text, '회의에서 확인한 내용을 정리합니다.');
      await route.fulfill({ json: { text:'테스트 AI 요약' } });
    });
    await page.goto(base + '/#trash');
    await page.getByRole('heading', { name:'휴지통이 비어 있어요.' }).waitFor({timeout:4000});
    await page.locator('.history-link').click();
    await page.waitForFunction(() => DropApp.state.scope === 'all');
    await page.locator('.more-button').click();
    await page.locator('#app-menu').getByRole('link', {name:'휴지통'}).click();
    await page.getByRole('heading', { name:'휴지통이 비어 있어요.' }).waitFor();
    assert.equal(await page.locator('#app-menu').isHidden(), true);
    await page.goto(base + '/?settings=ai#add');
    await page.locator('#file-drop').waitFor();
    await openSettings();
    const verify = page.getByRole('button', {name:'구독 연결 확인'});
    await verify.waitFor();
    assert.equal(await verify.isDisabled(), true);
    await page.getByRole('checkbox', {name:'한도 초과 시 추가 크레딧 사용을 껐어요'}).check();
    await verify.click();
    await page.getByText('ChatGPT 구독 사용 가능', {exact:true}).waitFor();
    await page.getByRole('button', {name:'닫기', exact:true}).click();
    await page.locator('#capture-input').fill('회의에서 확인한 내용을 정리합니다.');
    await page.locator('.round-submit').click();
    await page.locator('.tiny-card').first().waitFor();
    await page.goto(base + '/');
    await page.reload();
    await page.waitForFunction(() => DropApp.state.records.length === 1);
    assert.equal(await page.locator('#file-drop').isVisible(), true);
    assert.equal(await page.getByRole('dialog').count(), 0);
    await page.locator('.tiny-card').first().click();
    await page.getByRole('button', {name:'요약', exact:true}).click();
    await page.getByRole('button', {name:'ChatGPT로 요약'}).click();
    await page.getByText('테스트 AI 요약', {exact:true}).waitFor();
    await page.getByRole('button', {name:'휴지통으로 이동'}).click();
    await page.goto(base + '/#trash');
    await page.getByRole('button', {name:/회의에서 확인한 내용을 정리합니다/}).first().click();
    await page.getByRole('button', {name:'기록 복원'}).click();
    await page.getByRole('heading', { name:'휴지통이 비어 있어요.' }).waitFor();
    console.log('휴지통 바로가기, 구독 확인, 수동 요약 통과');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
