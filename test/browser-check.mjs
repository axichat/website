import { checkStorage } from "./storage.browser.mjs";
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { startFixtures } from './browser-fixtures.mjs';
import { checkSignupUsernames } from './signup-username.browser.mjs';
import { checkSiteHeader } from './site-header.browser.mjs';

const origin = process.env.AXI_BROWSER_ORIGIN || 'http://127.0.0.1:5174';
const endpoint = process.env.AXI_CDP_ENDPOINT || 'http://127.0.0.1:9223';
const metadata = await (await fetch(`${endpoint}/json/version`)).json();
if (process.env.AXI_CDP_BROWSER_ID) assert(metadata.webSocketDebuggerUrl.endsWith(process.env.AXI_CDP_BROWSER_ID), 'Must use the disposable browser launched for this test');
const target = await (await fetch(`${endpoint}/json/new?about:blank`, { method: 'PUT' })).json();
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
let id = 0;
const pending = new Map();
const events = new Map();
const networkFailures = [];
socket.addEventListener('message', event => {
  const packet = JSON.parse(event.data);
  if (packet.id) {
    const item = pending.get(packet.id); if (!item) return;
    clearTimeout(item.timer); pending.delete(packet.id);
    if (packet.error) item.reject(new Error(packet.error.message)); else item.resolve(packet.result);
  } else events.get(packet.method)?.(packet.params);
});
function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    const requestId = ++id;
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`Browser command timed out: ${method}`)); }, 15000);
    pending.set(requestId, { resolve, reject, timer }); socket.send(JSON.stringify({ id: requestId, method, params }));
  });
}
async function evaluate(expression) {
  const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + ': ' + result.exceptionDetails.exception?.description);
  return result.result.value;
}
async function wait(expression, attempts = 60) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (await evaluate(expression)) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Browser assertion timed out: ${expression}`);
}
const fixtures = await startFixtures(origin);
let assertions = 0;
let maintenanceActive = false;
const assertPage = async expression => { assert(await evaluate(expression), expression); assertions++; };
async function fill(selector, value) { await evaluate(`{const e=document.querySelector(${JSON.stringify(selector)}); e.value=${JSON.stringify(value)}; e.dispatchEvent(new Event('input',{bubbles:true}));}`); }
async function click(selector) { await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`); }
async function credentials(username, form = 'account') {
  await fill(`#${form}-username`, username); await fill(`#${form}-password`, fixtures.fixturePassword);
}
async function go(path, scriptsEnabled = true, expectedPath = new URL(path, origin).pathname) {
  if (scriptsEnabled) expectedPath = ({'/recovery/':'/account/security/','/storage/':'/account/storage/'})[expectedPath] || expectedPath;
  await cdp('Page.navigate', { url: `${origin}${path}` });
  await wait(`location.pathname === ${JSON.stringify(expectedPath)} && document.readyState !== "loading" && ${scriptsEnabled ? "document.querySelector('[data-theme-toggle]')?.hasAttribute('hidden') === false" : "true"}`);
}
await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
events.set('Network.loadingFailed', failure => networkFailures.push({ error: failure.errorText, cors: failure.corsErrorStatus }));
await cdp('Emulation.setLocaleOverride', { locale: 'en-US' });
await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/config.js' }, { urlPattern: 'https://challenges.cloudflare.com/turnstile/v0/api.js*' }, { urlPattern: 'https://api.pwnedpasswords.com/*' }, { urlPattern: 'https://api.github.com/repos/axichat/axichat*' }, { urlPattern: 'https://status.axi.chat/index.json' }] });
let serveFeaturedRelease = false;
events.set('Fetch.requestPaused', ({ requestId, request }) => {
  let body;
  if (new URL(request.url).pathname.endsWith('/config.js')) body = `window.AXI_CONFIG = ${JSON.stringify({ backendBaseUrl: fixtures.url, accountDomain: 'axi.im', environment: 'sandbox', turnstileSiteKey: '0x4AAAAAADehgiH6s4PnL66Z' })};`;
  else if (request.url.startsWith('https://challenges.cloudflare.com/turnstile/v0/api.js')) body = 'window.turnstile = {render: (_, options) => {window.challengeOptions = options; return "fixture";}};';
  else if (request.url === 'https://api.github.com/repos/axichat/axichat') body = JSON.stringify({ stargazers_count: 4321 });
  else if (request.url.includes('api.pwnedpasswords.com')) body = '';
  else if (request.url === 'https://status.axi.chat/index.json') body = JSON.stringify({
    data: { type: 'status_page', relationships: { resources: { data: [{ type: 'status_page_resource', id: 'mail' }] }, status_reports: { data: maintenanceActive ? [{ type: 'status_report', id: 'maintenance' }] : [] } } },
    included: [{ type: 'status_page_resource', id: 'mail', attributes: { public_name: 'axi.im' } }, ...(maintenanceActive ? [{ type: 'status_report', id: 'maintenance', attributes: { report_type: 'maintenance', starts_at: new Date(Date.now() - 1000).toISOString(), ends_at: new Date(Date.now() + 60000).toISOString(), affected_resources: [{ status_page_resource_id: 'mail' }] } }] : [])],
  });
  else {
    const release = (version, names) => ({
      tag_name: version,
      published_at: "2026-12-22T04:05:16Z",
      zipball_url: 'https://api.github.com/repos/axichat/axichat/zipball/' + version,
      tarball_url: 'https://api.github.com/repos/axichat/axichat/tarball/' + version,
      assets: names.map(name => ({
        name, browser_download_url: 'https://github.com/axichat/axichat/releases/download/' + version + '/' + name,
      })),
    });
    body = JSON.stringify(serveFeaturedRelease ? [release('v0.9.0', [])] : [
      { ...release('v1.2.0', ['app-production-release.apk']),
        body: 'Release highlights\r\n- First update\r\n- Second update\r\n- Third update\r\n- Fourth **update**' },
      release('v1.1.0', ['axichat-macos.dmg', 'axichat-macos.dmg.sha256']),
      release('v1.0.0', ['axichat-windows-setup.exe', 'axichat-linux-amd64.deb', 'axichat-linux-amd64.deb.sha256', 'axichat-x86_64.AppImage', 'axichat-linux.tar.gz']),
    ]);
  }
  void cdp('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: new URL(request.url).pathname.endsWith('.js') ? 'application/javascript' : 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body: Buffer.from(body).toString('base64') });
});
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `window.turnstile={render:(element,options)=>{queueMicrotask(()=>options.callback('local-fixture-only'));return 'fixture-widget';},remove:()=>{},reset:()=>{}};` });

