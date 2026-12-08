// End-to-end local-file trial. With a live provider, at most two windows are submitted.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

async function main() {
  const [movie, subtitle] = process.argv.slice(2);
  if (!movie || !subtitle) throw new Error('Supply a video (at least 30 seconds) and its subtitle.');
  const browser = await chromium.launch({channel: 'chrome', args: ['--mute-audio']});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(45000);
    const windows = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', r => {
      if (r.url().endsWith('/api/playback/window')) {
        const d = r.postDataJSON();
        windows.push({start: Math.floor(d.position / 15) * 15, frames: d.frames.map(f => f.at),
          captions: d.captions.map(c => c.text)});
      }
    });
    await page.goto(process.env.VIEWING_URL || 'http://127.0.0.1:8773');
    await page.waitForFunction(() => document.querySelector('#connection').textContent.includes('已连接'));
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', {name:'打开视频'}).click();
    await (await chooser).setFiles(movie);
    await page.waitForFunction(title => document.querySelector('#film-title').textContent === title &&
      document.querySelector('#video').readyState >= 2, path.basename(movie));
    assert.equal(await page.locator('#method').inputValue(), 'V');
    await page.locator('#subs-input').setInputFiles(subtitle);
    await page.waitForFunction(() => history.state.localFilm.subtitle);
    await page.locator('#sub-offset').fill('1');
    await page.locator('#sub-offset').press('Enter');
    await page.locator('#sub-offset').blur();
    await page.waitForFunction(() => history.state.localFilm.subtitleOffset === 1);
    const rows = page.locator('.memory-row');
    const play = () => page.locator('#video').evaluate(async v => {v.muted = true; await v.play();});
    const seek = async t => {
      await page.locator('#video').evaluate((v, value) => {v.pause(); v.currentTime = value;}, t);
      await page.waitForFunction(t => !document.querySelector('#video').seeking &&
        Math.abs(document.querySelector('#video').currentTime-t)<.03, t);
    };
    await seek(0);
    await page.evaluate(() => {
      const v = document.querySelector('#video');
      const stop = () => {if (v.currentTime >= 30) {v.pause(); v.removeEventListener('timeupdate',stop);}};
      v.addEventListener('timeupdate', stop);
    });
    assert.equal(windows.length, 0);
    await play();
    await rows.first().waitFor();
    await page.waitForFunction(() => document.querySelector('#video').paused &&
      document.querySelectorAll('.memory-row').length === 2);
    const notes = await rows.locator('.memory-content > p').allTextContents();
    const coldCalls = windows.length;
    if (process.env.VIEWING_FIXTURE === '1') assert.equal(coldCalls, 2);
    assert.ok(windows.every(w => w.start === 0 || w.start === 15));
    await seek(4);
    await page.waitForFunction(() => !document.querySelector('.memory-row'));
    await play();
    await page.waitForFunction(() => document.querySelector('#video').currentTime >= 5);
    await page.locator('#video').evaluate(v => v.pause());
    await seek(18);
    await page.waitForFunction(() => document.querySelectorAll('.memory-row').length === 1);
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('.memory-row').length === 1 &&
      document.querySelector('#sub-offset').value === '1');
    await play();
    await page.waitForFunction(() => document.querySelector('#video').currentTime >= 20);
    await page.locator('#video').evaluate(v => v.pause());
    assert.equal(windows.length, coldCalls, 'Replaying cached segments submitted another window');
    if (process.env.VIEWING_FIXTURE === '1') {
      const target = 120;
      await seek(target);
      const processed = page.waitForResponse(r => r.url().endsWith('/api/playback/window'));
      await play();
      assert.ok((await processed).ok());
      await page.locator('#video').evaluate(v => v.pause());
      assert.deepEqual(windows.slice(coldCalls).map(w => w.start), [target], 'skip scheduled intervening windows');
      await seek(18);
      await page.waitForFunction(() => document.querySelectorAll('.memory-row').length === 1);
      await page.locator('#question').fill('刚才看到了什么？');
      const replied = page.waitForResponse(r => r.url().endsWith('/api/answer'));
      await page.locator('#send').click();
      const answer = await (await replied).json();
      assert.deepEqual(answer.memory_record_ids, ['moment-0']);
      assert.equal(answer.method, 'V');
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({notes, windows, replayCalls: 0, errors}, null, 2));
  } finally { await browser.close(); }
}
main().catch(error => {console.error(error); process.exitCode = 1;});
