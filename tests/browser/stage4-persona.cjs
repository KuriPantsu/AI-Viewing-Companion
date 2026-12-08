// Run against tests/browser/fixture_server.py with the production frontend built.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

const silentWav = require('./silent-wav.cjs');

async function run() {
  const browser = await chromium.launch({channel: 'chrome'});
  try {
    const url = 'http://127.0.0.1:18773';
    const context = await browser.newContext({locale: 'zh-CN', viewport: {width: 1200, height: 850}});
    const page = await context.newPage();
    // TTS stays entirely inside Playwright. Never forward text to a speech endpoint.
    const wav = silentWav(8);
    await context.route('**/*', route => {
      const target = new URL(route.request().url());
      if (target.origin !== url) return route.abort();
      if (target.pathname === '/api/speech/tts') return route.fulfill({contentType:'audio/wav', body:wav});
      return route.continue();
    });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const editor = page.getByRole('dialog');
    const edit = () => page.getByRole('button', {name: '编辑陪看人设'}).click();
    const save = () => editor.getByRole('button', {name: '保存人设'}).click();
    await page.goto(url);
    await page.waitForFunction(() => !document.querySelector('#record').disabled);
    await page.getByRole('button', {name: '设置', exact: true}).click();
    await page.locator('#auto-speak').uncheck();
    await page.locator('#settings [data-edit-persona]').click();
    assert.equal(await editor.getByLabel('角色名').inputValue(), '肥宅鱼');
    assert.match(await editor.getByLabel('身份与外形').inputValue(), /鲸鱼娘/);
    await editor.getByLabel('角色名').fill('小蓝');
    await editor.getByLabel('说话方式').fill('只用一句简洁的中文。');
    await save();
    if (await page.locator('#settings').isVisible()) await page.getByRole('button', {name: '关闭设置'}).click();
    await page.locator('[data-seek="20"]').click();
    await page.waitForFunction(() => !document.querySelector('video').seeking);
    const ask = page.locator('[data-question]').first();
    const reply = page.waitForResponse(r => r.url().endsWith('/api/answer'));
    await ask.click();
    const response = await reply;
    assert.deepEqual(response.request().postDataJSON().role, {
      name: '肥宅鱼', overrides: {name: '小蓝', style: '只用一句简洁的中文。'},
    });
    assert.equal((await response.json()).answerability, 'uncertain');
    await page.locator('.assistant').waitFor();
    assert.match(await page.locator('.assistant .message-meta').first().innerText(), /小蓝/);

    // Change the card while an old reply is held at the browser boundary.
    await page.evaluate(() => {
      const original = window.fetch.bind(window);
      window.fetch = async (url, init) => {
        if (url !== '/api/answer') return original(url, init);
        const response = await original(url, {...init, signal: undefined});
        const body = await response.arrayBuffer();
        await new Promise(resolve => { window.releaseAnswer = resolve; });
        return new Response(body, {status: response.status, headers: response.headers});
      };
    });
    await ask.click();
    await page.waitForFunction(() => !!window.releaseAnswer);
    await edit();
    await editor.getByLabel('角色名').fill('蓝鲸');
    await save();
    await page.evaluate(() => window.releaseAnswer());
    await page.getByText('已因更换人设取消').waitFor();
    assert.equal(await page.locator('.assistant').count(), 1);
    assert.equal(await page.locator('#buddy-name').innerText(), '蓝鲸');

    await page.reload();
    await edit();
    assert.equal(await editor.getByLabel('角色名').inputValue(), '蓝鲸');
    assert.equal(await editor.getByLabel('说话方式').inputValue(), '只用一句简洁的中文。');
    await page.keyboard.press('Escape');
    await page.locator('#question').fill('你长什么样？');
    await page.getByRole('button', {name: '发送问题'}).click();
    await page.locator('#avatar[data-speaking="true"]').waitFor();
    assert.match(await page.locator('.assistant .message-text').innerText(), /鲸鱼娘/);
    await edit();
    await editor.getByLabel('性格与兴趣').fill('慢悠悠。');
    await save();
    assert.equal(await page.locator('#avatar').getAttribute('data-speaking'), 'false');
    assert.equal(await page.locator('#stop-voice').isHidden(), true);
    await edit();
    await page.setViewportSize({width: 390, height: 720});
    assert.ok(await editor.evaluate(el => el.getBoundingClientRect().width <= innerWidth));
    await editor.getByRole('button', {name: '还原所选原卡'}).click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#buddy-name').innerText(), '蓝鲸');
    await edit();
    await editor.getByLabel('角色卡文件').selectOption('试映员');
    assert.equal(await editor.getByLabel('身份与外形').inputValue(), '戴着一条红围巾。');
    await save();
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#buddy-name').textContent === '试映员');
    await page.locator('#question').fill('介绍一下自己');
    await page.getByRole('button', {name: '发送问题'}).click();
    assert.equal(await page.locator('.assistant .message-text').innerText(), '我叫试映员。戴着一条红围巾。');
    await edit();
    await editor.getByLabel('角色卡文件').selectOption('肥宅鱼');
    assert.equal(await editor.getByLabel('角色名').inputValue(), '蓝鲸');
    await editor.getByRole('button', {name: '还原所选原卡'}).click();
    await save();
    assert.equal(await page.locator('#buddy-name').innerText(), '肥宅鱼');
    assert.deepEqual(errors, []);
    console.log('通过：人设编辑、剧情请求、旧回答隔离、刷新恢复、朗读中改卡、手机布局和还原原卡');
  } finally {
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