async function verifyTurnstile() {
  await go('/turnstile/', false);
  await wait('window.challengeOptions');
  await assertPage('challengeOptions.action === "signup" && challengeOptions["response-field"] === false && challengeOptions.sitekey === AXI_CONFIG.turnstileSiteKey');
  await assertPage('!document.querySelector("header, footer, input, form, a, iframe")');
  await evaluate(`challengeOptions.callback("local-fixture-only");
    window.messages = [];
    window.flutter_inappwebview = {callHandler: async (...args) => messages.push(args)};
    window.dispatchEvent(new Event("flutterInAppWebViewPlatformReady"));`);
  await assertPage('messages.length === 1 && messages[0][0] === "axichatTurnstile" && messages[0][1].status === "verified" && messages[0][1].token === "local-fixture-only"');
  await evaluate('challengeOptions["expired-callback"](); challengeOptions.callback("stale");');
  await assertPage('messages.length === 2 && messages[1][1].status === "expired" && !("token" in messages[1][1])');
  await assertPage('!document.querySelector("#retry").hidden && !document.body.innerHTML.includes("local-fixture-only")');
  await click('#retry');
  await wait('window.challengeOptions && !window.messages');
  await evaluate('window.messages = []; window.flutter_inappwebview = {callHandler: async (_, event) => messages.push(event)}; challengeOptions["error-callback"]();');
  await assertPage('messages.length === 1 && messages[0].status === "error" && !document.querySelector("#retry").hidden');
  console.log('Verified embedded signup challenge, delayed bridge, expiry, retry, and failure.');
}

