// Exercise reply citations through the normal composer, using a fixed answer and no paid calls.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const url = process.env.VIEWING_URL || 'http://127.0.0.1:18773';
const evidence = [
  {evidence_id:'moment-15', start_seconds:15, end_seconds:30, text:'手毬抱怨炸猪排的面衣被剥掉了。\n参考字幕 · 咲季她……'},
  {evidence_id:'temari-2', start_seconds:39, end_seconds:42.5, text:'手毬 · 玩偶 · 喜好：炸猪排（字幕：我有多期待今天的炸猪排）'},
  {evidence_id:'profile', start_seconds:0, end_seconds:0, text:'月村手毬的人物介绍。', origin:'https://gakuen.idolmaster-official.jp/idol/temari/'},
  {evidence_id:'earlier', start_seconds:2, end_seconds:5, text:'此前在练习室出场。', origin:'第一集'},
];

async function check(browser, touch) {
  const page = await browser.newPage({hasTouch:touch, viewport:touch ? {width:390, height:844} : {width:1360, height:900}});
  try {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/answer', route => route.fulfill({json:{
      ...route.request().postDataJSON(), answer:'手毬很期待这顿炸猪排。', answerability:'answerable',
      emotion:'idle', memory_record_ids:[], latency_ms:10, evidence:route.request().postDataJSON().question === '你好' ? [] : evidence,
    }}));
    await page.goto(url);
    await page.getByRole('button', {name:'设置', exact:true}).click();
    await page.locator('#auto-speak').uncheck();
    await page.getByRole('button', {name:'关闭设置'}).click();
    await page.waitForFunction(() => document.querySelector('#video').duration > 47.5);
    await page.locator('#video').evaluate(video => { video.currentTime = 47.5; });
    const input = page.locator('#question');
    await input.fill('刚才怎么了？');
    await page.getByRole('button', {name:'发送问题'}).click();
    const trigger = page.getByRole('button', {name:'出处 4'});
    const card = page.getByRole('region', {name:'这条回复的出处'});
    await trigger.waitFor();
    assert.equal(await card.count(), 0);
    await trigger.scrollIntoViewIfNeeded();
    const before = await page.locator('#messages').evaluate(el => el.scrollHeight);
    if (touch) await trigger.tap();
    else {
      await trigger.hover();
      await card.waitFor();
      await card.hover();
      await page.mouse.move(0, 0);
      await card.waitFor({state:'hidden'});
      await trigger.hover();
      await trigger.click();
      await page.mouse.move(0, 0);
    }
    await card.waitFor();
    assert.ok(await card.evaluate(el => el.hasAttribute('data-pinned')));
    assert.equal(await card.locator('section').count(), 4);
    assert.equal(await page.locator('#messages').evaluate(el => el.scrollHeight), before);
    const bounds = await card.boundingBox();
    const viewport = page.viewportSize();
    assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width && bounds.y + bounds.height <= viewport.height);
    assert.equal(await card.getByRole('link').getAttribute('href'), evidence[2].origin);
    await card.getByText('查看原文', {exact:true}).first().click();
    await card.getByText('参考字幕 · 咲季她……').waitFor();
    await input.click();
    await card.waitFor({state:'hidden'});
    await trigger.focus();
    await page.keyboard.press('Space');
    await card.waitFor();
    await page.keyboard.press('Escape');
    await card.waitFor({state:'hidden'});
    await trigger.focus();
    await page.keyboard.press('Enter');
    await card.waitFor();
    await page.keyboard.press('Tab');
    assert.ok(await card.evaluate(el => el.contains(document.activeElement)));
    await card.getByRole('button', {name:'回看片段 00:15–00:30'}).click();
    await page.waitForFunction(() => Math.abs(document.querySelector('#video').currentTime - 15) < 0.1);
    await card.waitFor({state:'hidden'});
    await input.fill('你好');
    await page.getByRole('button', {name:'发送问题'}).click();
    await page.locator('.message.assistant').last().waitFor();
    assert.equal(await page.locator('.message.assistant').last().getByRole('button', {name:/出处/}).count(), 0);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

(async () => {
  const browser = await chromium.launch({channel:'chrome', args:['--mute-audio']});
  try {
    await check(browser, false);
    await check(browser, true);
    console.log('Reply sources passed on desktop, keyboard and touch.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
