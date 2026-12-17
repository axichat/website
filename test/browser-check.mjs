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
let checkoutAttempts = 0;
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
async function choose(value) { await click(`#recovery-action input[value="${value}"]`); }
await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
events.set('Network.loadingFailed', failure => networkFailures.push({ error: failure.errorText, cors: failure.corsErrorStatus }));
await cdp('Emulation.setLocaleOverride', { locale: 'en-US' });
await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/config.js' }, { urlPattern: 'https://api.pwnedpasswords.com/*' }, { urlPattern: 'https://api.github.com/repos/axichat/axichat/releases/latest' }, { urlPattern: 'https://checkout.example.invalid/*' }, { urlPattern: 'https://status.axi.chat/index.json' }] });
events.set('Fetch.requestPaused', ({ requestId, request }) => {
  let body;
  if (new URL(request.url).pathname.endsWith('/config.js')) body = `window.AXI_CONFIG = ${JSON.stringify({ backendBaseUrl: fixtures.url, accountDomain: 'axi.im', environment: 'sandbox', turnstileSiteKey: '0x4AAAAAADehgiH6s4PnL66Z' })};`;
  else if (request.url.includes('api.pwnedpasswords.com')) body = '';
  else if (request.url.startsWith('https://checkout.example.invalid/')) { checkoutAttempts++; body = '<!doctype html><title>Blocked checkout fixture</title>'; }
  else if (request.url === 'https://status.axi.chat/index.json') body = JSON.stringify({
    data: { type: 'status_page', relationships: { resources: { data: [{ type: 'status_page_resource', id: 'mail' }] }, status_reports: { data: maintenanceActive ? [{ type: 'status_report', id: 'maintenance' }] : [] } } },
    included: [{ type: 'status_page_resource', id: 'mail', attributes: { public_name: 'axi.im' } }, ...(maintenanceActive ? [{ type: 'status_report', id: 'maintenance', attributes: { report_type: 'maintenance', starts_at: new Date(Date.now() - 1000).toISOString(), ends_at: new Date(Date.now() + 60000).toISOString(), affected_resources: [{ status_page_resource_id: 'mail' }] } }] : [])],
  });
  else body = JSON.stringify({ tag_name: 'v0.8.9', assets: [] });
  void cdp('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: request.url.includes('config.js') ? 'application/javascript' : 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body: Buffer.from(body).toString('base64') });
});
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `window.turnstile={render:(element,options)=>{queueMicrotask(()=>options.callback('local-fixture-only'));return 'fixture-widget';},remove:()=>{},reset:()=>{}};` });

async function verifyIncludedAccess() {
  const catalogCalls = fixtures.publicCalls.filter(path => path === '/api/billing/catalog').length;
  const identityCalls = fixtures.calls.filter(call => call.path.endsWith('/identity')).length;
  for (const mode of ['fresh', 'stale', 'unavailable', 'disabled']) {
    fixtures.setCatalogMode(mode);
    Object.assign(fixtures.trialDurations, { monthly: 'P1M', annual: 'P30D' });
    for (const page of ['/plans/', '/register/?preview=signup-success']) {
      await go(page); await wait('document.querySelector("#pricing-catalog")?.dataset.state === "included"');
      await assertPage('document.querySelector("#pro-title").textContent.trim().endsWith("Included access") && !document.querySelector("[data-package-price]") && !document.querySelector("#billing-checkout")');
      await assertPage('document.querySelector("[data-free-account-features]").textContent.includes("Send email from your @axi.im account.") && !document.querySelector("#pricing-catalog .pricing-disclosures")');
      await assertPage('!Array.from(document.querySelectorAll("#pricing-catalog a")).some(link => /checkout|rev\\.cat/.test(link.href))');
      await assertPage(page.startsWith('/register') ? 'document.querySelector("[data-pricing-registration]").hidden && !document.querySelector("[data-completion-downloads]").hidden && document.querySelector("#recovery-password").value === ""' : '!document.querySelector("[data-pricing-registration]").hidden && document.querySelector("#free-register").getAttribute("href") === "/register/"');
    }
  }
  assert.equal(fixtures.publicCalls.filter(path => path === '/api/billing/catalog').length, catalogCalls, 'Included access must not depend on the paid catalog');
  assert.equal(fixtures.calls.filter(call => call.path.endsWith('/identity')).length, identityCalls, 'Browsing and signup completion must not create billing identity');
  fixtures.setCatalogMode('fresh');
  Object.assign(fixtures.trialDurations, { monthly: undefined, annual: undefined });
}

