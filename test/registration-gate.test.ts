import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { activeMaintenanceRefreshMs, completeRegistrationPreflight, maintenanceRefreshDelay, normalMaintenanceRefreshMs, registrationGate } from "../src/registration-gate";

describe("registration eligibility", () => {
  it("blocks only configuration errors or confirmed active maintenance", () => {
    assert.deepEqual(registrationGate({ configError: true, maintenanceActive: false }), { blocked: true, notice: null });
    assert.deepEqual(registrationGate({ configError: false, maintenanceActive: true }), { blocked: true, notice: "maintenance" });
    assert.deepEqual(registrationGate({ configError: false, maintenanceActive: false }), { blocked: false, notice: null });
  });
  it("stops an async signup preflight when maintenance begins before the request", async () => {
    let finish!: (value: boolean) => void;
    let blocked = false;
    const result = completeRegistrationPreflight(() => new Promise<boolean>(resolve => { finish = resolve; }), () => blocked);
    blocked = true; finish(false);
    assert.deepEqual(await result, { blocked: true });
    assert.deepEqual(await completeRegistrationPreflight(async () => true, () => false), { blocked: false, value: true });
  });
  it("refreshes active maintenance every 30 seconds and normally every five minutes", () => {
    assert.equal(activeMaintenanceRefreshMs, 30000); assert.equal(normalMaintenanceRefreshMs, 300000);
    assert.equal(maintenanceRefreshDelay(true), 30000); assert.equal(maintenanceRefreshDelay(false), 300000);
  });
});
