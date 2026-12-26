import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

export async function checkSignupUsernames({ cdp, evaluate, wait, go, fill, click, assertPage, fixtures }) {
  const cases = JSON.parse(await readFile(new URL('./fixtures/signup-usernames.json', import.meta.url), 'utf8'));
  await go('/register/'); await wait('document.documentElement.hasAttribute("data-registration-ready")');
  await wait('!document.querySelector("#signup-localpart").disabled');
  const results = await evaluate(`(() => {
    const input = document.querySelector('#signup-localpart');
    return ${JSON.stringify([...cases.valid.map(name => ({ name, valid: true })), ...cases.invalid.map(name => ({ name, valid: false }))])}.map(item => {
      input.value = item.name; input.dispatchEvent(new Event('input', { bubbles: true }));
      return { ...item, value: input.value, accepted: input.checkValidity() && input.value.length >= input.minLength && input.value.length <= input.maxLength };
    });
  })()`);
  for (const result of results) {
    assert.equal(result.accepted, result.valid, `Native HTML validation: ${result.name}`);
    assert.equal(result.value, result.valid ? result.name.toLowerCase() : result.name, `Normalization: ${result.name}`);
  }

  await fill('#signup-localpart', '');
  await mkdir('.ui-review', { recursive: true });
  for (const width of [320, 1440]) for (const theme of ['light', 'dark']) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 500 });
    await evaluate(`if (document.documentElement.dataset.theme !== '${theme}') document.querySelector('[data-theme-toggle]').click()`);
    await evaluate('document.fonts.ready');
    await new Promise(resolve => setTimeout(resolve, 400));
    await assertPage('document.documentElement.scrollWidth <= innerWidth && document.querySelector("#signup-localpart-hint").textContent.length < 100');
    const screenshot = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    await writeFile(`.ui-review/signup-username-${width}-${theme}.png`, Buffer.from(screenshot.data, 'base64'));
  }

  const username = '+001alice.work';
  await fill('#signup-localpart', '+001Alice.Work');
  await fill('#signup-password', fixtures.fixturePassword); await fill('#signup-password-confirm', fixtures.fixturePassword);
  await evaluate('document.querySelector("#signup-localpart").value = "+001Alice.Work"');
  await click('#signup-submit');
  await wait('document.querySelector("#signup-error").textContent.includes("temporarily unavailable")');
  await click('#signup-submit'); await wait('document.querySelector("[data-completion-downloads]")');
  const signups = fixtures.calls.filter(call => call.path === '/api/signup');
  assert.equal(signups.length, 2);
  assert.equal(signups[0].key, signups[1].key);
  assert(signups.every(call => call.data.localpart === username && call.data.password === fixtures.fixturePassword));
  await assertPage(`document.querySelector('#register-description').textContent.includes(${JSON.stringify(username + '@axi.im')}) && !document.querySelector('#recovery-form')`);
  assert(!fixtures.calls.some(call=>call.path.startsWith('/api/account/')));
  await go('/account/security/');
  await fill('#account-username', '+001alice.work@AXI.IM');await fill('#account-password',fixtures.fixturePassword);
  await click('#login-form button[type=submit]');await wait('document.querySelector("#email-start").offsetHeight');
  await click('#email-start');await fill('#recovery-email','username-contract@example.net');await click('#recovery-form button[type=submit]');
  await wait('!document.querySelector("#challenge-panel").hidden');
  await fill('#verification-code', '000123');await click('#challenge-form button[type=submit]');
  await wait('document.querySelector("#status-email").textContent.includes("n***")');
  const recovery = fixtures.calls.filter(call=>call.path.startsWith('/api/account/'));
  assert.deepEqual(recovery.map(c=>c.path),['/api/account/login','/api/account/recovery/email/start','/api/account/recovery/email/confirm']);
  assert.equal(recovery[0].data.username,username);
  assert(recovery.slice(1).every(c=>c.account===username && !('username' in c.data || 'password' in c.data)));
  assert(!fixtures.calls.some(call => call.path.startsWith('/api/billing/')));
  console.log(`Passed ${results.length} username cases, four responsive/theme views, literal signup retries, displayed addresses, and recovery setup. Fixtures only.`);
}