async function verifyDeferredBilling() {
  await go('/billing/'); await wait('!document.querySelector("#management-link")?.hidden');
  await assertPage('document.querySelector("h1").textContent === "Manage billing" && !document.querySelector("#purchase-panel") && !document.querySelector("#billing-checkout")');
  await assertPage('document.querySelector("#catalog-retry").hidden && document.querySelector(".billing-register .secondary-action").getAttribute("href") === "/register/"');
  await credentials('+00123@AXI.IM');
  await assertPage('document.querySelector("#billing-username").value === "+00123" && !document.querySelector("#billing-username").hasAttribute("minlength")');
  await click('[data-password-toggle="billing-password"]');
  await assertPage('document.querySelector("#billing-password").type === "text"');
  await click('#billing-cancel');
  await assertPage('document.querySelector("#billing-password").type === "password" && document.querySelector("#billing-password").value === ""');
  await fill('#billing-username', 'name@another.example');
  await assertPage('!document.querySelector("#billing-username").checkValidity()');
  for (const name of ['free', 'ab', '+00123', 'alice@axi.im']) {
    await credentials(name); await click('#billing-continue');
    await wait('document.querySelector("#billing-message").textContent.includes("No existing subscription")');
    await assertPage('location.pathname === "/billing/" && document.querySelector("#billing-password").value === "" && !document.querySelector("#billing-checkout")');
  }
  for (const name of ['paid', 'paused', 'unsynced']) {
    await credentials(name); await click('#billing-continue');
    await wait('document.querySelector("#billing-form").getAttribute("aria-busy") === "false"');
    await assertPage(name === 'unsynced' ? 'document.querySelector("#billing-message").textContent.includes("temporarily unavailable")' : 'document.querySelector("#billing-message").textContent.includes("Manage the existing subscription")');
  }
  fixtures.setBillingIdentity('free', { billing_action: 'purchase', subscription_management_required: true, external_sending: false, billing_synced: false });
  await credentials('free'); await click('#billing-continue');
  await wait('document.querySelector("#billing-message").textContent.includes("Manage the existing subscription")');
  await assertPage('!document.querySelector("#management-link").hidden && !document.querySelector("#billing-checkout")');
  fixtures.setBillingIdentity('free', { billing_synced: false });
  await credentials('free'); await click('#billing-continue');
  await wait('document.querySelector("#billing-message").textContent.includes("temporarily unavailable")');
  fixtures.setBillingIdentity('free', null);
  for (const mode of ['unavailable', 'disabled']) {
    fixtures.setCatalogMode(mode); await go('/billing/');
    await wait('document.querySelector("#catalog-message").textContent.includes("unavailable")');
    await credentials('paused'); await click('#billing-continue');
    await wait('!document.querySelector("#management-link").hidden');
    await assertPage('document.querySelector("#management-link").href === "https://portal.example.invalid/existing" && !document.querySelector("#billing-checkout") && document.querySelector("#catalog-retry").hidden');
  }
  fixtures.setCatalogMode('stale'); await go('/billing/');
  await wait('!document.querySelector("#management-link").hidden');
  await assertPage('document.querySelector("#catalog-message").hidden && document.querySelector("#catalog-retry").hidden');
  fixtures.setCatalogMode('fresh');
  const identitiesBeforeReturn = fixtures.calls.filter(call => call.path.endsWith('/identity')).length;
  await go('/plans/?checkout=success&customer_id=untrusted&success=true', true, '/billing/');
  await wait('!document.querySelector("#checkout-return-help").hidden');
  assert.equal(fixtures.calls.filter(call => call.path.endsWith('/identity')).length, identitiesBeforeReturn);
  await credentials('pending'); await click('#billing-continue');
  await wait('document.querySelector("#billing-message").textContent.includes("has not confirmed")');
  await assertPage('location.pathname === "/billing/" && !document.querySelector("#billing-checkout") && document.querySelector("#billing-password").value === ""');
  await credentials('paid'); await click('#billing-continue');
  await wait('document.querySelector("#billing-message").textContent.includes("External sending is active.")');
  await assertPage('!document.querySelector("#billing-message").textContent.match(/paid|payment received|on trial/i)');
  fixtures.setBillingIdentity('pending', { external_sending: true, entitlements: ['external_sending'], access_expires_at: Math.floor(Date.now() / 1000) + 86400 });
  await credentials('pending'); await click('#billing-continue');
  await wait('document.querySelector("#billing-message").textContent === "External sending is active."');
  fixtures.setBillingIdentity('pending', null);
  await credentials('slow'); await click('#billing-continue');
  await assertPage('document.querySelector("#billing-continue").disabled && !document.querySelector("#billing-cancel").disabled');
  await click('#billing-cancel'); await new Promise(resolve => setTimeout(resolve, 600));
  await assertPage('document.querySelector("#billing-password").value === "" && document.querySelector("#billing-message").textContent.includes("Credentials cleared")');
  await go('/billing/'); await wait('!document.querySelector("#management-link").hidden');
  await credentials('limited'); await click('#billing-continue');
  await wait('document.querySelector("#billing-message").textContent.includes("Too many requests")');
  await click('#billing-cancel');
  await assertPage('document.querySelector("#billing-continue").disabled');
  await go('/billing/'); await wait('!document.querySelector("#management-link").hidden');
  await credentials('unsynced');
  const before = fixtures.calls.filter(call => call.path.endsWith('/identity')).length;
  await evaluate('document.querySelector("#billing-form").requestSubmit(); document.querySelector("#billing-form").requestSubmit();');
  await wait('document.querySelector("#billing-message").textContent.includes("temporarily unavailable")');
  assert.equal(fixtures.calls.filter(call => call.path.endsWith('/identity')).length, before + 1);
  assert.equal(checkoutAttempts, 0, 'No checkout may open, including from old ready/trial fixtures or return URLs');
}

