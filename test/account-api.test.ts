import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AccountApi, ApiError, parseChallenge, readPublicConfig, retryAfter, signupIdentity, signupUsernamePattern } from "../src/account-api";
import { OperationScope } from "../src/account-ui";

const config = { backendBaseUrl: "https://stage.axi.im", accountDomain: "axi.im", turnstileSiteKey: "public", environment: "sandbox" as const };
describe("Account operations", () => {
  it("uses one sign-in for both methods and never sends the password with an action", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const status = { email_enabled: true, email_masked: "a***@example.net", totp_enabled: false };
    const api = new AccountApi(config, async (url, init) => {
      calls.push({ url: String(url), init: init! });
      if (String(url).endsWith("/login")) return Response.json({token:"test-only", username:"+00123",storage:true,recovery:status,idleTimeoutSeconds:600});
      if (String(url).endsWith("/activity")) return Response.json({ok:true,idleTimeoutSeconds:600});
      if (String(url).endsWith("/start")) return Response.json({ challenge_id:"bound",expires_in_seconds:97,secret:"SYNTHETIC",otpauth_uri:"otpauth://totp/Test" });
      return Response.json({ok:true,...status});
    });
    const {token} = await api.login({ username: "+00123", password: "fixture" });
    assert.equal(await api.activity(token, new AbortController().signal), 600000);
    for (const method of ["email","totp"] as const) {
      await api.startRecovery(method, token, "email@example.test");
      await api.confirmRecovery(method, token, "bound", "000123");
      await api.removeRecovery(method, token);
    }
    assert.deepEqual(calls.map(c=>JSON.parse(String(c.init.body))),[
      {username:"+00123",password:"fixture"}, {}, {recovery_email:"email@example.test"},
      {challenge_id:"bound",code:"000123"},{},{},{challenge_id:"bound",code:"000123"},{}
    ]);
    for (const { url, init } of calls) {
      assert(url.startsWith(config.backendBaseUrl + "/api/account/"));
      assert.equal(init.method, "POST"); assert.equal(init.credentials, "omit"); assert.equal(init.cache, "no-store");
      assert.equal(init.redirect, "error");
      const headers = new Headers(init.headers);
      assert.equal(headers.get("Content-Type"), "application/json");
      assert.equal(headers.get("Authorization"), url.endsWith("/login") ? null : "Bearer test-only");
    }
    for (const path of ["/api/signup","/api/account/login","/api/recovery/status","/api/account/storage/../login","/api/account/recovery/unknown"]) {
      await assert.rejects(api.request(path,{method:"POST",accountToken:token}),/invalid_request/);
    }
    await assert.rejects(api.request("/api/account/storage/status",{accountToken:token}),/invalid_request/);
    await assert.rejects(api.request("/api/account/logout",{method:"POST",accountToken:""}),/invalid_request/);
    assert.equal(calls.length,8);
  });
  it("uses only the masked status from a successful change and never repeats the request", async () => {
    const credentials = { username: "alice", password: "fixture" };
    const status = { email_enabled: true, email_masked: "a***@example.net", totp_enabled: true };
    const replies = [
      { ok: true, ...status, secret: "discard" },
      { ok: true, ...status, email_enabled: false, email_masked: "" },
      { ok: true, totp_enabled: true },
      { ok: true },
      { ok: "false", ...status },
      { ok: true, email_enabled: false },
    ];
    const api = new AccountApi(config, async () => Response.json(replies.shift()));
    assert.deepEqual(await api.confirmRecovery("email", "token", "id", "000123"), status);
    assert.deepEqual(await api.removeRecovery("email", "token"), { email_enabled: false, email_masked: undefined, totp_enabled: true });
    assert.equal(await api.confirmRecovery("totp", "token", "id", "000123"), null);
    assert.equal(await api.removeRecovery("totp", "token"), null);
    await assert.rejects(api.removeRecovery("totp", "token"), /invalid_response/);
    await assert.rejects(api.login(credentials), /invalid_response/);
    assert.equal(replies.length, 0);
  });
  it("keeps service outages, invalid codes, auth failures, and retry deadlines distinct", async () => {
    for (const [status, code] of [[401, "auth_failed"], [422, "invalid_code"], [410, "challenge_expired"], [503, "xmpp_service_unavailable"], [429, "rate_limited"]] as const) {
      const api = new AccountApi(config, async () => Response.json({ error: code }, { status, headers: { "Retry-After": "300" } }));
      await assert.rejects(api.login({ username: "alice", password: "fixture" }), error => error instanceof ApiError && error.code === code && error.status === status && error.retryAt > Date.now());
    }
    assert.equal(retryAfter("300", 1000), 301000);
    assert.equal(retryAfter("Wed, 04 Nov 2026 12:00:00 GMT", 0), Date.parse("2026-11-04T12:00:00Z"));
    assert.equal(retryAfter("bad header", 0), 0);
  });
  it("public requests include no credentials and cannot create a persistent website login", async () => {
    const api = new AccountApi(config, async (_url, init) => {
      assert.equal(init!.method, "GET"); assert.equal(init!.body, undefined); assert.equal(init!.credentials, "omit");
      return Response.json({ email: true, totp: false });
    });
    await api.request("/api/recovery/capabilities");
  });
  it("respects Retry-After even when the server returns an HTML error", async () => {
    const api = new AccountApi(config, async () => new Response('<h1>Slow down</h1>', { status: 429, headers: { 'Retry-After': '300' } }));
    await assert.rejects(api.login({ username: 'alice', password: 'fixture' }), error => error instanceof ApiError && error.code === 'rate_limited' && error.retryAt > Date.now() + 290000);
  });
  it("reports timeouts while reading the response body as timeouts", async () => {
    const api = new AccountApi(config, async (_url, init) => ({
      status: 200, ok: true, headers: new Headers(),
      json: () => new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })),
    }) as Response);
    await assert.rejects(api.request('/fixture', { timeoutMs: 5 }), error => error instanceof ApiError && error.code === 'request_timeout');
  });
});

