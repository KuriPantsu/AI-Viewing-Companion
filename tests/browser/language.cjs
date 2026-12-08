// Run against fixture_server.py. Switching the UI language must preserve media and conversation state.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const origin = 'http://127.0.0.1:18773';

async function run() {
  const browser = await chromium.launch({channel:'chrome', args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  try {
    const context = await browser.newContext({viewport:{width:1250,height:850}, permissions:['microphone']});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const toggle = page.locator('#language-toggle');
    const video = page.locator('#video');
    await page.goto(origin);
    await page.waitForFunction(() => document.querySelector('#video').readyState >= 2 && !document.querySelector('#start-call').disabled);
    assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN');
    await page.locator('#question').fill('草稿 Draft');
    await video.evaluate(async v => { v.currentTime = 4; v.muted = true; await v.play(); });
    const before = await video.evaluate(v => v.currentTime);
    await toggle.click();
    assert.equal(await page.locator('html').getAttribute('lang'), 'en');
    assert.equal(await page.locator('#playback-state').innerText(), 'Playing');
    assert.equal(await video.evaluate(v => v.paused), false);
    assert.ok(await video.evaluate(v => v.currentTime) >= before);
    assert.equal(await page.locator('#question').inputValue(), '草稿 Draft');
    assert.equal(await page.locator('#send').getAttribute('aria-label'), 'Send message');
    await video.evaluate(v => v.pause());
    await page.locator('media-mute-button').hover();
    await page.getByRole('slider', {name:'Video volume',exact:true}).waitFor();

    await page.getByRole('button', {name:'Settings',exact:true}).click();
    await page.locator('#method').selectOption('mock');
    await page.locator('#auto-speak').uncheck();
    await page.getByRole('button',{name:'Close settings'}).click();
    const answerRequest = page.waitForRequest(r => r.url().endsWith('/api/answer'));
    await page.getByRole('button',{name:'Who took the key?'}).click();
    const payload = (await answerRequest).postDataJSON();
    assert.equal(payload.question, '是谁拿走了钥匙？');
    assert.equal(payload.role.name, '肥宅鱼');
    assert.equal(payload.method, 'mock');
    const reply = page.locator('.assistant .message-text').last();
    await reply.waitFor();
    const text = await reply.innerText();
    await page.getByRole('button', {name:'Read aloud',exact:true}).waitFor();
    await toggle.click();
    assert.equal(await reply.innerText(), text);
    assert.equal(await page.locator('.user .message-text').last().innerText(), payload.question);
    await page.getByRole('button', {name:'朗读',exact:true}).waitFor();

    // A manual language switch during a call must not disconnect the microphone.
    await page.getByRole('button', {name:'设置',exact:true}).click();
    await page.locator('#microphone').selectOption('default');
    await page.getByRole('button',{name:'关闭设置'}).click();
    await page.locator('#start-call').click();
    await page.waitForSelector('#viewing-call[data-state="listening"]');
    await toggle.click();
    assert.equal(await page.locator('#call-state').innerText(),'Listening');
    assert.equal(await page.locator('#viewing-call').getAttribute('data-state'),'listening');
    await page.getByRole('button',{name:'End call'}).click();

    await page.reload();
    await page.getByRole('heading',{name:'Companion chat'}).waitFor();
    await page.getByRole('button',{name:'Edit companion persona'}).click();
    await page.locator('#persona-editor[open]').waitFor();
    assert.match(await page.locator('textarea[name=appearance]').inputValue(), /[\u3400-\u9fff]/);
    await page.getByRole('button',{name:'Cancel editing'}).click();
    const other = await context.newPage();
    await other.goto(origin + '/call.html');
    await other.getByRole('heading',{name:'Call transcript'}).waitFor();
    await other.locator('#language-toggle').click();
    await page.getByRole('heading',{name:'陪看对话'}).waitFor();
    await other.goto(origin + '/model-test.html');
    await other.locator('#language-toggle').click();
    await other.getByRole('heading',{name:'Character preview'}).waitFor();
    await page.getByRole('heading',{name:'Companion chat'}).waitFor();

    await page.setViewportSize({width:320,height:720});
    const actions = await page.locator('.toolbar-actions').boundingBox();
    assert.ok(actions.x + actions.width <= 320);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
    assert.deepEqual(errors, []);
    console.log('Passed UI language, media continuity, chat payload, active call, saved locale, companion pages and mobile layout.');
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
