// Both launchers use the same hostname, on different ports.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

async function run() {
  const browser = await chromium.launch({channel:'chrome', args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try {
    const context = await browser.newContext({reducedMotion:'reduce'});
    context.setDefaultTimeout(10000);
    const player = await context.newPage();
    const call = await context.newPage();
    const errors = [];
    for (const page of [player, call]) page.on('pageerror', error => errors.push(error.message));
    const choice = async (page, version) => {
      await page.getByRole('button', {name:'选择 Live2D 角色'}).click();
      await page.locator('#live2d-picker button[data-version="'+version+'"]').click();
    };
    const rendered = (page, version) => page.locator('[data-role="肥宅鱼"][data-rendered="true"][data-model-version="'+version+'"] canvas').waitFor();
    const resources = page => page.evaluate(() => performance.getEntriesByType('resource')
      .map(entry => new URL(entry.name).pathname).filter(path => path.endsWith('.moc3')));
    await player.goto(process.env.VIEWING_ORIGIN || 'http://127.0.0.1:18773');
    await rendered(player, 'v2');
    assert.deepEqual(await resources(player), ['/models/feizhaiyu-v2/FeizhaiyuV2.moc3']);
    await player.locator('#question').fill('保留我的输入');
    await choice(player, 'v1');
    await rendered(player, 'v1');
    await call.goto((process.env.CALL_ORIGIN || 'http://127.0.0.1:18774')+'/call.html');
    await rendered(call, 'v1');
    assert.deepEqual(await resources(call), ['/models/feizhaiyu/Feizhaiyu.moc3']);
    await call.route('**/FeizhaiyuV2.moc3', route => route.abort(), {times:1});
    await choice(call, 'v2');
    await call.locator('#whale[data-model-fallback="true"]').waitFor();
    await choice(call, 'v2');
    await rendered(call, 'v2');
    await player.bringToFront();
    await player.getByRole('button', {name:'选择 Live2D 角色'}).click();
    assert.equal(await player.locator('#live2d-picker [aria-pressed="true"]').getAttribute('data-version'), 'v2');
    await player.keyboard.press('Escape');
    await rendered(player, 'v2');
    assert.equal(await player.locator('#question').inputValue(), '保留我的输入');

    // A slow previous choice must not overwrite the newly selected model.
    let unblock;
    const gate = new Promise(resolve => { unblock = resolve; });
    await player.route('**/Feizhaiyu.moc3', async route => { await gate; await route.continue().catch(() => {}); });
    const pending = player.waitForRequest('**/Feizhaiyu.moc3');
    await choice(player, 'v1');
    await pending;
    await choice(player, 'v2');
    unblock();
    await rendered(player, 'v2');
    assert.equal(await player.locator('#avatar').getAttribute('data-pose'), 'idle');
    await call.reload();
    await rendered(call, 'v2');
    assert.deepEqual(errors, []);
    console.log('通过：播放器默认 V2、双端共享模型选择、保留输入、加载失败重试及快速切回');
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
