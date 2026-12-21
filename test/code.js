const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const { once } = require('node:events');

async function run() {
  const server = spawn(process.execPath,['server.js'],{env:{...process.env,PORT:'31993'},stdio:['ignore','pipe','inherit']});
  let browser;
  try {
    await once(server.stdout,'data');
    browser = await chromium.launch({executablePath:process.env.CHROMIUM,
      args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
    const errors = [];
    async function open(width) {
      const p=await browser.newPage({viewport:{width,height:740}});
      p.setDefaultTimeout(9000);
      p.on('pageerror',e=>errors.push(e.message));
      await p.goto('http://127.0.0.1:31993');
      return p;
    }
    const host=await open(360), guest=await open(390), third=await open(1280);
    await host.click('#goBtn');
    await host.waitForSelector('#roomCode');
    const old = await host.innerText('#roomCode');
    assert.match(old,/^\d{4}$/);
    await host.click('#manageCode');
    await host.waitForSelector('#activeCode',{state:'hidden'});
    await guest.click('#codeBtn');
    await guest.fill('#digits',old);
    await guest.getByText(/Код неверный/).waitFor();
    await host.click('#manageCode');
    await host.waitForSelector('#roomCode');
    const code=await host.innerText('#roomCode');
    assert.notEqual(code,old);
    await guest.locator('#digits').pressSequentially(code);
    await guest.waitForSelector('#room');
    assert.equal(guest.url(),host.url());
    await guest.waitForSelector('.slot:not([data-key="me"]).speaking');
    assert(!await guest.isVisible('#codePanel'));
    await third.click('#codeBtn');
    await third.check('#codeListen');
    await third.fill('#digits',code);
    await third.waitForSelector('#room');
    assert.equal(await third.innerText('#muteTxt'),'Включить');
    await host.getByText('3 из 3').waitFor();
    assert(!await host.isVisible('#codePanel'));
    await third.click('#chatBtn');
    await third.fill('#message','По коду');
    await third.press('#message','Enter');
    await host.waitForSelector('#badge');
    await host.click('#chatBtn');
    await host.locator('#chatLog').getByText('По коду',{exact:false}).first().waitFor();
    await third.close();
    await host.getByText('2 из 3').waitFor();
    await host.getByText('Создать код',{exact:true}).waitFor();
    assert.deepEqual(errors,[]);
    console.log('Revoke, replace, type or paste, encrypted audio and chat, third listener and full room OK');
  } finally {server.kill();await browser?.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
