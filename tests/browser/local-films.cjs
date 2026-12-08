// Run with fixture_server.py. Optionally supply two real videos and the first video's subtitle.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function run() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'viewing-films-'));
  const browser = await chromium.launch({channel: 'chrome'});
  try {
    let [first, second, subtitle] = process.argv.slice(2);
    if (!first && !second && !subtitle) {
      first = path.join(dir, 'episode-1.mp4');
      second = path.join(dir, 'episode-2.mp4');
      subtitle = path.join(dir, 'episode-1.srt');
      await Promise.all([first, second].map(p => fs.copyFile('data/demo/demo.mp4', p)));
      await fs.writeFile(subtitle, '1\n00:00:01,000 --> 00:00:05,000\n第一集的对白。\n\n2\n00:00:30,000 --> 00:00:37,000\n后面的对白。');
    }
    const context = await browser.newContext();
    const url = 'http://127.0.0.1:18773';
    let page = await context.newPage();
    let paid = 0;
    context.on('request', r => {
      if (r.method() === 'POST' && /\/(prepare|answer)$/.test(r.url())) paid++;
    });
    async function open(file) {
      await page.locator('#file-input').setInputFiles(file);
      await page.waitForFunction(name => document.querySelector('#film-title').textContent === name &&
        document.querySelector('video').readyState >= 2, path.basename(file));
    }
    async function seek(t) {
      await page.locator('video').evaluate((v,t) => { v.pause(); v.currentTime = t; },t);
      await page.waitForFunction(t => !document.querySelector('video').seeking &&
        Math.abs(document.querySelector('video').currentTime - t) < .02, t);
    }
    async function verifyFirst(notes, version) {
      await page.getByText(/字幕已关联问答/).waitFor();
      await page.waitForFunction(() => document.querySelector('video track')?.track.cues?.length > 0 &&
        document.querySelector('#sub-offset').value === '1' && !document.querySelector('video').seeking &&
        Math.abs(document.querySelector('video').currentTime - 13.9) < .02);
      await page.waitForFunction(notes => document.querySelector('#memory-list').textContent === notes, notes);
      assert.equal(await page.evaluate(() => history.state.localFilm.binding.source_version), version);
    }
    await page.goto(url);
    await open(first);
    // Exercise the legacy text-summary workflow, independently of automatic visual notes.
    await page.getByRole('button',{name:'设置',exact:true}).click();
    await page.locator('#method').selectOption('B');
    await page.getByRole('button',{name:'关闭设置'}).click();
    await page.locator('#subs-input').setInputFiles(subtitle);
    await page.getByText(/字幕已关联问答/).waitFor();
    await page.locator('#sub-offset').fill('1');
    await page.locator('#sub-offset').press('Enter');
    await page.locator('#sub-offset').blur();
    await page.waitForFunction(() => history.state.localFilm.subtitleOffset === 1);
    await seek(13.9);
    await page.locator('#prepare-more').click();
    await page.waitForFunction(() => document.querySelector('#memory-list .memory-row') &&
      !document.querySelector('#coverage').textContent.includes('待处理'));
    const notes = await page.locator('#memory-list').textContent();
    const version = await page.evaluate(() => history.state.localFilm.binding.source_version);
    await open(second);
    assert.equal(await page.locator('video track').count(), 0);
    assert.ok(!await page.evaluate(() => history.state.localFilm.binding));
    assert.ok(!(await page.locator('#memory-list').textContent()).includes(notes));

    // A manual JSON binding for the other episode must also survive reselection.
    const duration = await page.locator('video').evaluate(v => v.duration);
    const packet = {video_id:'switch-second', source_version:String(duration), title:'第二集', duration_seconds:duration,
      clips:[{clip_id:'two',start_seconds:0,end_seconds:4,transcript:'第二集独有的对白。'}]};
    await page.locator('#clips-input').setInputFiles({name:'episode-2.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(packet))});
    await page.getByText('片段资料已关联',{exact:true}).waitFor();
    await seek(6);
    await open(first);
    await verifyFirst(notes, version);
    await page.reload();
    await verifyFirst(notes, version);
    await open(second);
    await page.getByText('片段资料已关联',{exact:true}).waitFor();
    await page.waitForFunction(() => !document.querySelector('video').seeking && document.querySelector('video').currentTime === 6);
    assert.equal(await page.evaluate(() => history.state.localFilm.binding.video_id), packet.video_id);
    assert.equal(await page.locator('video track').count(), 0);
    await page.close();
    page = await context.newPage();
    await page.goto(url);
    await open(first);
    await verifyFirst(notes, version);
    assert.equal(paid, 1, 'only the explicitly requested fixture summary preparation runs');
    console.log('Episode 1 → 2 → 1, reload, independent JSON binding and fresh tab passed. Position 13.9 s, offset +1 s, notes restored.');
  } finally {
    await browser.close();
    await fs.rm(dir, {recursive:true,force:true});
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