describe("signup and recovery lifetimes", () => {
  it("discards signup setup tokens and passwords instead of carrying them into recovery", () => {
    assert.deepEqual(signupIdentity({ username: "+00123", email: "+00123@axi.im", recovery_setup_token: "discard", recovery_setup_expires_in_seconds: 1800, password: "discard" }), { username: "+00123", email: "+00123@axi.im" });
  });
  it("keeps new names at 4–20 characters while preserving literal plus and zeros", () => {
    for (const name of ["alice", "a_b.c-d", "+000", "+abc", "+alice.work", "+123-456", "+" + "0".repeat(19)]) assert(signupUsernamePattern.test(name), name);
    for (const name of ["ab", "+", "+12", "alice+tag", "++5551234", "+555+1234", "+１２３", "+alice.", "+alice..work", "+" + "1".repeat(20)]) assert(!signupUsernamePattern.test(name), name);
  });
  it("uses server challenge duration and rejects malformed TOTP setup", () => {
    const challenge = { challenge_id: "challenge", expires_in_seconds: 97 };
    const extra = { password: "discard", token: "discard", secret: "fixture", otpauth_uri: "otpauth://totp/fixture" };
    assert.deepEqual(parseChallenge({ ...challenge, ...extra }, "email"), challenge);
    assert.deepEqual(parseChallenge({ ...challenge, ...extra }, "totp"), { ...challenge, secret: extra.secret, otpauth_uri: extra.otpauth_uri });
    assert.throws(() => parseChallenge({ challenge_id: "challenge", expires_in_seconds: 0 }, "email"));
    assert.throws(() => parseChallenge({ challenge_id: "challenge", expires_in_seconds: 900, secret: "secret", otpauth_uri: "https://example.invalid" }, "totp"));
  });
  it("aborts requests and invalidates late responses on cancellation and background timeout", () => {
    let cleared = 0; const scope = new OperationScope(() => cleared++);
    const first = scope.begin(); const second = scope.begin();
    assert.equal(first.current(), false); assert.equal(first.signal.aborted, true); assert.equal(second.current(), true);
    scope.clear(); assert.equal(second.current(), false); assert.equal(second.signal.aborted, true); assert.equal(cleared, 1);
    scope.visibility(true, 1000); scope.visibility(false, 1000 + 5 * 60 * 1000);
    assert.equal(cleared, 2);
  });
  it("prevents a production build from selecting staging or a local backend", () => {
    assert.equal(readPublicConfig(config).accountDomain, "axi.im");
    assert.throws(() => readPublicConfig({ ...config, environment: "production" }));
    assert.throws(() => readPublicConfig({ ...config, environment: "production", backendBaseUrl: "http://127.0.0.1:9100" }));
    assert.throws(() => readPublicConfig({ ...config, backendBaseUrl: "https://axi.im" }));
    assert.throws(() => readPublicConfig({}));
    assert.throws(() => readPublicConfig(undefined));
    assert.equal('privateKey' in readPublicConfig({ ...config, privateKey: 'must-not-copy' }), false);
  });
});
