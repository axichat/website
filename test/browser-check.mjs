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
async function wait(expression) {
  for (let attempt = 0; attempt < 60; attempt++) {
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
async function credentials(username, form = 'recovery') {
  await fill(`#${form}-username`, username); await fill(`#${form}-password`, fixtures.fixturePassword);
}
async function go(path, scriptsEnabled = true, expectedPath = new URL(path, origin).pathname) {
  await cdp('Page.navigate', { url: `${origin}${path}` });
  await wait(`location.pathname === ${JSON.stringify(expectedPath)} && document.readyState !== "loading" && ${scriptsEnabled ? "document.querySelector('[data-theme-toggle]')?.hasAttribute('hidden') === false" : "true"}`);
}
async function choose(value) { await click(`#recovery-action input[value="${value}"]`); }
await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
events.set('Network.loadingFailed', failure => networkFailures.push({ error: failure.errorText, cors: failure.corsErrorStatus }));
await cdp('Emulation.setLocaleOverride', { locale: 'en-US' });
await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/config.js' }, { urlPattern: 'https://api.pwnedpasswords.com/*' }, { urlPattern: 'https://api.github.com/repos/axichat/axichat*' }, { urlPattern: 'https://status.axi.chat/index.json' }] });
let serveFeaturedRelease = false;
events.set('Fetch.requestPaused', ({ requestId, request }) => {
  let body;
  if (new URL(request.url).pathname.endsWith('/config.js')) body = `window.AXI_CONFIG = ${JSON.stringify({ backendBaseUrl: fixtures.url, accountDomain: 'axi.im', environment: 'sandbox', turnstileSiteKey: '0x4AAAAAADehgiH6s4PnL66Z' })};`;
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
  void cdp('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: request.url.includes('config.js') ? 'application/javascript' : 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body: Buffer.from(body).toString('base64') });
});
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `window.turnstile={render:(element,options)=>{queueMicrotask(()=>options.callback('local-fixture-only'));return 'fixture-widget';},remove:()=>{},reset:()=>{}};` });

async function verifyWebsite() {
  await go('/404.html');
  await evaluate('localStorage.removeItem("axichat.platform-releases.v1")');
  await go('/');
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
  fixtures.failNextRecoveryCapabilities();
  await go('/recovery/'); await wait('document.querySelector("#capabilities-message")?.textContent.includes("Too many requests")');
  await assertPage('document.querySelector("h1").textContent === "Recovery settings"');
  await assertPage(`getComputedStyle(document.body).fontFamily === ${JSON.stringify(siteFont)}`);
  await assertPage('!document.querySelector("#capabilities-retry").hidden && document.querySelector("#capabilities-retry").matches(":disabled")');
  await credentials('+00123@axi.im', 'recovery');
  await click('#recovery-form button[type="submit"]'); await wait('document.querySelector("#recovery-form").getAttribute("aria-busy") === "false"');
  await assertPage('document.querySelector("#capabilities-retry").matches(":disabled")');
  await wait('!document.querySelector("#capabilities-retry").matches(":disabled")');
  await click('#capabilities-retry'); await wait('document.querySelector(\'#recovery-action input[value="email-start"]\').disabled === false');
  await assertPage('document.querySelector("#capabilities-retry").hidden');
  await assertPage('document.querySelector("#capabilities-message").hidden && !document.querySelector(".page-links") && document.querySelector(\'label[for="recovery-password"]\').textContent === "Password"');
  await credentials('+00123@axi.im', 'recovery');
  await click('[data-password-toggle="recovery-password"]');
  await assertPage('document.querySelector("#recovery-password").type === "text" && document.querySelector("#recovery-username").value === "+00123"');
  await click('#recovery-cancel');
  await assertPage('document.querySelector("#recovery-password").value === "" && document.querySelector("#recovery-password").type === "password"');
  await evaluate('document.querySelector(\'#recovery-action input[value="status"]\').focus()');
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  await assertPage('document.querySelector(\'#recovery-action input[value="email-start"]\').checked && !document.querySelector("#recovery-email-wrap").hidden');
  fixtures.setRecoveryMethods({ email: false, totp: true }); await go('/recovery/');
  await wait('document.querySelector(\'#recovery-action input[value="totp-start"]\')?.disabled === false');
  await assertPage('document.querySelector(\'#recovery-action input[value="status"]\').checked && document.querySelector("#recovery-email-wrap").hidden && document.querySelector(\'#recovery-action input[value="email-start"]\').closest("label").hidden');
  await credentials('+00123@axi.im', 'recovery'); await click('#recovery-form button[type="submit"]');
  await wait('document.querySelector("#recovery-password").value === "" && document.querySelector("#recovery-form").getAttribute("aria-busy") === "false"');
  await assertPage('document.querySelector(\'#recovery-action input[value="email-start"]\').disabled');
  fixtures.setRecoveryMethods({ email: false, totp: false }); await go('/recovery/');
  await wait('document.querySelector("#capabilities-message")?.textContent.includes("No recovery methods")');
  await assertPage('document.querySelectorAll("#recovery-action label:not([hidden])").length === 1');
  fixtures.setRecoveryMethods({ email: true, totp: true }); await go('/recovery/');
  await wait('document.querySelector(\'#recovery-action input[value="email-start"]\')?.disabled === false');
  await credentials('+00123@axi.im', 'recovery'); await click('#recovery-form button[type="submit"]'); await wait('!document.querySelector("#recovery-status").hidden');
  await assertPage('document.querySelector("#status-email").textContent.includes("o***") && document.querySelector("#recovery-password").value === ""');
  await fill('#recovery-username', 'another');
  await assertPage('document.querySelector("#recovery-status").hidden');
  const startChanges = fixtures.calls.length;
  await choose('email-start'); await credentials('+00123@axi.im', 'recovery'); await fill('#recovery-email', 'new@example.net'); await click('#recovery-form button[type="submit"]');
  await wait('!document.querySelector("#challenge-panel").hidden');
  await assertPage('!document.querySelector("#recovery-password").value && !document.querySelector("#challenge-password").value && document.querySelector("#challenge-address").textContent === "+00123@axi.im"');
  await fill('#verification-code', '111111');
  await assertPage('!document.querySelector("#challenge-form").checkValidity()');
  await fill('#challenge-password', fixtures.fixturePassword); await click('[data-password-toggle="challenge-password"]');
  await assertPage('document.querySelector("#challenge-password").type === "text"');
  await click('#challenge-form button[type="submit"]');
  await wait('document.querySelector("#recovery-message").textContent.includes("incorrect")');
  await assertPage('document.querySelector("#challenge-feedback").contains(document.querySelector("#recovery-message")) && document.querySelector("#recovery-message").dataset.tone === "error"');
  await assertPage('!document.querySelector("#challenge-cancel").matches(":disabled") && document.querySelector("#challenge-password").type === "password" && !document.querySelector("#challenge-password").value');
  await assertPage('document.querySelector("#status-email").textContent.includes("o***") && !document.querySelector("#challenge-panel").hidden');
  await fill('#verification-code', '000123'); await fill('#challenge-password', fixtures.fixturePassword); await click('#challenge-form button[type="submit"]'); await wait('document.querySelector("#status-email").textContent.includes("n***")');
  await assertPage('document.querySelector("#challenge-panel").hidden && document.querySelector("#verification-code").value === ""');
  await assertPage('document.activeElement.id === "status-title" && document.querySelector("#recovery-message").textContent.includes("shown below")');
  await choose('totp-start'); await credentials('+00123@axi.im', 'recovery'); await click('#recovery-form button[type="submit"]'); await wait('document.querySelector("#totp-qr svg")');
  await assertPage('document.activeElement.id === "challenge-title" && !document.querySelector("#challenge-cancel").matches(":disabled") && document.querySelector("#recovery-message").hidden');
  await assertPage('document.querySelector("#totp-secret").textContent === "JBSWY3DPEHPK3PXP"');
  await fill('#verification-code', '000123'); await fill('#challenge-password', fixtures.fixturePassword); await click('#challenge-form button[type="submit"]'); await wait('document.querySelector("#status-totp").textContent.includes("enabled")');
  await assertPage('document.querySelector("#totp-secret").textContent === "" && !document.querySelector("#totp-qr svg")');
  await choose('totp-start'); await credentials('+00123@axi.im', 'recovery'); await click('#recovery-form button[type="submit"]'); await wait('document.querySelector("#totp-qr svg")');
  await click('#challenge-cancel');
  await assertPage('document.querySelector("#challenge-panel").hidden && !document.querySelector("#totp-secret").textContent && !document.querySelector("#verification-code").value && document.activeElement.id === "recovery-password"');
  await choose('email-remove'); await credentials('+00123@axi.im', 'recovery');
  await click('#removal-confirm'); await choose('totp-remove');
  await assertPage('!document.querySelector("#removal-confirm").checked');
  await choose('email-remove');
  const removalsBefore = fixtures.calls.filter(call => call.path.endsWith('/remove')).length;
  await click('#recovery-form button[type="submit"]'); await assertPage('!document.querySelector("#removal-confirm").checked');
  assert.equal(fixtures.calls.filter(call => call.path.endsWith('/remove')).length, removalsBefore);
  await click('#removal-confirm'); await click('#recovery-form button[type="submit"]'); await wait('document.querySelector("#status-email").textContent.includes("not configured")');
  await assertPage('document.querySelector("#status-totp").textContent.includes("enabled") && document.activeElement.id === "status-title"');
  assert(!fixtures.calls.slice(startChanges).some(call => call.path === '/api/recovery/status'), 'Updating recovery must not resend the password for status');
  await choose('email-start'); await credentials('expired', 'recovery'); await fill('#recovery-email', 'new@example.net'); await click('#recovery-form button[type="submit"]'); await wait('!document.querySelector("#challenge-panel").hidden');
  await fill('#verification-code', '000123'); await fill('#challenge-password', fixtures.fixturePassword); await click('#challenge-form button[type="submit"]'); await wait('document.querySelector("#recovery-message").textContent.includes("expired")');
  await assertPage('document.querySelector("#challenge-panel").hidden && !document.querySelector("#recovery-form button[type=submit]").disabled');
  await credentials('fresh-proof'); await fill('#recovery-email', 'new@example.net'); await click('#recovery-form button[type=submit]');
  await wait('!document.querySelector("#challenge-panel").hidden');
  await fill('#verification-code', '000123'); await fill('#challenge-password', 'different-fixture-password'); await click('#challenge-form button[type=submit]');
  await wait('document.querySelector("#recovery-message").textContent.includes("not accepted")');
  assert.equal(fixtures.calls.at(-1).data.password, 'different-fixture-password');
  await assertPage('document.querySelector("#challenge-panel").hidden && !document.querySelector("#challenge-address").textContent && !document.querySelector("#challenge-password").value');
  await credentials('ab', 'recovery'); await click('#recovery-cancel'); await assertPage('document.querySelector("#recovery-password").value === ""');

  for (const mutation of ['confirm', 'remove']) {
    await go('/recovery/');
    await wait('document.querySelector(\'#recovery-action input[value="email-start"]\')?.disabled === false');
    await choose(mutation === 'confirm' ? 'email-start' : 'email-remove');
    const username = `legacy-${mutation}`;
    await credentials(username);
    if (mutation === 'confirm') {
      await fill('#recovery-email', 'new@example.net'); await click('#recovery-form button[type=submit]');
      await wait('!document.querySelector("#challenge-panel").hidden');
      await fill('#verification-code', '000123'); await fill('#challenge-password', fixtures.fixturePassword);
    } else await click('#removal-confirm');
    const beforeMutation = fixtures.calls.length;
    await click(mutation === 'confirm' ? '#challenge-form button[type=submit]' : '#recovery-form button[type=submit]');
    const outcome = mutation === 'confirm' ? 'confirmed' : 'removed';
    await wait(`document.querySelector('#recovery-message').textContent.includes('Recovery method ${outcome}. Current settings are unavailable')`);
    assert.deepEqual(fixtures.calls.slice(beforeMutation).map(call => call.path), [`/api/recovery/email/${mutation}`]);
    await assertPage('document.querySelector("#recovery-status").hidden && document.querySelector("#recovery-password").value === "" && document.querySelector("#challenge-panel").hidden');
    fixtures.failNextRecoveryStatus();
    await assertPage('document.querySelector("#recovery-action input[value=status]").checked');
    await credentials(username); await click('#recovery-form button[type=submit]');
    await wait('document.querySelector("#recovery-message").textContent.includes("Too many requests")');
    const requestsBefore = fixtures.calls.length;
    await credentials(username);
    await evaluate('document.querySelector("#recovery-form").requestSubmit()');
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(fixtures.calls.length, requestsBefore, 'The follow-up status retry deadline must block another protected operation'); assertions++;
    await click('#recovery-cancel');
    await assertPage('document.querySelector("#recovery-form button[type=submit]").disabled');
    await wait('!document.querySelector("#recovery-form button[type=submit]").disabled');
    await credentials(username); await click('#recovery-form button[type=submit]');
    await wait('!document.querySelector("#recovery-status").hidden');
    await assertPage(`document.querySelector('#status-email').textContent.includes('${mutation === 'confirm' ? 'n***' : 'not configured'}')`);
  }

  for (const mutation of ['confirm', 'remove']) {
    await choose('status'); await credentials('interrupted'); await click('#recovery-form button[type=submit]');
    await wait('!document.querySelector("#recovery-status").hidden');
    await choose(mutation === 'confirm' ? 'totp-start' : 'totp-remove');
    await credentials('interrupted');
    if (mutation === 'confirm') {
      await click('#recovery-form button[type=submit]'); await wait('document.querySelector("#totp-qr svg")');
      await fill('#verification-code', '000123'); await fill('#challenge-password', fixtures.fixturePassword);
    } else await click('#removal-confirm');
    const before = fixtures.calls.length;
    await click(mutation === 'confirm' ? '#challenge-form button[type=submit]' : '#recovery-form button[type=submit]');
    await wait('document.querySelector("#recovery-message").textContent.includes("before trying again")');
    await assertPage('document.querySelector("#recovery-action input[value=status]").checked');
    await assertPage('document.activeElement.id === "recovery-message" && document.querySelector("#recovery-status").hidden && document.querySelector("#challenge-panel").hidden && !document.querySelector("#totp-secret").textContent && !document.querySelector("#verification-code").value && !document.querySelector("#recovery-password").value');
    assert.deepEqual(fixtures.calls.slice(before).map(call => call.path), [`/api/recovery/totp/${mutation}`]);
  }

  await go('/register/'); await wait('document.documentElement.hasAttribute("data-registration-ready")');
  await fill('#signup-localpart', '+000123'); await fill('#signup-password', fixtures.fixturePassword); await fill('#signup-password-confirm', fixtures.fixturePassword);
  await click('[data-password-toggle="signup-password"]');
  await assertPage('document.querySelector("#signup-password").type === "text" && document.querySelector(\'[data-password-toggle="signup-password"]\').getAttribute("aria-label") === "Hide password"');
  await click('#signup-submit'); await wait('document.querySelector("#signup-error").textContent.includes("temporarily unavailable")');
  await click('#signup-submit'); await wait('document.querySelector("[data-completion-downloads]")');
  const signups = fixtures.calls.filter(call => call.path === '/api/signup'); assert.equal(signups.length, 2); assert.equal(signups[0].key, signups[1].key);
  await assertPage('document.querySelector("#signup-password").value === "" && document.querySelector("#signup-password-confirm").value === "" && !document.body.textContent.includes("Expires in")');
  await assertPage('document.querySelector("#signup-password").type === "password" && document.querySelector(\'[data-password-toggle="signup-password"]\').getAttribute("aria-label") === "Show password"');
  await wait('document.querySelector(\'#recovery-action input[value="email-start"]\').checked');
  await wait('document.querySelector(".hero-macos-download")?.href.endsWith("/v1.1.0/axichat-macos.dmg")');
  await assertPage('document.querySelector("[data-linux-download]").href.endsWith("/v1.0.0/axichat-x86_64.AppImage")');
  await assertPage('document.querySelector("#hero-windows-download").href.endsWith("/v1.0.0/axichat-windows-setup.exe")');
  await assertPage('!document.querySelector("[data-continue-free]") && !document.querySelector("[data-completion-downloads]").hidden && document.querySelectorAll(".signup-completion > section").length === 2');
  await assertPage('Array.from(document.querySelectorAll(".completion-step")).map(section=>section.getAttribute("aria-labelledby")).join(",") === "completion-recovery-title,completion-downloads-title" && !document.querySelector(".completion-step-note")');
  await assertPage('document.querySelector(".completion-help").textContent.includes("each available recovery method") && document.querySelector(".completion-summary").textContent.includes("sending from linked email accounts")');
  await assertPage('location.pathname === "/register/" && document.querySelector("#register-title").textContent === "Account ready" && !document.querySelector("[data-completion-downloads]").hidden');
  await assertPage('document.querySelector("#recovery-username").value === "+000123" && document.querySelector("#recovery-password").value === "" && !document.querySelector("#recovery-email-wrap").hidden');
  await assertPage('document.querySelector("#recovery-form button[type=submit]").textContent === "Send verification email"');
  await assertPage('document.querySelector("#recovery-action").hidden && document.querySelectorAll("[data-recovery-setup]").length === 2 && document.querySelector("#credentials-title").tagName === "H3" && document.querySelector("#challenge-title").tagName === "H3"');
  const beforeIncompleteSetup = fixtures.calls.length;
  await click('[data-recovery-setup="email-start"]');
  assert.equal(fixtures.calls.length, beforeIncompleteSetup, 'Setup must validate the password before sending a request'); assertions++;
  await assertPage('document.activeElement.id === "recovery-password"');
  await assertPage('document.querySelector("#alt-view").textContent.includes("Always check your spam or junk folder") && document.querySelector("#alt-view").textContent.includes("other emails from Axichat")');
  await assertPage('document.querySelector("#recovery-form").getBoundingClientRect().width > 0');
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
      const aligned=['[data-completion-downloads]','.completion-recovery','#recovery-form'];
      return aligned.every(selector=>Math.abs(bounds(selector).left-column.left)<1&&Math.abs(bounds(selector).width-column.width)<1)
        && Math.abs(bounds('.app-store-download').left-column.left)<1
        && Math.abs(bounds('[data-completion-downloads]').width-Math.min(672,innerWidth-40))<1
        && ['#completion-downloads-title','#completion-recovery-title'].every(selector=>Math.abs(bounds(selector).left-column.left)<1)
        && parseFloat(getComputedStyle(document.querySelector('#register-title')).fontSize)>parseFloat(getComputedStyle(document.querySelector('#completion-recovery-title')).fontSize)
        && parseFloat(getComputedStyle(document.querySelector('#completion-recovery-title')).fontSize)>parseFloat(getComputedStyle(document.querySelector('#credentials-title')).fontSize)
        && ['#completion-downloads-title','#completion-recovery-title','#credentials-title'].every(selector=>getComputedStyle(document.querySelector(selector)).fontFamily===getComputedStyle(document.querySelector('#register-title')).fontFamily)
        && (innerWidth>=640 ? Math.abs(bounds('#recovery-username-group').top-bounds('#recovery-password').top)<1 : bounds('#recovery-password').top>bounds('#recovery-username-group').bottom);
    })()`);
    await evaluate('window.scrollTo({top:0,behavior:"instant"})');
    const shot=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});
    await writeFile(`.ui-review/signup-fixture-${width}-${theme}.png`,Buffer.from(shot.data,'base64'));
  }
  await fill('#recovery-password', fixtures.fixturePassword); await fill('#recovery-email', 'signup@example.net'); await click('#recovery-form button[type=submit]');
  await wait('!document.querySelector("#challenge-panel").hidden');
  await assertPage('document.querySelector("#challenge-description").textContent.includes("spam or junk") && document.querySelector("#recovery-password").value === ""');
  await assertPage('document.querySelector("#recovery-form").hidden && !document.querySelector("[data-completion-downloads]").hidden && !document.querySelector("#challenge-panel").textContent.includes("credentials above")');
  await fill('#verification-code', '000123'); await fill('#challenge-password', fixtures.fixturePassword); await click('#challenge-form button[type=submit]');
  await wait('document.querySelector("#challenge-panel").hidden && document.querySelector("#status-email").textContent.includes("n***")');
  assert.equal(fixtures.calls.at(-1).path, '/api/recovery/email/confirm');
  await wait('document.activeElement.id === "status-title" && document.activeElement.getBoundingClientRect().top >= document.querySelector(".site-header").getBoundingClientRect().bottom && document.activeElement.getBoundingClientRect().bottom < innerHeight');
  await assertPage('!document.querySelector("[data-completion-downloads]").hidden && document.querySelector("#recovery-password").value === ""');
  await fill('#recovery-email','invalid email');
  await fill('#recovery-password', fixtures.fixturePassword); await click('[data-recovery-setup="totp-start"]');
  await wait('document.querySelector("#totp-qr svg")');
  await assertPage('document.activeElement.id === "challenge-title" && document.querySelector("#challenge-title").tagName === "H3"');
  await fill('#verification-code', '111111'); await fill('#challenge-password', fixtures.fixturePassword); await click('#challenge-form button[type=submit]');
  await wait('document.querySelector("#recovery-message").textContent.includes("incorrect")');
  await assertPage('document.querySelector("#challenge-feedback").contains(document.querySelector("#recovery-message"))');
  await click('#challenge-cancel');
  await assertPage('document.querySelector("#challenge-panel").hidden && !document.querySelector("#totp-secret").textContent && !document.querySelector("#recovery-password").value && document.activeElement.id === "recovery-password"');
  await fill('#recovery-password', fixtures.fixturePassword); await click('[data-recovery-setup="totp-start"]');
  await wait('document.querySelector("#totp-qr svg")');
  await evaluate('document.querySelector("#verification-code").focus();window.__recoveryNow=Date.now;Date.now=()=>window.__recoveryNow()+901000');
  await wait('document.querySelector("#challenge-panel").hidden');
  await evaluate('Date.now=window.__recoveryNow;delete window.__recoveryNow');
  await assertPage('document.activeElement.id === "recovery-password" && !document.querySelector("#recovery-form").hidden && !document.querySelector("#totp-secret").textContent && !document.querySelector("#recovery-password").value && document.querySelector("#recovery-message").textContent.includes("expired")');
  fixtures.setRecoveryMethods({email:false,totp:true}); await go('/register/?preview=signup-success');
  await wait('document.querySelector(\'#recovery-action input[value="totp-start"]\')?.checked');
  await assertPage('document.querySelector(\'[data-recovery-setup-task="email"]\').hidden && !document.querySelector(\'[data-recovery-setup="totp-start"]\').disabled');
  await fill('#recovery-password', fixtures.fixturePassword);
  await evaluate('document.querySelector("#recovery-password").focus()');
  await cdp('Input.dispatchKeyEvent', {type:'keyDown',key:'Enter',code:'Enter',text:'\r',windowsVirtualKeyCode:13});
  await cdp('Input.dispatchKeyEvent', {type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await wait('document.querySelector("#totp-qr svg")');
  await click('#challenge-cancel');
  fixtures.setRecoveryMethods({email:false,totp:false}); await go('/register/?preview=signup-success');
  await wait('document.querySelector("#capabilities-message")?.textContent.includes("No recovery methods")');
  await assertPage('document.querySelector(\'#recovery-action input[value="status"]\').checked && !document.querySelector("[data-completion-downloads]").hidden');
  await assertPage('Array.from(document.querySelectorAll("[data-recovery-setup-task]")).every(task=>task.hidden) && document.querySelector(".recovery-credentials").hidden');
  fixtures.setRecoveryMethods({email:true,totp:true}); fixtures.failNextRecoveryCapabilities(1); await go('/register/?preview=signup-success');
  await wait('!document.querySelector("#capabilities-retry")?.hidden');
  await wait('!document.querySelector("#capabilities-retry").disabled'); await click('#capabilities-retry');
  await wait('document.querySelector(\'#recovery-action input[value="email-start"]\').checked');
  await assertPage('document.querySelector("#capabilities-retry").hidden && !document.querySelector("#recovery-email-wrap").hidden');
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
  const recoveryCalls = fixtures.calls.filter(call => call.path.startsWith('/api/recovery/'));
  assert(recoveryCalls.every(({path,data}) => {
    const wrongPassword = data.username === 'fresh-proof' && path.endsWith('/confirm');
    return data.password === (wrongPassword ? 'different-fixture-password' : fixtures.fixturePassword) && !('xmpp_password' in data);
  }));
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
  for (const page of ['recovery', 'register']) {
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
  if (process.argv.includes('--signup-username')) await checkSignupUsernames({ cdp, evaluate, wait, go, fill, click, assertPage, fixtures });
  else if (process.argv.includes('--header')) await checkSiteHeader({ cdp, evaluate, wait, go, assertPage });
  else {
    await checkStorage({ cdp, evaluate, wait, go, fill, click, assertPage, fixtures, credentials });
    if (!process.argv.includes("--storage")) await verifyWebsite();
  }
} catch (error) {
  console.error('Fixture browser check failed. Network failures:', networkFailures);
  throw error;
} finally {
  await cdp('Fetch.disable'); await fixtures.close(); socket.close();
  await fetch(`${endpoint}/json/close/${target.id}`);
}