async function verifyWebsite() {
  await go('/');
  const siteFont = await evaluate('getComputedStyle(document.body).fontFamily');
  if (!process.argv.includes('--account-flows')) await checkSiteHeader({ cdp, evaluate, wait, go, assertPage });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  if (!process.argv.includes('--account-flows')) {
    await verifyIncludedAccess();
    await verifyDeferredBilling();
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
  await choose('email-start'); await credentials('+00123@axi.im', 'recovery'); await fill('#recovery-email', 'new@example.net'); await click('#recovery-form button[type="submit"]');
  await wait('!document.querySelector("#challenge-panel").hidden'); await fill('#verification-code', '111111'); await click('#challenge-form button[type="submit"]');
  await wait('document.querySelector("#recovery-message").textContent.includes("incorrect")');
  await assertPage('document.querySelector("#challenge-feedback").contains(document.querySelector("#recovery-message")) && document.querySelector("#recovery-message").dataset.tone === "error"');
  await assertPage('!document.querySelector("#recovery-cancel").matches(":disabled")');
  await assertPage('document.querySelector("#status-email").textContent.includes("o***") && !document.querySelector("#challenge-panel").hidden');
  await fill('#verification-code', '000123'); await click('#challenge-form button[type="submit"]'); await wait('document.querySelector("#status-email").textContent.includes("n***")');
  await assertPage('document.querySelector("#challenge-panel").hidden && document.querySelector("#verification-code").value === ""');
  await assertPage('document.activeElement.id === "status-title" && document.querySelector("#recovery-message").textContent.includes("shown below")');
  await choose('totp-start'); await credentials('+00123@axi.im', 'recovery'); await click('#recovery-form button[type="submit"]'); await wait('document.querySelector("#totp-qr svg")');
  await assertPage('document.activeElement.id === "challenge-title" && !document.querySelector("#challenge-cancel").matches(":disabled") && document.querySelector("#recovery-message").hidden');
  await assertPage('document.querySelector("#totp-secret").textContent === "JBSWY3DPEHPK3PXP"');
  await fill('#verification-code', '000123'); await click('#challenge-form button[type="submit"]'); await wait('document.querySelector("#status-totp").textContent.includes("enabled")');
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
  await choose('email-start'); await credentials('expired', 'recovery'); await fill('#recovery-email', 'new@example.net'); await click('#recovery-form button[type="submit"]'); await wait('!document.querySelector("#challenge-panel").hidden');
  await fill('#verification-code', '000123'); await click('#challenge-form button[type="submit"]'); await wait('document.querySelector("#recovery-message").textContent.includes("expired")');
  await assertPage('document.querySelector("#challenge-panel").hidden && !document.querySelector("#recovery-form button[type=submit]").disabled');
  await credentials('ab', 'recovery'); await click('#recovery-cancel'); await assertPage('document.querySelector("#recovery-password").value === ""');

  for (const mutation of ['confirm', 'remove']) {
    await go('/recovery/');
    await wait('document.querySelector(\'#recovery-action input[value="email-start"]\')?.disabled === false');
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
  await click('[data-password-toggle="signup-password"]');
  await assertPage('document.querySelector("#signup-password").type === "text" && document.querySelector(\'[data-password-toggle="signup-password"]\').getAttribute("aria-label") === "Hide password"');
  await click('#signup-submit'); await wait('document.querySelector("#signup-error").textContent.includes("temporarily unavailable")');
  await click('#signup-submit'); await wait('document.querySelector("[data-completion-downloads]")');
  const signups = fixtures.calls.filter(call => call.path === '/api/signup'); assert.equal(signups.length, 2); assert.equal(signups[0].key, signups[1].key);
  await assertPage('document.querySelector("#signup-password").value === "" && document.querySelector("#signup-password-confirm").value === "" && !document.body.textContent.includes("Expires in")');
  await assertPage('document.querySelector("#signup-password").type === "password" && document.querySelector(\'[data-password-toggle="signup-password"]\').getAttribute("aria-label") === "Show password"');
  await wait('document.querySelector("#pricing-catalog").dataset.state === "included" && document.querySelector(\'#recovery-action input[value="email-start"]\').checked');
  await assertPage('!document.querySelector("[data-package-price]") && !document.querySelector("#billing-checkout")');
  await assertPage('document.querySelector("[data-free-account-features]").textContent.includes("linked XMPP accounts is free") && document.querySelector("[data-free-account-features]").textContent.includes("Receiving email is always free.")');
  await assertPage('document.querySelector("[data-pricing-registration]").hidden && !document.querySelector("#pricing-catalog .pricing-actions").innerText.includes("New to Axichat?")');
  await assertPage('!document.querySelector("[data-continue-free]") && !document.querySelector("[data-completion-downloads]").hidden && document.querySelectorAll(".signup-completion > section").length === 3');
  await assertPage('Array.from(document.querySelectorAll(".completion-step")).map(section=>section.getAttribute("aria-labelledby")).join(",") === "completion-recovery-title,completion-downloads-title,pro-title" && !document.querySelector(".completion-step-note")');
  await assertPage('document.querySelector(".completion-help").textContent.includes("each available recovery method") && document.querySelector(".completion-summary").textContent.includes("No payment details are required")');
  await assertPage(`!document.querySelector('a[href*="billing/"]') && !document.querySelector('.pricing-disclosures')`);
  await assertPage('location.pathname === "/register/" && document.querySelector("#register-title").textContent === "Account ready" && !document.querySelector("[data-completion-downloads]").hidden');
  await assertPage('document.querySelector("#recovery-username").value === "+000123" && document.querySelector("#recovery-password").value === "" && !document.querySelector("#recovery-email-wrap").hidden');
  await assertPage('document.querySelector("#recovery-form button[type=submit]").textContent === "Send verification email"');
  await assertPage('document.querySelector("#recovery-action").hidden && document.querySelectorAll("[data-recovery-setup]").length === 2 && document.querySelector("#credentials-title").tagName === "H3" && document.querySelector("#challenge-title").tagName === "H3"');
  const beforeIncompleteSetup = fixtures.calls.length;
  await click('[data-recovery-setup="email-start"]');
  assert.equal(fixtures.calls.length, beforeIncompleteSetup, 'Setup must validate the password before sending a request'); assertions++;
  await assertPage('document.activeElement.id === "recovery-password"');
  await assertPage('document.querySelector("#alt-view").textContent.includes("Always check your spam or junk folder") && document.querySelector("#alt-view").textContent.includes("other emails from Axichat")');
  await assertPage('document.querySelector("#recovery-form").getBoundingClientRect().width > 0 && document.querySelector("#pricing-catalog").getBoundingClientRect().width > 0');
  for (const [width, theme] of [[320, 'light'], [390, 'dark'], [768, 'light'], [1440, 'light'], [1440, 'dark']]) {
    await cdp('Emulation.setDeviceMetricsOverride', {width,height:1000,deviceScaleFactor:1,mobile:width<500});
    await evaluate(`if(document.documentElement.dataset.theme!==${JSON.stringify(theme)})document.querySelector('[data-theme-toggle]').click()`);
    await new Promise(resolve=>setTimeout(resolve,400));
    await assertPage('document.documentElement.scrollWidth <= innerWidth && document.querySelector("[data-completion-downloads]").getBoundingClientRect().width <= 672');
    await assertPage('Array.from(document.querySelectorAll(".signup-completion > section")).every(section=>section.getBoundingClientRect().height > 0)');
    for (const id of ['completion-recovery-title','completion-downloads-title','pro-title']) {
      await click(`.completion-step-links a[href="#${id}"]`);
      await wait(`location.hash === '#${id}' && document.getElementById('${id}').getBoundingClientRect().top >= document.querySelector('.site-header').getBoundingClientRect().bottom && document.getElementById('${id}').getBoundingClientRect().bottom < innerHeight`);
      await assertPage(`document.activeElement.id === '${id}'`);
    }
    await assertPage(`(() => {
      const bounds=selector=>document.querySelector(selector).getBoundingClientRect();
      const column=bounds('#register-heading');
      const aligned=['[data-completion-downloads]','.completion-recovery','#pricing-catalog','#recovery-form'];
      return aligned.every(selector=>Math.abs(bounds(selector).left-column.left)<1&&Math.abs(bounds(selector).width-column.width)<1)
        && Math.abs(bounds('.app-store-download').left-column.left)<1
        && Math.abs(bounds('[data-completion-downloads]').width-Math.min(672,innerWidth-40))<1
        && ['#completion-downloads-title','#completion-recovery-title','#pro-title'].every(selector=>Math.abs(bounds(selector).left-column.left)<1)
        && parseFloat(getComputedStyle(document.querySelector('#register-title')).fontSize)>parseFloat(getComputedStyle(document.querySelector('#completion-recovery-title')).fontSize)
        && parseFloat(getComputedStyle(document.querySelector('#completion-recovery-title')).fontSize)>parseFloat(getComputedStyle(document.querySelector('#credentials-title')).fontSize)
        && ['#completion-downloads-title','#completion-recovery-title','#pro-title','#credentials-title'].every(selector=>getComputedStyle(document.querySelector(selector)).fontFamily===getComputedStyle(document.querySelector('#register-title')).fontFamily)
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
  await fill('#verification-code', '000123'); await click('#challenge-form button[type=submit]');
  await wait('document.querySelector("#challenge-panel").hidden && document.querySelector("#status-email").textContent.includes("n***")');
  await wait('document.activeElement.id === "status-title" && document.activeElement.getBoundingClientRect().top >= document.querySelector(".site-header").getBoundingClientRect().bottom && document.activeElement.getBoundingClientRect().bottom < innerHeight');
  await assertPage('!document.querySelector("[data-completion-downloads]").hidden && document.querySelector("#pricing-catalog").dataset.state === "included" && document.querySelector("#recovery-password").value === ""');
  await fill('#recovery-email','invalid email');
  await fill('#recovery-password', fixtures.fixturePassword); await click('[data-recovery-setup="totp-start"]');
  await wait('document.querySelector("#totp-qr svg")');
  await assertPage('document.activeElement.id === "challenge-title" && document.querySelector("#challenge-title").tagName === "H3"');
  await fill('#verification-code','111111'); await click('#challenge-form button[type=submit]');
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
  fixtures.setRecoveryMethods({email:false,totp:false}); fixtures.setCatalogMode('unavailable'); await go('/register/?preview=signup-success');
  await wait('document.querySelector("#capabilities-message")?.textContent.includes("No recovery methods") && document.querySelector("#pricing-catalog")?.dataset.state === "included"');
  await assertPage('document.querySelector(\'#recovery-action input[value="status"]\').checked && !document.querySelector("[data-completion-downloads]").hidden && !document.querySelector("#catalog-retry")');
  await assertPage('Array.from(document.querySelectorAll("[data-recovery-setup-task]")).every(task=>task.hidden) && document.querySelector(".recovery-credentials").hidden');
  fixtures.setRecoveryMethods({email:true,totp:true}); fixtures.setCatalogMode('fresh'); fixtures.failNextRecoveryCapabilities(1); await go('/register/?preview=signup-success');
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
  const protectedCalls = fixtures.calls.filter(call => call.path !== '/api/signup');
  assert(protectedCalls.every(call => call.data.password === fixtures.fixturePassword && !('xmpp_password' in call.data)));
  await assertPage('!Object.keys(localStorage).some(key => /password|token|secret|credential|session/i.test(key))');


  for (const page of ['plans', 'billing', 'recovery', 'register', 'terms', 'privacy']) for (const width of [320, 390, 768, 1024, 1440]) for (const theme of ['light', 'dark']) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 500 });
    await go(`/${page}/`);
    await evaluate(`if (document.documentElement.dataset.theme !== '${theme}') document.querySelector('[data-theme-toggle]').click()`);
    await evaluate('document.fonts.ready');
    await assertPage('document.documentElement.scrollWidth <= innerWidth');
    await assertPage('!document.querySelector("#billing-checkout") && !document.querySelector("[data-package-price]")');
    await assertPage(`document.querySelector('iframe[data-status-badge]').src.endsWith('?theme=${theme}') && !document.querySelector('.footer-status-link')`);
  }
  await cdp('Emulation.setScriptExecutionDisabled', { value: true });
  for (const page of ['plans', 'billing', 'recovery']) {
    await go(`/${page}/`, false);
    await assertPage('Array.from(document.querySelectorAll("input[name=username], input[name=password], input[name=code], button[type=submit]")).every(element => element.matches(":disabled"))');
    await assertPage('Array.from(document.forms).every(form => form.method === "post")');
    await assertPage('!document.querySelector("#billing-checkout") && !document.querySelector("[data-package-price]")');
  }
  await cdp('Emulation.setScriptExecutionDisabled', { value: false });
  assert.equal(checkoutAttempts, 0);
  const checked = process.argv.includes('--account-flows') ? 'signup completion, recovery, credential cleanup, and responsive themes' : 'included access, paused purchases, subscription management, return status, recovery, signup, and responsive themes';
  console.log(`Passed ${assertions} browser assertions for ${checked}. Local fixtures only; no live accounts or payments.`);
}

try {
  if (process.argv.includes('--signup-username')) await checkSignupUsernames({ cdp, evaluate, wait, go, fill, click, assertPage, fixtures });
  else if (process.argv.includes('--trials') || process.argv.includes('--charging-deferred')) { await verifyIncludedAccess(); await verifyDeferredBilling(); console.log(`Passed ${assertions} charging-deferred browser assertions using local fixtures.`); }
  else if (process.argv.includes('--header')) await checkSiteHeader({ cdp, evaluate, wait, go, assertPage });
  else if (process.argv.includes('--post-signup-pricing')) { await verifyIncludedAccess(); console.log(`Passed ${assertions} included-access browser assertions using local fixtures.`); }
  else await verifyWebsite();
} catch (error) {
  console.error('Fixture browser check failed. Network failures:', networkFailures);
  throw error;
} finally {
  await cdp('Fetch.disable'); await fixtures.close(); socket.close();
  await fetch(`${endpoint}/json/close/${target.id}`);
}
