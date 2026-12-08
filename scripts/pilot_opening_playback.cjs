// Plays the prepared trial at normal speed. This pilot uses six cached vision calls and one real text question.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const out = path.resolve('.artifacts/opening90');
const base = process.env.VIEWING_TRIAL_URL || 'http://127.0.0.1:8774';

async function run() {
  await fs.mkdir(out,{recursive:true});
  const browser = await chromium.launch({channel:'chrome',args:['--mute-audio']});
  try {
    const page = await browser.newPage({viewport:{width:1280,height:940},locale:'zh-CN'});
    const errors = [];
    page.on('pageerror', e=>errors.push(e.message));
    const posts = [];
    page.on('request', r=>{if(r.method()==='POST') posts.push(new URL(r.url()).pathname);});
    await page.goto(base+'/?watch=aria01-opening90');
    await page.waitForFunction(()=>document.querySelector('video')?.readyState>=2 &&
      document.querySelector('#film-title').textContent.includes('90'));
    await page.getByRole('button',{name:'设置',exact:true}).click();
    await page.locator('#auto-speak').uncheck();
    await page.getByRole('button',{name:'关闭设置'}).click();
    assert.equal(await page.locator('.memory-row').count(),0);
    await page.evaluate(async ()=>{
      const video=document.querySelector('video');
      window.changes=[];
      const started=performance.now();
      new MutationObserver(()=>{
        const n=document.querySelectorAll('.memory-row').length;
        if(n>0 && n!==window.changes.at(-1)?.count) window.changes.push({
          count:n,video:video.currentTime,wall:(performance.now()-started)/1000,
          notes:[...document.querySelectorAll('.memory-row .memory-content>p')].map(x=>x.textContent),
        });
      }).observe(document.querySelector('#memory-list'),{childList:true,subtree:true});
      video.muted=true; await video.play();
    });
    const outcome = await page.waitForFunction(()=> {
      const c=document.querySelector('#coverage').textContent;
      if (/失败|未能|中断|不符|上限|错误|无效|余额|超时|无权/.test(c)) return c;
      return document.querySelector('video').ended && document.querySelectorAll('.memory-row').length===6 ? 'complete' : '';
    },null,{timeout:240000});
    assert.equal(await outcome.jsonValue(),'complete');
    const changes=await page.evaluate(()=>window.changes);
    const ends=[14,17.7,40,60,76,90];
    for(const change of changes) assert.ok(change.video+0.005>=ends[change.count-1],'future note exposed');
    assert.equal(await page.locator('.memory-row').count(),6);
    await fs.writeFile(path.join(out,'playback.json'),JSON.stringify({changes,posts,errors},null,2));
    const snap=async t=> (await (await page.request.get(base+'/api/screenings/aria01-opening90/notes?cutoff_seconds='+t)).json()).records;
    const atEnd=await snap(90);
    await fs.writeFile(path.join(out,'model-notes.json'),JSON.stringify(atEnd,null,2));
    assert.equal((await snap(13.99)).length,0);
    assert.equal((await snap(17.69)).length,1);
    assert.equal((await snap(17.7)).length,2);
    await page.locator('video').evaluate(v=>{v.currentTime=17.74;});
    await page.waitForFunction(()=>!document.querySelector('video').seeking && document.querySelectorAll('.memory-row').length===2);
    await page.locator('#question').fill('刚才那句「让人害羞的台词禁止」是谁说的？最后一个镜头里有什么？');
    const answered=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/answer',{timeout:110000});
    await page.locator('#send').click();
    const response=await answered, ans=await response.json();
    assert.ok(response.ok(),JSON.stringify(ans));
    await page.locator('.message.assistant').waitFor();
    assert.ok(ans.evidence.every(e=>e.end_seconds<=17.74));
    await page.screenshot({path:path.join(out,'rewind-answer.jpg'),fullPage:true});
    await fs.writeFile(path.join(out,'question.json'),JSON.stringify(ans,null,2));
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({appeared:changes.map(x=>[x.count,x.video.toFixed(2)]),posts,answer:ans.answer,errors}));
  } finally { await browser.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
