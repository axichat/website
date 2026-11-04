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

  it("ignores stale responses from an aborted maintenance request", async () => {
    const clock = new FakeClock(startsAt);
    const first = deferred<MaintenanceWindow[]>();
    let reads = 0;
    const monitor = new RegistrationStatusMonitor({
      readMaintenanceWindows: async () => ++reads === 1 ? first.promise : [],
      onChange: () => {}, now: () => clock.now, timers: clock.timerApi,
    });
    monitor.start(); monitor.refresh(); await flushPromises(); await flushPromises();
    first.resolve([window]); await flushPromises(); await flushPromises();
    assert.equal(monitor.getSnapshot().maintenanceActive, false);
    monitor.stop();
  });
  it("aborts active requests and clears timers when stopped", async () => {
    const clock = new FakeClock(startsAt);
    const read = deferred<MaintenanceWindow[]>();
    let signal: AbortSignal | undefined;
    const monitor = new RegistrationStatusMonitor({
      readMaintenanceWindows: async value => { signal = value; return read.promise; },
      onChange: () => {}, now: () => clock.now, timers: clock.timerApi,
    });
    monitor.start(); assert.equal(clock.count(), 1); monitor.stop();
    assert.equal(signal?.aborted, true); assert.equal(clock.count(), 0);
    read.resolve([]); await flushPromises();
    assert.deepEqual(monitor.getSnapshot(), { maintenanceReady: false, maintenanceActive: false, windows: [] });
  });
  it("discards an active notice when refresh fails", async () => {
    const clock = new FakeClock(startsAt);
    let fail = false;
    const monitor = new RegistrationStatusMonitor({
      readMaintenanceWindows: async () => { if (fail) throw new Error("offline"); return [window]; },
      onChange: () => {}, now: () => clock.now, timers: clock.timerApi,
    });
    monitor.start(); await flushPromises(); await flushPromises();
    assert.equal(monitor.getSnapshot().maintenanceActive, true);
    fail = true; monitor.refresh(); await flushPromises(); await flushPromises();
    assert.equal(monitor.getSnapshot().maintenanceActive, false); monitor.stop();
  });
  it("fails open after a hung optional feed reaches its deadline", async () => {
    const clock = new FakeClock(startsAt);
    const monitor = new RegistrationStatusMonitor({
      readMaintenanceWindows: () => new Promise(() => {}),
      onChange: () => {}, now: () => clock.now, timers: clock.timerApi,
    });
    monitor.start(); clock.advanceBy(10000); await flushPromises(); await flushPromises();
    assert.equal(monitor.getSnapshot().maintenanceReady, true);
    assert.equal(monitor.getSnapshot().maintenanceActive, false); monitor.stop();
  });
  it("keeps a known maintenance window active on foreground return until refresh fails", async () => {
    const clock = new FakeClock(startsAt - 1000);
    let reads = 0;
    const monitor = new RegistrationStatusMonitor({
      readMaintenanceWindows: () => ++reads === 1 ? Promise.resolve([window]) : new Promise(() => {}),
      onChange: () => {}, now: () => clock.now, timers: clock.timerApi,
    });
    monitor.start(); await flushPromises(); await flushPromises(); monitor.stop();
    clock.advanceBy(2000); monitor.start();
    assert.equal(monitor.getSnapshot().maintenanceActive, true);
    clock.advanceBy(10000); await flushPromises(); await flushPromises();
    assert.equal(monitor.getSnapshot().maintenanceActive, false); monitor.stop();
  });
});

describe("jitteredRefreshDelay", () => {
  it("spreads refreshes across a plus or minus twenty percent window", () => {
    assert.equal(jitteredRefreshDelay(300_000, 0), 240_000);
    assert.equal(jitteredRefreshDelay(300_000, 0.5), 300_000);
    assert.equal(jitteredRefreshDelay(300_000, 1), 360_000);
  });
});
