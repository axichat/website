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
  else if (request.url.startsWith('https://checkout.example.invalid/')) body = '<!doctype html><title>Synthetic checkout fixture</title><p>Local browser test only. No payment was made.</p>';
  else if (request.url === 'https://status.axi.chat/index.json') body = JSON.stringify({
    data: { type: 'status_page', relationships: { resources: { data: [{ type: 'status_page_resource', id: 'mail' }] }, status_reports: { data: maintenanceActive ? [{ type: 'status_report', id: 'maintenance' }] : [] } } },
    included: [{ type: 'status_page_resource', id: 'mail', attributes: { public_name: 'axi.im' } }, ...(maintenanceActive ? [{ type: 'status_report', id: 'maintenance', attributes: { report_type: 'maintenance', starts_at: new Date(Date.now() - 1000).toISOString(), ends_at: new Date(Date.now() + 60000).toISOString(), affected_resources: [{ status_page_resource_id: 'mail' }] } }] : [])],
  });
  else body = JSON.stringify({ tag_name: 'v0.8.9', assets: [] });
  void cdp('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: request.url.includes('config.js') ? 'application/javascript' : 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body: Buffer.from(body).toString('base64') });
});
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `window.turnstile={render:(element,options)=>{queueMicrotask(()=>options.callback('local-fixture-only'));return 'fixture-widget';},remove:()=>{},reset:()=>{}};` });

async function verifyPostSignupPricing() {
  await go('/register/?preview=signup-success');
  await wait('document.querySelector("#pricing-catalog")?.dataset.state === "ready"');
  const freeFeaturesHtml = await evaluate('document.querySelector("[data-pricing-free-context] [data-free-account-features]").outerHTML');
  await assertPage('!document.querySelector("[data-pricing-free-context]").hidden && document.querySelector("#catalog-description").textContent === "Send email from your linked email accounts." && !document.querySelector("#catalog-description").parentElement.contains(document.querySelector("[data-pricing-free-context]"))');
  for (const width of [320, 390, 768, 1440]) for (const theme of ['light', 'dark']) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 500 });
    await evaluate(`if (document.documentElement.dataset.theme !== '${theme}') document.querySelector('[data-theme-toggle]').click()`);
    await evaluate('document.fonts.ready'); await new Promise(resolve => setTimeout(resolve, 400));
    await assertPage(`(() => {
      const context = document.querySelector('[data-pricing-free-context] [data-free-account-features]');
      const copy = context.getBoundingClientRect();
      const description = document.querySelector('#catalog-description').getBoundingClientRect();
      const prices = document.querySelector('#catalog-packages').getBoundingClientRect();
      return document.documentElement.scrollWidth <= innerWidth && copy.height > 0
        && description.bottom <= copy.top && copy.bottom <= prices.top
        && context.children.length === 3 && getComputedStyle(context).listStyleType === 'disc'
        && getComputedStyle(context).fontSize === getComputedStyle(document.querySelector('#catalog-description')).fontSize;
    })()`);
    if ([320, 1440].includes(width)) {
      await evaluate('document.querySelector("#pro-title").scrollIntoView({block:"start",behavior:"instant"})');
      const screenshot = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      await mkdir('.ui-review', { recursive: true });
      await writeFile(`.ui-review/post-signup-pricing-${width}-${theme}.png`, Buffer.from(screenshot.data, 'base64'));
    }
  }
  fixtures.setCatalogMode('unavailable'); await go('/register/?preview=signup-success');
  await wait('document.querySelector("#pricing-catalog")?.dataset.state === "error"');
  await assertPage('!document.querySelector("[data-pricing-free-context]").hidden && document.querySelector("#catalog-description").hidden && !document.querySelector("#catalog-message").hidden');
  fixtures.setCatalogMode('fresh'); await go('/plans/'); await wait('document.querySelector("#pricing-catalog").dataset.state === "ready"');
  await assertPage('document.querySelector("[data-pricing-free-context]").hidden && document.querySelector(".pricing-free").textContent.includes("Receiving email is always free.")');
  await assertPage(`document.querySelector('.pricing-free [data-free-account-features]').outerHTML === ${JSON.stringify(freeFeaturesHtml)}`);
  console.log(`Passed ${assertions} focused post-signup pricing checks, including both themes, narrow/wide layouts, catalog failure and public comparison. Fixtures only.`);
}

