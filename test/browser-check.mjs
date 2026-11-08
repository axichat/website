import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { startFixtures } from './browser-fixtures.mjs';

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
async function credentials(username, form = 'billing') {
  await fill(`#${form}-username`, username); await fill(`#${form}-password`, fixtures.fixturePassword);
}
async function go(path, scriptsEnabled = true, expectedPath = new URL(path, origin).pathname) {
  await cdp('Page.navigate', { url: `${origin}${path}` });
  await wait(`location.pathname === ${JSON.stringify(expectedPath)} && document.readyState !== "loading" && ${scriptsEnabled ? "document.querySelector('[data-theme-toggle]')?.hasAttribute('hidden') === false" : "true"}`);
}
async function choose(value) { await evaluate(`{const e=document.querySelector('#recovery-action');e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}));}`); }
await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
events.set('Network.loadingFailed', failure => networkFailures.push({ error: failure.errorText, cors: failure.corsErrorStatus }));
await cdp('Emulation.setLocaleOverride', { locale: 'en-US' });
await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/config.js' }, { urlPattern: 'https://api.pwnedpasswords.com/*' }, { urlPattern: 'https://api.github.com/repos/axichat/axichat/releases/latest' }, { urlPattern: 'https://checkout.example.invalid/*' }, { urlPattern: 'https://status.axi.chat/index.json' }] });
events.set('Fetch.requestPaused', ({ requestId, request }) => {
  let body;
  if (new URL(request.url).pathname.endsWith('/config.js')) body = `window.AXI_CONFIG = ${JSON.stringify({ backendBaseUrl: fixtures.url, accountDomain: 'axi.im', environment: 'sandbox', turnstileSiteKey: '0x4AAAAAADehgiH6s4PnL66Z' })};`;
  else if (request.url.includes('api.pwnedpasswords.com')) body = '';
  else if (request.url.startsWith('https://checkout.example.invalid/')) body = '<!doctype html><title>Synthetic checkout fixture</title><p>Local browser test only. No payment was made.</p>';
  else if (request.url === 'https://status.axi.chat/index.json') body = JSON.stringify({
    data: { type: 'status_page', relationships: { resources: { data: [{ type: 'status_page_resource', id: 'mail' }] }, status_reports: { data: maintenanceActive ? [{ type: 'status_report', id: 'maintenance' }] : [] } } },
    included: [{ type: 'status_page_resource', id: 'mail', attributes: { public_name: 'axi.im' } }, ...(maintenanceActive ? [{ type: 'status_report', id: 'maintenance', attributes: { report_type: 'maintenance', starts_at: new Date(Date.now() - 1000).toISOString(), ends_at: new Date(Date.now() + 60000).toISOString(), affected_resources: [{ status_page_resource_id: 'mail' }] } }] : [])],
  });
  else body = JSON.stringify({ tag_name: 'v0.8.9', assets: [] });
  void cdp('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: request.url.includes('config.js') ? 'application/javascript' : 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body: Buffer.from(body).toString('base64') });
});
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `window.turnstile={render:(element,options)=>{queueMicrotask(()=>options.callback('local-fixture-only'));return 'fixture-widget';},remove:()=>{},reset:()=>{}};` });

