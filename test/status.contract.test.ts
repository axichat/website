import assert from "node:assert/strict";
import test from "node:test";
import {
  parseMaintenanceFeed,
  publicStatusFeedUrl,
  statusFeedResourceNames,
} from "../src/maintenance";
import {
  parseServiceStatus,
  publicServiceStatusUrl,
  serviceStatusClientToken,
} from "../src/service-status";

const browserOrigin = "https://axi.chat";

function corsValues(response: Response, header: string) {
  return (response.headers.get(header) ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
}

test(
  "Better Stack feed keeps the documented resources, schema, and browser CORS",
  { timeout: 20000 },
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

test(
  "service status permits the browser CORS preflight",
  { timeout: 20000 },
  async () => {
    const response = await fetch(publicServiceStatusUrl, {
      method: "OPTIONS",
      headers: {
        Origin: browserOrigin,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "x-client-token",
      },
    });
    assert.equal(response.ok, true);
    assert.equal(
      ["*", browserOrigin].includes(response.headers.get("access-control-allow-origin") ?? ""),
      true
    );
    assert.equal(corsValues(response, "access-control-allow-methods").includes("get"), true);
    assert.equal(
      corsValues(response, "access-control-allow-headers").includes("x-client-token"),
      true
    );
  }
);

test(
  "service status keeps the registration dependency contract and browser CORS",
  { timeout: 20000 },
  async () => {
    const response = await fetch(publicServiceStatusUrl, {
      headers: {
        Accept: "application/json",
        Origin: browserOrigin,
        "X-Client-Token": serviceStatusClientToken,
      },
    });
    assert.equal([200, 503].includes(response.status), true);
    assert.equal(response.headers.get("access-control-allow-origin"), browserOrigin);
    const payload = (await response.json()) as unknown;
    assert.notEqual(parseServiceStatus(response.status, payload), null);
  }
);
