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
        };
        const start = AudioBufferSourceNode.prototype.start;
        window.frames = 0;
        AudioBufferSourceNode.prototype.start = function(...args) {
          if (this.buffer?.getChannelData(0).some(x => Math.abs(x) > 0.001)) window.frames++;
          return start.apply(this,args);
        };
      });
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
        await p.waitForFunction(() => window.frames >= 5);
        console.log('Non-silent frames',await p.evaluate(() => window.frames));
      }
    };
    await listen();
    await a.waitForFunction(() => document.querySelector('#clock').innerText.includes(':'));
    assert.equal(await a.locator('#invite').isVisible(),false);
    await a.click('#muteBtn');
    await b.waitForFunction(() => document.querySelector('#stage').innerText.includes('Микрофон выключен'));
    await a.evaluate(() => window.socket.close());
    await a.getByText('Восстанавливаем соединение…').waitFor();
    await b.waitForFunction(() => document.querySelector('#stage').innerText.includes('Микрофон выключен'));
    for (const p of pages) await p.evaluate(() => window.frames = 0);
    await a.waitForFunction(() => window.frames >= 10);
    assert.equal(await b.evaluate(() => window.frames),0);
    await a.click('#muteBtn');
    await listen();
    const incomplete = await browser.newPage();
    await incomplete.goto(url.split('#')[0]);
    await incomplete.fill('#name','No key');
    await incomplete.click('#goBtn');
    assert.match(await incomplete.innerText('#note'),/полная ссылка/);
    assert.deepEqual(errors,[]);
  } finally { server.kill(); await browser?.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
