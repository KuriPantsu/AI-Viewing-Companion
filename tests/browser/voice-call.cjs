// Run with tests/browser/fixture_server.py --call. All speech and replies are synthetic.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const wav = require('./silent-wav.cjs');

async function run() {
  const browser = await chromium.launch({channel:'chrome', args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try {
    const page = await browser.newPage({viewport:{width:1080,height:790}, reducedMotion:'reduce'});
    page.setDefaultTimeout(6500);
    const errors = [], calls = [], uploads = [], unexpected = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', req => {
      const path = new URL(req.url()).pathname;
      if (path === '/api/call/reply') calls.push(req.postDataJSON());
      if (path === '/api/speech/asr') uploads.push(req.postDataBuffer());
      if (path.startsWith('/api/') && !['/api/call/status','/api/call/reply','/api/speech/asr','/api/speech/tts'].includes(path)) unexpected.push(path);
    });
    await page.addInitScript(require('./speaker-echo.cjs'));
    await page.addInitScript(() => {
      const probe = window.probe = {tracks:[], delay:false};
      Object.defineProperty(navigator,'platform',{value:'MacIntel'});
      navigator.mediaDevices.enumerateDevices = async () => probe.hidden ? [] : [
        {kind:'audioinput',label:'iPhone 麦克风',deviceId:'phone'},
        {kind:'audioinput',label:'MacBook Pro 麦克风',deviceId:'internal'},
      ];
      navigator.mediaDevices.getUserMedia = async ({audio,video}) => {
        if (audio.deviceId?.exact !== 'internal' || video !== false) throw new Error('unexpected input');
        if (probe.delay) await new Promise(resolve => probe.allow = resolve);
        const ctx = probe.ctx = window.callAudioContext;
        const out = ctx.createMediaStreamDestination();
        (ctx.roomEcho ??= ctx.createGain()).connect(out);
        const osc = ctx.createOscillator();
        const gain = probe.gain = ctx.createGain();
        gain.gain.value = 0;
        osc.connect(gain).connect(out);
        osc.start();
        const track = out.stream.getAudioTracks()[0];
        Object.defineProperty(track,'label',{value:'MacBook 内建麦克风'});
        track.getSettings = () => ({deviceId:'internal'});
        probe.tracks.push(track);
        return out.stream;
      };
    });
    const utter = () => page.evaluate(() => {
      const {ctx,gain} = window.probe;
      gain.gain.setValueAtTime(.26,ctx.currentTime);
      gain.gain.setValueAtTime(0,ctx.currentTime + .32);
    });
    const state = s => page.locator('body[data-state="' + s + '"]').waitFor();
    const dial = page.locator('#dial');
    const sound = wav(1.5);
    for (let i=4000; i<8500; i++) sound.writeInt16LE(Math.round(14000*Math.sin(i*.3)),44+i*2);
    await page.route('**/api/speech/tts', async route => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.fulfill({contentType:'audio/wav', body:sound});
    });
    await page.goto('http://127.0.0.1:18774/');
    const pose = name => page.locator('#whale[data-rendered="true"][data-model-version="v2"][data-pose="'+name+'"]').waitFor();
    await pose('idle');
    assert.equal(await page.locator('video').count(), 0);
    if (process.env.CALL_SCREENSHOT) await page.screenshot({path:process.env.CALL_SCREENSHOT});
    await page.evaluate(()=>window.probe.hidden=true);
    await dial.click();
    await page.locator('#notice').filter({hasText:'还无法识别 Mac 内建麦克风'}).waitFor();
    assert.equal(await page.evaluate(()=>window.probe.tracks.length),0);
    await page.evaluate(()=>window.probe.hidden=false);
    await dial.click();
    await state('listening');
    await pose('listening');
    for (const version of ['v1','v2']) {
      await page.getByRole('button',{name:'选择 Live2D 角色'}).click();
      await page.locator('#live2d-picker button[data-version="'+version+'"]').click();
      await page.locator('#whale[data-model-version="'+version+'"][data-rendered="true"]').waitFor();
      await state('listening');
    }
    await page.locator('#mute').click();
    await pose('idle');
    await utter();
    await page.waitForTimeout(1150);
    assert.equal(uploads.length,0);
    await page.locator('#mute').click();
    async function mouth() {
      return page.locator('#whale canvas').evaluate(c => {
        const sample = document.createElement('canvas'); sample.width=sample.height=418;
        const ctx = sample.getContext('2d'); ctx.drawImage(c,0,0,418,418);
        return [...ctx.getImageData(194,218,31,14).data];
      });
    }
    for (let i=0; i<6; i++) {
      if (i !== 5) await utter();
      await state('speaking');
      assert.equal(await page.locator('#whale').getAttribute('data-emotion'),'happy');
      if (!i) {
        await pose('happy');
        await page.waitForTimeout(150);
        const closed = await mouth();
        await page.waitForTimeout(500);
        const opened = await mouth();
        assert.ok(closed.filter((v,i) => Math.abs(v-opened[i])>12).length>12,'Live2D mouth follows sound');
      }
      if (i===3) await page.locator('#interrupt').click();
      if (i===4) {
        await page.waitForTimeout(620); // Both the speaker path and its delayed echo are active.
        await utter();
        await state('recording');
        assert.equal(await page.locator('#whale').getAttribute('data-speaking'),'false');
        assert.match(await page.locator('#log .assistant').last().innerText(),/未播完/);
        continue;
      }
      await state('listening');
    }
    assert.equal(await page.locator('#log .assistant').count(),6);
    assert.equal(calls.length,6); assert.equal(uploads.length,6);
    assert.equal(uploads[0].toString('ascii',0,4),'RIFF'); assert.equal(uploads[0].readUInt32LE(24),16000);
    assert.equal(calls[0].history.length,0); assert.equal(calls[5].history.length,3);
    assert.equal(calls[5].history.at(-1).assistant,undefined,'interrupted reply excluded');
    assert.equal(await page.evaluate(() => window.probe.tracks.length),1);

    // Speech cancels pending recognition, model work or synthesis and the new turn still finishes.
    for (const [path, pending] of [['/api/speech/asr','transcribing'],['/api/call/reply','thinking'],['/api/speech/tts','synthesizing']]) {
      let release;
      const gate = new Promise(resolve => release=resolve);
      await page.route('**'+path,async r=>{ await gate; await r.abort().catch(()=>{}); },{times:1});
      await utter(); await state(pending);
      await pose(pending === 'synthesizing' ? 'ready' : 'thinking');
      await utter(); await state('recording'); release();
      await state('speaking'); await state('listening');
    }

    await page.locator('#settings-button').click();
    await page.locator('#auto-interrupt').uncheck();
    await page.getByRole('button',{name:'关闭通话设置'}).click();
    await utter(); await state('speaking');
    const beforeOverlap = uploads.length;
    await utter(); await state('listening');
    assert.equal(uploads.length,beforeOverlap,'manual mode ignores speech during the reply');

    for (const [path, pending] of [['/api/speech/asr','transcribing'],['/api/call/reply','thinking'],['/api/speech/tts','synthesizing']]) {
      let release, intercepted;
      const received = new Promise(resolve => intercepted=resolve);
      const gate = new Promise(resolve => release=resolve);
      const block = async route => { intercepted(); await gate; await route.abort().catch(()=>{}); };
      await page.route('**'+path,block);
      await utter(); await received; await state(pending);
      const count = await page.locator('#log > div').count();
      await dial.click(); await state('idle'); release();
      await page.unroute('**'+path,block);
      assert.equal(await page.evaluate(() => window.probe.tracks.at(-1).readyState),'ended');
      assert.equal(await page.locator('#log > div').count(),count);
      await dial.click(); await state('listening');
    }
    await utter(); await state('speaking'); await dial.click(); await state('idle');
    assert.equal(calls.at(-1).history.length,0,'new call clears history');
    assert.equal(await page.locator('#whale').getAttribute('data-speaking'),'false');
    await page.evaluate(() => window.probe.delay=true);
    await dial.click(); await page.waitForFunction(() => !!window.probe.allow);
    await dial.click(); await page.evaluate(() => window.probe.allow());
    await page.waitForFunction(() => window.probe.tracks.every(t => t.readyState==='ended'));
    await page.setViewportSize({width:390,height:750});
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth<=innerWidth));
    assert.deepEqual(unexpected,[]); assert.deepEqual(errors,[]);
    console.log('通过：独立通话连续六轮、静音和口型、自动或手动打断、晚到权限和四个阶段的挂断。');
  } finally { await browser.close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
