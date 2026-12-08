// Run against the local fixture. Use the player's own fullscreen control and a real pointer drag.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

async function run() {
  const browser = await chromium.launch({channel: 'chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']});
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 820}, reducedMotion: 'reduce'});
    await page.goto('http://127.0.0.1:18773');
    const avatar = page.locator('#avatar[data-rendered="true"]');
    await avatar.waitFor();
    assert.equal(await avatar.getAttribute('data-model-version'), 'v2');
    const original = await avatar.locator('canvas').elementHandle();
    const toggle = page.getByRole('button', {name: '桌宠模式', exact: true});
    const pet = page.locator('#pet-handle');
    const layer = page.locator('#pet-layer');
    const actionMenu = page.locator('#pet-menu');
    const fullscreen = page.locator('media-fullscreen-button:visible').first();
    const video = page.locator('#video');
    async function switchFullscreen(enter) {
      await page.locator('media-container').hover({position: {x: 20, y: 20}});
      await fullscreen.click();
      await page.waitForFunction(expected => !!document.fullscreenElement === expected, enter);
    }
    async function checkDock() {
      await page.locator('.buddy #avatar').waitFor({state:'attached'});
      assert.ok(await layer.isHidden());
      assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
      assert.ok(await original.evaluate(canvas => canvas === document.querySelector('.buddy #avatar canvas')));
    }
    async function dragTo(x, y) {
      const box = await pet.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(x, y, {steps: 8});
      await page.mouse.up();
      assert.ok(await actionMenu.isHidden());
      assert.equal(await avatar.getAttribute('data-pet-reaction'), null, 'a drag is not a pat');
    }
    await toggle.click();
    await pet.waitFor();
    assert.ok(await original.evaluate(canvas => canvas === document.querySelector('#pet-handle canvas')));
    assert.equal(await page.locator('.buddy #avatar').count(), 0);
    // Switch models while floating, without docking or replacing the canvas.
    async function selectModel(version) {
      await page.getByRole('button', {name:'选择 Live2D 角色'}).click();
      await page.locator('#live2d-picker button[data-version="'+version+'"]').click();
      await page.locator('#pet-handle #avatar[data-model-version="'+version+'"][data-rendered="true"]').waitFor();
      assert.ok(await original.evaluate(c => c === document.querySelector('#pet-handle canvas')));
    }
    await selectModel('v1');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await pet.click();
    assert.ok(await actionMenu.isHidden());
    assert.ok(await avatar.evaluate(node => node.getAnimations().some(animation =>
      animation.effect.getKeyframes().some(frame => frame.transform?.includes('translateY')))), 'the original pet plays its hop');
    assert.ok(await video.evaluate(v => v.paused));
    await page.waitForFunction(() => !document.querySelector('#avatar').hasAttribute('data-pet-reaction'));
    await page.emulateMedia({reducedMotion:'reduce'});
    await selectModel('v2');
    const normal = await layer.boundingBox();
    await dragTo(normal.x + normal.width * .22, normal.y + normal.height * .42);
    const at = await pet.boundingBox();
    assert.ok(Math.abs(at.x + at.width / 2 - normal.x - normal.width * .22) < 2);
    assert.ok(await video.evaluate(v => v.paused), 'dragging must not trigger the video tap gesture');

    await video.evaluate(async v => { v.muted = true; await v.play(); });
    await switchFullscreen(true);
    const full = await layer.boundingBox();
    assert.ok(full.width > normal.width && full.height > normal.height);
    await dragTo(full.x + full.width, full.y);
    const edge = await pet.boundingBox();
    assert.ok(Math.abs(edge.x + edge.width - full.x - full.width) < 2 && Math.abs(edge.y - full.y) < 2);
    const idleFrame = await original.evaluate(canvas => canvas.toDataURL());
    await pet.click();
    assert.ok(await actionMenu.isHidden());
    await page.locator('#pet-handle [data-pose="petted"]').waitFor();
    assert.equal(await avatar.getAttribute('data-pet-reaction'), 'petted');
    await page.waitForFunction(frame => document.querySelector('#pet-handle canvas').toDataURL() !== frame, idleFrame);
    await page.waitForFunction(frame => !document.querySelector('#avatar').hasAttribute('data-pet-reaction') &&
      document.querySelector('#pet-handle canvas').toDataURL() === frame, idleFrame);
    assert.ok(await video.evaluate(v => !v.paused), 'a fullscreen pat leaves the video playing');
    await pet.click({button:'right'});
    const close = page.getByRole('menuitem', {name:'关闭桌宠模式'});
    await close.waitFor();
    assert.equal(await avatar.getAttribute('data-pet-reaction'), null, 'a context click is not a pat');
    const menu = await close.boundingBox();
    assert.ok(menu.x >= full.x && menu.x + menu.width <= full.x + full.width + 1);
    await close.click();
    assert.ok(await page.evaluate(() => !!document.fullscreenElement));
    assert.ok(await video.evaluate(v => !v.paused), 'closing the pet must leave the video playing');
    await switchFullscreen(false);
    await checkDock();

    await toggle.click();
    await switchFullscreen(true);
    await switchFullscreen(false);
    await checkDock();
    await switchFullscreen(true);
    assert.ok(await layer.isHidden(), 'the next fullscreen session starts with the model docked');
    await switchFullscreen(false);
    await page.locator('#language-toggle').click();
    await page.getByRole('button', {name:'Pet mode', exact:true}).click();
    await pet.press('Enter');
    assert.ok(await actionMenu.isHidden());
    await pet.press('Shift+F10');
    await page.getByRole('menuitem', {name:'Turn off pet mode'}).click();
    assert.ok(await layer.isHidden());
    console.log('通过：左键互动、拖动及右键菜单互不干扰，全屏播放和自动归位正常');
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