async function verifyAccount() {
  const logins = () => fixtures.calls.filter(c=>c.path==='/api/account/login').length;
  const capabilities = () => fixtures.publicCalls.filter(p=>p==='/api/recovery/capabilities').length;
  const signIn = async name => {
    await credentials(name);
    await click('#login-form button[type=submit]');
    await wait('!document.querySelector("#account-nav").hidden');
    await assertPage('document.querySelectorAll("input[data-password-field]").length===1 && !document.querySelector("#account-password").value');
  };
  const open = async action => {
    await wait('document.getElementById('+JSON.stringify(action)+').offsetHeight && !document.getElementById('+JSON.stringify(action)+').disabled');
    await click('#'+action);
    await assertPage('!document.querySelector("#recovery-back").hidden && document.activeElement.id==="credentials-title"');
  };
  const start = async method => {
    await open(method+'-start');
    if (method==='email') await fill('#recovery-email','synthetic@example.test');
    await click('#recovery-form button[type=submit]');
    await wait('!document.querySelector("#challenge-panel").hidden');
    await assertPage('!document.querySelector("#recovery-email").value && !document.querySelector("#challenge-form input[type=password]")');
  };
  const confirm = async (code='000123') => {
    await fill('#verification-code',code);
    await click('#challenge-form button[type=submit]');
  };
  const methods = async () => wait('!history.state?.recoveryEdit && document.querySelector("#recovery-status").offsetHeight');
  const storage = '#account-nav a[href="/account/storage/"]';
  const security = '#account-nav a[href="/account/security/"]';
  const mailbox = async () => wait('document.querySelector("#messages tr")?.offsetHeight && !document.querySelector("#workspace").disabled');
  const john = logins(), reads = capabilities();
  await go('/register/'); await go('/recovery/');
  for (const path of ['/account/storage/', '/account/security/']) {
    const previous = await evaluate('performance.timeOrigin');
    const link = 'footer a[href="' + path + '"]';
    await evaluate(`document.querySelector('${link}').scrollIntoView({behavior:"instant"})`);
    await click(link);
    await wait(`location.pathname === "${path}" && document.querySelector("#account-username:enabled")`);
    await assertPage(`performance.timeOrigin !== ${previous} && scrollY === 0 && document.querySelector("#login").offsetHeight > 0`);
  }
  await assertPage('location.pathname==="/account/security/" && !document.querySelector("#recovery-status").offsetHeight && !document.querySelector("#account-nav").offsetHeight && !document.querySelector("script[src*=cloudflare]")');
  assert.equal(logins(),john); assert.equal(reads,capabilities());
  await credentials('bad-login'); await fill('#account-password','wrong-fixture');
  await click('#login-form button[type=submit]');
  await wait('document.querySelector("#login-status").textContent.includes("not accepted")');
  await assertPage('!document.querySelector("#account-password").value && !document.querySelector("#address").textContent');
  fixtures.failNextRecoveryStatus(1);
  await credentials('temporary');
  await click('#login-form button[type=submit]');
  await wait('document.querySelector("#login-status").textContent.includes("Too many requests")');
  await assertPage('document.querySelector("#login-form button[type=submit]").disabled && !document.querySelector("#account-password").value');
  await wait('!document.querySelector("#login-form button[type=submit]").disabled');
  fixtures.stallNextRecoveryRead('capabilities');
  await signIn('slowcaps');
  await wait('document.querySelector("#capabilities-message").textContent.includes("Loading")');
  await assertPage('document.querySelector("#status-email").textContent.includes("***") && document.querySelector("#email-start").disabled');
  await click('#sign-out');
  await assertPage('!document.querySelector("#status-email").textContent && !document.querySelector("#capabilities-message").textContent');
  const before=logins();
  await signIn('+001Alice@AXI.IM');
  await assertPage('document.querySelector("#account-nav a:last-child").getBoundingClientRect().left > document.querySelector("#account-nav a:first-child").getBoundingClientRect().right+12');
  await wait('document.querySelector("#email-start").offsetHeight');
  await assertPage('document.querySelector("#address").textContent==="+001alice@axi.im" && document.querySelector("#status-email").textContent==="o***@example.net"');
  for (const width of [375,1280]) {
    await cdp('Emulation.setDeviceMetricsOverride',{width,height:width===375?667:760,deviceScaleFactor:1,mobile:width===375});
    for(const method of ['email','totp']) for(const stage of ['edit','verify']) for(const back of [false,true]){
      if(stage==='edit') await open(method+'-start'); else await start(method);
      if(stage==='verify') await assertPage(`document.querySelector("#replacement-note").hidden === ${method==='totp'}`);
      if (method==='totp' && stage==='verify') await assertPage('document.querySelector("#totp-qr svg") && document.querySelector("#totp-secret").textContent');
      if(stage==='verify') await fill('#verification-code','000123');
      const total=fixtures.calls.length;
      const pos=await evaluate('(()=>{const b=document.querySelector("#recovery-back"),r=b.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return r.top>=document.querySelector(".site-header").getBoundingClientRect().bottom && r.bottom<=innerHeight && document.elementFromPoint(x,y)===b && {x,y}})()');
      assert(pos,"Back to methods visible above fold");
      if(back) await evaluate('history.back()');
      else for (const type of ['mousePressed','mouseReleased']) await cdp('Input.dispatchMouseEvent',{type,...pos,button:'left',clickCount:1});
      await methods();
      await assertPage('location.pathname==="/account/security/" && !document.querySelector("#totp-secret").textContent && !document.querySelector("#totp-qr svg") && !document.querySelector("#verification-code").value && !document.querySelector("#recovery-email").value && document.activeElement.id==="'+method+'-start"');
      assert.equal(fixtures.calls.length,total);
    }
  }
  await start('email');
  await confirm('123456');
  await wait('document.querySelector("#recovery-message").textContent.includes("incorrect")');
  await assertPage('document.activeElement.id==="verification-code" && !document.querySelector("#verification-code").value');
  await confirm();await methods();
  await assertPage('document.querySelector("#status-email").textContent==="n***@example.net"');
  await start('totp'); await confirm(); await methods();
  await assertPage('document.querySelector("#status-totp").textContent==="Enabled"');
  await click(storage);await mailbox();
  await click('#messages input');await click('#review');
  await wait('document.querySelector("#preview tr")?.offsetHeight');
  await fill('#count','1');await click(security);
  await methods();
  await assertPage('!document.querySelector("#count").value && !document.querySelector("#preview").children.length && !document.querySelector("#storage-panel").offsetHeight');
  await evaluate('history.back()');await mailbox();
  await assertPage('!location.hash && document.querySelector("#review-panel").hidden && document.querySelector("#messages input").checked');
  await evaluate('history.forward()');await methods();
  for(const method of ['email','totp']) {
    await open(method+'-remove');
    const count=fixtures.calls.length;
    await click('#recovery-form button[type=submit]');
    assert.equal(count,fixtures.calls.length);
    await click('#removal-confirm');await evaluate("history.back()");await methods();
    await open(method+'-remove');await assertPage('!document.querySelector("#removal-confirm").checked');
    await click('#removal-confirm');await click('#recovery-form button[type=submit]');await methods();
    await assertPage('document.querySelector("#status-'+method+'").textContent==="Not configured"');
  }
  assert.equal(logins(),before+1);
  await start('totp');await click(storage);await mailbox();
  await assertPage('!document.querySelector("#totp-secret").textContent && !document.querySelector("#totp-qr svg")');
  await click('#sign-out');
  await assertPage('!document.querySelector("#address").textContent && !document.querySelector("#messages").children.length && !document.querySelector("#status-email").textContent && !document.querySelector("#status-totp").textContent');
  await go('/account/');
  for (const [name,link] of [['securityonly',storage],['mailonly',security]]) {
    await signIn(name);
    if(name==='securityonly') await methods(); else await mailbox();
    const count=fixtures.calls.length;
    await click(link);await wait('document.querySelector("#unavailable").offsetHeight');
    assert.equal(count,fixtures.calls.length);
    await click(name==='securityonly'?security:storage);
    if(name==='securityonly') await methods(); else await mailbox();
    await click('#sign-out');
    await go('/account/');
  }
  await go('/storage/'); await signIn('both');await mailbox();
  await assertPage('location.pathname==="/account/storage/"');
  await click('footer a[href="/account/security/"]');await methods();await start('totp');
  await evaluate(`window.now = Date.now; window.elapsed = 0; Date.now = () => now() + elapsed;
    Object.defineProperty(document,"hidden",{configurable:true,value:true});
    document.dispatchEvent(new Event("visibilitychange"));
    elapsed = 120000; delete document.hidden; document.dispatchEvent(new Event("visibilitychange"))`);
  await assertPage('document.querySelector("#login").hidden && !!document.querySelector("#totp-qr svg")');
  await evaluate('elapsed = 590000; document.dispatchEvent(new Event("pointerdown")); elapsed = 600001; document.dispatchEvent(new Event("visibilitychange")); elapsed = 0; performance.clearResourceTimings()');
  await assertPage('!document.querySelector("#login").hidden && !document.querySelector("#status-email").textContent && !document.querySelector("#messages").rows.length && !document.querySelector("#totp-qr svg")');
  await signIn('rolling');
  await start('totp');
  const interact = async () => {
    for (const type of ['keyDown','keyUp']) await cdp('Input.dispatchKeyEvent',{type,key:'Shift',code:'ShiftLeft',windowsVirtualKeyCode:16});
  };
  const activities = 'performance.getEntriesByType("resource").filter(r=>r.name.endsWith("/api/account/activity")).length';
  const initial = await evaluate(activities);
  await evaluate('elapsed = 29000; document.dispatchEvent(new Event("pointerdown"))');
  for (let i=0; i<5; i++) await interact();
  await assertPage(activities+'==='+initial);
  await wait(activities+'==='+(initial+1));
  for (let i=2; i<=5; i++) {
    await evaluate('elapsed += 300000; document.dispatchEvent(new Event("visibilitychange"))');
    await assertPage(activities+'==='+(initial+i-1)+' && document.querySelector("#login").hidden');
    await interact();
    await wait(activities+'==='+(initial+i));
  }
  await methods();
  await assertPage('document.querySelector("#recovery-message").textContent.includes("expired") && !document.querySelector("#totp-qr svg") && !document.querySelector("#totp-secret").textContent');
  fixtures.revokeStorageSessions();
  await evaluate('elapsed += 31000');
  await interact();
  await wait('document.querySelector("#login-status").textContent.includes("session ended")');
  await assertPage('!document.querySelector("#address").textContent && !document.querySelector("#status-email").textContent');
  await evaluate('Date.now = now');
  await signIn('fresh');await start('email');fixtures.revokeStorageSessions();await confirm();
  await wait('document.querySelector("#login-status").textContent.includes("session ended")');
  await assertPage('!document.querySelector("#address").textContent && !document.querySelector("#status-email").textContent');
  await signIn('expired');await start('email');await confirm();await methods();
  await assertPage('document.querySelector("#recovery-message").textContent.includes("expired")');
  await click('#sign-out');
  for(const user of ['pending','interrupted'])for(const action of ['confirm','remove']){
    await signIn(user);
    if(action==='confirm') {await start('email');await confirm()}
    else {await open('email-remove');await click('#removal-confirm');await click('#recovery-form button[type=submit]')}
    if(user==='pending')await click('#recovery-back');
    await wait('document.querySelector("#login-status").textContent.includes("before trying again")');
    await assertPage('!document.querySelector("#totp-qr svg") && !document.querySelector("#address").textContent');
  }
  fixtures.failNextRecoveryCapabilities(1);
  await signIn('recoverable');await wait('document.querySelector("#capabilities-retry").offsetHeight');
  const attempts=logins();
  await assertPage('document.querySelector("#status-email").offsetHeight && document.querySelector("#email-start").disabled');
  await wait('!document.querySelector("#capabilities-retry").disabled');await click('#capabilities-retry');await open('email-start');
  assert.equal(logins(),attempts);
  await evaluate('location.reload()');await wait('document.querySelector("#account-username")?.offsetHeight');
  await assertPage('!document.querySelector("#account-username").value && !document.querySelector("#address").textContent');
  assert.equal(logins(),attempts);
  assert(!fixtures.calls.some(c=>c.path.startsWith('/api/storage/')||c.path.startsWith('/api/recovery/')));
  assert(fixtures.calls.filter(c=>c.path.startsWith('/api/account/')&&!c.path.endsWith('/login')).every(c=>!('password' in c.data || 'username' in c.data || 'xmpp_password' in c.data)));
  console.log("Account switching, recovery, expiry and access fixtures passed.");
}

