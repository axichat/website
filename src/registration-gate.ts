export const normalMaintenanceRefreshMs = 5 * 60 * 1000;
export const activeMaintenanceRefreshMs = 30 * 1000;
export type RegistrationNotice = "maintenance" | null;
export type RegistrationGate = { blocked: boolean; notice: RegistrationNotice };
export type RegistrationPreflightResult<T> = { blocked: true } | { blocked: false; value: T };

export async function completeRegistrationPreflight<T>(run: () => Promise<T>, isBlocked: () => boolean): Promise<RegistrationPreflightResult<T>> {
  const value = await run();
  return isBlocked() ? { blocked: true } : { blocked: false, value };
}

export function registrationGate({ configError, maintenanceActive }: { configError: boolean; maintenanceActive: boolean }): RegistrationGate {
  if (configError) return { blocked: true, notice: null };
  if (maintenanceActive) return { blocked: true, notice: "maintenance" };
  return { blocked: false, notice: null };
}

export function maintenanceRefreshDelay(active: boolean) { return active ? activeMaintenanceRefreshMs : normalMaintenanceRefreshMs; }
