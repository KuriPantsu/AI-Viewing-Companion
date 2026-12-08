// Run against fixture_server.py. All audio tracks are generated in the page.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

async function run() {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    let uploads = 0;
    const questions = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/speech/asr') uploads++;
      if (path === '/api/answer') questions.push(request.postDataJSON().question);
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
      const labels = { internal: 'MacBook Pro麦克风', phone: 'iPhone 麦克风' };
      const probe = window.micProbe = { scenario: 'denied', requests: [], tracks: [] };
      const devices = navigator.mediaDevices;
      devices.enumerateDevices = async () => {
        if (probe.scenario === 'hidden') return [{ kind: 'audioinput', label: '', deviceId: '' }];
        const ids = probe.scenario === 'phone-only' ? ['phone'] : ['phone', 'internal'];
        return ids.map(id => ({ kind: 'audioinput', label: labels[id], deviceId: id }));
      };
      devices.getUserMedia = async ({ audio }) => {
        const id = audio.deviceId?.exact;
        probe.requests.push(id || 'default');
        if (probe.scenario === 'denied') throw new DOMException('Denied', 'NotAllowedError');
        if (probe.scenario === 'delayed') await new Promise(resolve => { probe.allow = resolve; });
        const active = id || (['builtin-default', 'levels'].includes(probe.scenario) ? 'internal' : 'phone');
        const context = probe.context ??= new AudioContext();
        const output = context.createMediaStreamDestination();
        if (probe.scenario === 'levels') {
          const tone = context.createOscillator();
          probe.gain = context.createGain();
          probe.gain.gain.value = 0;
          tone.connect(probe.gain).connect(output);
          tone.start();
        }
        const stream = output.stream;
        const track = stream.getAudioTracks()[0];
        Object.defineProperty(track, 'label', { value: labels[active] });
        track.getSettings = () => ({ deviceId: active });
        probe.tracks.push(track);
        return stream;
      };
    });
    await page.goto('http://127.0.0.1:18773');
    await page.waitForFunction(() => !document.querySelector('#record').disabled);
    const record = page.locator('#record');
    const notice = page.locator('#notice');
    await record.focus();
    const form = page.locator('#question-form');
    const phone = form.getByRole('button', {name: '和大肥鱼通话', exact: true});
    const initialForm = await form.boundingBox();
    const initialButton = await record.boundingBox();
    const initialPhone = await phone.boundingBox();
    assert.ok(initialPhone.x + initialPhone.width < initialButton.x);
    await record.click();
    await notice.filter({ hasText: '浏览器没有获得麦克风权限' }).waitFor();
    assert.deepEqual(await record.boundingBox(), initialButton);
    assert.deepEqual(await form.boundingBox(), initialForm);
    assert.ok((await notice.boundingBox()).y >= initialForm.y + initialForm.height);

    async function startRecording(scenario) {
      await page.evaluate(name => {
        Object.assign(window.micProbe, { scenario: name, allow: null, requests: [], tracks: [] });
        navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
      }, scenario);
      await page.getByRole('button', {name: '语音输入', exact: true}).click();
    }
    const cancel = page.getByRole('button', {name: '取消录音'});
    const send = page.getByRole('button', {name: '识别并发送', exact: true});
    const square = page.getByRole('button', {name: '停止录音并转为文字'});
    const requests = () => page.evaluate(() => window.micProbe.requests);
    const trackStates = () => page.evaluate(() => window.micProbe.tracks.map(track => track.readyState));
    for (const scenario of ['builtin-default', 'phone-default']) {
      await startRecording(scenario);
      await page.locator('#active-mic').filter({ hasText: 'MacBook Pro麦克风' }).waitFor();
      assert.ok(await phone.isHidden());
      assert.deepEqual(await cancel.boundingBox(), initialPhone);
      assert.deepEqual(await requests(), ['internal']);
      assert.deepEqual(await trackStates(), ['live']);
      assert.ok(await send.isVisible());
      await cancel.click();
      assert.ok(await phone.isVisible());
      assert.ok((await trackStates()).every(state => state === 'ended'));
    }
    for (const scenario of ['phone-only','hidden']) {
      await startRecording(scenario);
      await notice.filter({ hasText: '还无法识别 Mac 内建麦克风' }).waitFor();
      assert.deepEqual(await requests(), []);
      assert.deepEqual(await trackStates(), []);
      assert.ok(await page.locator('#active-mic').isHidden());
    }

    await startRecording('delayed');
    await page.waitForFunction(() => !!window.micProbe.allow);
    await cancel.click();
    await page.evaluate(() => window.micProbe.allow());
    await page.waitForFunction(() => window.micProbe.tracks[0]?.readyState === 'ended');
    assert.ok(await page.locator('#active-mic').isHidden());
    // Granting permission after the first click starts that recording.
    await startRecording('delayed');
    await page.waitForFunction(() => !!window.micProbe.allow);
    await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.micProbe.allow(); });
    await send.waitFor();
    await cancel.click();
    await startRecording('already-granted');
    await page.locator('#active-mic').filter({ hasText: 'MacBook Pro麦克风' }).waitFor();
    assert.deepEqual(await requests(), ['internal']);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.waitForFunction(() => window.micProbe.tracks.every(track => track.readyState === 'ended'));
    assert.equal(uploads, 0, 'canceling or leaving the window must discard the recording');
    const draft = page.locator('#question');
    const waveform = page.locator('#input-waveform');
    await draft.fill('刚才，');
    await startRecording('levels');
    await waveform.waitFor();
    assert.deepEqual(await square.boundingBox(), initialButton);
    const buttons = await Promise.all([cancel, waveform, square, send].map(button => button.boundingBox()));
    buttons.slice(1).forEach((box, i) => assert.ok(box.x >= buttons[i].x + buttons[i].width));
    // A silent track draws dots in the middle. An actual signal grows taller bars.
    const drawnAt = fraction => {
      const canvas = document.querySelector('#input-waveform');
      const row = canvas.getContext('2d').getImageData(0, Math.floor(canvas.height * fraction), canvas.width, 1).data;
      return row.some((value, index) => index % 4 === 3 && value > 0);
    };
    await page.waitForFunction(drawnAt, 0.5);
    assert.equal(await page.evaluate(drawnAt, 0.25), false);
    await page.evaluate(() => { window.micProbe.gain.gain.value = 0.4; });
    await page.waitForFunction(drawnAt, 0.25);
    // Check visible motion against browser frames, regardless of monitor refresh rate.
    const changedFrames = await waveform.evaluate(async canvas => {
      const gain = window.micProbe.gain.gain;
      const now = window.micProbe.context.currentTime;
      gain.setValueAtTime(0.4, now);
      gain.linearRampToValueAtTime(0.03, now + 0.5);
      const ctx = canvas.getContext('2d');
      const pixels = () => ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let previous = pixels(), changes = 0;
      for (let frame = 0; frame < 12; frame++) {
        await new Promise(requestAnimationFrame);
        const current = pixels();
        if (current.some((value, index) => value !== previous[index])) changes++;
        previous = current;
      }
      return changes;
    });
    assert.ok(changedFrames >= 10, `waveform visibly changed on only ${changedFrames}/12 display frames`);

    let reply = {text: '他在做什么？'};
    await page.route('**/api/speech/asr', route => route.fulfill({json: reply}));
    await square.click();
    await page.waitForFunction(() => document.querySelector('#question').value === '刚才，他在做什么？');
    assert.ok(await waveform.isHidden());
    assert.deepEqual(await trackStates(), ['ended']);
    assert.deepEqual(questions, []);

    await startRecording('builtin-default');
    await cancel.click();
    assert.equal(await draft.inputValue(), '刚才，他在做什么？');
    assert.equal(uploads, 1);

    // Cancel a direct send while ASR is outstanding, before any question exists.
    const intercepted = new Promise(resolve => page.route('**/api/speech/asr', resolve, {times: 1}));
    await startRecording('builtin-default');
    await send.click();
    const delayedReply = await intercepted;
    await page.getByRole('button', {name: '取消识别'}).click();
    await delayedReply.fulfill({json: {text: '过期结果'}}).catch(() => {});
    assert.equal(await draft.inputValue(), '刚才，他在做什么？');
    assert.deepEqual(questions, []);

    await page.clock.install();
    reply = {text: '补充一句。'};
    await startRecording('builtin-default');
    await square.waitFor();
    await page.clock.fastForward(110_000);
    await page.waitForFunction(() => document.querySelector('#question').value.endsWith('补充一句。'));
    assert.deepEqual(questions, [], 'reaching the recording limit leaves a draft');

    await draft.fill('请回顾一下：');
    reply = {text: '是谁拿走了钥匙？'};
    await startRecording('builtin-default');
    const submitted = page.waitForRequest(request => new URL(request.url()).pathname === '/api/answer');
    await send.click();
    await submitted;
    assert.deepEqual(questions, ['请回顾一下：是谁拿走了钥匙？']);
    assert.equal(await draft.inputValue(), '');
    assert.equal(uploads, 4);
    assert.deepEqual(await trackStates(), ['ended']);
    console.log('Verified real signal metering, stable controls, dictation to draft, timeout to draft, cancel, direct send and microphone selection.');
  } finally {
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