async function verifyWebsite() {
  await go('/404.html');
  await evaluate('localStorage.removeItem("axichat.platform-releases.v1")');
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await go('/');
  await wait('document.querySelector(".hero-media img")?.naturalWidth && !document.querySelector("#hero-video-play").hidden && getComputedStyle(document.querySelector("#hero-video")).opacity === "0"');
  await assertPage(`(() => {
    const video = document.querySelector('#hero-video');
    const still = document.querySelector('.hero-media img');
    return video.paused && video.currentTime === 0 && !video.controls &&
      still.currentSrc === video.poster && still.offsetWidth === video.offsetWidth && still.offsetHeight === video.offsetHeight;
  })()`);
  await assertPage(`(async () => {
    const video = document.querySelector('#hero-video');
    const button = document.querySelector('#hero-video-play');
    let fail;
    video.play = () => new Promise((_, reject) => { fail = reject; });
    button.focus({ preventScroll: true });
    button.click();
    const buffering = video.controls && button.hidden && document.activeElement === video;
    fail(new DOMException('Playback failed', 'NotSupportedError'));
    await Promise.resolve();
    delete video.play;
    return buffering && video.controls && button.hidden;
  })()`);
  await wait('getComputedStyle(document.querySelector("#hero-video")).opacity === "1"');
  await cdp('Emulation.setEmulatedMedia', { features: [] });
  await wait('document.querySelector("#latest-version").textContent === "v1.2.0"');
  await assertPage('document.querySelector(".hero-release-heading").textContent === "What\'s new in v1.2.0, released 22 Dec 2026" && document.querySelector(".hero-preview li:last-child").textContent === "Third update…"');
  await assertPage('document.querySelector(".hero-preview").offsetHeight > 0 && document.querySelectorAll(".hero-preview li").length === 3');
  await click('.hero-release summary');
  await assertPage('document.querySelector(".hero-release").open && !document.querySelector(".hero-preview").offsetHeight');
  await assertPage('document.querySelector(".hero-release li:last-child").textContent === "Fourth update" && document.querySelector("#release-link").href.endsWith("/tag/v1.2.0")');
  await click('.hero-release summary');
  await assertPage('!document.querySelector(".hero-release").open && document.querySelector(".hero-preview").offsetHeight > 0');
  await evaluate(`localStorage.setItem('axichat.platform-releases.v1', JSON.stringify({
    fetchedAt: 0, release: { tag_name: 'v1.2.0', body: '- Outdated notes', assets: [] }
  }))`);
  await go('/');
  await wait('document.querySelector(".hero-preview li:last-child")?.textContent === "Third update…"');
  await assertPage('document.querySelector(".hero-macos-download").href.endsWith("/v1.1.0/axichat-macos.dmg")');
  await assertPage('document.querySelector("[data-linux-download]").href.endsWith("/v1.0.0/axichat-x86_64.AppImage")');
  await assertPage('document.querySelector("#hero-windows-download").href.endsWith("/v1.0.0/axichat-windows-setup.exe")');
  serveFeaturedRelease = true;
  await evaluate('localStorage.removeItem("axichat.platform-releases.v1")');
  await go('/');
  const refreshed = 'JSON.parse(localStorage.getItem("axichat.platform-releases.v1"))?.release.tag_name === "v0.9.0"';
  const lists = 'Array.from(document.querySelectorAll(".hero-updates-list"), list => list.innerHTML)';
  await wait(refreshed);
  const featured = await evaluate(lists);
  await assertPage('document.querySelectorAll(".hero-preview li").length === 3 && !!document.querySelector(".hero-release li strong")');
  await evaluate(`localStorage.setItem('axichat.platform-releases.v1', JSON.stringify({
    fetchedAt: 0, release: { tag_name: 'v0.8.9', body: '- Previous release', assets: [] }
  }))`);
  await go('/');
  await wait(refreshed);
  assert.deepEqual(await evaluate(lists), featured, 'Refreshing an old cache must restore both featured lists');
  serveFeaturedRelease = false;
  await evaluate('localStorage.removeItem("axichat.platform-releases.v1")');
  const siteFont = await evaluate('getComputedStyle(document.body).fontFamily');
  if (!process.argv.includes('--account-flows')) await checkSiteHeader({ cdp, evaluate, wait, go, assertPage });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  fixtures.setStarsAvailable(false);
  await evaluate('localStorage.removeItem("axichat.github-stars.v1")');
  await go('/');
  await wait('document.querySelector("#github-star-count-value").textContent === "4.3K"');
  fixtures.setStarsAvailable(true);
  await evaluate('localStorage.removeItem("axichat.github-stars.v1")');
  await evaluate('localStorage.removeItem("axichat.platform-releases.v1")');
  await go('/downloads/');
  await wait('document.querySelector("#release-meta strong").textContent === "v1.2.0"');
  await assertPage('document.querySelector(".primary-download-button.apple").href.endsWith("/v1.1.0/axichat-macos.dmg")');
  await wait('document.querySelector("#primary-windows-download").href.endsWith("/v1.0.0/axichat-windows-setup.exe")');
  await assertPage(`document.querySelector('#downloads-root a[href$="axichat-macos.dmg.sha256"]')`);
  await assertPage('document.querySelector("[data-linux-download]").href.endsWith("/v1.0.0/axichat-x86_64.AppImage")');
  for (const file of ['axichat-linux-amd64.deb', 'axichat-linux.tar.gz', 'axichat-linux-amd64.deb.sha256', 'axichat-x86_64.AppImage']) {
    await assertPage(`document.querySelector('#downloads-root a[href$="/v1.0.0/${file}"]')`);
  }
  for (const policy of ['terms', 'privacy']) {
    await go('/' + policy + '/');
    await assertPage(`document.querySelector('main a[href^="/axichat_${policy}.pdf?v="]')`);
  }
  for (const path of ['plans', 'billing', 'pricing']) {
    for (const suffix of ['', '/', '/index.html']) {
      await go('/' + path + suffix + '?checkout=success&customer_id=unused', true, '/');
      await assertPage('!location.search && !location.hash && !!document.querySelector(".hero-section")');
    }
  }
  await verifyAccount();
  await go('/register/'); await wait('document.documentElement.hasAttribute("data-registration-ready")');
  await fill('#signup-localpart', '+000123'); await fill('#signup-password', fixtures.fixturePassword); await fill('#signup-password-confirm', fixtures.fixturePassword);
  await click('[data-password-toggle="signup-password"]');
  await assertPage('document.querySelector("#signup-password").type === "text" && document.querySelector(\'[data-password-toggle="signup-password"]\').getAttribute("aria-label") === "Hide password"');
  await click('#signup-submit'); await wait('document.querySelector("#signup-error").textContent.includes("temporarily unavailable")');
  await click('#signup-submit'); await wait('document.querySelector("[data-completion-downloads]")');
  const signups = fixtures.calls.filter(call => call.path === '/api/signup'); assert.equal(signups.length, 2); assert.equal(signups[0].key, signups[1].key);
  await assertPage('document.querySelector("#signup-password").value === "" && document.querySelector("#signup-password-confirm").value === "" && !document.body.textContent.includes("Expires in")');
  await assertPage('document.querySelector("#signup-password").type === "password" && document.querySelector(\'[data-password-toggle="signup-password"]\').getAttribute("aria-label") === "Show password"');
  await wait('document.querySelector(".hero-macos-download")?.href.endsWith("/v1.1.0/axichat-macos.dmg")');
  await assertPage('document.querySelector("[data-linux-download]").href.endsWith("/v1.0.0/axichat-x86_64.AppImage")');
  await assertPage('document.querySelector("#hero-windows-download").href.endsWith("/v1.0.0/axichat-windows-setup.exe")');
  await assertPage('!document.querySelector("[data-continue-free]") && !document.querySelector("[data-completion-downloads]").hidden && document.querySelectorAll(".signup-completion > section").length === 2');
  await assertPage('Array.from(document.querySelectorAll(".completion-step")).map(section=>section.getAttribute("aria-labelledby")).join(",") === "completion-recovery-title,completion-downloads-title" && !document.querySelector(".completion-step-note")');
  await assertPage('document.querySelector(".completion-help").textContent.includes("We recommend setting up each available recovery method") && document.querySelector(".completion-summary").textContent.includes("sending from linked email accounts")');
  await assertPage('location.pathname === "/register/" && document.querySelector("#register-title").textContent === "Account ready" && !document.querySelector("[data-completion-downloads]").hidden');
  await assertPage(`document.querySelector('[data-completion-downloads] a[href="/downloads/"][target="_blank"][rel~="noopener"]')`);
  await assertPage(`!document.querySelector("#login-form, #recovery-form") && !!document.querySelector('.completion-recovery a[href="/account/security/"][target="_blank"][rel~="noopener"]')`);
  await assertPage('document.querySelector("#alt-view").textContent.includes("Always check your spam folder for emails from Axichat.")');
  for (const [width, theme] of [[320, 'light'], [390, 'dark'], [768, 'light'], [1440, 'light'], [1440, 'dark']]) {
    await cdp('Emulation.setDeviceMetricsOverride', {width,height:1000,deviceScaleFactor:1,mobile:width<500});
    await evaluate(`if(document.documentElement.dataset.theme!==${JSON.stringify(theme)})document.querySelector('[data-theme-toggle]').click()`);
    await new Promise(resolve=>setTimeout(resolve,400));
    await assertPage('document.documentElement.scrollWidth <= innerWidth && document.querySelector("[data-completion-downloads]").getBoundingClientRect().width <= 672');
    await assertPage('Array.from(document.querySelectorAll(".signup-completion > section")).every(section=>section.getBoundingClientRect().height > 0)');
    for (const id of ['completion-recovery-title','completion-downloads-title']) {
      await click(`.completion-step-links a[href="#${id}"]`);
      await wait(`location.hash === '#${id}' && document.getElementById('${id}').getBoundingClientRect().top >= document.querySelector('.site-header').getBoundingClientRect().bottom && document.getElementById('${id}').getBoundingClientRect().bottom < innerHeight`);
      await assertPage(`document.activeElement.id === '${id}'`);
    }
    await assertPage(`(() => {
      const bounds=selector=>document.querySelector(selector).getBoundingClientRect();
      const column=bounds('#register-heading');
      const aligned=['[data-completion-downloads]','.completion-recovery'];
      return aligned.every(selector=>Math.abs(bounds(selector).left-column.left)<1&&Math.abs(bounds(selector).width-column.width)<1)
        && Math.abs(bounds('.app-store-download').left-column.left)<1
        && Math.abs(bounds('[data-completion-downloads]').width-Math.min(672,innerWidth-40))<1
        && ['#completion-downloads-title','#completion-recovery-title'].every(selector=>Math.abs(bounds(selector).left-column.left)<1)
        && parseFloat(getComputedStyle(document.querySelector('#register-title')).fontSize)>parseFloat(getComputedStyle(document.querySelector('#completion-recovery-title')).fontSize)
        && ['#completion-downloads-title','#completion-recovery-title'].every(selector=>getComputedStyle(document.querySelector(selector)).fontFamily===getComputedStyle(document.querySelector('#register-title')).fontFamily);
    })()`);
    await evaluate('window.scrollTo({top:0,behavior:"instant"})');
    const shot=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});
    await writeFile(`.ui-review/signup-fixture-${width}-${theme}.png`,Buffer.from(shot.data,'base64'));
  }
  await go('/register/'); await wait('document.documentElement.hasAttribute("data-registration-ready")');
  await fill('#signup-localpart', '+000456'); await fill('#signup-password', fixtures.fixturePassword); await fill('#signup-password-confirm', fixtures.fixturePassword);
  await click('#signup-submit'); await wait('document.querySelector("#signup-error").textContent.includes("temporarily unavailable")');
  await fill('#signup-localpart', '+000789'); await click('#signup-submit'); await wait('document.querySelector("[data-completion-downloads]")');
  const changed = fixtures.calls.filter(call => call.path === '/api/signup').slice(-2);
  assert.notEqual(changed[0].key, changed[1].key);
  const received = fixtures.holdSignup('+000999');
  await go('/register/'); await wait('document.documentElement.hasAttribute("data-registration-ready")');
  await fill('#signup-localpart', '+000999'); await fill('#signup-password', fixtures.fixturePassword); await fill('#signup-password-confirm', fixtures.fixturePassword);
  await click('#signup-submit'); await Promise.race([received, new Promise((_resolve, reject) => setTimeout(() => reject(new Error('Fixture signup was not received')), 10000))]);
  maintenanceActive = true; await evaluate('window.dispatchEvent(new Event("online"))');
  await wait('!document.querySelector("#maintenance-notice").hidden');
  fixtures.releaseSignup();
  await wait('document.querySelector("#signup-error").textContent.includes("Credentials were cleared")');
  await assertPage('document.querySelector("#signup-password").value === "" && document.querySelector("#signup-password-confirm").value === ""');
  maintenanceActive = false; await evaluate('window.dispatchEvent(new Event("online"))');
  await wait('document.querySelector("#maintenance-notice").hidden');
  await fill('#signup-password', fixtures.fixturePassword); await fill('#signup-password-confirm', fixtures.fixturePassword); await click('#signup-submit');
  await wait('document.querySelector("[data-completion-downloads]")');
  const maintenanceAttempts = fixtures.calls.filter(call => call.path === '/api/signup' && call.data.localpart === '+000999');
  assert.equal(maintenanceAttempts.length, 2); assert.notEqual(maintenanceAttempts[0].key, maintenanceAttempts[1].key);
  await assertPage('!Object.keys(localStorage).some(key => /password|token|secret|credential|session/i.test(key))');


  for (const page of ['downloads', 'donate', 'recovery', 'register', 'terms', 'privacy']) for (const width of [320, 390, 768, 1024, 1440]) for (const theme of ['light', 'dark']) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 500 });
    await go(`/${page}/`);
    await evaluate(`if (document.documentElement.dataset.theme !== '${theme}') document.querySelector('[data-theme-toggle]').click()`);
    await evaluate('document.fonts.ready');
    await assertPage('document.documentElement.scrollWidth <= innerWidth');
    await assertPage('!document.querySelector("#billing-checkout") && !document.querySelector("[data-package-price]")');
    await assertPage(`document.querySelector('iframe[data-status-badge]').src.endsWith('?theme=${theme}') && !document.querySelector('.footer-status-link')`);
  }
  await cdp('Emulation.setScriptExecutionDisabled', { value: true });
  for (const page of ['account/security', 'register']) {
    await go(`/${page}/`, false);
    await assertPage('Array.from(document.querySelectorAll("input[autocomplete=username], input[type=password], input[name=code], button[type=submit]")).every(element => element.matches(":disabled"))');
    await assertPage('Array.from(document.forms).every(form => form.method === "post")');
    await assertPage('!document.querySelector("#billing-checkout") && !document.querySelector("[data-package-price]")');
  }
  await cdp('Emulation.setScriptExecutionDisabled', { value: false });
  assert(![...fixtures.calls.map(call => call.path), ...fixtures.publicCalls].some(path => path.startsWith('/api/billing/')));
  console.log(`Passed ${assertions} browser assertions for signup, recovery, redirects and responsive layouts. Local fixtures only; no live accounts or payments.`);
}

try {
  if (process.argv.includes('--turnstile')) await verifyTurnstile();
  else if (process.argv.includes('--account')) await verifyAccount();
  else if (process.argv.includes('--signup-username')) await checkSignupUsernames({ cdp, evaluate, wait, go, fill, click, assertPage, fixtures });
  else if (process.argv.includes('--header')) await checkSiteHeader({ cdp, evaluate, wait, go, assertPage });
  else {
    await checkStorage({ cdp, evaluate, wait, go, fill, click, assertPage, fixtures, credentials });
    if (!process.argv.includes("--storage")) {
      await verifyTurnstile();
      await verifyWebsite();
    }
  }
} catch (error) {
  console.error('Fixture browser check failed. Network failures:', networkFailures);
  throw error;
} finally {
  await cdp('Fetch.disable'); await fixtures.close(); socket.close();
  await fetch(`${endpoint}/json/close/${target.id}`);
}
