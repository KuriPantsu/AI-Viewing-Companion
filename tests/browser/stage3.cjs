// Run against the isolated fixture server. Chrome uses its synthetic microphone.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const url = 'http://127.0.0.1:18773';
const output = path.resolve('.artifacts/stage3');
const question = '是谁拿走了钥匙？';

async function run() {
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({channel:'chrome', args:[
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  ]});
  const page = await browser.newPage({locale:'zh-CN', permissions:['microphone'], viewport:{width:1280, height:900}});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const report = {rewind:[], progress:[]};
  try {
    // Deliver selected replies even after AbortController.abort(), so the application
    // must also reject stale work after the response body has already arrived.
    await page.addInitScript(() => {
      const fetchOriginal = window.fetch.bind(window);
      window.postPaths = [];
      window.audioPlays = [];
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function() {
        if (this.tagName === 'AUDIO') window.audioPlays.push(this);
        return play.call(this);
      };
      window.fetch = async (input, init = {}) => {
        const pathname = new URL(input, location.href).pathname;
        if (init.method === 'POST') window.postPaths.push(pathname);
        if (pathname !== window.holdPath) return fetchOriginal(input, init);
        const {signal, ...options} = init;
        const result = await fetchOriginal(input, options);
        const body = await result.arrayBuffer();
        await new Promise(resolve => { window.releaseReply = resolve; });
        return new Response(body, {status:result.status, headers:result.headers});
      };
    });
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('video').readyState >= 2 && !document.querySelector('#record').disabled);
    async function settings(action) {
      await page.getByRole('button', {name:'设置', exact:true}).click();
      await action();
      if (await page.locator('#settings').isVisible()) await page.getByRole('button', {name:'关闭设置'}).click();
    }
    async function seek(t) {
      await page.evaluate(t => { const v = document.querySelector('video'); v.pause(); v.currentTime = t; }, t);
      await page.waitForFunction(t => !document.querySelector('video').seeking && document.querySelector('video').currentTime === t, t);
    }
    await settings(async () => {
      await page.locator('#method').selectOption('C');
      await page.getByRole('slider', {name:'陪看语音'}).press('Home');
      await page.getByRole('slider', {name:'陪看语音'}).press('ArrowRight');
      const fake = await page.evaluate(async () => (await navigator.mediaDevices.enumerateDevices())
        .find(d => d.kind === 'audioinput' && d.deviceId !== 'default' && /fake/i.test(d.label))?.deviceId);
      assert.ok(fake, 'synthetic microphone is visible');
      await page.locator('#microphone').selectOption(fake);
    });
    for (const stage of ['answer', 'asr', 'tts', 'speaking']) {
      const hold = {answer:'/api/answer', asr:'/api/speech/asr', tts:'/api/speech/tts', speaking:null}[stage];
      await seek(40);
      await page.evaluate(hold => { window.holdPath = hold; window.releaseReply = null; window.postPaths.length = 0; }, hold);
      if (stage === 'asr') {
        await page.getByRole('button', {name:'语音输入', exact:true}).press('Space');
        await page.getByText('正在录音', {exact:true}).waitFor();
        assert.match(await page.locator('#active-mic').innerText(), /fake/i);
        await page.waitForTimeout(450); // Supply enough audio for FFmpeg's minimum duration.
        await page.getByRole('button', {name:'识别并发送', exact:true}).press('Enter');
      } else {
        await page.locator('[data-question="' + question + '"]').click();
      }
      if (hold) await page.waitForFunction(() => !!window.releaseReply);
      else {
        await page.getByText('正在朗读', {exact:true}).waitFor();
        assert.equal(await page.evaluate(()=>window.audioPlays.at(-1).volume), .01);
        await page.locator('media-mute-button').hover();
        await page.getByRole('slider', {name:'视频原声'}).press('Home');
        assert.equal(await page.evaluate(()=>window.audioPlays.at(-1).volume), .01);
        await settings(async () => {
          await page.getByRole('slider', {name:'陪看语音'}).press('End');
          assert.equal(await page.evaluate(()=>window.audioPlays.at(-1).volume), 1);
          assert.equal(await page.locator('video').evaluate(v=>v.volume), 0);
        });
      }
      const atSeek = await page.evaluate(() => ({posts:window.postPaths.length, plays:window.audioPlays.length}));
      await seek(39.9);
      await page.evaluate(() => { window.holdPath = null; window.releaseReply?.(); });
      await page.waitForFunction(() => document.querySelector('#stop-voice').hidden && document.querySelector('#thinking').hidden);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const after = await page.evaluate(() => ({
        chat:document.querySelector('#transcript').textContent,
        posts:window.postPaths.length, plays:window.audioPlays.length,
        paused:window.audioPlays.every(a => a.paused),
      }));
      assert.equal(after.chat, ''); assert.equal(after.posts, atSeek.posts);
      assert.equal(after.plays, atSeek.plays); assert.ok(after.paused);
      report.rewind.push({stage, cutoff:39.9, atSeek, after});
    }
    // A prefix longer than one processing batch, bound to a real local video through the UI.
    await page.locator('#file-input').setInputFiles(path.resolve('data/demo/demo.mp4'));
    await page.waitForFunction(() => {
      const video = document.querySelector('video');
      return video.currentSrc.startsWith('blob:') && video.readyState >= 2;
    });
    const packet = {video_id:'browser-' + Date.now(), source_version:'1', duration_seconds:60, title:'分批验收',
      clips:Array.from({length:15}, (_,i) => ({clip_id:'part-'+i, start_seconds:i, end_seconds:i+1, transcript:'第'+(i+1)+'段。'}))};
    await page.locator('#clips-input').setInputFiles({name:'clips.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(packet))});
    await page.getByText('片段资料已关联', {exact:true}).waitFor();
    for (const method of ['B','C']) {
      await settings(() => page.locator('#method').selectOption(method));
      await seek(15.5);
      await page.reload();
      await page.getByText('片段资料已关联', {exact:true}).waitFor();
      await page.waitForFunction(() => document.querySelector('video').currentTime === 15.5 && !document.querySelector('video').seeking);
      assert.equal(await page.locator('#method').inputValue(), method);
      assert.equal(await page.locator('video').evaluate(v => v.paused), true);
      const endpoint = method === 'B' ? 'summaries' : 'events';
      const sample = async () => {
        const query = new URLSearchParams({video_id:packet.video_id, source_version:'1', cutoff_seconds:'15.5'});
        const snapshot = await (await page.request.get(url+'/api/'+endpoint+'?'+query)).json();
        return {processed:snapshot.processed_until, remaining:snapshot.remaining, shown:await page.locator('#coverage').textContent()};
      };
      await page.waitForFunction(() => document.querySelector('#coverage').textContent.includes('15 段待处理'));
      const before = await sample();
      const prepare = async (more = true) => {
        const response = page.waitForResponse(r => r.url().endsWith('/'+endpoint+'/prepare'));
        if (more) await page.locator('#prepare-more').click();
        else await settings(() => page.locator('#prepare').click());
        return (await response).json();
      };
      const firstBatch = prepare();
      await page.waitForFunction(() => {
        const match = document.querySelector('#coverage').textContent.match(/(\d+) 段待处理/);
        return match && +match[1] < 15 && +match[1] > 3;
      });
      const during = await page.locator('#coverage').textContent();
      const first = await firstBatch;
      await page.waitForFunction(() => document.querySelector('#coverage').textContent.includes('00:12'));
      const partial = await sample();
      assert.equal(first.created,12); assert.equal(first.remaining,3);
      await seek(4);
      await page.waitForFunction(() => document.querySelector('#coverage').textContent.includes('00:04'));
      const earlier = await page.locator('#coverage').textContent();
      await seek(15.5);
      const second = await prepare();
      assert.equal(second.created,3); assert.equal(second.remaining,0);
      await page.waitForFunction(() => document.querySelector('#coverage').textContent.includes('00:15'));
      const done = await sample();
      await page.evaluate(endpoint => {
        window.holdPath = '/api/'+endpoint+'/prepare'; window.releaseReply = null;
      },endpoint);
      const cached = await prepare(false);
      assert.equal(cached.created,0);
      await page.waitForFunction(() => !!window.releaseReply);
      await seek(4);
      await page.evaluate(() => { window.holdPath=null; window.releaseReply(); });
      await page.waitForFunction(() => document.querySelector('#coverage').textContent.includes('00:04'));
      assert.doesNotMatch(await page.locator('#notice').textContent(), /已准备好/);
      assert.equal(before.remaining,15); assert.equal(partial.remaining,3); assert.equal(done.remaining,0);
      assert.match(partial.shown,/3 段待处理/); assert.doesNotMatch(earlier,/待处理/);
      report.progress.push({method,before,during,partial,earlier,done,cached:cached.created});
    }
    await page.locator('#load-demo').click();
    await page.reload();
    await page.getByRole('heading', {name:'钥匙去了哪里'}).waitFor();
    await page.waitForFunction(() => document.querySelector('video').readyState >= 2);
    assert.equal(await page.locator('#local-tools').isVisible(), false);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(output,'browser-regression.json'), JSON.stringify(report,null,2)+'\n');
  } finally { await browser.close(); }
}
run().catch(e => { console.error(e); process.exitCode=1; });
