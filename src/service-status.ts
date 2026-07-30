export const publicServiceStatusUrl = "https://axi.im:8443/status";
export const serviceStatusClientToken = "axichatpublictoken";
export const serviceStatusTimeoutMs = 10000;

const serviceStatusDevProxyPath = "/__axi_service_status";

export type ServiceIndicatorState = "online" | "offline" | "unknown";

export type ServiceStatus = {
  stalwart: ServiceIndicatorState;
  ejabberd: ServiceIndicatorState;
  registrationAvailable: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function serviceStatusUrl() {
  return import.meta.env.DEV ? serviceStatusDevProxyPath : publicServiceStatusUrl;
}

export function toServiceIndicatorState(value: unknown): ServiceIndicatorState {
  return value === "online" || value === "offline" ? value : "unknown";
}

export function parseServiceStatus(status: number, payload: unknown): ServiceStatus | null {
  if ((status !== 200 && status !== 503) || !isRecord(payload)) {
    return null;
  }
  const stalwart = toServiceIndicatorState(payload.stalwart);
  const ejabberd = toServiceIndicatorState(payload.ejabberd);
  return {
    stalwart,
    ejabberd,
    registrationAvailable: status === 200 && stalwart === "online" && ejabberd === "online",
  };
}

export async function fetchServiceStatus({
  signal,
  url = serviceStatusUrl(),
}: {
  signal?: AbortSignal;
  url?: string;
} = {}): Promise<ServiceStatus> {
  const response = await fetch(url, {
    cache: "no-store",
    credentials: "omit",
    headers: {
      Accept: "application/json",
      "X-Client-Token": serviceStatusClientToken,
    },
    signal,
  });
  const payload = (await response.json()) as unknown;
  const parsed = parseServiceStatus(response.status, payload);
  if (!parsed) {
    throw new Error(`invalid_service_status_${response.status}`);
  }
  return parsed;
}
