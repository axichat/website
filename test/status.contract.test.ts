import assert from "node:assert/strict";
import test from "node:test";
import {
  parseMaintenanceFeed,
  publicStatusFeedUrl,
  statusFeedResourceNames,
} from "../src/maintenance";
const browserOrigin = "https://axi.chat";

test(
  "Better Stack feed keeps the documented resources, schema, and browser CORS",
  { timeout: 20000, skip: !process.env.AXI_LIVE_CONTRACT_TESTS },
  async () => {
    const response = await fetch(publicStatusFeedUrl, {
      headers: {
        Accept: "application/json",
        Origin: browserOrigin,
      },
    });
    assert.equal(response.ok, true);
    assert.match(response.headers.get("access-control-allow-origin") ?? "", /^(\*|https:\/\/axi\.chat)$/);
    const payload = (await response.json()) as unknown;
    const resourceNames = statusFeedResourceNames(payload);
    assert.equal(resourceNames?.has("axi.im"), true);
    assert.equal(resourceNames?.has("axi.chat"), true);
    assert.notEqual(parseMaintenanceFeed(payload), null);
  }
);
