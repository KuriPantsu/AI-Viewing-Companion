// Exercise an old backend response, then recover in the same tab and play the first window.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({channel:'chrome', args:['--mute-audio']});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(60000);
    const path = '**/api/playback/view';
    await page.route(path, route => route.fulfill({status:405, contentType:'application/json',
      body:JSON.stringify({detail:'Method Not Allowed'})}));
    const origin = process.env.VIEWING_URL || 'http://127.0.0.1:8773';
    await page.goto(origin + '/?bili=BV1RVsz6PExX');
    await page.waitForFunction(() => document.querySelector('#audio-status').textContent.includes('Whisper') &&
      document.querySelector('#embedded-status').textContent.includes('OCR') &&
      document.querySelector('#memory-list').textContent.includes('缺少观影小记接口'));
    await page.unroute(path);
    await page.getByRole('button', {name:'重试初始化'}).click();
    await page.waitForFunction(() => !document.querySelector('#view-toggle').hidden &&
      document.querySelector('#view-toggle').textContent.includes('同好'));
    await page.locator('#video').evaluate(async video => {
      document.querySelector('#auto-speak').checked = false;
      const pause = () => { if (video.currentTime >= 17.5) { video.pause(); video.removeEventListener('timeupdate', pause); } };
      video.addEventListener('timeupdate', pause);
      video.muted = true;
      await video.play();
    });
    await page.waitForFunction(() => document.querySelector('#video').paused &&
      document.querySelector('#video').currentTime >= 17.5 && document.querySelectorAll('.memory-row').length === 1);
    const note = await page.locator('.memory-row .memory-content > p').innerText();
    assert.ok(note.trim());
    console.log(JSON.stringify({time:await page.locator('#current-time').innerText(),
      mode:await page.locator('#view-toggle').innerText(), note}));
  } finally { await browser.close(); }
})().catch(error => {console.error(error); process.exitCode = 1;});
