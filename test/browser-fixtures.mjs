import { storageFixture } from "./storage.browser.mjs";
import { createServer } from 'node:http';

// Local-only synthetic data. This server is not included in the website build.
export async function startFixtures(origin) {
  const calls = [];
  const publicCalls = [];
  const states = new Map();
  const sessions = new Map();
  let starsAvailable = true;
  let recoveryStatusRetryAfter = null;
  let recoveryCapabilitiesRetryAfter = null;
  let storageFailure;
  let recoveryMethods = { email: true, totp: true };
  let stalledRead;
  let heldSignup = '';
  let releaseSignup = () => {};
  let signupReceived = () => {};
  const fixturePassword = 'Fixture!W7q6Z9p2#R4n8';
  const server = createServer(async (request, response) => {
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Idempotency-Key, Authorization');
    response.setHeader('Access-Control-Expose-Headers', 'Retry-After');
    response.setHeader('Content-Type', 'application/json');
    response.setHeader('Cache-Control', 'no-store');
    if (request.method === 'OPTIONS') { response.writeHead(204); response.end(); return; }
    const send = (body, status = 200) => { response.writeHead(status); response.end(JSON.stringify(body)); };
    const path = new URL(request.url, 'http://fixture.invalid').pathname;
    if (request.method === 'GET') publicCalls.push(path);
    if (path === '/api/recovery/capabilities') {
      if (path === stalledRead) { stalledRead = undefined; return; }
      if (recoveryCapabilitiesRetryAfter !== null) {
        response.setHeader('Retry-After', recoveryCapabilitiesRetryAfter); recoveryCapabilitiesRetryAfter = null;
        send({ error: 'rate_limited' }, 429); return;
      }
      send({ ...recoveryMethods, phone: false, login_2fa: false }); return;
    }
    if (path === '/api/github/stars') {
      if (starsAvailable) send({ stars: 1234, stale: false });
      else send({ error: 'missing' }, 404);
      return;
    }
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
    const auth = request.headers.authorization;
    const denied = () => send({error:'auth_failed'},401);
    if (path === '/api/account/login') {
      if (auth || !data.username || data.password !== fixturePassword) return denied();
      if (data.username === 'unsupported') return send({error:'unavailable'},503);
      if (path === stalledRead) { stalledRead = undefined; return; }
      if (recoveryStatusRetryAfter !== null) {
        response.setHeader('Retry-After', recoveryStatusRetryAfter); recoveryStatusRetryAfter = null;
        return send({ error: 'rate_limited' }, 429);
      }
      const token = 'fixture-session-' + calls.length;
      const username = data.username.toLowerCase();
      const state = states.get(username) || { email_enabled: true, email_masked: 'o***@example.net', totp_enabled: false };
      states.set(username, state);
      sessions.set('Bearer ' + token, username);
      return send({token, username, storage:username!=='securityonly', recovery:username==='mailonly'?null:state,
        idleTimeoutSeconds:600});
    }
    const username = sessions.get(auth);
    if (!username || 'username' in data || 'password' in data || 'xmpp_password' in data) return denied();
    calls.at(-1).account = username;
    if (path === '/api/account/activity') {
      if (request.headers.origin !== origin || Object.keys(data).length) return denied();
      if (username === 'rolling') {
        const count = calls.filter(c => c.path === path && c.account === username).length;
        if (count === 1) return send({error:'rate_limited'},429);
        if (count === 2) return send({error:'unavailable'},503);
      }
      return send({ok:true,idleTimeoutSeconds:600});
    }
    if (path === '/api/account/logout') {
      sessions.delete(auth);
      return send({ok:true});
    }
    if (path.startsWith('/api/account/storage/')) {
      if (username === 'securityonly') return send({error:'feature_unavailable'},403);
      if (storageFailure?.path === path) {
        const {status} = storageFailure;
        storageFailure = undefined;
        return send({error: status === 401 ? 'auth_failed' : 'unavailable'}, status);
      }
      return storageFixture(path.slice('/api/account/storage/'.length), {...data,username}, response, send);
    }
    if (username === 'mailonly') return send({error:'feature_unavailable'},403);
    const state = states.get(username);
    const match = path.match(/^\/api\/account\/recovery\/(email|totp)\/(start|confirm|remove)$/);
    if (!match) { send({ error: 'unknown' }, 404); return; }
    const [, method, action] = match;
    if (action === 'start') { send({ ok: true, challenge_id: `${method}-fixture`, expires_in_seconds: 900, email_masked: 'n***@example.net', secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/Fixture?secret=JBSWY3DPEHPK3PXP&issuer=Fixture' }); return; }
    if (action === 'confirm') {
      if (username === 'expired') { send({ error: 'challenge_expired' }, 410); return; }
      if (data.code !== '000123') { send({ error: 'invalid_code' }, 422); return; }
      state[`${method}_enabled`] = true;
      if (method === 'email') state.email_masked = 'n***@example.net';
    } else {
      state[`${method}_enabled`] = false;
      if (method === 'email') state.email_masked = '';
    }
    if (username.startsWith('legacy-')) return send(action === 'confirm' ? { ok: true, email_enabled: true, email_masked: state.email_masked } : { ok: true });
    if (username === 'interrupted') return response.end('{"ok":');
    if (username === 'pending') return;
    send({ ok: true, ...state });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { url: `http://127.0.0.1:${server.address().port}`, calls, publicCalls, fixturePassword,
    revokeStorageSessions: () => sessions.clear(),
    failNextStorageRequest: (endpoint, status) => { storageFailure = {path:'/api/account/storage/'+endpoint, status}; },
    holdSignup: name => { heldSignup = name; return new Promise(resolve => { signupReceived = resolve; }); },
    setStarsAvailable: available => { starsAvailable = available; },
    releaseSignup: () => releaseSignup(),
    failNextRecoveryStatus: (seconds = 3) => { recoveryStatusRetryAfter = String(seconds); },
    failNextRecoveryCapabilities: (seconds = 2) => { recoveryCapabilitiesRetryAfter = String(seconds); },
    setRecoveryMethods: methods => { recoveryMethods = methods; },
    stallNextRecoveryRead: method => { stalledRead = method === 'status' ? '/api/account/login' : '/api/recovery/' + method; },
    close: () => {
      releaseSignup(); server.closeAllConnections(); return new Promise(resolve => server.close(resolve));
    } };
}
