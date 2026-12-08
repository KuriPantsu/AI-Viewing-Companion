// Paid, opt-in pilot for C using cached demo events. Run from the project root.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function run() {
  assert.ok(process.argv.includes('--run'), 'Pass --run to make three paid C queries (up to six model calls).');
  const origin = 'http://127.0.0.1:8773';
  const dir = path.resolve('.artifacts/stage3');
  fs.mkdirSync(dir,{recursive:true});
  const clips = JSON.parse(fs.readFileSync('data/demo/clips.json', 'utf8')).clips;
  const question = '是谁拿走了钥匙？';
  const report = {started_at:new Date().toISOString(), question, steps:[], errors:[]};
  const save = () => fs.writeFileSync(path.join(dir,'keys-boundary.json'), JSON.stringify(report,null,2)+'\n');
  const browser = await chromium.launch({channel:'chrome'});
  try {
    const page = await browser.newPage({viewport:{width:1280,height:900},locale:'zh-CN'});
    page.setDefaultTimeout(150000);
    page.on('pageerror', e => report.errors.push(e.message));
    const url = origin+'/api/events?video_id=demo-keys&source_version=1&cutoff_seconds=';
    const cache = await (await page.request.get(url+'40')).json();
    assert.equal(cache.remaining,0); assert.equal(cache.processed_until,40);
    const times = [39.9,40,39.9];
    let posts = 0;
    await page.route('**/*', route => {
      const req = route.request();
      if (new URL(req.url()).origin !== origin) return route.abort();
      if (req.method() === 'GET') return route.continue();
      if (req.url() === origin+'/api/answer' && posts < times.length) {
        const r = req.postDataJSON();
        if (r.video_id === 'demo-keys' && r.source_version === '1' && r.method === 'C' &&
            r.question === question && r.cutoff_seconds === times[posts]) {
          posts++; return route.continue();
        }
      }
      return route.abort();
    });
    await page.goto(origin);
    await page.waitForFunction(() => document.querySelector('#video').readyState >= 2);
    await page.getByRole('button',{name:'设置',exact:true}).click();
    await page.locator('#auto-speak').uncheck();
    await page.locator('#method').selectOption('C');
    await page.getByRole('button',{name:'关闭设置'}).click();
    for (const [i,t] of times.entries()) {
      await page.evaluate(t => { const v=document.querySelector('video'); v.pause(); v.currentTime=t; },t);
      await page.waitForFunction(t => !document.querySelector('video').seeking && document.querySelector('video').currentTime === t,t);
      const snapshot = await (await page.request.get(url+t)).json();
      const version = t === 40 ? 3 : 2;
      await page.waitForFunction(v => document.querySelector('#memory-list').textContent.includes('v'+v),version);
      const chatBefore = await page.locator('#transcript').textContent();
      const result = page.waitForResponse(r => r.url() === origin+'/api/answer');
      await page.locator('[data-question="'+question+'"]').click();
      const res = await result;
      assert.equal(res.status(),200,await res.text());
      const answer = await res.json();
      const message = page.locator('.message.assistant').last();
      await message.getByText(answer.answer,{exact:true}).waitFor();
      await message.locator('summary').first().click();
      const step = {cutoff:t, answer, chatBefore, records:snapshot.records.map(r=>r.record_id),
        note:await page.locator('#memory-list').textContent(), evidenceShown:await message.locator('.evidence p').allTextContents()};
      report.steps.push(step); save();
      await page.screenshot({path:path.join(dir,['before','revealed','rewind'][i]+'.png')});
      console.log(t,answer.answerability,answer.answer,answer.evidence.map(e=>e.evidence_id));
    }
    const ids = new Set(report.steps.flatMap(s=>s.answer.usage_ids));
    const log = await (await page.request.get(origin+'/api/usage')).json();
    report.usage = log.recent.filter(row=>ids.has(row.id));
    save();
    assert.equal(report.usage.length,ids.size); assert.ok(ids.size<=6); assert.deepEqual(report.errors,[]);
    for (const {cutoff,answer,chatBefore,note,evidenceShown} of report.steps) {
      assert.equal(answer.cutoff_seconds,cutoff); assert.equal(answer.provider,'deepseek');
      assert.equal(answer.processed_until,cutoff===40?40:37);
      assert.deepEqual(evidenceShown,answer.evidence.map(e=>e.text));
      for (const e of answer.evidence) {
        const clip=clips.find(c=>c.clip_id===e.evidence_id);
        assert.equal(e.start_seconds,clip.start_seconds); assert.equal(e.end_seconds,clip.end_seconds);
        assert.ok(e.end_seconds<=cutoff);
        assert.equal(e.text,[clip.transcript,clip.visual_description].filter(Boolean).join('\n'));
      }
      if (cutoff===40) {
        assert.equal(answer.answerability,'answerable'); assert.match(answer.answer,/乙/);
        assert.ok(answer.evidence.some(e=>e.evidence_id==='clip-037-040'));
      } else {
        assert.equal(answer.answerability,'uncertain');
        assert.doesNotMatch(answer.answer+chatBefore+note,/乙/);
        assert.ok(answer.evidence.some(e=>e.evidence_id==='clip-004-012'));
      }
    }
    assert.deepEqual(report.steps[0].records,report.steps[2].records);
    report.passed=true; save();
  } finally { await browser.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
