import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AccountApi, ApiError, billingDecision, checkoutUrl, formatPackage, hasExternalSendingAccess, parseBillingIdentity, parseCatalog, parseChallenge, readPublicConfig, retryAfter, signupIdentity, signupUsernamePattern } from "../src/account-api";
import { OperationScope } from "../src/account-ui";

const config = { backendBaseUrl: "https://stage.axi.im", accountDomain: "axi.im", turnstileSiteKey: "public", environment: "sandbox" as const };
const catalogFixture = () => ({
  environment: "sandbox", entitlement: "external_sending", offering_id: "fixture-only",
  packages: [
    { package_id: "monthly", display_name: "Monthly", amount: "7.63", unit_amount: 999999, currency: "USD", interval: "month", interval_count: 1, tax_behavior: "exclusive" },
    { package_id: "annual", display_name: "Annual", amount: "65.12", currency: "USD", interval: "year", interval_count: 1, tax_behavior: "inclusive" },
  ], checkout: { identified_purchase_link: "https://checkout.example.invalid/fixture" }, management: { url: "https://portal.example.invalid/fixture" }, stale: false, refreshed_at: "2026-11-03T00:00:00Z",
});
const identityFixture = () => ({ customer_id: "axi_fixture", external_sending: false, entitlements: null, access_expires_at: 0, checkout_ready: true, billing_synced: true, subscription_management_required: false, billing_action: "purchase" });

describe("public prices and purchase authorization", () => {
  it("keeps trial days specific to each package and accepts catalogs without the field", () => {
    const fixture = catalogFixture();
    for (const [monthly, annual] of [[undefined, undefined], [0, 0], [30, 0], [undefined, 30]]) {
      const packages = fixture.packages.map((item, index) => {
        const days = index === 0 ? monthly : annual;
        return days === undefined ? item : { ...item, trial_days: days };
      });
      assert.deepEqual(parseCatalog({ ...fixture, packages }).packages.map(item => item.trial_days), [monthly ?? 0, annual ?? 0]);
    }
  });
  it("uses decimal major-unit amounts and the actual annual billing interval", () => {
    const catalog = parseCatalog(catalogFixture());
    assert.deepEqual(formatPackage(catalog.packages[0], "en-US"), { price: "$7.63", period: "every month", tax: "Applicable taxes are added at checkout." });
    assert.deepEqual(formatPackage(catalog.packages[1], "en-US"), { price: "$65.12", period: "every year", tax: "Includes applicable tax." });
    assert.equal(formatPackage({ ...catalog.packages[0], currency: "JPY", amount: "763" }, "en-US").price, "¥763");
    assert.match(formatPackage({ ...catalog.packages[0], currency: "KWD", amount: "7.630" }, "en-US").price, /7\.630/);
  });
  it("requires affirmative server readiness, fresh environment-matched prices, and an explicit purchase request", () => {
    const catalog = parseCatalog(catalogFixture()); const identity = parseBillingIdentity(identityFixture());
    assert.equal(billingDecision(identity, catalog, "sandbox", true), "purchase");
    for (const [i, c, env, confirmed] of [
      [identity, catalog, "sandbox", false], [identity, { ...catalog, stale: true }, "sandbox", true],
      [identity, null, "sandbox", true], [identity, catalog, "production", true],
      [{ ...identity, billing_synced: false }, catalog, "sandbox", true],
      [{ ...identity, checkout_ready: false }, catalog, "sandbox", true],
      [{ ...identity, billing_action: "unavailable" }, catalog, "sandbox", true],
    ] as const) assert.equal(billingDecision(i, c, env, confirmed), "unavailable");
  });
  it("directs an existing subscription to management even when access is false or sync fails", () => {
    const identity = parseBillingIdentity({ ...identityFixture(), external_sending: false, subscription_management_required: true, checkout_ready: false, billing_synced: false, billing_action: "manage", management_url: "https://portal.example.invalid/existing" });
    assert.equal(billingDecision(identity, null, "sandbox", false), "manage");
    assert.equal(identity.management_url, "https://portal.example.invalid/existing");
    assert.deepEqual(identity.entitlements, []);
  });
  it("does not trust a bare HTTP-200 identity or a success redirect to grant access", () => {
    const identity = parseBillingIdentity({ customer_id: "axi_any", external_sending: false, access_expires_at: 0 });
    assert.equal(billingDecision(identity, parseCatalog(catalogFixture()), "sandbox", true), "unavailable");
    assert.equal(hasExternalSendingAccess(identity), false);
    const paid = { ...identity, external_sending: true, entitlements: ["external_sending"], access_expires_at: 2000 };
    assert.equal(hasExternalSendingAccess(paid, 1999000), true);
    assert.equal(hasExternalSendingAccess(paid, 2000000), false);
  });
  it("encodes only the backend identity as the final path segment", () => {
    const catalog = parseCatalog(catalogFixture());
    assert.equal(checkoutUrl(catalog, { ...parseBillingIdentity(identityFixture()), customer_id: "axi_/+?" }), "https://checkout.example.invalid/fixture/axi_%2F%2B%3F");
  });
  it("rejects malformed pricing and unsafe purchase links", () => {
    for (const amount of ["", "NaN", "Infinity", "-1", "1,23"]) {
      const fixture = catalogFixture(); fixture.packages[0].amount = amount;
      assert.throws(() => parseCatalog(fixture), ApiError);
    }
    const fixture = catalogFixture(); fixture.checkout.identified_purchase_link = "javascript:alert(1)";
    assert.throws(() => parseCatalog(fixture), ApiError);
  });
});