try {
  await go('/');
  const siteFont = await evaluate('getComputedStyle(document.body).fontFamily');
  await assertPage('document.documentElement.dataset.landingTypeface === "inter" && getComputedStyle(document.querySelector(".axi-title__text")).fontFamily.includes("Gabarito")');
  await wait('document.querySelector("#github-star-count").dataset.visible === "true"');
  await evaluate('document.fonts.ready');
  await mkdir('.ui-review', { recursive: true });
  for (const width of [1024, 1279, 1280, 1440]) for (const theme of ['light', 'dark']) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
    await evaluate(`{if (document.documentElement.getAttribute('data-theme') !== '${theme}') document.querySelector('[data-theme-toggle]').click();}`);
    await wait(`getComputedStyle(document.documentElement).getPropertyValue('--surface').trim() === '${theme === 'dark' ? '#09090b' : '#ffffff'}'`);
    await new Promise(resolve => setTimeout(resolve, 400));
    await assertPage(`(() => {
      const brand = document.querySelector('.site-header .axi-title').getBoundingClientRect();
      const controls = document.querySelector('.site-header-actions').getBoundingClientRect();
      const nav = document.querySelector('nav[aria-label="Main navigation"]');
      if (getComputedStyle(nav).display === 'none') return document.querySelector('#mobile-navigation').getBoundingClientRect().width > 0 && brand.right < controls.left;
      const links = nav.getBoundingClientRect();
      return brand.right < links.left && links.right < controls.left;
    })()`);
    const desktop = await evaluate('getComputedStyle(document.querySelector(\'nav[aria-label="Main navigation"]\')).display !== "none"');
    if (!desktop) await click('#mobile-navigation > summary');
    await assertPage(`Array.from(document.querySelectorAll('nav[aria-label="${desktop ? 'Main' : 'Mobile'} navigation"] > a')).every(link => {
      const rect = link.getBoundingClientRect();
      return rect.width > 0 && link.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    })`);
    if (!desktop) await click('#mobile-navigation > summary');
    const screenshot = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height: 90, scale: 1 } });
    await writeFile(`.ui-review/header-${width}-${theme}.png`, Buffer.from(screenshot.data, 'base64'));
  }
  await cdp('Emulation.setDeviceMetricsOverride', { width: 320, height: 480, deviceScaleFactor: 1, mobile: true });
  await click('#mobile-navigation > summary');
  await assertPage('document.querySelector("#mobile-navigation nav").getBoundingClientRect().bottom <= innerHeight');
  await evaluate('{const menu=document.querySelector("#mobile-navigation nav"); menu.scrollTop=menu.scrollHeight;}');
  await assertPage(`(() => {
    const link = document.querySelector('#mobile-navigation .account-cta');
    const rect = link.getBoundingClientRect();
    return rect.bottom <= innerHeight && link.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  })()`);
  await click('#mobile-navigation > summary');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await go('/plans/'); await wait('document.querySelector("[data-package-price]")?.textContent === "$7.63"');
  await assertPage('document.querySelector("h1").textContent === "Pricing"');
  await assertPage('document.querySelector(".page-heading").textContent.trim() === "Pricing"');
  await assertPage('document.querySelector("#pricing-compatibility").innerText.includes("v0.9.0 or later") && document.querySelector("#pricing-compatibility").innerText.includes("app-store reviews") && document.querySelector("#pricing-compatibility").getBoundingClientRect().bottom <= document.querySelector(".pricing-actions").getBoundingClientRect().top');
  await assertPage(`document.querySelector('[data-package-name]').textContent === ${JSON.stringify(fixtures.packageNames.monthly)}`);
  const originalName = fixtures.packageNames.monthly;
  fixtures.packageNames.monthly = 'A different catalog offer with <em>literal text</em>.';
  await click('#catalog-retry'); await wait(`document.querySelector('[data-package-name]').textContent === ${JSON.stringify(fixtures.packageNames.monthly)}`);
  await assertPage('!document.querySelector("#catalog-packages em")');
  fixtures.packageNames.monthly = originalName;
  await click('#catalog-retry'); await wait(`document.querySelector('[data-package-name]').textContent === ${JSON.stringify(originalName)}`);
  await assertPage(`getComputedStyle(document.body).fontFamily === ${JSON.stringify(siteFont)}`);
  await assertPage('document.querySelector("#catalog-packages").getAttribute("aria-busy") === "false"');
  await assertPage('!document.querySelector("#billing-form") && !document.querySelector("input[type=password]") && !document.querySelector("#management-link")');
  await assertPage('document.querySelector(".pricing-actions .primary-action").getAttribute("href") === "/billing/"');
  await assertPage(`Array.from(document.querySelectorAll('.footer-navigation > div')).some(group => group.querySelector('h2').textContent === 'Account' && group.querySelector('a[href="/billing/"]') && group.querySelector('a[href="/recovery/"]').textContent === 'Recovery settings')`);
  await assertPage(`Array.from(document.querySelectorAll('.footer-navigation > div')).some(group => group.querySelector('h2').textContent === 'Product' && group.querySelector('a[href="/plans/"]') && !group.querySelector('a[href="/recovery/"]'))`);
  assert.equal(fixtures.calls.filter(call => call.path.endsWith('/identity')).length, 0);
  fixtures.setCatalogMode('stale'); await click('#catalog-retry'); await wait('document.querySelector("#pricing-catalog").dataset.state === "stale"');
  await assertPage('document.querySelector("#catalog-message").textContent.includes("outdated") && document.querySelector("[data-package-price]").textContent === "$7.63"');
  fixtures.setCatalogMode('unavailable'); await click('#catalog-retry'); await wait('document.querySelector("#catalog-message").textContent.includes("temporarily unavailable")');
  await assertPage('document.querySelector("#pricing-catalog").dataset.state === "stale" && document.querySelector("[data-package-price]").textContent === "$7.63" && document.querySelector("#catalog-retry").disabled');
  await go('/plans/'); await wait('document.querySelector("#pricing-catalog").dataset.state === "error"');
  await assertPage('document.querySelector("#catalog-packages").children.length === 0 && document.querySelector("#catalog-packages").getAttribute("aria-busy") === "false"');
  fixtures.setCatalogMode('fresh'); await go('/plans/'); await wait('document.querySelector("[data-package-price]")');
  await click('.pricing-actions .primary-action'); await wait('location.pathname === "/billing/" && document.querySelector("#billing-form") && !document.querySelector("#management-link").hidden');
  await assertPage('document.querySelector("h1").textContent === "Billing" && !document.querySelector("#catalog-packages")');
  await assertPage(`getComputedStyle(document.body).fontFamily === ${JSON.stringify(siteFont)}`);
  await assertPage('document.body.textContent.includes("v0.9.0 or later") && document.body.textContent.includes("app-store reviews")');
  await assertPage('document.querySelector("#billing-form").textContent.includes("Plans renew automatically")');
  await assertPage(`Array.from(document.querySelectorAll('.form-field > .field-control')).every(field => parseFloat(getComputedStyle(field).fontSize) >= 16 && field.getBoundingClientRect().height >= 44)`);
  await credentials('free'); await click('#billing-form button[type="submit"]');
  await wait('document.querySelector("#billing-message").textContent.includes("Confirm that")');
  await assertPage('document.querySelector("#billing-password").value === ""');
  for (const name of ['paid', 'paused', 'unsynced']) {
    await credentials(name); await click('#billing-form button[type="submit"]');
    await wait(`!document.querySelector('#billing-form').matches('[aria-busy="true"]')`);
    await assertPage(name === 'unsynced' ? 'document.querySelector("#billing-message").textContent.includes("temporarily unavailable")' : 'document.querySelector("#billing-message").textContent.includes("Manage the existing subscription")');
  }
  fixtures.setCatalogMode('stale'); await click('#catalog-retry'); await wait('document.querySelector("#catalog-message").textContent.includes("outdated")');
  await credentials('free'); await click('#compatible-client'); await click('#billing-form button[type="submit"]');
  await wait('document.querySelector("#billing-message").textContent.includes("fresh prices")');
  fixtures.setCatalogMode('unavailable'); await go('/billing/'); await wait('document.querySelector("#catalog-message").textContent.includes("temporarily unavailable")');
  await credentials('paused'); await click('#billing-form button[type="submit"]'); await wait('!document.querySelector("#management-link").hidden');
  await assertPage('document.querySelector("#management-link").href === "https://portal.example.invalid/existing"');
  fixtures.setCatalogMode('fresh');
  const callsBeforeReturn = fixtures.calls.length;
  await go('/plans/?checkout=return&customer_id=untrusted&success=true', true, '/billing/');
  await wait('!document.querySelector("#checkout-return-help").hidden');
  await assertPage('location.search === "?checkout=return&customer_id=untrusted&success=true" && document.querySelector("#billing-continue").textContent === "Check paid status"');
  assert.equal(fixtures.calls.length, callsBeforeReturn);
  await go('/billing/?checkout=return&customer_id=untrusted&success=true');
  await wait('!document.querySelector("#management-link").hidden'); await credentials('pending'); await click('#compatible-client'); await click('#billing-continue');
  await wait('document.querySelector("#billing-message").textContent.includes("pending or not yet confirmed")');
  await assertPage('location.pathname === "/billing/" && document.querySelector("#billing-password").value === ""');
  await assertPage('document.querySelector("#billing-continue").textContent === "Check paid status"');
  await credentials('slow'); await click('#billing-form button[type="submit"]');
  await assertPage('!document.querySelector("#billing-cancel").disabled');
  await click('#billing-cancel');
  await new Promise(resolve => setTimeout(resolve, 600));
  await assertPage('document.querySelector("#billing-password").value === "" && document.querySelector("#billing-message").textContent.includes("Credentials cleared")');
  await credentials('limited'); await click('#billing-form button[type="submit"]');
  await wait('document.querySelector("#billing-message").textContent.includes("Too many requests")');
  await click('#billing-cancel');
  await assertPage('document.querySelector("#billing-form button[type=submit]").disabled');
  await go('/billing/'); await wait('!document.querySelector("#management-link").hidden');
  await credentials('unsynced');
  const billingBefore = fixtures.calls.filter(call => call.path.endsWith('/identity')).length;
  await evaluate('document.querySelector("#billing-form").requestSubmit(); document.querySelector("#billing-form").requestSubmit();');
  await wait('document.querySelector("#billing-message").textContent.includes("temporarily unavailable")');
  assert.equal(fixtures.calls.filter(call => call.path.endsWith('/identity')).length, billingBefore + 1);
  await credentials('free'); await click('#compatible-client'); await click('#billing-form button[type="submit"]');
  await wait('location.hostname === "checkout.example.invalid"');
  await assertPage('location.pathname === "/fixture/axi_fixture" && !location.search && !location.hash');

  await go('/recovery/'); await wait('document.querySelector("#recovery-action").options.length === 5');
  await assertPage('document.querySelector("h1").textContent === "Recovery settings"');
  await assertPage(`getComputedStyle(document.body).fontFamily === ${JSON.stringify(siteFont)}`);
  fixtures.failNextRecoveryCapabilities(); await click('#capabilities-retry');
  await wait('document.querySelector("#capabilities-message").textContent.includes("Too many requests")');
  await credentials('+00123@axi.im', 'recovery');
  await assertPage('document.querySelector("#capabilities-retry").matches(":disabled")');
  await click('#recovery-form button[type="submit"]'); await wait('!document.querySelector("#recovery-form").matches(\'[aria-busy="true"]\')');
  await assertPage('document.querySelector("#capabilities-retry").matches(":disabled")');
  await wait('!document.querySelector("#capabilities-retry").matches(":disabled")');
  await click('#capabilities-retry'); await wait('document.querySelector("#capabilities-message").textContent.includes("Choose a supported method")');
  await credentials('+00123@axi.im', 'recovery'); await click('#recovery-form button[type="submit"]'); await wait('!document.querySelector("#recovery-status").hidden');
  await assertPage('document.querySelector("#status-email").textContent.includes("o***") && document.querySelector("#recovery-password").value === ""');
  await fill('#recovery-username', 'another');
  await assertPage('document.querySelector("#recovery-status").hidden');
  await choose('email-start'); await credentials('+00123@axi.im', 'recovery'); await fill('#recovery-email', 'new@example.net'); await click('#recovery-form button[type="submit"]');
  await wait('!document.querySelector("#challenge-panel").hidden'); await fill('#verification-code', '111111'); await click('#challenge-form button[type="submit"]');
  await wait('document.querySelector("#recovery-message").textContent.includes("incorrect")');
  await assertPage('document.querySelector("#challenge-feedback").contains(document.querySelector("#recovery-message")) && document.querySelector("#recovery-message").dataset.tone === "error"');
  await assertPage('!document.querySelector("#recovery-cancel").matches(":disabled")');
  await assertPage('document.querySelector("#status-email").textContent.includes("o***") && !document.querySelector("#challenge-panel").hidden');
  await fill('#verification-code', '000123'); await click('#challenge-form button[type="submit"]'); await wait('document.querySelector("#status-email").textContent.includes("n***")');
  await assertPage('document.querySelector("#challenge-panel").hidden && document.querySelector("#verification-code").value === ""');
  await choose('totp-start'); await credentials('+00123@axi.im', 'recovery'); await click('#recovery-form button[type="submit"]'); await wait('document.querySelector("#totp-qr svg")');
  await assertPage('document.querySelector("#totp-secret").textContent === "JBSWY3DPEHPK3PXP"');
  await fill('#verification-code', '000123'); await click('#challenge-form button[type="submit"]'); await wait('document.querySelector("#status-totp").textContent.includes("enabled")');
  await assertPage('document.querySelector("#totp-secret").textContent === "" && !document.querySelector("#totp-qr svg")');
  await choose('email-remove'); await credentials('+00123@axi.im', 'recovery');
  await click('#removal-confirm'); await choose('totp-remove');
  await assertPage('!document.querySelector("#removal-confirm").checked');
  await choose('email-remove');
  const removalsBefore = fixtures.calls.filter(call => call.path.endsWith('/remove')).length;
  await click('#recovery-form button[type="submit"]'); await assertPage('!document.querySelector("#removal-confirm").checked');
  assert.equal(fixtures.calls.filter(call => call.path.endsWith('/remove')).length, removalsBefore);
  await click('#removal-confirm'); await click('#recovery-form button[type="submit"]'); await wait('document.querySelector("#status-email").textContent.includes("not configured")');
  await choose('email-start'); await credentials('expired', 'recovery'); await fill('#recovery-email', 'new@example.net'); await click('#recovery-form button[type="submit"]'); await wait('!document.querySelector("#challenge-panel").hidden');
  await fill('#verification-code', '000123'); await click('#challenge-form button[type="submit"]'); await wait('document.querySelector("#recovery-message").textContent.includes("expired")');
  await assertPage('document.querySelector("#challenge-panel").hidden && !document.querySelector("#recovery-form button[type=submit]").disabled');
  await credentials('ab', 'recovery'); await click('#recovery-cancel'); await assertPage('document.querySelector("#recovery-password").value === ""');

  for (const mutation of ['confirm', 'remove']) {
    await go('/recovery/');
    await wait('!document.querySelector(\'option[value="email-start"]\').disabled');
    await choose(mutation === 'confirm' ? 'email-start' : 'email-remove');
    await credentials(`status-retry-${mutation}`, 'recovery');
    if (mutation === 'confirm') {
      await fill('#recovery-email', 'new@example.net'); await click('#recovery-form button[type=submit]');
      await wait('!document.querySelector("#challenge-panel").hidden');
      await fill('#verification-code', '000123');
    } else await click('#removal-confirm');
    fixtures.failNextRecoveryStatus();
    await click(mutation === 'confirm' ? '#challenge-form button[type=submit]' : '#recovery-form button[type=submit]');
    const outcome = mutation === 'confirm' ? 'confirmed' : 'removed';
    await wait(`document.querySelector('#recovery-message').textContent.includes('Recovery method ${outcome}.') && document.querySelector('#recovery-message').textContent.includes('Too many requests')`);
    await assertPage('document.querySelector("#recovery-form button[type=submit]").disabled && document.querySelector("#recovery-password").value === "" && document.querySelector("#challenge-panel").hidden');
    const requestsBefore = fixtures.calls.length;
    await choose('status'); await credentials(`status-retry-${mutation}`, 'recovery');
    await evaluate('document.querySelector("#recovery-form").requestSubmit()');
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(fixtures.calls.length, requestsBefore, 'The follow-up status retry deadline must block another protected operation'); assertions++;
    await click('#recovery-cancel');
    await assertPage('document.querySelector("#recovery-form button[type=submit]").disabled');
    await wait('!document.querySelector("#recovery-form button[type=submit]").disabled');
    await credentials(`status-retry-${mutation}`, 'recovery'); await click('#recovery-form button[type=submit]');
    await wait('!document.querySelector("#recovery-status").hidden');
    await assertPage(`document.querySelector('#status-email').textContent.includes('${mutation === 'confirm' ? 'n***' : 'not configured'}')`);
  }

  await go('/register/'); await wait('document.documentElement.hasAttribute("data-registration-ready")');
  await fill('#signup-localpart', '+000123'); await fill('#signup-password', fixtures.fixturePassword); await fill('#signup-password-confirm', fixtures.fixturePassword);
  await click('#signup-submit'); await wait('document.querySelector("#signup-error").textContent.includes("temporarily unavailable")');
  await click('#signup-submit'); await wait('document.querySelector("[data-continue-free]")');
  const signups = fixtures.calls.filter(call => call.path === '/api/signup'); assert.equal(signups.length, 2); assert.equal(signups[0].key, signups[1].key);
  await assertPage('document.querySelector("#signup-password").value === "" && document.querySelector("#signup-password-confirm").value === "" && !document.body.textContent.includes("Expires in")');
  await assertPage('document.querySelector("#alt-view").textContent.includes("Recovery settings") && document.querySelector("#alt-view").textContent.includes("External sending")');
  await assertPage('document.querySelector("#alt-view a[href=\\"/billing/\\"]").textContent === "External sending"');
  await go('/register/'); await wait('document.documentElement.hasAttribute("data-registration-ready")');
  await fill('#signup-localpart', '+000456'); await fill('#signup-password', fixtures.fixturePassword); await fill('#signup-password-confirm', fixtures.fixturePassword);
  await click('#signup-submit'); await wait('document.querySelector("#signup-error").textContent.includes("temporarily unavailable")');
  await fill('#signup-localpart', '+000789'); await click('#signup-submit'); await wait('document.querySelector("[data-continue-free]")');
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
  await wait('document.querySelector("[data-continue-free]")');
  const maintenanceAttempts = fixtures.calls.filter(call => call.path === '/api/signup' && call.data.localpart === '+000999');
  assert.equal(maintenanceAttempts.length, 2); assert.notEqual(maintenanceAttempts[0].key, maintenanceAttempts[1].key);
  const protectedCalls = fixtures.calls.filter(call => call.path !== '/api/signup');
  assert(protectedCalls.every(call => call.data.password === fixtures.fixturePassword && !('xmpp_password' in call.data)));
  await assertPage('!Object.keys(localStorage).some(key => /password|token|secret|credential|session/i.test(key))');

  for (const page of ['plans', 'billing', 'recovery', 'register']) for (const [width, theme] of [[320, 'light'], [390, 'dark'], [768, 'light'], [768, 'dark'], [1024, 'light'], [1024, 'dark'], [1440, 'light'], [1440, 'dark']]) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 500 });
    await go(`/${page}/`);
    await evaluate(`{if (document.documentElement.getAttribute('data-theme') !== '${theme}') document.querySelector('[data-theme-toggle]').click();}`);
    await assertPage(`document.querySelector('iframe[data-status-badge]').src.endsWith('?theme=${theme}') && !document.querySelector('.footer-status-link')`);
    if (page === 'plans') await wait('document.querySelector("[data-package-price]")');
    if (theme === 'dark') await wait('getComputedStyle(document.documentElement).getPropertyValue("--surface").trim() === "#09090b"');
    await new Promise(resolve => setTimeout(resolve, 400));
    await assertPage('parseFloat(getComputedStyle(document.querySelector("h1")).fontSize) >= 30');
    await assertPage('document.documentElement.scrollWidth <= innerWidth');
    const screenshot = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    await writeFile(`.ui-review/${page}-${width}-${theme}.png`, Buffer.from(screenshot.data, 'base64'));
  }
  await cdp('Emulation.setScriptExecutionDisabled', { value: true });
  for (const page of ['plans', 'billing', 'recovery']) {
    await go(`/${page}/`, false);
    await assertPage('Array.from(document.querySelectorAll("input[name=username], input[name=password], input[name=code], button[type=submit]")).every(element => element.matches(":disabled"))');
    await assertPage('Array.from(document.forms).every(form => form.method === "post")');
  }
  await cdp('Emulation.setScriptExecutionDisabled', { value: false });
  console.log(`Passed ${assertions} browser assertions: header navigation, billing, checkout returns, recovery changes and retry deadlines, free signup retries, cleanup, and responsive themes. Fixtures only; no live account or payment used.`);
} catch (error) {
  console.error('Fixture API:', fixtures.url, 'Network failures:', networkFailures);
  console.error(await evaluate('document.body.innerText.slice(0, 5000)'));
  throw error;
} finally {
  await cdp('Fetch.disable'); await fixtures.close(); socket.close();
  await fetch(`${endpoint}/json/close/${target.id}`);
}
