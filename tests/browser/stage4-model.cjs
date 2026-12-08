// Production build served by fixture_server.py; speech never leaves localhost.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const silentWav = require('./silent-wav.cjs');

async function run() {
  const browser = await chromium.launch({channel: 'chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']});
  try {
    const page = await browser.newPage({viewport: {width: 1150, height: 820}, reducedMotion: 'reduce'});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const wav = silentWav(6);
    for (let sample = 16000; sample < 32000; sample++) {
      wav.writeInt16LE(Math.round(11000 * Math.sin(sample * 2 * Math.PI * 220 / 8000)), 44 + sample * 2);
    }
    await page.route('**/api/speech/tts', route => route.fulfill({contentType: 'audio/wav', body: wav}));
    await page.addInitScript(() => {
      const AudioElement = window.Audio;
      window.Audio = class extends AudioElement {
        constructor(...args) { super(...args); window.testSpeech = this; }
      };
    });
    await page.goto('http://127.0.0.1:18773');
    const canvas = page.locator('#avatar[data-rendered="true"] canvas');
    await canvas.waitFor();
    assert.equal(await page.locator('#avatar').getAttribute('data-model-version'), 'v2');
    for (const width of [1450, 900]) {
      await page.setViewportSize({width, height: 820});
      await page.waitForFunction(() => {
        const screen = document.querySelector('.screen-wrap').getBoundingClientRect();
        const avatar = document.querySelector('#avatar').getBoundingClientRect();
        return avatar.left >= screen.right && Math.abs(avatar.height - screen.height) <= 1;
      });
    }
    const frames = new Set();
    for (const state of ['idle', 'thinking', 'happy', 'surprised', 'doubtful', 'sad']) {
      await canvas.evaluate((c, state) => c.parentElement.dataset.emotion = state, state);
      await page.waitForTimeout(600);
      frames.add(await canvas.evaluate(c => c.toDataURL()));
    }
    assert.equal(frames.size, 6);
    await page.locator('#question').fill('你长什么样？');
    await page.locator('#send').click();
    await page.locator('#avatar[data-speaking="true"]').waitFor();
    // Compare the same settled pose during a silent lead-in, a tone, and a silent tail.
    async function mouthPixels(at) {
      await page.waitForFunction(t => window.testSpeech?.currentTime >= t, at);
      return canvas.evaluate(c => {
        const sample = document.createElement('canvas'); sample.width = sample.height = 418;
        const ctx = sample.getContext('2d'); ctx.drawImage(c, 0, 0, sample.width, sample.height);
        return Array.from(ctx.getImageData(194, 218, 31, 14).data);
      });
    }
    const before = await mouthPixels(1.1);
    const during = await mouthPixels(2.7);
    const after = await mouthPixels(4.7);
    const changed = (a, b) => a.filter((v, i) => Math.abs(v - b[i]) > 12).length;
    assert.ok(changed(before, during) > 12, 'voice opens mouth');
    assert.ok(changed(before, after) < 5, 'silent interval restores resting mouth');
    await page.locator('#stop-voice').click();
    assert.equal(await page.locator('#avatar').getAttribute('data-speaking'), 'false');
    await page.setViewportSize({width:390, height:720});
    await page.locator('#avatar').scrollIntoViewIfNeeded();
    const stage = await page.locator('#avatar').boundingBox();
    const screen = await page.locator('.screen-wrap').boundingBox();
    assert.ok(stage.y >= screen.y + screen.height && Math.abs(stage.height - screen.height) <= 1);
    assert.ok(await page.locator('.buddy').evaluate(e => e.scrollWidth <= e.clientWidth));
    assert.deepEqual(errors, []);
    console.log('通过：模型加载、六种表情、WAV 发声与停顿、停止朗读及手机布局');
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