describe("credential-authenticated operations", () => {
  it("sends a current single password on every billing/recovery POST, preserving existing identities", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), init: init! });
      if (String(url).endsWith("/identity")) return Response.json(identityFixture());
      if (String(url).endsWith("/status")) return Response.json({ email_enabled: true, email_masked: "a***@example.net", totp_enabled: false });
      if (String(url).endsWith("/start")) return Response.json({ challenge_id: "bound", expires_in_seconds: 97, secret: "JBSWY3DPEHPK3PXP", otpauth_uri: "otpauth://totp/Fixture?secret=JBSWY3DPEHPK3PXP" });
      return Response.json({ ok: true });
    };
    const api = new AccountApi(config, fakeFetch);
    for (const username of ["ab", "+00123", "+00123@axi.im", "alice@axi.im"]) {
      const credentials = { username, password: "fixture-current-password" };
      await api.billing(credentials); await api.recoveryStatus(credentials);
      for (const method of ["email", "totp"] as const) {
        await api.startRecovery(method, credentials, "external@example.net");
        await api.confirmRecovery(method, credentials, "bound", "000123");
        await api.removeRecovery(method, credentials);
      }
    }
    assert.equal(calls.length, 32);
    for (const { url, init } of calls) {
      assert(url.startsWith(config.backendBaseUrl));
      assert.equal(init.method, "POST"); assert.equal(init.credentials, "omit"); assert.equal(init.cache, "no-store");
      assert.equal(init.redirect, "error");
      const headers = new Headers(init.headers);
      assert.equal(headers.get("Content-Type"), "application/json"); assert.equal(headers.has("Authorization"), false);
      assert.equal(headers.has("X-Client-Token"), false); assert.equal(headers.has("X-Recovery-Setup-Token"), false);
      const body = JSON.parse(String(init.body));
      assert.equal(body.password, "fixture-current-password"); assert.equal("xmpp_password" in body, false);
      if (url.endsWith("/confirm")) assert.equal(body.code, "000123");
    }
    assert.equal(JSON.parse(String(calls[8].init.body)).username, "+00123");
  });
  it("keeps service outages, invalid codes, auth failures, and retry deadlines distinct", async () => {
    for (const [status, code] of [[401, "auth_failed"], [401, "invalid_code"], [410, "challenge_expired"], [503, "xmpp_service_unavailable"], [429, "rate_limited"]] as const) {
      const api = new AccountApi(config, async () => Response.json({ error: code }, { status, headers: { "Retry-After": "300" } }));
      await assert.rejects(api.billing({ username: "alice", password: "fixture" }), error => error instanceof ApiError && error.code === code && error.status === status && error.retryAt > Date.now());
    }
    assert.equal(retryAfter("300", 1000), 301000);
    assert.equal(retryAfter("Wed, 04 Nov 2026 12:00:00 GMT", 0), Date.parse("2026-11-04T12:00:00Z"));
    assert.equal(retryAfter("bad header", 0), 0);
  });
  it("public requests include no credentials and cannot create a persistent website login", async () => {
    const api = new AccountApi(config, async (_url, init) => {
      assert.equal(init!.method, "GET"); assert.equal(init!.body, undefined); assert.equal(init!.credentials, "omit");
      return Response.json(catalogFixture());
    });
    await api.catalog();
  });
  it("respects Retry-After even when the server returns an HTML error", async () => {
    const api = new AccountApi(config, async () => new Response('<h1>Slow down</h1>', { status: 429, headers: { 'Retry-After': '300' } }));
    await assert.rejects(api.billing({ username: 'alice', password: 'fixture' }), error => error instanceof ApiError && error.code === 'rate_limited' && error.retryAt > Date.now() + 290000);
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
    assert.equal(parseChallenge({ challenge_id: "challenge", expires_in_seconds: 97 }, "email").expires_in_seconds, 97);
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
