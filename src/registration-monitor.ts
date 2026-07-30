import {
  maintenanceFeedTimeoutMs,
  maintenanceStateAt,
  type MaintenanceWindow,
} from "./maintenance";
import {
  maintenanceRefreshDelay,
  serviceRefreshDelay,
  type ServiceAvailability,
} from "./registration-gate";
import { serviceStatusTimeoutMs } from "./service-status";

export type RegistrationStatusSnapshot = {
  serviceAvailability: ServiceAvailability;
  maintenanceReady: boolean;
  maintenanceActive: boolean;
};

type TimerApi = {
  setTimeout: (callback: () => void, delayMs: number) => number;
  clearTimeout: (timerId: number) => void;
};

type RegistrationMonitorOptions = {
  readServiceAvailability: (signal?: AbortSignal) => Promise<boolean>;
  readMaintenanceWindows: (signal?: AbortSignal) => Promise<MaintenanceWindow[]>;
  onChange: (snapshot: RegistrationStatusSnapshot) => void;
  now?: () => number;
  timers?: TimerApi;
  createAbortController?: () => AbortController | null;
  random?: () => number;
};

type TimedRequest = {
  controller: AbortController | null;
  clearTimeout: () => void;
};

const maximumTimeoutMs = 2_147_000_000;
const refreshJitterRatio = 0.2;

export function jitteredRefreshDelay(delayMs: number, randomValue: number) {
  const boundedRandom = Math.min(1, Math.max(0, randomValue));
  const multiplier = 1 - refreshJitterRatio + boundedRandom * refreshJitterRatio * 2;
  return Math.round(delayMs * multiplier);
}

export class RegistrationStatusMonitor {
  private readonly readServiceAvailability: RegistrationMonitorOptions["readServiceAvailability"];
  private readonly readMaintenanceWindows: RegistrationMonitorOptions["readMaintenanceWindows"];
  private readonly onChange: RegistrationMonitorOptions["onChange"];
  private readonly now: () => number;
  private readonly timers: TimerApi;
  private readonly createAbortController: () => AbortController | null;
  private readonly random: () => number;

  private running = false;
  private serviceAvailability: ServiceAvailability = "checking";
  private maintenanceReady = false;
  private maintenanceWindows: MaintenanceWindow[] = [];
  private maintenanceActive = false;
  private serviceRefreshTimer = 0;
  private maintenanceRefreshTimer = 0;
  private maintenanceTransitionTimer = 0;
  private serviceController: AbortController | null = null;
  private maintenanceController: AbortController | null = null;
  private clearServiceRequestTimeout: (() => void) | null = null;
  private clearMaintenanceRequestTimeout: (() => void) | null = null;
  private serviceRequestId = 0;
  private maintenanceRequestId = 0;

  constructor(options: RegistrationMonitorOptions) {
    this.readServiceAvailability = options.readServiceAvailability;
    this.readMaintenanceWindows = options.readMaintenanceWindows;
    this.onChange = options.onChange;
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? {
      setTimeout: (callback, delayMs) => window.setTimeout(callback, delayMs),
      clearTimeout: (timerId) => window.clearTimeout(timerId),
    };
    this.createAbortController =
      options.createAbortController ??
      (() => (typeof AbortController === "function" ? new AbortController() : null));
    this.random = options.random ?? Math.random;
  }

  getSnapshot(): RegistrationStatusSnapshot {
    return {
      serviceAvailability: this.serviceAvailability,
      maintenanceReady: this.maintenanceReady,
      maintenanceActive: this.maintenanceActive,
    };
  }

  start() {
    if (this.running) {
      return false;
    }
    this.running = true;
    this.serviceAvailability = "checking";
    this.maintenanceReady = false;
    this.maintenanceWindows = [];
    this.maintenanceActive = false;
    this.notify();
    void this.loadServiceAvailability();
    void this.loadMaintenance();
    return true;
  }

  refresh() {
    if (!this.running) {
      return;
    }
    void this.loadServiceAvailability();
    void this.loadMaintenance();
  }

  stop() {
    if (!this.running) {
      return;
    }
    this.running = false;
    this.serviceRequestId += 1;
    this.maintenanceRequestId += 1;
    this.serviceController?.abort();
    this.maintenanceController?.abort();
    this.serviceController = null;
    this.maintenanceController = null;
    this.clearServiceRequestTimeout?.();
    this.clearMaintenanceRequestTimeout?.();
    this.clearServiceRequestTimeout = null;
    this.clearMaintenanceRequestTimeout = null;
    this.clearTimer("service");
    this.clearTimer("maintenance");
    this.clearTimer("transition");
  }

  private notify() {
    this.onChange(this.getSnapshot());
  }

