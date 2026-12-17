import { createServer } from 'node:http';

// Local-only synthetic data. This server is not included in the website build.
export async function startFixtures(origin) {
  const calls = [];
  const publicCalls = [];
  const states = new Map();
  const billingOverrides = new Map();
  let catalogMode = 'fresh';
  let taxMode = 'exclusive';
  const trialDays = {};
  const trialDurations = {};
  const packageNames = {
    monthly: 'Send email from your linked email accounts. Billed monthly.',
    annual: 'Send email from your linked email accounts. Billed annually.',
  };
  let recoveryStatusRetryAfter = null;
  let recoveryCapabilitiesRetryAfter = null;
  let recoveryMethods = { email: true, totp: true };
  let heldSignup = '';
  let releaseSignup = () => {};
  let signupReceived = () => {};
  const fixturePassword = 'Fixture!W7q6Z9p2#R4n8';
  const server = createServer(async (request, response) => {
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Idempotency-Key');
    response.setHeader('Access-Control-Expose-Headers', 'Retry-After');
    response.setHeader('Content-Type', 'application/json');
    response.setHeader('Cache-Control', 'no-store');
    if (request.method === 'OPTIONS') { response.writeHead(204); response.end(); return; }
    const send = (body, status = 200) => { response.writeHead(status); response.end(JSON.stringify(body)); };
    const path = new URL(request.url, 'http://fixture.invalid').pathname;
    if (request.method === 'GET') publicCalls.push(path);
    if (path === '/api/billing/catalog') {
      if (catalogMode === 'disabled') { send({ error: 'billing_not_configured' }, 404); return; }
      if (catalogMode === 'unavailable') { response.setHeader('Retry-After', '300'); send({ error: 'billing_catalog_unavailable' }, 503); return; }
      send({ environment: 'sandbox', entitlement: 'external_sending', offering_id: 'fixture',
        packages: [{ package_id: 'annual', display_name: packageNames.annual, amount: '65.12', currency: 'USD', interval: 'year', interval_count: 1, tax_behavior: taxMode === 'mixed' ? 'inclusive' : taxMode, trial_days: trialDays.annual, trial_duration: trialDurations.annual },
          { package_id: 'monthly', display_name: packageNames.monthly, amount: '7.63', currency: 'USD', interval: 'month', interval_count: 1, tax_behavior: taxMode === 'mixed' ? 'exclusive' : taxMode, trial_days: trialDays.monthly, trial_duration: trialDurations.monthly }],
        checkout: { identified_purchase_link: 'https://checkout.example.invalid/fixture' }, management: { url: 'https://portal.example.invalid/fixture' }, stale: catalogMode === 'stale', refreshed_at: '2026-11-04T12:00:00Z' }); return;
    }
    if (path === '/api/recovery/capabilities') {
      if (recoveryCapabilitiesRetryAfter !== null) {
        response.setHeader('Retry-After', recoveryCapabilitiesRetryAfter); recoveryCapabilitiesRetryAfter = null;
        send({ error: 'rate_limited' }, 429); return;
      }
      send({ ...recoveryMethods, phone: false, login_2fa: false }); return;
    }
    if (path === '/api/github/stars') { send({ stars: 1234, stale: false }); return; }
    let body = '';
    for await (const chunk of request) { body += chunk; if (body.length > 8192) { send({ error: 'bad_json' }, 400); return; } }
    let data;
    try { data = JSON.parse(body); } catch { send({ error: 'bad_json' }, 400); return; }
    calls.push({ path, data, key: request.headers['idempotency-key'] });
    if (path === '/api/signup') {
      if (data.localpart === heldSignup) {
        signupReceived();
        await new Promise(resolve => { releaseSignup = resolve; });
        heldSignup = '';
        send({ error: 'signup_service_unavailable' }, 503); return;
      }
      if (['+000123', '+000456', '+001alice.work'].includes(data.localpart) && calls.filter(call => call.path === path && call.data.localpart === data.localpart).length === 1) { send({ error: 'signup_service_unavailable' }, 503); return; }
      send({ ok: true, username: data.localpart, email: `${data.localpart}@axi.im`, recovery_setup_token: 'legacy-discard-fixture', recovery_setup_expires_in_seconds: 1800 }); return;
    }
    if (!data.username || data.password !== fixturePassword) { send({ error: 'auth_failed' }, 401); return; }
    if (data.username === 'limited') { response.setHeader('Retry-After', '2'); send({ error: 'rate_limited' }, 429); return; }
    if (path === '/api/billing/identity') {
      if (data.username === 'slow') await new Promise(resolve => setTimeout(resolve, 500));
      const manage = ['paid', 'paused'].includes(data.username);
      send({ customer_id: 'axi_fixture', external_sending: data.username === 'paid', entitlements: data.username === 'paid' ? ['external_sending'] : null,
        access_expires_at: data.username === 'paid' ? Math.floor(Date.now() / 1000) + 86400 : 0,
        billing_action: manage ? 'manage' : data.username === 'unsynced' ? 'unavailable' : 'purchase', checkout_ready: !manage && data.username !== 'unsynced',
        billing_synced: data.username !== 'unsynced', subscription_management_required: manage, management_url: 'https://portal.example.invalid/existing', ...billingOverrides.get(data.username) }); return;
    }
    const state = states.get(data.username) || { email_enabled: true, email_masked: 'o***@example.net', totp_enabled: false };
    states.set(data.username, state);
    if (path === '/api/recovery/status') {
      if (recoveryStatusRetryAfter !== null) {
        response.setHeader('Retry-After', recoveryStatusRetryAfter); recoveryStatusRetryAfter = null;
        send({ error: 'rate_limited' }, 429); return;
      }
      send(state); return;
    }
    const match = path.match(/^\/api\/recovery\/(email|totp)\/(start|confirm|remove)$/);
    if (!match) { send({ error: 'unknown' }, 404); return; }
    const [, method, action] = match;
    if (action === 'start') { send({ ok: true, challenge_id: `${method}-fixture`, expires_in_seconds: 900, email_masked: 'n***@example.net', secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/Fixture?secret=JBSWY3DPEHPK3PXP&issuer=Fixture' }); return; }
    if (action === 'confirm') {
      if (data.username === 'expired') { send({ error: 'challenge_expired' }, 410); return; }
      if (data.code !== '000123') { send({ error: 'invalid_code' }, 401); return; }
      state[`${method}_enabled`] = true;
      if (method === 'email') state.email_masked = 'n***@example.net';
    } else state[`${method}_enabled`] = false;
    send({ ok: true });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { url: `http://127.0.0.1:${server.address().port}`, calls, publicCalls, fixturePassword, packageNames, trialDays, trialDurations,
    holdSignup: name => { heldSignup = name; return new Promise(resolve => { signupReceived = resolve; }); },
    releaseSignup: () => releaseSignup(),
    failNextRecoveryStatus: (seconds = 3) => { recoveryStatusRetryAfter = String(seconds); },
    failNextRecoveryCapabilities: (seconds = 2) => { recoveryCapabilitiesRetryAfter = String(seconds); },
    setRecoveryMethods: methods => { recoveryMethods = methods; },
    setBillingIdentity: (username, patch) => { if (patch) billingOverrides.set(username, patch); else billingOverrides.delete(username); },
    setCatalogMode: mode => { catalogMode = mode; }, setTaxMode: mode => { taxMode = mode; }, close: () => {
      releaseSignup(); server.closeAllConnections(); return new Promise(resolve => server.close(resolve));
    } };
}
