// Start fixture_server.py --configure-key before running. The fixture uses a temporary .env.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const origin = 'http://127.0.0.1:18773';

async function run() {
  const browser = await chromium.launch({channel: 'chrome'});
  try {
    const context = await browser.newContext({viewport: {width: 1180, height: 850}});
    const page = await context.newPage();
    const call = await context.newPage();
    const roles = await (await context.request.get(origin + '/api/roles')).text();
    assert.ok(roles.includes('我是测试用的蓝白鲸鱼娘。'), 'An isolated browser fixture is required');
    const errors = [];
    for (const tab of [page, call]) tab.on('pageerror', error => errors.push(error.message));
    await call.goto(origin + '/call.html');
    await call.getByRole('button', {name: '配置 DeepSeek'}).click();
    await call.getByPlaceholder('粘贴 API Key').waitFor();
    await page.goto(origin);
    await page.locator('#configure-key').waitFor();
    assert.equal(await page.locator('#method').inputValue(), 'mock');
    await page.locator('#question').fill('保留这个草稿');
    await page.locator('#theme-toggle').click();
    await page.locator('#configure-key').click();
    const input = page.locator('#deepseek-key');
    assert.equal(await input.getAttribute('type'), 'password');
    assert.ok(await input.evaluate(element => element === document.activeElement));
    if (process.env.KEY_SCREENSHOT) await page.locator('#settings').screenshot({path: process.env.KEY_SCREENSHOT});
    await page.getByRole('button', {name: '关闭设置'}).click();
    await page.locator('#language-toggle').click();
    await page.getByRole('button', {name: 'Set up DeepSeek'}).click();
    await page.getByPlaceholder('Paste your API key').fill('invalid key');
    await page.getByRole('button', {name: 'Save', exact: true}).click();
    await page.getByText('Enter a valid API key.').waitFor();
    await input.fill('sk-fixture-first');
    await page.getByRole('button', {name: 'Save', exact: true}).click();
    await page.locator('#deepseek-config').getByText('Configured', {exact: true}).waitFor();
    assert.equal(await page.locator('#question').inputValue(), '保留这个草稿');
    assert.equal(await input.inputValue(), '');
    assert.ok(!await page.locator('#configure-key').isVisible());
    assert.ok(!await page.evaluate(() => JSON.stringify(localStorage).includes('sk-fixture-first')));
    await call.evaluate(() => window.dispatchEvent(new Event('focus')));
    await call.getByRole('button', {name: 'Change', exact: true}).click();
    const replacement = call.locator('#deepseek-key');
    assert.equal(await replacement.inputValue(), '');
    await replacement.fill('sk-fixture-replaced');
    await call.getByRole('button', {name: 'Save', exact: true}).click();
    await call.getByRole('button', {name: 'Change', exact: true}).waitFor();
    assert.equal(await replacement.inputValue(), '');
    await page.reload();
    await page.getByRole('button', {name: 'Settings', exact: true}).click();
    await page.getByRole('button', {name: 'Change', exact: true}).click();
    assert.equal(await input.inputValue(), '');
    await input.fill('unused-draft');
    await page.getByRole('button', {name: 'Close settings'}).click();
    await page.getByRole('button', {name: 'Settings', exact: true}).click();
    await page.getByRole('button', {name: 'Change', exact: true}).click();
    assert.equal(await input.inputValue(), '');
    assert.deepEqual(errors, []);
    console.log('Passed bilingual setup, replacement, shared settings and draft privacy.');
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
