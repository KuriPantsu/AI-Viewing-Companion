// Production player and real media events against the isolated fixture service.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const silentWav = require('./silent-wav.cjs');

async function run() {
  const origin = 'http://127.0.0.1:18773';
  const browser = await chromium.launch({channel:'chrome', args:['--autoplay-policy=no-user-gesture-required']});
  try {
    const context = await browser.newContext({locale:'zh-CN'});
    const wav = silentWav(8);
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/api/speech/tts') return route.fulfill({contentType:'audio/wav', body:wav});
      return route.continue();
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
      window.posts = [];
      const original = window.fetch.bind(window);
      window.fetch = async (url, init) => {
        if (init?.method === 'POST') window.posts.push(url);
        if (url !== window.hold) return original(url, init);
        const response = await original(url, {...init, signal:undefined});
        const body = await response.arrayBuffer();
        await new Promise(resolve => { window.release = resolve; });
        return new Response(body, {status:response.status, headers:response.headers});
      };
    });
    async function fresh() {
      await page.goto(origin);
      await page.waitForFunction(() => document.querySelector('video').readyState >= 2 && !document.querySelector('#record').disabled);
    }
    async function seek(time) {
      await page.locator('video').evaluate((video, t) => new Promise(resolve => {
        video.addEventListener('seeked', resolve, {once:true});
        video.currentTime = t;
      }), time);
    }
    const play = () => page.locator('video').evaluate(v => v.play());
    const past = t => page.waitForFunction(t => document.querySelector('video').currentTime > t, t);
    const posts = () => page.evaluate(() => window.posts.filter(p => p === '/api/comments' || p === '/api/speech/tts'));
    const comment = page.locator('#transcript .comment');
    const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

    await fresh();
    await play();
    await seek(45); // Jump across the boundary while playing: no comment.
    await past(45.4);
    assert.deepEqual(await posts(), []);
    await seek(39);
    await past(39.4);
    assert.equal(await comment.count(), 0);
    await page.locator('#avatar[data-speaking="true"]').waitFor();
    assert.match(await comment.innerText(), /肥宅鱼 · 主动评论 · 00:40/);
    assert.match(await comment.innerText(), /甲这回连路过/);
    assert.equal(await page.locator('video').evaluate(v => v.paused), false);
    await seek(39);
    assert.equal(await comment.count(), 0);
    assert.equal(await page.locator('#avatar').getAttribute('data-speaking'), 'false');
    await past(40.6);
    assert.deepEqual(await posts(), ['/api/comments', '/api/speech/tts']);
    assert.equal(await comment.count(), 0);

    for (const hold of ['/api/comments', '/api/speech/tts']) {
      await fresh();
      await page.evaluate(path => { window.hold = path; }, hold);
      await seek(39.3);
      await play();
      await page.waitForFunction(() => !!window.release);
      await page.locator('video').evaluate(v => v.pause());
      if (hold === '/api/speech/tts') await seek(35);
      await page.evaluate(() => { window.hold = null; window.release(); });
      await settle();
      assert.equal(await comment.count(), 0);
      assert.equal(await page.locator('#avatar').getAttribute('data-speaking'), 'false');
      if (hold === '/api/comments') assert.deepEqual(await posts(), ['/api/comments']);
    }

    await fresh();
    const settings = page.getByRole('button', {name:'设置', exact:true});
    await settings.click();
    await page.locator('#auto-comment').uncheck();
    await page.getByRole('button', {name:'关闭设置'}).click();
    await seek(39.3); await play(); await past(40.6);
    assert.deepEqual(await posts(), []);
    await settings.click();
    await page.locator('#auto-comment').check();
    await page.locator('#auto-speak').uncheck();
    await page.locator('#method').selectOption('mock');
    await page.getByRole('button', {name:'关闭设置'}).click();
    await seek(39); await past(40.6);
    assert.match(await comment.innerText(), /差点把这口锅背走了/);
    assert.deepEqual(await posts(), ['/api/comments']);
    assert.deepEqual(errors, []);
    console.log('通过：自然播放触发一次，播放中快进不触发，回退停声并去重，迟到文本和语音失效，关闭评论和仅文字模式。');
  } finally { await browser.close(); }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
