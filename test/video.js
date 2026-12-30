const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const Turn = require('node-turn');

async function run() {
  const direct = process.argv.includes('--server');
  const backup = direct || process.argv.includes('--backup');
  const relay = process.argv.includes('--relay');
  const turn = new Turn({authMech:'long-term',credentials:{viewer:'local-only'},listeningPort:backup?3481:3480,listeningIps:['127.0.0.1'],relayIps:['127.0.0.1']});
  turn.start();
  const server = spawn(process.execPath,['server.js'],{env:{...process.env,PORT:backup?'31981':'31980'},stdio:['ignore','pipe','inherit']});
  let browser;
  try {
    await once(server.stdout,'data');
    browser = await chromium.launch({executablePath:process.env.CHROMIUM,args:[
      '--allow-loopback-in-peer-connection','--disable-features=WebRtcHideLocalIpsWithMdns',
      '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
    const errors = [];
    let url = backup ? 'http://127.0.0.1:31981/' : 'http://127.0.0.1:31980/';
    async function join(name,width) {
      const p = await browser.newPage({viewport:{width,height:820}});
      p.setDefaultTimeout(13000);
      p.on('pageerror',err=>errors.push(err.message));
      await p.route('**/ice',route=>route.fulfill({json:{iceServers:[relay ? {urls:'turn:127.0.0.1:3480',username:'viewer',credential:'local-only'} : {urls:backup?'stun:127.0.0.1:3481':'stun:127.0.0.1:3480'}]}}));
      await p.addInitScript(require('./monitor'));
      await p.addInitScript(forceRelay=>{
        if (forceRelay) {
          window.RTCPeerConnection = class extends RTCPeerConnection {
            constructor(options) { super({...options,iceTransportPolicy:'relay'}); }
          };
        }
        const devices = navigator.mediaDevices;
        const capture = devices.getUserMedia.bind(devices);
        devices.enumerateDevices = async()=>[{kind:'videoinput'},{kind:'videoinput'}];
        devices.getUserMedia = async opts=>{
          if (!opts.video) return capture(opts);
          if (window.deny) throw new DOMException('Denied','NotAllowedError');
          window.side = opts.video.facingMode.exact;
          delete opts.video.facingMode;
          const s = await capture(opts);
          window.cam = s.getVideoTracks()[0];
          return s;
        };
        const stats = RTCPeerConnection.prototype.getStats;
        RTCPeerConnection.prototype.getStats = async function(...args) {
          return window.poor ? [{type:'remote-inbound-rtp',fractionLost:0.14}] : stats.apply(this,args);
        };
        const set = RTCRtpSender.prototype.setParameters;
        RTCRtpSender.prototype.setParameters = async function(p) {
          await set.call(this,p);
          window.rate = this.getParameters().encodings[0].maxBitrate;
        };
      },relay);
      if (direct) await p.addInitScript(()=>{
        window.RTCPeerConnection = undefined;
        window.iceRequested = false;
        const fetch = window.fetch;
        window.fetch = (...args)=>{
          if (args[0]==='/ice') window.iceRequested = true;
          return fetch(...args);
        };
      });
      await p.goto(url);
      await p.fill('#name',name);
      await p.click(direct ? '#listenBtn' : '#goBtn');
      await p.waitForSelector('#room');
      assert(await p.evaluate(()=>!window.cam));
      url = p.url();
      return p;
    }
    const watch = async (p,name)=>{
      await p.getByText('Смотреть · '+name,{exact:true}).click();
      await p.waitForFunction(n=>[...document.querySelectorAll('.zoom')].some(b=>{
        const v = b.querySelector('video');
        return b.textContent === n && v.videoWidth > 0 && v.currentTime > .25;
      }),name);
    };
    let a,b;
    if (direct) {
      b = await join('Bob',1280);
      a = await join('Anna',390);
    } else {
      a = await join('Anna',390);
      b = await join('Bob',1280);
    }
    await a.click('#cameraBtn');
    const pixels = async selector => b.waitForFunction(sel=>{
      const v = document.querySelector(sel);
      if (!v || !(v.videoWidth || v.naturalWidth)) return false;
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx.drawImage(v,0,0,32,32);
      return ctx.getImageData(0,0,32,32).data.some((x,i)=>i%4!==3 && x>80);
    },selector);
    if (direct) {
      await b.getByText('Через сервер',{exact:true}).click();
      await pixels('.zoom img');
      const first = await b.locator('.zoom img').getAttribute('src');
      await b.waitForFunction(src=>document.querySelector('.zoom img').src!==src,first);
      for (const p of [a,b]) assert.equal(await p.evaluate(()=>window.iceRequested),false);
      await b.click('.camTile .action');
      await a.click('#cameraBtn');
      await b.waitForSelector('.watchRow',{state:'detached'});
      assert.deepEqual(errors,[]);
      console.log('Listener host, both mics off, no WebRTC, server frames change and stop OK');
      return;
    }
    if (backup) {
      // Allow the offer and ontrack, suppress the answer. No remote frames can arrive via RTC.
      await b.evaluate(()=>{
        const send = WebSocket.prototype.send;
        WebSocket.prototype.send = function(raw) {
          if (JSON.parse(raw).data?.video?.type !== 'sdp') send.call(this,raw);
        };
      });
      await b.getByText('Смотреть · Anna').click();
      await b.waitForSelector('.camTile.waiting');
      await pixels('.zoom img');
      const first = await b.locator('.zoom img').getAttribute('src');
      await b.click('.zoom');
      await pixels('#bigCam img');
      await b.waitForFunction(src=>document.querySelector('#bigCam img').src!==src,first);
      const n = await b.evaluate(()=>window.played);
      await b.waitForFunction(before=>window.played>before+5,n);
      await b.click('#bigCam button');
      await b.click('.camTile .action');
      await b.getByText('Смотреть · Anna').click();
      await b.click('.reserve');
      await pixels('.zoom img');
      await b.click('.camTile .action');
      await a.evaluate(()=>{
        const send = WebSocket.prototype.send;
        WebSocket.prototype.send = function(raw) {
          if (JSON.parse(raw).data?.video?.type !== 'sdp') send.call(this,raw);
        };
      });
      await b.getByText('Смотреть · Anna').click();
      await b.getByText('Отменить подключение').waitFor();
      await b.getByText('Через сервер',{exact:true}).click();
      await pixels('.zoom img');
      await a.click('#soundBtn');
      await a.check('#gaming');
      await a.click('#sound form button');
      await a.evaluate(()=>{
        Object.defineProperty(document,'hidden',{value:true,configurable:true});
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await b.waitForSelector('.camTile',{state:'detached'});
      assert(await a.evaluate(()=>cam.readyState==='ended'));
      assert.deepEqual(errors,[]);
      console.log('Blocked RTC answer: automatic and manual backup, changing visible frames, audio and stop OK');
      return;
    }
    await watch(b,'Anna');
    await pixels('.zoom video');
    await b.click('.zoom');
    await b.waitForSelector('#bigCam[open]');
    await b.click('#bigCam button');
    await a.click('.camTile .action');
    await a.waitForFunction(()=>window.side==='environment' && cam.readyState==='live');
    await a.evaluate(()=>window.poor=true);
    await a.waitForFunction(()=>window.rate===90000);
    await a.evaluate(()=>window.poor=false);
    const c=await join('Chris',360);
    await watch(c,'Anna');
    await b.click('#cameraBtn');
    await Promise.all([watch(a,'Bob'),watch(c,'Bob')]);
    await c.evaluate(()=>window.deny=true);
    await c.click('#cameraBtn');
    await c.waitForSelector('#roomNote:has-text("Нет доступа")');
    await c.evaluate(()=>window.deny=false);
    await c.click('#cameraBtn');
    await Promise.all([watch(a,'Chris'),watch(b,'Chris')]);
    for (const p of [a,b,c]) {
      assert(await p.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
      await p.waitForFunction(()=>[...document.querySelectorAll('.zoom video')].filter(v=>v.videoWidth).length===3);
    }
    await a.click('#cameraBtn');
    assert(await a.evaluate(()=>cam.readyState==='ended'));
    await b.waitForFunction(()=>document.querySelectorAll('.zoom').length===2);
    const before = await b.evaluate(()=>window.played);
    await b.waitForFunction(n=>window.played>n+4,before);
    await c.evaluate(()=>{ const stop=cam.stop.bind(cam); cam.stop=()=>{stop();sessionStorage.setItem('stopped',cam.readyState);} });
    await c.click('#leaveBtn');
    await c.waitForFunction(()=>sessionStorage.getItem('stopped')==='ended');
    assert.deepEqual(errors,[]);
    console.log('Three-way video, late join, switch, expand, simulated loss, denial, stop and audio OK');
  } finally { await browser?.close(); server.kill(); turn.stop(); }
}
run().then(()=>process.exit(0),e=>{ console.error(e); process.exit(1); });