  private clearTimer(timer: "service" | "maintenance" | "transition") {
    const timerId =
      timer === "service"
        ? this.serviceRefreshTimer
        : timer === "maintenance"
          ? this.maintenanceRefreshTimer
          : this.maintenanceTransitionTimer;
    if (timerId) {
      this.timers.clearTimeout(timerId);
    }
    if (timer === "service") {
      this.serviceRefreshTimer = 0;
    } else if (timer === "maintenance") {
      this.maintenanceRefreshTimer = 0;
    } else {
      this.maintenanceTransitionTimer = 0;
    }
  }

  private timedRequest(timeoutMs: number): TimedRequest {
    const controller = this.createAbortController();
    const timeoutId = controller
      ? this.timers.setTimeout(() => controller.abort(), timeoutMs)
      : 0;
    return {
      controller,
      clearTimeout: () => {
        if (timeoutId) {
          this.timers.clearTimeout(timeoutId);
        }
      },
    };
  }

  private scheduleServiceRefresh() {
    this.clearTimer("service");
    if (!this.running) {
      return;
    }
    this.serviceRefreshTimer = this.timers.setTimeout(() => {
      this.serviceRefreshTimer = 0;
      void this.loadServiceAvailability();
    }, jitteredRefreshDelay(serviceRefreshDelay(this.serviceAvailability), this.random()));
  }

  private async loadServiceAvailability() {
    if (!this.running) {
      return;
    }
    this.clearTimer("service");
    const requestId = ++this.serviceRequestId;
    this.serviceController?.abort();
    this.clearServiceRequestTimeout?.();
    const timedRequest = this.timedRequest(serviceStatusTimeoutMs);
    this.serviceController = timedRequest.controller;
    this.clearServiceRequestTimeout = timedRequest.clearTimeout;
    try {
      const available = await this.readServiceAvailability(timedRequest.controller?.signal);
      if (requestId !== this.serviceRequestId || !this.running) {
        return;
      }
      this.serviceAvailability = available ? "available" : "unavailable";
    } catch {
      if (requestId !== this.serviceRequestId || !this.running) {
        return;
      }
      this.serviceAvailability = "unavailable";
    } finally {
      timedRequest.clearTimeout();
      if (this.clearServiceRequestTimeout === timedRequest.clearTimeout) {
        this.clearServiceRequestTimeout = null;
      }
      if (requestId === this.serviceRequestId && this.running) {
        this.serviceController = null;
        this.notify();
        this.scheduleServiceRefresh();
      }
    }
  }

  private scheduleMaintenanceRefresh() {
    this.clearTimer("maintenance");
    if (!this.running) {
      return;
    }
    this.maintenanceRefreshTimer = this.timers.setTimeout(() => {
      this.maintenanceRefreshTimer = 0;
      void this.loadMaintenance();
    }, jitteredRefreshDelay(maintenanceRefreshDelay(this.maintenanceActive), this.random()));
  }

  private syncMaintenanceState() {
    const state = maintenanceStateAt(this.maintenanceWindows, this.now());
    this.maintenanceActive = state.active;
    this.clearTimer("transition");
    if (state.nextTransitionAt !== null && this.running) {
      const delay = Math.min(
        maximumTimeoutMs,
        Math.max(0, state.nextTransitionAt - this.now() + 25)
      );
      this.maintenanceTransitionTimer = this.timers.setTimeout(() => {
        this.maintenanceTransitionTimer = 0;
        this.syncMaintenanceState();
        void this.loadMaintenance();
      }, delay);
    }
    this.notify();
  }

  private async loadMaintenance() {
    if (!this.running) {
      return;
    }
    this.clearTimer("maintenance");
    const requestId = ++this.maintenanceRequestId;
    this.maintenanceController?.abort();
    this.clearMaintenanceRequestTimeout?.();
    const timedRequest = this.timedRequest(maintenanceFeedTimeoutMs);
    this.maintenanceController = timedRequest.controller;
    this.clearMaintenanceRequestTimeout = timedRequest.clearTimeout;
    try {
      const windows = await this.readMaintenanceWindows(timedRequest.controller?.signal);
      if (requestId !== this.maintenanceRequestId || !this.running) {
        return;
      }
      this.maintenanceWindows = windows;
      this.maintenanceReady = true;
    } catch {
      if (requestId !== this.maintenanceRequestId || !this.running) {
        return;
      }
      this.maintenanceWindows = [];
      this.maintenanceReady = true;
    } finally {
      timedRequest.clearTimeout();
      if (this.clearMaintenanceRequestTimeout === timedRequest.clearTimeout) {
        this.clearMaintenanceRequestTimeout = null;
      }
      if (requestId === this.maintenanceRequestId && this.running) {
        this.maintenanceController = null;
        this.syncMaintenanceState();
        this.scheduleMaintenanceRefresh();
      }
    }
  }
}
