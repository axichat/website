export const availableServiceRefreshMs = 5 * 60 * 1000;
export const unavailableServiceRefreshMs = 30 * 1000;
export const normalMaintenanceRefreshMs = 5 * 60 * 1000;
export const activeMaintenanceRefreshMs = 60 * 1000;

export type ServiceAvailability = "checking" | "available" | "unavailable";
export type RegistrationNotice = "maintenance" | "unavailable" | null;

export type RegistrationGate = {
  blocked: boolean;
  notice: RegistrationNotice;
};

export type RegistrationPreflightResult<T> =
  | { blocked: true }
  | { blocked: false; value: T };

export async function completeRegistrationPreflight<T>(
  run: () => Promise<T>,
  isBlocked: () => boolean
): Promise<RegistrationPreflightResult<T>> {
  const value = await run();
  return isBlocked() ? { blocked: true } : { blocked: false, value };
}

export function registrationGate({
  configError,
  maintenanceReady,
  maintenanceActive,
  serviceAvailability,
}: {
  configError: boolean;
  maintenanceReady: boolean;
  maintenanceActive: boolean;
  serviceAvailability: ServiceAvailability;
}): RegistrationGate {
  if (configError) {
    return { blocked: true, notice: null };
  }
  if (maintenanceReady && maintenanceActive) {
    return { blocked: true, notice: "maintenance" };
  }
  if (!maintenanceReady || serviceAvailability === "checking") {
    return { blocked: true, notice: null };
  }
  if (serviceAvailability === "unavailable") {
    return { blocked: true, notice: "unavailable" };
  }
  return { blocked: false, notice: null };
}

export function serviceRefreshDelay(availability: ServiceAvailability) {
  return availability === "available" ? availableServiceRefreshMs : unavailableServiceRefreshMs;
}

export function maintenanceRefreshDelay(active: boolean) {
  return active ? activeMaintenanceRefreshMs : normalMaintenanceRefreshMs;
}
