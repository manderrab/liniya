// Run with Playwright and local Chromium. Never contacts production.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');

async function run() {
  const relay = process.argv.includes('--relay');
  const env = { ...process.env, PORT: relay ? '31987' : '31988', METERED_DOMAIN: '', METERED_API_KEY: '', BACKUP_TURN_URLS: '' };
  let browser;
  const port = relay ? 3478 : 3479;
  const Turn = require('node-turn');
  const secret = randomUUID();
  const turn = new Turn({ listeningPort: port, listeningIps: ['127.0.0.1'], relayIps: ['127.0.0.1'],
      authMech: 'long-term', credentials: {} });
  turn.start();
  if (relay) {
    Object.assign(env, { BACKUP_TURN_URLS: 'turn:127.0.0.1:3478',
      BACKUP_TURN_SECRET: secret });
  }
  const server = spawn(process.execPath, ['server.js'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(() => { throw Error('server exited'); })]);
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM,
      args: ['--allow-loopback-in-peer-connection', '--disable-features=WebRtcHideLocalIpsWithMdns', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    const pages = [];
    const errors = [];
    const url = 'http://127.0.0.1:' + env.PORT + '/r/test-room?debug=1' + (relay ? '&relay=1&transport=udp' : '');
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      pages.push(page);
      page.on('pageerror', e => errors.push(e.message));
      await page.addInitScript(slow => {
        window.offers = 0;
        const Socket = window.WebSocket;
        window.WebSocket = class extends Socket {
          constructor(...args) { super(...args); window.testSocket = this; }
          send(raw) {
            const data = JSON.parse(raw).data;
            if (data?.sdp?.type === 'offer') window.offers++;
            if (slow && data?.candidate) return setTimeout(() => {
              if (this.readyState === 1) super.send(raw);
            }, 8200);
            super.send(raw);
          }
        };
      }, relay);
      await page.route('**/ice', async route => {
        const response = await route.fetch();
        const json = await response.json();
        assert.equal(json.turn, relay);
        assert(!JSON.stringify(json).includes(secret));
        // Replace public STUN with the local fixture. Emulate coturn's REST verifier.
        json.iceServers = json.iceServers.filter(server => server.username);
        for (const server of json.iceServers) {
          const password = require('node:crypto').createHmac('sha1', secret).update(server.username).digest('base64');
          turn.addUser(server.username, password);
        }
        json.iceServers.push({ urls: 'stun:127.0.0.1:' + port });
        await route.fulfill({ json });
      });
      await page.goto(url);
      await page.fill('#name', 'Device ' + width);
      await page.click('#goBtn');
      await page.waitForSelector('#room', { timeout: 5000 });
    }
    const status = '.slot:not(.empty):not([data-key="me"]) .st';
    async function check() {
      for (const page of pages) {
        const label = page.locator(status);
        try {
          await page.waitForFunction(selector => /connected\/\S+.*audio[1-9]/.test(document.querySelector(selector)?.textContent), status, {timeout: 22000});
        } finally { console.log(await label.allTextContents(), errors); }
        if (relay) assert.match(await label.innerText(), /relay\/relay/);
        else assert.doesNotMatch(await label.innerText(), /relay/);
        assert(await label.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      }
      assert.deepEqual(errors, []);
    }
    await check();
    assert.equal(await pages[1].evaluate(() => window.offers), 1);
    await pages[0].click('#muteBtn');
    await pages[0].evaluate(() => window.testSocket.close());
    await pages[0].getByText('Восстанавливаем соединение…').waitFor({timeout:3000});
    await pages[1].waitForFunction(selector => document.querySelector(selector)?.textContent.includes('Микрофон выключен'), status, {timeout:8000});
    await pages[0].click('#muteBtn');
    await check();
  } finally {
    // Stop media before closing the UDP socket used by node-turn.
    try { await browser?.close(); } finally { turn?.stop(); server.kill(); }
  }
}
run().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
