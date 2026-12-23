const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const { once } = require('node:events');

async function run() {
  const server = spawn(process.execPath, ['server.js'], {env: {...process.env, PORT: '31989'}, stdio: ['ignore','pipe','inherit']});
  let browser;
  try {
    await Promise.race([once(server.stdout,'data'), once(server,'exit').then(() => { throw Error('server exited'); })]);
    browser = await chromium.launch({executablePath:process.env.CHROMIUM,
      args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
    const pages = [], errors = [];
    let url = 'http://127.0.0.1:31989/';
    for (const width of [390,1280]) {
      const page = await browser.newPage({viewport:{width,height:820}});
      pages.push(page);
      page.setDefaultTimeout(9000);
      page.on('pageerror', e => errors.push(e.message));
      page.on('request', r => { if (r.url().endsWith('/ice')) errors.push('Unexpected ICE request'); });
      await page.addInitScript(() => {
        window.WebSocket = class extends WebSocket {
          constructor(...args) { super(...args); window.socket = this; }
          send(raw) {
            const m = JSON.parse(raw);
            if (m.type === 'voice') window.lastVoice = [m.body.length, raw.length];
            super.send(raw);
          }
        };
      });
      await page.addInitScript(require('./monitor'));
      await page.addInitScript(() => {
        Object.defineProperty(navigator,'share',{value:async data => { window.sent = data.url; }});
        Object.defineProperty(navigator,'clipboard',{value:{writeText:async url => { window.copied = url; }}});
      });
      await page.goto(url);
      if (width !== 390) await page.fill('#name','Test '+width);
      if (width === 390) {
        await page.click('#helpBtn');
        await page.click('#help button');
        await page.click('#goBtn');
        await page.waitForURL(/\/r\/voice-.*#/);
        url = page.url();
        assert.equal(new URL(url).hash.length,44);
      } else await page.click('#goBtn');
      await page.waitForSelector('#room');
      if (width === 390) {
        await page.click('#inviteBtn');
        await page.click('#copyBtn');
        assert(await page.evaluate(() => window.sent === location.href && window.copied === location.href));
        assert.match(await page.innerText('#stage'), /Гость [0-9]+/);
      }
    }
    const [a,b] = pages;
    const listen = async () => {
      for (const p of pages) {
        await p.waitForFunction(() => window.audibleFrames >= 5);
        console.log('Non-silent frames',await p.evaluate(() => window.audibleFrames));
      }
    };
    await listen();
    for (const p of pages) {
      assert.equal(await p.isChecked('#filter'),false);
      await p.waitForFunction(() => window.lastVoice?.[0] === 456);
    }
    console.log('ADPCM body / outgoing JSON bytes', await a.evaluate(()=>window.lastVoice));
    await a.click('#soundBtn');
    await a.waitForFunction(()=>document.querySelector('#inputHint').textContent.includes('Вход браузера'));
    await a.locator('#boost').press('End');
    assert.equal(await a.innerText('#boostValue'),'300%');
    await a.locator('#boost').press('Home');
    await a.click('#filter');
    await a.waitForFunction(() => !document.querySelector('#filter').disabled);
    assert.equal(await a.isChecked('#filter'), true);
    await a.click('#filter');
    await a.waitForFunction(() => !document.querySelector('#filter').disabled);
    assert.equal(await a.isChecked('#filter'),false);
    await a.click('#direct');
    await a.waitForFunction(() => !document.querySelector('#direct').disabled);
    assert.equal(await a.isChecked('#direct'),true);
    assert.equal(await a.isVisible('#filterRow'),false);
    await a.click('#direct');
    await a.waitForFunction(() => !document.querySelector('#direct').disabled);
    assert.equal(await a.isChecked('#direct'),false);
    await a.click('#testMic');
    await a.getByText(/Говорите 4 секунды/).waitFor();
    await a.waitForFunction(()=>document.querySelector('#micHint').textContent.includes('Слушайте свой голос'));
    await b.evaluate(()=>window.audibleFrames=0);
    await a.waitForFunction(()=>document.querySelector('#micHint').textContent.includes('Проверка завершена'));
    assert.equal(await b.evaluate(()=>window.audibleFrames),0);
    await a.click('#sound form button');
    await listen();
    await b.evaluate(() => window.softFrames = 0);
    await a.evaluate(() => {
      const port = window.captureNode.port, original = port.onmessage;
      const wave = Int16Array.from({length:640}, (_,i)=>Math.round(60*Math.sin(i*Math.PI/80)));
      port.onmessage = () => original({data:wave.buffer});
      window.finishTone = () => { port.onmessage = original; };
    });
    await b.waitForFunction(() => window.softFrames >= 20);
    await a.evaluate(() => window.finishTone());
    // All clients see the same server-selected faces.
    const icons = p => p.locator('.av>span').allTextContents();
    assert.deepEqual(await icons(a),['🐿️','🧚']);
    assert.deepEqual(await icons(b),['🧚','🐿️']);
    await a.click('#chatBtn');
    await a.fill('#message','Привет! Как звук?');
    await a.press('#message','Enter');
    await b.waitForSelector('#badge');
    await b.click('#chatBtn');
    await b.getByText('Привет! Как звук?', {exact:false}).first().waitFor();
    await b.click('#reactions button:nth-child(2)');
    await a.waitForSelector('.pop',{state:'attached'});
    const bytes = await b.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width=640;canvas.height=480;
      const ctx = canvas.getContext('2d');
      const gradient=ctx.createLinearGradient(0,0,640,480);
      gradient.addColorStop(0,'#fa7700'); gradient.addColorStop(1,'#150044');
      ctx.fillStyle=gradient;ctx.fillRect(0,0,640,480);
      ctx.fillStyle='white';ctx.font='42px sans-serif';ctx.fillText('Линия',235,240);
      return canvas.toDataURL().split(',')[1];
    });
    await b.setInputFiles('#photoFile',{ name:'example.png',mimeType:'image/png',buffer:Buffer.from(bytes,'base64') });
    await b.waitForSelector('#draft img');
    await b.click('#post');
    await a.waitForFunction(()=>document.querySelector('#chatLog img')?.naturalWidth===640);
    await a.click('#chatLog img');
    await a.click('#viewer button');
    await b.click('#closeChat');
    await a.click('#closeChat');
    assert.equal(await a.locator('#badge').isVisible(),false);
    await a.waitForFunction(()=>document.querySelector('audio')?.paused===false);
    await a.waitForFunction(() => document.querySelector('#clock').innerText.includes(':'));
    assert.equal(await a.locator('#invite').isVisible(),false);
    // Interrupt outgoing frames while leaving the signaling socket connected.
    await a.evaluate(() => { window.initialWorklets=window.worklets; window.originalSocket = window.socket; window.captureNode.port.onmessage = null; });
    await a.waitForFunction(() => window.worklets > window.initialWorklets, null, {timeout:14000});
    assert(await a.evaluate(() => window.socket === window.originalSocket));
    await b.evaluate(() => window.audibleFrames = 0);
    await listen();
    await a.click('#muteBtn');
    await b.waitForFunction(() => document.querySelector('#stage').innerText.includes('Микрофон выключен'));
    await a.evaluate(() => window.socket.close());
    await a.getByText('Восстанавливаем соединение…').waitFor();
    await b.waitForFunction(() => document.querySelector('#stage').innerText.includes('Микрофон выключен'));
    for (const p of pages) await p.evaluate(() => window.audibleFrames = 0);
    await a.waitForFunction(() => window.audibleFrames >= 10);
    assert.equal(await b.evaluate(() => window.audibleFrames),0);
    await a.click('#muteBtn');
    await listen();
    const old = await browser.newPage();
    await old.route('**/voice-codec.js', route=>route.abort());
    await old.goto(url);
    await old.click('#goBtn');
    await a.waitForFunction(() => window.lastVoice[0] === 1728);
    console.log('PCM body / outgoing JSON bytes', await a.evaluate(()=>window.lastVoice));
    await old.close();
    await a.waitForFunction(() => window.lastVoice[0] === 456);
    const incomplete = await browser.newPage();
    await incomplete.goto(url.split('#')[0]);
    await incomplete.fill('#name','No key');
    await incomplete.click('#goBtn');
    assert.match(await incomplete.innerText('#note'),/полная ссылка/);
    assert.deepEqual(errors,[]);
  } finally { server.kill(); await browser?.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
