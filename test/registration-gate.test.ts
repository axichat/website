import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  activeMaintenanceRefreshMs,
  availableServiceRefreshMs,
  completeRegistrationPreflight,
  maintenanceRefreshDelay,
  normalMaintenanceRefreshMs,
  registrationGate,
  serviceRefreshDelay,
  unavailableServiceRefreshMs,
} from "../src/registration-gate";
import { parseServiceStatus } from "../src/service-status";

describe("service status", () => {
  it("allows registration only for a 200 response with both dependencies online", () => {
    assert.deepEqual(parseServiceStatus(200, { stalwart: "online", ejabberd: "online" }), {
      stalwart: "online",
      ejabberd: "online",
      registrationAvailable: true,
    });
    assert.equal(parseServiceStatus(200, { stalwart: "offline", ejabberd: "online" })?.registrationAvailable, false);
    assert.equal(parseServiceStatus(503, { stalwart: "online", ejabberd: "online" })?.registrationAvailable, false);
  });

  it("treats unknown fields and invalid responses as unavailable", () => {
    assert.deepEqual(parseServiceStatus(200, {}), {
      stalwart: "unknown",
      ejabberd: "unknown",
      registrationAvailable: false,
    });
    assert.equal(parseServiceStatus(404, { stalwart: "online", ejabberd: "online" }), null);
    assert.equal(parseServiceStatus(200, null), null);
  });
});

describe("registrationGate", () => {
  it("keeps configuration errors separate", () => {
    assert.deepEqual(
      registrationGate({
        configError: true,
        maintenanceReady: true,
        maintenanceActive: false,
        serviceAvailability: "available",
      }),
      { blocked: true, notice: null }
    );
  });

  it("blocks while either initial request is pending", () => {
    assert.deepEqual(
      registrationGate({
        configError: false,
        maintenanceReady: false,
        maintenanceActive: false,
        serviceAvailability: "available",
      }),
      { blocked: true, notice: null }
    );
    assert.deepEqual(
      registrationGate({
        configError: false,
        maintenanceReady: true,
        maintenanceActive: false,
        serviceAvailability: "checking",
      }),
      { blocked: true, notice: null }
    );
  });

  it("gives active maintenance precedence over service failure or checking", () => {
    assert.deepEqual(
      registrationGate({
        configError: false,
        maintenanceReady: true,
        maintenanceActive: true,
        serviceAvailability: "unavailable",
      }),
      { blocked: true, notice: "maintenance" }
    );
    assert.deepEqual(
      registrationGate({
        configError: false,
        maintenanceReady: true,
        maintenanceActive: true,
        serviceAvailability: "checking",
      }),
      { blocked: true, notice: "maintenance" }
    );
  });

  it("fails open for maintenance messaging but not service availability", () => {
    assert.deepEqual(
      registrationGate({
        configError: false,
        maintenanceReady: true,
        maintenanceActive: false,
        serviceAvailability: "unavailable",
      }),
      { blocked: true, notice: "unavailable" }
    );
    assert.deepEqual(
      registrationGate({
        configError: false,
        maintenanceReady: true,
        maintenanceActive: false,
        serviceAvailability: "available",
      }),
      { blocked: false, notice: null }
    );
  });
});

describe("registration preflight", () => {
  it("blocks a signup when availability changes while an async check is pending", async () => {
    let finishCheck!: (value: boolean) => void;
    let blocked = false;
    const check = new Promise<boolean>((resolve) => {
      finishCheck = resolve;
    });

    const preflight = completeRegistrationPreflight(() => check, () => blocked);
    blocked = true;
    finishCheck(false);

    assert.deepEqual(await preflight, { blocked: true });
  });

  it("returns the async result when registration remains available", async () => {
    assert.deepEqual(
      await completeRegistrationPreflight(async () => false, () => false),
      { blocked: false, value: false }
    );
  });
});

describe("polling cadence", () => {
  it("polls unavailable services and active maintenance every 30 seconds", () => {
    assert.equal(serviceRefreshDelay("unavailable"), unavailableServiceRefreshMs);
    assert.equal(serviceRefreshDelay("checking"), unavailableServiceRefreshMs);
    assert.equal(maintenanceRefreshDelay(true), activeMaintenanceRefreshMs);
  });

  it("polls healthy services and inactive maintenance every five minutes", () => {
    assert.equal(serviceRefreshDelay("available"), availableServiceRefreshMs);
    assert.equal(maintenanceRefreshDelay(false), normalMaintenanceRefreshMs);
  });
});
