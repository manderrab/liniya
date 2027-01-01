const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

async function run() {
  const root = 'http://127.0.0.1:31979';
  const server = spawn(process.execPath,['server.js'],{env:{...process.env,PORT:'31979'},stdio:['ignore','pipe','inherit']});
  let browser;
  try {
    await once(server.stdout,'data');
    for (const path of ['/','/r/voice-room','/app.js?v=5','/voice-codec.js']) {
      const plain = await (await fetch(root+path,{headers:{'accept-encoding':'identity'}})).text();
      for (const encoding of ['gzip','br']) {
        const res = await fetch(root+path,{headers:{'accept-encoding':encoding}});
        assert.equal(res.headers.get('content-encoding'),encoding);
        const size = Number(res.headers.get('content-length'));
        assert(size > 0 && size < 16384, path+' is '+size+' bytes');
        assert.equal(await res.text(),plain);
      }
    }
    browser = await chromium.launch({executablePath:process.env.CHROMIUM});
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(root+'/check.html');
    await page.waitForFunction(()=>document.querySelectorAll('li').length===5 &&
      [...document.querySelectorAll('li')].slice(1).every(el=>el.textContent.includes('ОК')));
    let cameraRequests = 0;
    await page.route('**/camera.js*',r=>{ cameraRequests++; return r.abort(); });
    await page.goto(root);
    assert.equal(cameraRequests,0);
    await page.click('#listenBtn');
    await page.waitForSelector('#room');
    await page.waitForSelector('#chatBtn');
    assert.equal(cameraRequests,1);
    await page.route('**/app.js*',r=>r.abort());
    await page.goto(root);
    await page.waitForSelector('#boot a');
    assert(await page.isDisabled('#goBtn'));
    console.log('Compression, connectivity check, camera failure and startup warning OK');
  } finally { server.kill(); await browser?.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
