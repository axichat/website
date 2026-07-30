import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  jitteredRefreshDelay,
  RegistrationStatusMonitor,
} from "../src/registration-monitor";
import type { MaintenanceWindow } from "../src/maintenance";

type ScheduledTimer = {
  id: number;
  at: number;
  callback: () => void;
};

class FakeClock {
  now: number;
  private nextId = 1;
  private timers = new Map<number, ScheduledTimer>();

  constructor(now: number) {
    this.now = now;
  }

  readonly timerApi = {
    setTimeout: (callback: () => void, delayMs: number) => {
      const id = this.nextId++;
      this.timers.set(id, { id, at: this.now + delayMs, callback });
      return id;
    },
    clearTimeout: (timerId: number) => {
      this.timers.delete(timerId);
    },
  };

  advanceBy(delayMs: number) {
    const target = this.now + delayMs;
    for (;;) {
      const due = [...this.timers.values()]
        .filter((timer) => timer.at <= target)
        .sort((left, right) => left.at - right.at || left.id - right.id)[0];
      if (!due) {
        break;
      }
      this.now = due.at;
      this.timers.delete(due.id);
      due.callback();
    }
    this.now = target;
  }

  count() {
    return this.timers.size;
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

async function flushPromises() {
  await Promise.resolve();
  await Promise.resolve();
}

describe("RegistrationStatusMonitor", () => {
  const startsAt = Date.parse("2026-08-01T10:00:00.000Z");
  const endsAt = startsAt + 60_000;
  const window: MaintenanceWindow = { id: "maintenance-1", startsAt, endsAt };

  it("transitions locally at starts_at and immediately refreshes the feed", async () => {
    const clock = new FakeClock(startsAt - 1_000);
    let maintenanceReads = 0;
    const monitor = new RegistrationStatusMonitor({
      readServiceAvailability: async () => true,
      readMaintenanceWindows: async () => {
        maintenanceReads += 1;
        return [window];
      },
      onChange: () => {},
      now: () => clock.now,
      timers: clock.timerApi,
    });

    monitor.start();
    await flushPromises();
    assert.equal(monitor.getSnapshot().maintenanceActive, false);

    clock.advanceBy(1_025);
    await flushPromises();
    assert.equal(monitor.getSnapshot().maintenanceActive, true);
    assert.equal(maintenanceReads, 2);
    monitor.stop();
  });

  it("cancels an armed transition when a scheduled report disappears", async () => {
    const clock = new FakeClock(startsAt - 1_000);
    let windows = [window];
    let maintenanceReads = 0;
    const monitor = new RegistrationStatusMonitor({
      readServiceAvailability: async () => true,
      readMaintenanceWindows: async () => {
        maintenanceReads += 1;
        return windows;
      },
      onChange: () => {},
      now: () => clock.now,
      timers: clock.timerApi,
    });

    monitor.start();
    await flushPromises();
    windows = [];
    monitor.refresh();
    await flushPromises();
    const readsAfterCancellation = maintenanceReads;

    clock.advanceBy(2_000);
    await flushPromises();
    assert.equal(monitor.getSnapshot().maintenanceActive, false);
    assert.equal(maintenanceReads, readsAfterCancellation);
    monitor.stop();
  });

  it("removes an active notice when maintenance ends early", async () => {
    const clock = new FakeClock(startsAt + 1_000);
    let windows = [window];
    const monitor = new RegistrationStatusMonitor({
      readServiceAvailability: async () => true,
      readMaintenanceWindows: async () => windows,
      onChange: () => {},
      now: () => clock.now,
      timers: clock.timerApi,
    });

    monitor.start();
    await flushPromises();
    assert.equal(monitor.getSnapshot().maintenanceActive, true);

    windows = [];
    monitor.refresh();
    await flushPromises();
    assert.equal(monitor.getSnapshot().maintenanceActive, false);
    monitor.stop();
  });

  it("ignores stale responses from an aborted request", async () => {
    const clock = new FakeClock(startsAt);
    const firstServiceRead = deferred<boolean>();
    let serviceReads = 0;
    const monitor = new RegistrationStatusMonitor({
      readServiceAvailability: async () => {
        serviceReads += 1;
        return serviceReads === 1 ? firstServiceRead.promise : true;
      },
      readMaintenanceWindows: async () => [],
      onChange: () => {},
      now: () => clock.now,
      timers: clock.timerApi,
    });

    monitor.start();
    await flushPromises();
    monitor.refresh();
    await flushPromises();
    assert.equal(monitor.getSnapshot().serviceAvailability, "available");

    firstServiceRead.resolve(false);
    await flushPromises();
    assert.equal(monitor.getSnapshot().serviceAvailability, "available");
    monitor.stop();
  });

  it("aborts active requests and clears timers when stopped", async () => {
    const clock = new FakeClock(startsAt);
    const serviceRead = deferred<boolean>();
    const maintenanceRead = deferred<MaintenanceWindow[]>();
    let serviceSignal: AbortSignal | undefined;
    let maintenanceSignal: AbortSignal | undefined;
    const monitor = new RegistrationStatusMonitor({
      readServiceAvailability: async (signal) => {
        serviceSignal = signal;
        return serviceRead.promise;
      },
      readMaintenanceWindows: async (signal) => {
        maintenanceSignal = signal;
        return maintenanceRead.promise;
      },
      onChange: () => {},
      now: () => clock.now,
      timers: clock.timerApi,
    });

    monitor.start();
    assert.equal(clock.count(), 2);
    monitor.stop();

    assert.equal(serviceSignal?.aborted, true);
    assert.equal(maintenanceSignal?.aborted, true);
    assert.equal(clock.count(), 0);
    serviceRead.resolve(true);
    maintenanceRead.resolve([]);
    await flushPromises();
    assert.deepEqual(monitor.getSnapshot(), {
      serviceAvailability: "checking",
      maintenanceReady: false,
      maintenanceActive: false,
    });
  });
});

describe("jitteredRefreshDelay", () => {
  it("spreads refreshes across a plus or minus twenty percent window", () => {
    assert.equal(jitteredRefreshDelay(300_000, 0), 240_000);
    assert.equal(jitteredRefreshDelay(300_000, 0.5), 300_000);
    assert.equal(jitteredRefreshDelay(300_000, 1), 360_000);
  });
});
