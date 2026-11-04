import { maintenanceFeedTimeoutMs, maintenanceStateAt, type MaintenanceWindow } from "./maintenance";
import { maintenanceRefreshDelay } from "./registration-gate";

export type RegistrationStatusSnapshot = { maintenanceReady: boolean; maintenanceActive: boolean; windows: MaintenanceWindow[] };
type TimerApi = { setTimeout: (callback: () => void, delayMs: number) => number; clearTimeout: (timer: number) => void };
type Options = {
  readMaintenanceWindows: (signal?: AbortSignal) => Promise<MaintenanceWindow[]>;
  onChange: (snapshot: RegistrationStatusSnapshot) => void;
  now?: () => number; timers?: TimerApi; createAbortController?: () => AbortController | null; random?: () => number;
};

export function jitteredRefreshDelay(delay: number, random: number) { return Math.round(delay * (.8 + Math.min(1, Math.max(0, random)) * .4)); }

export class RegistrationStatusMonitor {
  private running = false;
  private ready = false;
  private windows: MaintenanceWindow[] = [];
  private refreshTimer = 0;
  private transitionTimer = 0;
  private requestTimer = 0;
  private requestId = 0;
  private controller: AbortController | null = null;
  private now: () => number;
  private timers: TimerApi;
  constructor(private options: Options) {
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? { setTimeout: (fn, delay) => window.setTimeout(fn, delay), clearTimeout: id => window.clearTimeout(id) };
  }
  getSnapshot(): RegistrationStatusSnapshot {
    return { maintenanceReady: this.ready, maintenanceActive: maintenanceStateAt(this.windows, this.now()).active, windows: this.windows };
  }
  start() {
    if (this.running) return false;
    this.running = true;
    // A previously validated window still applies when returning from the background.
    // A failed refresh will discard it; a pending optional request does not erase it.
    this.sync(); void this.load(); return true;
  }
  refresh() { if (this.running) void this.load(); }
  stop() {
    this.running = false; this.requestId++; this.controller?.abort();
    for (const timer of [this.refreshTimer, this.transitionTimer, this.requestTimer]) this.timers.clearTimeout(timer);
    this.refreshTimer = this.transitionTimer = this.requestTimer = 0;
  }
  private sync() {
    if (!this.running) return;
    this.timers.clearTimeout(this.transitionTimer);
    const state = maintenanceStateAt(this.windows, this.now());
    if (state.nextTransitionAt !== null) this.transitionTimer = this.timers.setTimeout(() => {
      this.sync(); void this.load();
    }, Math.min(2147000000, Math.max(0, state.nextTransitionAt - this.now() + 25)));
    this.options.onChange(this.getSnapshot());
  }
  private async load() {
    this.timers.clearTimeout(this.refreshTimer); this.timers.clearTimeout(this.requestTimer);
    this.controller?.abort();
    this.controller = this.options.createAbortController ? this.options.createAbortController() : new AbortController();
    const controller = this.controller;
    const id = ++this.requestId;
    const deadline = new Promise<never>((_resolve, reject) => {
      this.requestTimer = this.timers.setTimeout(() => { controller?.abort(); reject(new Error("maintenance_timeout")); }, maintenanceFeedTimeoutMs);
    });
    try {
      const windows = await Promise.race([this.options.readMaintenanceWindows(controller?.signal), deadline]);
      if (id !== this.requestId || !this.running) return;
      this.windows = windows;
    } catch {
      if (id !== this.requestId || !this.running) return;
      this.windows = [];
    } finally {
      if (id === this.requestId && this.running) {
        this.timers.clearTimeout(this.requestTimer); this.ready = true; this.sync();
        const delay = maintenanceRefreshDelay(this.getSnapshot().maintenanceActive);
        this.refreshTimer = this.timers.setTimeout(() => void this.load(), this.getSnapshot().maintenanceActive ? delay : jitteredRefreshDelay(delay, this.options.random?.() ?? Math.random()));
      }
    }
  }
}
