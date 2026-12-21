const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');

async function run() {
  const server = spawn(process.execPath, ['server.js'], {env: {...process.env,
    PORT:'31991', METERED_DOMAIN:'', BACKUP_TURN_URLS:''}, stdio:['ignore','pipe','inherit']});
  const Turn = require('node-turn');
  const turn = new Turn({listeningPort:3480,listeningIps:['127.0.0.1'],relayIps:['127.0.0.1']});
  turn.start();
  let browser;
  try {
    await once(server.stdout, 'data');
    browser = await chromium.launch({executablePath:process.env.CHROMIUM,
      args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--allow-loopback-in-peer-connection','--disable-features=WebRtcHideLocalIpsWithMdns']});
    for (const rtc of [false,true]) {
      const errors = [];
      const host = await browser.newPage();
      const listener = await browser.newPage({viewport:{width:360,height:740}});
      for (const page of [host,listener]) {
        await page.route('**/ice',route=>route.fulfill({json:{iceServers:[{urls:'stun:127.0.0.1:3480'}]}}));
        page.setDefaultTimeout(12000);
        page.on('pageerror',e=>errors.push(e.message));
        await page.addInitScript(() => {
          window.requests = window.played = window.sentAudio = 0;
          const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
          navigator.mediaDevices.getUserMedia = options => {
            window.requests++;
            return window.deny ? Promise.reject(new DOMException('Denied','NotAllowedError')) : original(options);
          };
          window.WebSocket = class extends WebSocket {
            constructor(...args){super(...args); window.socket = this;}
            send(raw) {
              if (JSON.parse(raw).type==='voice') window.sentAudio++;
              super.send(raw);
            }
          };
          const start = AudioBufferSourceNode.prototype.start;
          AudioBufferSourceNode.prototype.start = function(...args) {
            if (this.buffer?.getChannelData(0).some(v=>Math.abs(v)>0.001)) window.played++;
            return start.apply(this,args);
          };
        });
      }
      await host.goto('http://127.0.0.1:31991/'+(rtc?'?mode=rtc':''));
      await host.click('#goBtn');
      await host.waitForSelector('#room');
      await listener.goto(host.url());
      await listener.evaluate(()=>window.deny=true);
      await listener.click(rtc?'#goBtn':'#listenBtn');
      await listener.waitForSelector('#room');
      await host.getByText('Микрофон выключен',{exact:true}).waitFor();
      const hear = page=>page.waitForFunction(mode=>mode ?
        document.querySelector('.slot:not([data-key="me"]).speaking') : window.played>=5,rtc);
      await hear(listener);
      assert.equal(await listener.evaluate(()=>window.requests),rtc?1:0);
      assert.equal(await listener.isVisible('#filterRow'),false);
      await listener.click('#chatBtn');
      await listener.fill('#message','Слышу вас');
      await listener.press('#message','Enter');
      await host.waitForSelector('#badge');
      await listener.click('#closeChat');
      await listener.click('#muteBtn');
      await listener.getByText(/Микрофон недоступен/).waitFor();
      assert.equal(await listener.innerText('#muteTxt'),'Включить');
      if (!rtc) {
        await listener.evaluate(()=>{window.played=0;window.socket.close()});
        await listener.getByText('Восстанавливаем соединение…').waitFor();
        await listener.waitForFunction(()=>window.played>=20);
        assert.equal(await listener.evaluate(()=>window.requests),1);
        assert.equal(await listener.evaluate(()=>window.sentAudio),0);
      }
      await listener.evaluate(()=>window.deny=false);
      await listener.click('#muteBtn');
      await listener.getByText('Микрофон включён.',{exact:true}).waitFor();
      await hear(host);
      await listener.click('#muteBtn');
      await host.getByText('Микрофон выключен',{exact:true}).waitFor();
      assert.deepEqual(errors,[]);
      console.log(rtc?'WebRTC':'WS','listen, chat, retry microphone and mute OK');
      await listener.close();
      await host.close();
    }
  } finally {server.kill(); await browser?.close(); turn.stop();}
}
run().then(()=>process.exit(0),e=>{console.error(e);process.exit(1);});
