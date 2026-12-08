// Uses fixture_server.py (integrated mode), generated microphone audio and a real playing video.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

async function run() {
  const browser = await chromium.launch({channel:'chrome', args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try {
    const page = await browser.newPage({viewport:{width:1140,height:805}});
    page.setDefaultTimeout(8000);
    const errors = [], turns = [], comments = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => {
      if (r.url().endsWith('/api/call/viewing-reply')) turns.push(r.postDataJSON());
      if (r.url().endsWith('/api/comments')) comments.push(r.url());
    });
    await page.addInitScript(require('./speaker-echo.cjs'));
    await page.addInitScript(() => {
      Object.defineProperty(navigator,'platform',{value:'MacIntel'});
      navigator.mediaDevices.enumerateDevices = async () => [
        {kind:'audioinput',label:'iPhone 麦克风',deviceId:'phone'},
        {kind:'audioinput',label:'MacBook Pro 麦克风',deviceId:'internal'},
      ];
      navigator.mediaDevices.getUserMedia = async ({audio,video}) => {
        if (audio.deviceId?.exact !== 'internal' || video !== false) throw new Error('unexpected input');
        const ctx = window.micContext = window.callAudioContext;
        const output = ctx.createMediaStreamDestination();
        (ctx.roomEcho ??= ctx.createGain()).connect(output);
        const tone = ctx.createOscillator(), gain = window.micGain = ctx.createGain();
        gain.gain.value = 0; tone.connect(gain).connect(output); tone.start();
        const track = window.testTrack = output.stream.getAudioTracks()[0];
        Object.defineProperty(track, 'label', {value:'MacBook 内建麦克风'});
        track.getSettings = () => ({deviceId:'internal'});
        return output.stream;
      };
    });
    await page.goto('http://127.0.0.1:18773/');
    await page.waitForFunction(() => document.querySelector('#method').value === 'B' && !document.querySelector('#start-call').disabled);
    await page.getByRole('button',{name:'设置',exact:true}).click();
    await page.locator('#method').selectOption('mock');
    await page.getByRole('button',{name:'关闭设置'}).click();
    const video = page.locator('#video'), start = page.locator('#start-call'), exit = page.locator('#call-exit');
    const state = s => page.locator('#viewing-call[data-state="'+s+'"]').waitFor();
    const seek = async time => {
      await video.evaluate((v,t) => { v.pause(); v.currentTime=t; },time);
      await page.waitForFunction(t => !document.querySelector('#video').seeking &&
        Math.abs(document.querySelector('#video').currentTime-t)<.06,time);
    };
    const play = () => video.evaluate(async v => { v.muted=true; await v.play(); });
    const tone = () => page.evaluate(() => {
      const {micContext:ctx,micGain:gain}=window;
      gain.gain.setValueAtTime(.25,ctx.currentTime);
      gain.gain.setValueAtTime(0,ctx.currentTime+.35);
    });
    await seek(37.8);
    await page.locator('#question').fill('保留这条草稿');
    // An old backend can serve the new page from the shared build directory.
    await page.route('**/openapi.json', r=>r.fulfill({json:{paths:{'/api/speech/asr':{post:{}}}}}));
    await start.click();
    await page.locator('#notice').filter({hasText:'缺少通话回复接口'}).waitFor();
    assert.equal(await page.evaluate(()=>window.testTrack),undefined);
    assert.equal(await page.locator('#question').inputValue(),'保留这条草稿');
    await page.unroute('**/openapi.json');
    await start.click();
    await state('listening');
    await page.locator('#avatar[data-model-version="v2"][data-rendered="true"][data-pose="listening"]').waitFor();
    assert.equal(page.context().pages().length,1);
    for (const id of ['#messages','#question-form','#start-call']) assert.ok(await page.locator(id).isHidden());
    await page.locator('#call-mute').click();
    assert.equal(await page.locator('#call-mute').getAttribute('aria-pressed'),'true');
    await page.locator('#call-mute').click();
    let recognized, release;
    const pending = new Promise(resolve => recognized = resolve);
    const gate = new Promise(resolve => release = resolve);
    await page.route('**/api/speech/asr', async route => {
      recognized(); await gate;
      await route.fulfill({json:{text:'谁拿走了钥匙？'}});
    });
    await play(); await tone(); await pending;
    await page.locator('#avatar[data-pose="thinking"]').waitFor();
    await page.waitForFunction(() => document.querySelector('#video').currentTime>=40.15);
    release();
    await state('speaking');
    const request = turns.at(-1).playback;
    assert.ok(request.speech_start_seconds<40 && request.cutoff_seconds>=40.15);
    assert.ok(await video.evaluate(v=>!v.paused));
    assert.ok(await page.locator('#avatar').getAttribute('data-speaking') === 'true');
    await page.locator('#call-interrupt').click(); await state('listening');
    await exit.click();
    assert.equal(await page.locator('#question').inputValue(),'保留这条草稿');
    assert.match(await page.locator('#transcript .assistant').last().innerText(),/乙/);
    assert.ok(await page.locator('#transcript .assistant').last().getByRole('button',{name:/出处/}).isVisible());
    assert.equal(await page.evaluate(()=>window.testTrack.readyState),'ended');
    assert.equal(comments.length,0);

    await seek(39.9); await start.click(); await state('listening');
    let atModel, finishModel;
    const received = new Promise(resolve=>atModel=resolve);
    const releaseModel = new Promise(resolve=>finishModel=resolve);
    await page.route('**/api/call/viewing-reply', async route=>{
      const response = await route.fetch(); atModel(); await releaseModel;
      await route.fulfill({response}).catch(()=>{});
    });
    await tone(); await received; await play();
    await page.waitForFunction(()=>document.querySelector('#video').currentTime>40.3);
    finishModel(); await state('speaking');
    assert.equal(turns.at(-1).playback.cutoff_seconds,39.9);
    assert.doesNotMatch(await page.locator('#transcript .assistant').last().textContent(),/承认/);
    await seek(19); await state('listening');
    assert.equal(await page.locator('#avatar').getAttribute('data-speaking'),'false');
    assert.equal(await page.locator('#transcript .assistant').count(),0);
    await page.unroute('**/api/call/viewing-reply');
    await page.unroute('**/api/speech/asr');
    await page.route('**/api/speech/asr',r=>r.fulfill({json:{text:'我今天好累啊'}}));
    await tone(); await state('speaking');
    assert.deepEqual(turns.at(-1).history,[]);
    assert.match(await page.locator('#transcript .assistant').last().textContent(),/辛苦/);
    await page.setViewportSize({width:390,height:750});
    assert.ok(await exit.isVisible() && await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if (process.env.CALL_SCREENSHOT) await page.locator('.companion').screenshot({path:process.env.CALL_SCREENSHOT});
    await exit.click();
    assert.equal(await page.locator('#question').inputValue(),'保留这条草稿');
    // If the backend changes during a call, stop collecting speech after the failed POST.
    await start.click(); await state('listening');
    await page.route('**/api/call/viewing-reply', r=>r.fulfill({status:405,json:{detail:'Method Not Allowed'}}));
    await tone();
    await page.locator('#notice').filter({hasText:'缺少通话回复接口'}).waitFor();
    assert.equal(await page.evaluate(()=>window.testTrack.readyState),'ended');
    assert.ok(await start.isVisible());
    await page.unroute('**/api/call/viewing-reply');
    // Play an audible soundtrack in the real player (the normal demo is silent).
    const soundtrack = require('./silent-wav.cjs')(12);
    const spoken = require('./silent-wav.cjs')(3);
    for (let i=0; i<3*8000; i++)
      spoken.writeInt16LE(Math.round(9400*Math.sin(i*.51 + 3*Math.sin(i*.006))),44+i*2);
    await page.route('**/api/speech/tts',r=>r.fulfill({contentType:'audio/wav',body:spoken}));
    for (let i=0; i<12*8000; i++) {
      const t = i/8000, phase = 2*Math.PI*210*t + 9*Math.sin(3*t);
      soundtrack.writeInt16LE(Math.round(9000*(Math.sin(phase) + .3*Math.sin(3*phase))),44+i*2);
    }
    await video.evaluate(async (v,b64) => {
      const bytes = Uint8Array.from(atob(b64), c=>c.charCodeAt(0));
      v.src = URL.createObjectURL(new Blob([bytes],{type:'audio/wav'}));
      v.muted = false;
      await v.play();
    },soundtrack.toString('base64'));
    const asrCount = [];
    page.on('request',r=>{if (r.url().endsWith('/api/speech/asr')) asrCount.push(r);});
    await start.click(); await state('listening');
    const echoLevel = () => page.evaluate(() => {
      const ctx = window.micContext;
      const meter = ctx.createAnalyser();
      ctx.roomEcho.connect(meter);
      return new Promise(resolve=>setTimeout(()=>{
        const data = new Float32Array(meter.fftSize);
        meter.getFloatTimeDomainData(data);
        ctx.roomEcho.disconnect(meter);
        resolve(Math.max(...data));
      },220));
    });
    assert.ok(await echoLevel()>.05,'actual film audio is reaching the simulated room');
    const setVoiceLevel = percent => page.locator('#voice-volume').evaluate((slider, value) => {
      slider.value = String(value);
      slider.dispatchEvent(new Event('input', {bubbles:true}));
    }, percent);
    await setVoiceLevel(0);
    assert.ok(await echoLevel()>.05,'muting speech leaves the film audible');
    await page.locator('.screen-wrap').hover();
    await page.locator('media-mute-button').hover();
    const filmVolume = page.getByRole('slider', {name:'视频原声'});
    await filmVolume.press('Home');
    assert.ok(await echoLevel()<.005,'the film slider silences the film during a call');
    await filmVolume.press('End');
    assert.ok(await echoLevel()>.05);
    await page.waitForTimeout(1100);
    assert.equal(asrCount.length,0,'film alone produces no ASR');
    await tone(); await state('speaking');
    assert.equal(await page.evaluate(()=>window.replyOutputGain.gain.value),0,'a new reply honours voice mute');
    await setVoiceLevel(63);
    assert.ok(Math.abs(await page.evaluate(()=>window.replyOutputGain.gain.value)-.63)<.001);
    assert.equal(await video.evaluate(v=>v.volume),1);
    await page.waitForTimeout(1100);
    await state('speaking');
    assert.equal(asrCount.length,1,'simultaneous film and reply echoes do not interrupt');
    await tone(); await state('recording'); await state('speaking');
    assert.equal(asrCount.length,2,'one upload per user utterance over the film');
    assert.match(await page.locator('#transcript .assistant').nth(-2).textContent(),/未播完/);
    await exit.click();
    assert.ok(await echoLevel()>.05,'hanging up leaves film playback audible');
    await start.click(); await state('listening'); await exit.click();
    assert.ok(await echoLevel()>.05,'redial reuses the film audio path');
    assert.deepEqual(errors,[]);
    console.log('通过：同看通话、时间边界、影片与回复同时外放时的插话、回拨及挂断后原声播放。');
  } finally { await browser.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