async function verifyCatalogTrials() {
  const trial = '30 days free, then ';
  async function checkPrices(monthly, annual) {
    assert.deepEqual(await evaluate('Array.from(document.querySelectorAll("#catalog-packages [data-package-price]"), price => price.innerText)'), [monthly, annual]);
  }
  for (const [monthly, annual] of [[undefined, undefined], [0, 0], [30, 0], [0, 30]]) {
    Object.assign(fixtures.trialDays, { monthly, annual });
    await go('/plans/'); await wait('document.querySelector("#pricing-catalog").dataset.state === "ready"');
    await checkPrices(monthly === 30 ? trial + '$7.63/month.' : '$7.63', annual === 30 ? trial + '$65.12/year.' : '$65.12');
    await assertPage('document.querySelector("#pricing-catalog .primary-action").textContent === "Upgrade to Axichat Pro" && document.querySelector("[data-pricing-registration] + span").innerText === "Choose your billing frequency in checkout."');
  }
  Object.assign(fixtures.trialDurations, { monthly: 'P1M', annual: 'P30D' });
  Object.assign(fixtures.trialDays, { monthly: 0, annual: 0 });
  for (const page of ['/plans/', '/register/?preview=signup-success']) {
    await go(page); await wait('document.querySelector("#pricing-catalog")?.dataset.state === "ready"');
    await checkPrices('1 month free, then $7.63/month.', trial + '$65.12/year.');
  }
  Object.assign(fixtures.trialDurations, { monthly: 'P7D', annual: 'P1M' });
  Object.assign(fixtures.trialDays, { monthly: 30, annual: 0 });
  await cdp('Emulation.setLocaleOverride', { locale: 'en-AU' });
  await go('/plans/'); await wait('document.querySelector("#pricing-catalog").dataset.state === "ready"');
  const annualPrice = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'USD' }).format(65.12);
  await assertPage(`document.querySelector(".price-card__trial").innerText === ${JSON.stringify('1 month free, then ' + annualPrice + '/year.')}`);
  for (const width of [320, 390, 768, 1000, 1440]) for (const theme of ['light', 'dark']) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 });
    await evaluate(`if (document.documentElement.dataset.theme !== '${theme}') document.querySelector('[data-theme-toggle]').click()`);
    await assertPage(`(() => {
      const rate = document.querySelector(".price-card__trial span");
      const card = rate.closest("article").getBoundingClientRect();
      const bounds = rate.getBoundingClientRect();
      return rate.getClientRects().length === 1 && bounds.width > 0 && bounds.left >= card.left && bounds.right <= card.right && document.documentElement.scrollWidth <= innerWidth;
    })()`);
  }
  await cdp('Emulation.setLocaleOverride', { locale: 'en-US' });
  fixtures.setCatalogMode('stale');
  await go('/plans/'); await wait('document.querySelector("#pricing-catalog").dataset.state === "stale"');
  await checkPrices('$7.63', '$65.12');
  fixtures.setCatalogMode('unavailable');
  await click('#catalog-retry'); await wait('document.querySelector("#catalog-message").innerText.includes("Displayed prices may be outdated")');
  await checkPrices('$7.63', '$65.12');
  fixtures.setCatalogMode('fresh');
  await go('/plans/'); await wait('document.querySelector("#pricing-catalog").dataset.state === "ready"');
  await checkPrices('$7.63', '1 month free, then $65.12/year.');
  Object.assign(fixtures.trialDurations, { monthly: undefined, annual: undefined });
  Object.assign(fixtures.trialDays, { monthly: undefined, annual: undefined });
  await go('/billing/?checkout=return');
  await credentials('paid'); await click('#billing-continue');
  await wait('document.querySelector("#billing-message").innerText.startsWith("External sending is active.")');
  await assertPage('document.querySelector("#purchase-panel").hidden && !document.querySelector("#management-link").hidden');
}

