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
    await page.route('**/api/ai/status', route => route.fulfill({ json:{ state:'disconnected' } }));
    const openSettings = async () => {
      await page.getByRole('button', { name:'더보기' }).click();
      await page.locator('#app-menu').getByRole('button', { name:'설정', exact:true }).click();
    };
    const root = page.locator('html');
    const toggle = page.getByRole('switch', { name:'다크 모드' });
    const fileDrop = page.locator('#file-drop');
    await page.goto(base + '/');
    await fileDrop.waitFor();
    await openSettings();
    await toggle.waitFor({ timeout:4000 });
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    await toggle.focus();
    await toggle.press('Space');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    assert.equal(await toggle.getAttribute('aria-checked'), 'true');

    await page.keyboard.press('Escape');
    await page.locator('.overlay-backdrop').waitFor({ state:'hidden' });
    await page.locator('.main-nav [data-view="find"]').click();
    await page.locator('#find-input').waitFor();
    await page.reload();
    await fileDrop.waitFor();
    assert.equal(await root.getAttribute('data-theme'), 'dark');
    await openSettings();
    assert.equal(await toggle.getAttribute('aria-checked'), 'true');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    await page.reload();
    await fileDrop.waitFor();
    assert.notEqual(await root.getAttribute('data-theme'), 'dark');
    console.log('다크 모드 스위치·키보드·설정 유지, 라이트 모드 복귀 및 넣기 첫 화면 통과');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
