import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, readPublicConfig, type Catalog } from "../src/account-api";
import { BillingCatalog } from "../src/billing-catalog";

const config = readPublicConfig({ backendBaseUrl: "https://stage.axi.im", accountDomain: "axi.im", environment: "sandbox" });
const snapshot: Catalog = {
  environment: "sandbox", packages: [], stale: false, refreshed_at: "2026-11-07T00:00:00Z",
  checkout: { identified_purchase_link: "https://checkout.example.invalid/fixture" },
  management: { url: "https://portal.example.invalid/fixture" },
};

test("a failed refresh keeps displayed prices stale and honors the retry deadline before another request", async context => {
  let now = 100000;
  context.mock.method(Date, "now", () => now);
  let calls = 0;
  const catalog = new BillingCatalog({ config, catalog: async () => {
    calls++;
    if (calls === 2) throw new ApiError("rate_limited", 429, now + 5000);
    return snapshot;
  } });
  assert.equal(await catalog.load(), snapshot);
  assert.equal(await catalog.load(), null);
  assert.equal(catalog.current?.stale, true);
  assert.equal(await catalog.load(), null);
  assert.equal(calls, 2);
  now += 5000;
  assert.equal(await catalog.load(), snapshot);
  assert.equal(catalog.current?.stale, false);
  assert.equal(catalog.error, null);
});

test("catalog data from another deployment cannot authorize a purchase", async () => {
  const catalog = new BillingCatalog({ config, catalog: async () => ({ ...snapshot, environment: "production" }) });
  assert.equal(await catalog.load(), null);
  assert.equal(catalog.current, null);
  assert(catalog.error instanceof ApiError && catalog.error.code === "configuration_error");
});

test("overlapping catalog loads do not start a second request or return cached purchase authorization", async () => {
  let finish!: (value: Catalog) => void;
  let calls = 0;
  const catalog = new BillingCatalog({ config, catalog: () => {
    calls++;
    return new Promise<Catalog>(resolve => { finish = resolve; });
  } });
  const first = catalog.load();
  assert.equal(await catalog.load(), null);
  assert.equal(calls, 1);
  finish(snapshot);
  assert.equal(await first, snapshot);
  assert.equal(catalog.pending, false);
});