async function verifyWebsite() {
  await verifyCatalogTrials();
  const identityCallsBeforeBrowsing = fixtures.calls.filter(call => call.path.endsWith('/identity')).length;
  await go('/');
  const siteFont = await evaluate('getComputedStyle(document.body).fontFamily');
  await assertPage('document.documentElement.dataset.landingTypeface === "inter" && getComputedStyle(document.querySelector(".axi-title__text")).fontFamily.includes("Gabarito")');
  await checkSiteHeader({ cdp, evaluate, wait, go, assertPage });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await go('/plans/'); await wait('document.querySelector("[data-package-price]")?.textContent === "$7.63"');
  await assertPage('document.querySelector("h1").textContent === "Pricing"');
  await assertPage('document.querySelector(".page-heading").textContent.trim() === "Pricing"');
  await assertPage('Array.from(document.querySelectorAll("[data-package-label]")).map(label => label.textContent).join(",") === "Monthly,Annual"');
  await assertPage('document.querySelector("#pro-title").textContent === "Axichat Pro" && document.querySelector("#pricing-catalog .pricing-actions .primary-action").textContent === "Upgrade to Axichat Pro"');
  await assertPage('document.querySelector("#free-title").textContent === "Free" && document.querySelector(".pricing-free").textContent.includes("No payment details required") && document.querySelector("#free-register").getAttribute("href") === "/register/" && !document.querySelector("#pricing-catalog #free-register")');
  await assertPage('document.querySelector(".pricing-free").textContent.includes("Send email from your @axi.im account.") && document.querySelector(".pricing-free").textContent.includes("Receiving email is always free.") && !document.querySelector(".pricing-options .pricing-disclosures") && document.querySelector(".pricing-comparison-disclosures .text-action").getAttribute("href") === "/billing/#manage-title"');
  await assertPage('document.querySelectorAll(".pricing-free > ul.pricing-features > li").length === 3 && document.querySelector(".pricing-free > ul > li + li").textContent === "Receiving email is always free." && document.querySelector(".pricing-free > ul > li:last-child").textContent === "Sending from linked XMPP accounts is free." && document.querySelector("#catalog-description").parentElement.tagName === "UL" && !document.querySelector(".pricing-inclusion")');
  await assertPage('!document.querySelector("[data-free-inheritance]").hidden && document.querySelector("[data-free-inheritance]").textContent === "Everything in Free."');
  await assertPage('!document.querySelector("[data-pricing-registration]").hidden && document.querySelector("[data-pricing-registration] + span").textContent === "Choose your billing frequency in checkout."');
  await click('[data-pricing-registration] a'); await wait('location.pathname === "/register/" && document.querySelector("#signup-form")');
  await go('/plans/'); await wait('document.querySelector("#pricing-catalog").dataset.state === "ready"');
  await click('#free-register'); await wait('location.pathname === "/register/" && document.querySelector("#signup-form")');
  await go('/plans/'); await wait('document.querySelector("#pricing-catalog").dataset.state === "ready"');
  await assertPage('document.querySelector("#catalog-description").textContent === "Send email from your linked email accounts." && Array.from(document.querySelectorAll("[data-package-name]")).every(offer => offer.hidden)');
  await assertPage('!document.querySelector("#pricing-catalog").innerText.includes("Billed monthly.") && !document.querySelector("#pricing-catalog").innerText.includes("Billed annually.")');
  await assertPage('document.querySelector("#pro-title").getBoundingClientRect().bottom <= document.querySelector("#catalog-packages").getBoundingClientRect().top && document.querySelector("#catalog-packages").getBoundingClientRect().bottom <= document.querySelector("#pricing-catalog > .pricing-features").getBoundingClientRect().top && document.querySelector("#catalog-description").getBoundingClientRect().bottom <= document.querySelector("#pricing-catalog .pricing-actions").getBoundingClientRect().top && document.querySelector("#pricing-catalog .pricing-actions").getBoundingClientRect().bottom <= document.querySelector(".pricing-disclosures").getBoundingClientRect().top');
  await assertPage('document.querySelector("#catalog-message").hidden && !document.querySelector("#catalog-tax").hidden && Array.from(document.querySelectorAll("[data-package-tax]")).every(note => note.hidden)');
  await assertPage('document.querySelector("#catalog-retry").hidden');
  fixtures.setTaxMode('mixed'); await go('/plans/');
  await wait('document.querySelectorAll("[data-package-tax]").length === 2 && Array.from(document.querySelectorAll("[data-package-tax]")).every(note => !note.hidden)');
  await assertPage('document.querySelector("[data-package-id=monthly] [data-package-tax]").textContent.includes("added") && document.querySelector("[data-package-id=annual] [data-package-tax]").textContent.includes("Includes")');
  fixtures.setTaxMode('unspecified'); await go('/plans/');
  await wait('document.querySelectorAll("[data-package-tax]").length === 2 && document.querySelector("#catalog-tax").hidden && Array.from(document.querySelectorAll("[data-package-tax]")).every(note => note.hidden)');
  await assertPage('!document.querySelector("#pricing-catalog").innerText.includes("Final taxes are shown at checkout.") && document.querySelector(".pricing-terms").innerText.includes("Hosted checkout shows the final taxes")');
  fixtures.setTaxMode('exclusive'); await go('/plans/'); await wait('!document.querySelector("#catalog-tax").hidden');
  await assertPage('document.querySelector("#pricing-compatibility").innerText.includes("v0.9.0 or later") && document.querySelector("#pricing-compatibility").innerText.includes("app-store reviews")');
  const originalName = fixtures.packageNames.monthly;
  fixtures.packageNames.monthly = 'A different catalog offer with <em>literal text</em>.';
  await go('/plans/'); await wait(`document.querySelector('[data-package-name]')?.textContent === ${JSON.stringify(fixtures.packageNames.monthly)}`);
  await assertPage('document.querySelector("#catalog-description").hidden && !document.querySelector("[data-package-name]").hidden && !document.querySelector("#catalog-packages em")');
  fixtures.packageNames.monthly = originalName;
  await go('/plans/'); await wait('document.querySelector("#catalog-description")?.hidden === false && document.querySelector("[data-package-name]")?.hidden === true');
  await assertPage(`getComputedStyle(document.body).fontFamily === ${JSON.stringify(siteFont)}`);
  await assertPage('document.querySelector("#catalog-packages").getAttribute("aria-busy") === "false"');
  await assertPage('!document.querySelector("#billing-form") && !document.querySelector("input[type=password]") && !document.querySelector("#management-link")');
  await assertPage('document.querySelector("#pricing-catalog .pricing-actions .primary-action").getAttribute("href") === "/billing/"');
  await assertPage(`Array.from(document.querySelectorAll('.footer-navigation > div')).some(group => group.querySelector('h2').textContent === 'Account' && group.querySelector('a[href="/billing/"]') && group.querySelector('a[href="/recovery/"]').textContent === 'Recovery settings')`);
  await assertPage(`Array.from(document.querySelectorAll('.footer-navigation > div')).some(group => group.querySelector('h2').textContent === 'Product' && group.querySelector('a[href="/plans/"]') && !group.querySelector('a[href="/recovery/"]'))`);
  assert.equal(fixtures.calls.filter(call => call.path.endsWith('/identity')).length, identityCallsBeforeBrowsing);
  fixtures.setCatalogMode('stale'); await go('/plans/'); await wait('document.querySelector("#pricing-catalog").dataset.state === "stale"');
  await assertPage('!document.querySelector("#catalog-retry").hidden && document.querySelector("#catalog-retry").textContent === "Try again"');
  await assertPage('document.querySelector("#catalog-message").textContent.includes("outdated") && document.querySelector("[data-package-price]").textContent === "$7.63"');
  fixtures.setCatalogMode('unavailable'); await click('#catalog-retry'); await wait('document.querySelector("#catalog-message").textContent.includes("temporarily unavailable")');
  await assertPage('document.querySelector("#pricing-catalog").dataset.state === "stale" && document.querySelector("[data-package-price]").textContent === "$7.63" && document.querySelector("#catalog-retry").disabled');
  await go('/plans/'); await wait('document.querySelector("#pricing-catalog").dataset.state === "error"');
  await assertPage('document.querySelector("#catalog-packages").children.length === 0 && document.querySelector("#catalog-packages").getAttribute("aria-busy") === "false"');
  await assertPage('document.querySelector("#free-register").getBoundingClientRect().width > 0 && !document.querySelector("#free-register").hasAttribute("aria-disabled")');
  await assertPage('document.querySelector("[data-free-inheritance]").hidden && document.querySelector("#catalog-description").hidden && getComputedStyle(document.querySelector("#catalog-description").parentElement).display === "none" && document.querySelector("#catalog-message").textContent.includes("Pro prices and details could not be loaded.")');
  await assertPage('!document.querySelector("[data-pricing-registration]").hidden && document.querySelector("[data-pricing-registration] a").getAttribute("href") === "/register/"');
  fixtures.setCatalogMode('fresh'); await go('/plans/'); await wait('document.querySelector("[data-package-price]")');
  await click('#pricing-catalog .pricing-actions .primary-action'); await wait('location.pathname === "/billing/" && document.querySelector("#billing-form") && !document.querySelector("#management-link").hidden');
  await assertPage('document.querySelector("h1").textContent === "Manage billing" && !document.querySelector("#catalog-packages")');
  await assertPage(`getComputedStyle(document.body).fontFamily === ${JSON.stringify(siteFont)}`);
  await assertPage('document.querySelector("#purchase-panel").hidden && !document.querySelector("#compatible-client") && !document.querySelector("#billing-form").textContent.includes("renew automatically")');
  await assertPage('document.querySelector(".billing-register .secondary-action").getAttribute("href") === "/register/" && document.querySelector(".billing-register").textContent.includes("Register") && document.querySelector(".billing-register").textContent.includes("@axi.im")');
  await assertPage('document.querySelector("#catalog-retry").hidden && document.querySelector(\'.footer-links a[href="/billing/"]\').textContent === "Manage billing"');
  await assertPage(`Array.from(document.querySelectorAll('.form-field > .field-control')).every(field => parseFloat(getComputedStyle(field).fontSize) >= 16 && field.getBoundingClientRect().height >= 44)`);
  await assertPage('document.querySelector(\'label[for="billing-username"]\').textContent === "Username" && document.querySelector(\'label[for="billing-password"]\').textContent === "Password" && document.querySelector("[data-account-domain]").textContent === "@axi.im" && !document.querySelector(".page-links")');
  await credentials('+00123@AXI.IM');
  await assertPage('document.querySelector("#billing-username").value === "+00123" && !document.querySelector("#billing-username").hasAttribute("minlength")');
  await click('[data-password-toggle="billing-password"]');
  await assertPage('document.querySelector("#billing-password").type === "text" && document.querySelector(\'[data-password-toggle="billing-password"]\').getAttribute("aria-label") === "Hide password"');
  await click('#billing-cancel');
  await assertPage('document.querySelector("#billing-password").type === "password" && document.querySelector("#billing-password").value === "" && document.querySelector(\'[data-password-toggle="billing-password"]\').getAttribute("aria-pressed") === "false"');
  await fill('#billing-username', 'name@another.example');
  await assertPage('!document.querySelector("#billing-username").checkValidity()');
  await credentials('free'); await click('#billing-form button[type="submit"]');
  await wait('!document.querySelector("#purchase-panel").hidden && !document.querySelector("#billing-checkout").disabled');
  await assertPage('location.pathname === "/billing/" && document.querySelector("#billing-password").value === "" && document.querySelector("#purchase-compatibility").textContent.includes("v0.9.0 or later")');
  await assertPage('document.activeElement.id === "purchase-title"');
  await evaluate('window.__billingNow=Date.now;Date.now=()=>window.__billingNow()+300001');
  await click('#billing-checkout');
  await assertPage('document.querySelector("#purchase-panel").hidden && document.querySelector("#billing-message").textContent.includes("expired") && location.pathname === "/billing/"');
  await evaluate('Date.now=window.__billingNow;delete window.__billingNow');
  await credentials('free'); await click('#billing-form button[type=submit]'); await wait('!document.querySelector("#purchase-panel").hidden');
  await fill('#billing-username', 'another');
  await assertPage('document.querySelector("#purchase-panel").hidden && document.querySelector("#billing-checkout").disabled');
  await credentials('free'); await click('#billing-form button[type=submit]'); await wait('!document.querySelector("#purchase-panel").hidden');
  await fill('#billing-password', fixtures.fixturePassword);
  await assertPage('document.querySelector("#purchase-panel").hidden && document.querySelector("#billing-password").value.length > 0');
  await credentials('free'); await click('#billing-form button[type=submit]'); await wait('!document.querySelector("#purchase-panel").hidden && !document.querySelector("#billing-checkout").disabled');
  fixtures.setBillingIdentity('free', { billing_action: 'manage', subscription_management_required: true, checkout_ready: false });
  await click('#billing-checkout');
  await wait('document.querySelector("#purchase-panel").hidden && document.querySelector("#billing-message").textContent.includes("existing subscription")');
  await assertPage('location.pathname === "/billing/"');
  fixtures.setBillingIdentity('free', null);
  for (const name of ['paid', 'paused', 'unsynced']) {
    await credentials(name); await click('#billing-form button[type="submit"]');
    await wait('document.querySelector("#billing-form").getAttribute("aria-busy") === "false"');
    await assertPage(name === 'unsynced' ? 'document.querySelector("#billing-message").textContent.includes("temporarily unavailable")' : 'document.querySelector("#billing-message").textContent.includes("Manage the existing subscription")');
    await assertPage('document.querySelector("#purchase-panel").hidden');
  }
  fixtures.setCatalogMode('stale'); await go('/billing/');
  await wait('document.querySelector("#management-link")?.hidden === false');
  await assertPage('document.querySelector("#catalog-message").hidden && document.querySelector("#catalog-retry").hidden');
  await credentials('free'); await click('#billing-form button[type=submit]'); await wait('!document.querySelector("#purchase-panel").hidden && !document.querySelector("#billing-checkout").disabled');
  await click('#billing-checkout'); await wait('document.querySelector("#billing-message").textContent.includes("fresh prices")');
  fixtures.setCatalogMode('unavailable'); await go('/billing/'); await wait('document.querySelector("#catalog-message").textContent.includes("temporarily unavailable")');
  await credentials('paused'); await click('#billing-form button[type="submit"]'); await wait('!document.querySelector("#management-link").hidden');
  await assertPage('document.querySelector("#management-link").href === "https://portal.example.invalid/existing" && document.querySelector("#purchase-panel").hidden');
  fixtures.setCatalogMode('fresh');
  const callsBeforeReturn = fixtures.calls.length;
  await go('/plans/?checkout=return&customer_id=untrusted&success=true', true, '/billing/');
  await wait('!document.querySelector("#checkout-return-help").hidden');
  await assertPage('location.search === "?checkout=return&customer_id=untrusted&success=true" && document.querySelector("#billing-continue").textContent === "Check access"');
  assert.equal(fixtures.calls.length, callsBeforeReturn);
  await go('/billing/?checkout=return&customer_id=untrusted&success=true');
  await wait('!document.querySelector("#management-link").hidden'); await credentials('pending'); await click('#billing-continue');
  await wait('document.querySelector("#billing-message").textContent.includes("External sending is not currently active.")');
  await assertPage('location.pathname === "/billing/" && document.querySelector("#billing-password").value === "" && document.querySelector("#purchase-panel").hidden');
  await assertPage('document.querySelector("#billing-continue").textContent === "Check access"');
  await credentials('slow'); await click('#billing-form button[type="submit"]');
  await assertPage('!document.querySelector("#billing-cancel").disabled');
  await click('#billing-cancel');
  await new Promise(resolve => setTimeout(resolve, 600));
  await assertPage('document.querySelector("#billing-password").value === "" && document.querySelector("#billing-message").textContent.includes("Credentials cleared") && document.querySelector("#purchase-panel").hidden');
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
  await credentials('free'); await click('#billing-form button[type="submit"]');
  await wait('!document.querySelector("#purchase-panel").hidden && !document.querySelector("#billing-checkout").disabled');
  await click('#billing-checkout');
  await wait('location.hostname === "checkout.example.invalid"');
  await assertPage('location.pathname === "/fixture/axi_fixture" && !location.search && !location.hash');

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
  await wait('document.querySelector("#pricing-catalog").dataset.state === "ready" && document.querySelector(\'#recovery-action input[value="email-start"]\').checked');
  await assertPage('document.querySelector("[data-free-inheritance]").hidden && document.querySelector("#catalog-description").getBoundingClientRect().bottom <= document.querySelector("#catalog-packages").getBoundingClientRect().top');
  await assertPage('!document.querySelector("[data-pricing-free-context]").hidden && document.querySelector("[data-pricing-free-context]").textContent.includes("linked XMPP accounts is free") && document.querySelector("[data-pricing-free-context]").textContent.includes("Receiving email is always free.")');
  await assertPage('document.querySelector("[data-pricing-registration]").hidden && !document.querySelector("#pricing-catalog .pricing-actions").innerText.includes("New to Axichat?")');
  await assertPage('!document.querySelector("[data-continue-free]") && !document.querySelector("[data-completion-downloads]").hidden && document.querySelectorAll(".signup-completion > section").length === 3');
  await assertPage('Array.from(document.querySelectorAll(".completion-step")).map(section=>section.getAttribute("aria-labelledby")).join(",") === "completion-recovery-title,completion-downloads-title,pro-title" && document.querySelector(".completion-step-note").textContent === "Optional"');
  await assertPage('document.querySelector(".completion-help").textContent.includes("each available recovery method") && document.querySelector(".completion-summary").textContent.includes("Axichat Pro is optional")');
  await assertPage('Array.from(document.querySelectorAll(".pricing-actions > a")).every(link=>link.target === "_blank" && link.relList.contains("noopener") && document.getElementById(link.getAttribute("aria-describedby")).textContent.includes("new tab"))');
  const tabsBeforeBilling = new Set((await (await fetch(`${endpoint}/json/list`)).json()).map(tab=>tab.id));
  await cdp('Runtime.evaluate', {expression:'document.querySelector(".pricing-actions .primary-action").click()',userGesture:true});
  let billingTab;
  for (let attempt=0;attempt<40;attempt++) {
    billingTab=(await (await fetch(`${endpoint}/json/list`)).json()).find(tab=>!tabsBeforeBilling.has(tab.id) && tab.url.startsWith(origin+'/billing/'));
    if (billingTab) break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert(billingTab, 'The upgrade link should open billing in a separate tab'); assertions++;
  await fetch(`${endpoint}/json/close/${billingTab.id}`);
  await assertPage('location.pathname === "/register/" && document.querySelector("#register-title").textContent === "Account ready" && !document.querySelector("[data-completion-downloads]").hidden');
  await assertPage('document.querySelector("#recovery-username").value === "+000123" && document.querySelector("#recovery-password").value === "" && !document.querySelector("#recovery-email-wrap").hidden');
  await assertPage('document.querySelector("#recovery-form button[type=submit]").textContent === "Send verification email"');
  await assertPage('document.querySelector("#recovery-action").hidden && document.querySelectorAll("[data-recovery-setup]").length === 2 && document.querySelector("#credentials-title").tagName === "H3" && document.querySelector("#challenge-title").tagName === "H3"');
  const beforeIncompleteSetup = fixtures.calls.length;
  await click('[data-recovery-setup="email-start"]');
  assert.equal(fixtures.calls.length, beforeIncompleteSetup, 'Setup must validate the password before sending a request'); assertions++;
  await assertPage('document.activeElement.id === "recovery-password"');
  await assertPage('document.querySelector("#alt-view").textContent.includes("Always check your spam or junk folder") && document.querySelector("#alt-view").textContent.includes("other emails from Axichat")');
  await assertPage('Array.from(document.querySelectorAll("[data-package-label]")).map(e=>e.textContent).join(",") === "Monthly,Annual" && document.querySelector("#catalog-description").textContent === "Send email from your linked email accounts."');
  await assertPage('document.querySelector("#alt-view a[href=\\"/billing/\\"]").textContent === "Upgrade to Axichat Pro"');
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
  await assertPage('!document.querySelector("[data-completion-downloads]").hidden && document.querySelector("#pricing-catalog").dataset.state === "ready" && document.querySelector("#recovery-password").value === ""');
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
  await wait('document.querySelector("#capabilities-message")?.textContent.includes("No recovery methods") && document.querySelector("#pricing-catalog")?.dataset.state === "error"');
  await assertPage('document.querySelector(\'#recovery-action input[value="status"]\').checked && !document.querySelector("[data-completion-downloads]").hidden && !document.querySelector("#catalog-retry").hidden');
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
    if (page === 'plans') {
      await assertPage(`(() => {
        const free=document.querySelector('.pricing-free').getBoundingClientRect();
        const pro=document.querySelector('#pricing-catalog').getBoundingClientRect();
        const comparison=document.querySelector('.pricing-options').getBoundingClientRect();
        const heading=document.querySelector('.page-heading').getBoundingClientRect();
        const freeTitle=document.querySelector('#free-title'),proTitle=document.querySelector('#pro-title');
        const buttons=[document.querySelector('#free-register'),document.querySelector('#pricing-catalog .primary-action')].map(button=>button.getBoundingClientRect());
        const features=[document.querySelector('.pricing-free > .pricing-features'),document.querySelector('#pricing-catalog > .pricing-features')].map(list=>list.getBoundingClientRect());
        return Math.abs(free.width-pro.width)<1
          && Math.abs(comparison.left+comparison.width/2-heading.left-heading.width/2)<1
          && getComputedStyle(freeTitle).fontSize===getComputedStyle(proTitle).fontSize
          && (comparison.width>=896 ? Math.abs(free.top-pro.top)<1 && Math.abs(buttons[0].top-buttons[1].top)<1 && Math.abs(features[0].top-features[1].top)<1 : free.bottom<=pro.top && features[0].top-freeTitle.getBoundingClientRect().bottom<40);
      })()`);
      await assertPage(`Array.from(document.querySelectorAll('.price-card')).every(card => {
        const localFeature=card.querySelector('[data-package-name]');
        const benefit = getComputedStyle(localFeature.hidden ? document.querySelector('#catalog-description') : localFeature);
        const price = getComputedStyle(card.querySelector('.account-price'));
        const region = getComputedStyle(card.querySelector('.price-card__price'));
        return parseFloat(price.fontSize) <= parseFloat(benefit.fontSize) * 1.25
          && parseFloat(benefit.fontSize)<parseFloat(getComputedStyle(document.querySelector('#pro-title')).fontSize)
          && Number(benefit.fontWeight)===400
          && benefit.color===getComputedStyle(document.querySelector('.pricing-free .pricing-features')).color
          && benefit.color!==getComputedStyle(document.body).color
          && region.backgroundColor === 'rgba(0, 0, 0, 0)';
      })`);
      await assertPage('document.querySelector("[data-package-label]").textContent === "Monthly" && document.querySelector("#catalog-packages").getBoundingClientRect().bottom <= document.querySelector("#pricing-catalog > .pricing-features").getBoundingClientRect().top');
      await assertPage('document.querySelector("#pricing-compatibility").getBoundingClientRect().width === document.querySelector(".pricing-terms").getBoundingClientRect().width && document.querySelector("#pricing-compatibility").getBoundingClientRect().bottom <= document.querySelector(".pricing-terms").getBoundingClientRect().top');
      await assertPage(`(() => {
        const links = [...document.querySelectorAll('.footer-links > a')];
        const height = links[0].getBoundingClientRect().height;
        return links.every(link => Math.abs(link.getBoundingClientRect().height - height) < 1);
      })()`);
      await assertPage(`(() => {
        const words = [...document.querySelector('.footer-register').children];
        return words.every(word => Math.abs(word.getBoundingClientRect().top - words[0].getBoundingClientRect().top) < 1);
      })()`);
      await assertPage(`(() => {
        const footer = document.querySelector('.site-footer');
        const metadata = footer.querySelector('.footer-meta');
        return metadata.getBoundingClientRect().top >= footer.querySelector('.footer-layout').getBoundingClientRect().bottom
          && metadata.contains(footer.querySelector('#footer-year')) && metadata.contains(footer.querySelector('iframe[data-status-badge]'));
      })()`);
    }
    const screenshot = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    await writeFile(`.ui-review/${page}-${width}-${theme}.png`, Buffer.from(screenshot.data, 'base64'));
  }
  for (const width of [767, 768, 800, 1024]) for (const theme of ['light', 'dark']) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
    await go('/__design/components/');
    await evaluate(`if (document.documentElement.dataset.theme !== '${theme}') document.querySelector('[data-theme-toggle]').click()`);
    await evaluate('document.fonts.ready');
    await assertPage('(() => { const prices = Array.from(document.querySelectorAll("#prices .account-price")); return document.documentElement.scrollWidth <= innerWidth && prices.length === 2 && prices.every(price => price.getBoundingClientRect().height <= parseFloat(getComputedStyle(price).lineHeight) + 1); })()');
  }
  for (const locale of ['en-AU', 'de-DE', 'fr-FR']) {
    await cdp('Emulation.setLocaleOverride', { locale });
    for (const width of [320, 959, 1000, 1024, 1100, 1440]) for (const theme of ['light', 'dark']) {
      await cdp('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 500 });
      await go('/plans/'); await wait('document.querySelector("#pricing-catalog").dataset.state === "ready"');
      await evaluate(`if (document.documentElement.dataset.theme !== '${theme}') document.querySelector('[data-theme-toggle]').click()`);
      await evaluate('document.fonts.ready');
      await assertPage(`(() => {
        const prices = Array.from(document.querySelectorAll('[data-package-price]'));
        return new Intl.NumberFormat().resolvedOptions().locale === ${JSON.stringify(locale)}
          && document.documentElement.scrollWidth <= innerWidth && prices.length === 2
          && prices.every(price => {
            const bounds = price.getBoundingClientRect();
            const region = price.closest('.price-card__price').getBoundingClientRect();
            const range = document.createRange(); range.selectNodeContents(price);
            return bounds.height <= parseFloat(getComputedStyle(price).lineHeight) + 1
              && range.getBoundingClientRect().width <= bounds.width + 1
              && bounds.left >= region.left && bounds.right <= region.right + 1;
          });
      })()`);
    }
  }
  await cdp('Emulation.setLocaleOverride', { locale: 'en-US' });
  await cdp('Emulation.setScriptExecutionDisabled', { value: true });
  for (const page of ['plans', 'billing', 'recovery']) {
    await go(`/${page}/`, false);
    await assertPage('Array.from(document.querySelectorAll("input[name=username], input[name=password], input[name=code], button[type=submit]")).every(element => element.matches(":disabled"))');
    await assertPage('Array.from(document.forms).every(form => form.method === "post")');
  }
  await cdp('Emulation.setScriptExecutionDisabled', { value: false });
  console.log(`Passed ${assertions} browser assertions: header navigation, billing, checkout returns, recovery changes and retry deadlines, free signup retries, cleanup, and responsive themes. Fixtures only; no live account or payment used.`);
}

try {
  if (process.argv.includes('--signup-username')) await checkSignupUsernames({ cdp, evaluate, wait, go, fill, click, assertPage, fixtures });
  else if (process.argv.includes('--trials')) { await verifyCatalogTrials(); console.log('Passed catalog trial and return checks using local fixtures.'); }
  else if (process.argv.includes('--header')) await checkSiteHeader({ cdp, evaluate, wait, go, assertPage });
  else if (process.argv.includes('--post-signup-pricing')) await verifyPostSignupPricing();
  else await verifyWebsite();
} catch (error) {
  console.error('Fixture API:', fixtures.url, 'Network failures:', networkFailures);
  console.error(await evaluate('document.body?.innerText.slice(0, 5000)').catch(() => 'Page changed while collecting failure details.'));
  throw error;
} finally {
  await cdp('Fetch.disable'); await fixtures.close(); socket.close();
  await fetch(`${endpoint}/json/close/${target.id}`);
}
