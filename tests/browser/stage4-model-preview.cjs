// Exercise the production entry point, actual WebGL pixels and isolated V2 assets.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

async function run() {
  const origin = process.env.VIEWING_ORIGIN || 'http://127.0.0.1:18773';
  const browser = await chromium.launch({channel:'chrome', args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try {
    const context = await browser.newContext({viewport:{width:1150,height:820}, reducedMotion:'no-preference'});
    const player = await context.newPage();
    await player.goto(origin);
    await player.getByRole('button',{name:'设置',exact:true}).click();
    const opened = player.waitForEvent('popup');
    await player.getByRole('link',{name:'角色动作测试'}).click();
    const preview = await opened;
    assert.equal(new URL(preview.url()).pathname,'/model-test.html');
    const canvas = preview.locator('#preview[data-rendered="true"] canvas');
    await canvas.waitFor();
    const tail = preview.locator('#tail-motion');
    const idle = preview.locator('#idle-motion');
    assert.ok(await tail.isChecked());
    assert.ok(!await idle.isChecked());
    assert.equal(await canvas.evaluate(c => getComputedStyle(c.parentElement,'::before').content),'none');
    const rects = {
      full:[0,0,418,418], top:[0,0,418,296], tail:[273,295,108,90],
      eyes:[138,166,140,55], mouth:[194,218,31,14], arm:[122,228,79,93],
      crown:[0,0,418,100], chest:[173,249,74,72], feet:[0,379,418,39],
    };
    async function pixels(region = 'full') {
      return canvas.evaluate((c,[x,y,w,h]) => {
        const band = document.createElement('canvas');
        band.width = w; band.height = h;
        const ratio = c.width/418;
        band.getContext('2d').drawImage(c,x*ratio,y*ratio,w*ratio,h*ratio,0,0,w,h);
        return band.toDataURL();
      },rects[region]);
    }
    const button = name => preview.locator('button[data-emotion="'+name+'"]');
    async function settle(name) { await button(name).click(); await preview.waitForTimeout(720); }
    const head = await pixels('top');
    const fins = new Set();
    for (let i=0;i<10;i++) {
      await preview.waitForTimeout(70);
      assert.equal(await pixels('top'),head,'tail motion cannot displace the head or torso');
      fins.add(await pixels('tail'));
    }
    assert.ok(fins.size > 3,'the fin itself moves at rest');
    await tail.uncheck();
    const frames = new Map();
    const mouths = new Map();
    let neutralHand;
    for (const name of ['idle','listening','thinking','ready','happy','sad','doubtful','surprised','petted']) {
      await settle(name);
      assert.equal(await button(name).getAttribute('aria-pressed'),'true');
      const frame = await pixels();
      frames.set(name,frame);
      mouths.set(name,await pixels('mouth'));
      if (name === 'idle') neutralHand = await pixels('arm');
      if (name === 'thinking') assert.notEqual(await pixels('arm'),neutralHand);
      if (name !== 'petted') {
        await preview.waitForTimeout(100);
        assert.equal(await pixels(),frame,'disabled secondary motion holds '+name);
      }
    }
    assert.equal(new Set(frames.values()).size,9);
    assert.notEqual(mouths.get('happy'),mouths.get('sad'));
    await preview.waitForFunction(() => document.querySelector('#preview').dataset.emotion==='surprised');
    await preview.waitForTimeout(600);
    assert.equal(await pixels(),frames.get('surprised'),'touch reaction returns to the preceding pose');

    await settle('idle');
    await button('thinking').click();
    const handFrames = new Set();
    for (let i=0;i<8;i++) { await preview.waitForTimeout(42); handFrames.add(await pixels('arm')); }
    assert.ok(handFrames.size >= 3,'the arm passes through intermediate positions');
    await button('petted').click();
    await preview.waitForTimeout(90);
    await settle('sad');
    await preview.waitForTimeout(650);
    assert.equal(await pixels(),frames.get('sad'),'a new selection supersedes a pending touch reaction');

    await settle('idle');
    // These two poses have the same head angle. Inspect every presented
    // intermediate frame: the fringe is fixed while the eyes and mouth move.
    // A crossfade between full face paintings changes the fringe, too.
    const transition = await canvas.evaluate(async c => {
      function crop(x,y,w,h) {
        const patch = document.createElement('canvas');
        patch.width = w; patch.height = h;
        const scale = c.width/418;
        patch.getContext('2d').drawImage(c,x*scale,y*scale,w*scale,h*scale,0,0,w,h);
        return patch.toDataURL();
      }
      const fringe = crop(172,132,72,22);
      const eyes = new Set(), lips = new Set();
      document.querySelector('button[data-emotion="surprised"]').click();
      let fringeMoved = false;
      const start = performance.now();
      do {
        await new Promise(requestAnimationFrame);
        fringeMoved ||= crop(172,132,72,22)!==fringe;
        eyes.add(crop(161,172,37,42));
        lips.add(crop(196,217,26,18));
      } while (performance.now()-start<450);
      return {fringeMoved, eyes:eyes.size, lips:lips.size};
    });
    assert.equal(transition.fringeMoved,false,'changing an expression must not dissolve the bangs');
    assert.ok(transition.eyes>=3 && transition.lips>=3,'eyelids and lip outlines move through intermediate shapes');
    await settle('idle');
    const closed = await pixels('mouth');
    await preview.locator('#mouth-opening').focus();
    await preview.keyboard.press('End');
    await preview.waitForTimeout(120);
    assert.notEqual(await pixels('mouth'),closed,'mouth-opening control animates the drawn lips');
    await preview.keyboard.press('Home');
    await preview.waitForTimeout(120);
    assert.equal(await pixels('mouth'),closed);
    const crown = await pixels('crown'), feet = await pixels('feet');
    const openEyes = await pixels('eyes'), restingChest = await pixels('chest');
    await idle.check();
    let blink = false, breath = false;
    for (let i=0; i<90 && !(blink && breath); i++) {
      await preview.waitForTimeout(40);
      blink ||= await pixels('eyes') !== openEyes;
      breath ||= await pixels('chest') !== restingChest;
    }
    assert.ok(blink && breath,'breathing and blinking reach the model');
    assert.equal(await pixels('crown'),crown);
    assert.equal(await pixels('feet'),feet);
    await idle.uncheck();
    await tail.check();
    async function stroke() {
      await button('surprised').click();
      const shots = new Set();
      for (let i=0;i<9;i++) { await preview.waitForTimeout(75); shots.add(await pixels('tail')); }
      assert.ok(shots.size > 4);
    }
    await stroke();
    await stroke();
    const paths = await preview.evaluate(() => performance.getEntriesByType('resource').map(r=>new URL(r.name).pathname));
    assert.ok(paths.includes('/models/feizhaiyu-v2/FeizhaiyuV2.moc3'));
    assert.ok(!paths.some(p=>p.startsWith('/models/feizhaiyu/')||p.startsWith('/api/')||p.startsWith('/media/')));
    await preview.setViewportSize({width:375,height:667});
    await button('idle').click();
    assert.ok(await preview.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
    await preview.locator('#language-toggle').click();
    await preview.getByRole('button',{name:'Ready to speak'}).waitFor();
    await preview.getByRole('slider',{name:'Mouth opening'}).waitFor();
    await preview.locator('#language-toggle').click();
    await preview.route('**/*.moc3',route=>route.abort());
    await preview.reload();
    await preview.getByRole('link',{name:'重新加载'}).waitFor();
    assert.ok(await button('happy').isDisabled());
    await preview.unroute('**/*.moc3');
    await preview.emulateMedia({reducedMotion:'reduce'});
    await preview.getByRole('link',{name:'重新加载'}).click();
    await canvas.waitFor();
    assert.ok(!await tail.isChecked());
    console.log('通过：V2 九种动作、抬手过渡、独立鱼尾与拍尾重播、抚摸恢复、眨眼/呼吸/口型、手机与中英文、加载重试');
  } finally { await browser.close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
