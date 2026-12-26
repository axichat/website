export type PublicConfig = AxiPublicConfig;
export type Credentials = { username: string; password: string };
export type RecoveryStatus = { email_enabled: boolean; email_masked?: string; totp_enabled: boolean };
export type Capabilities = { email: boolean; totp: boolean };
export type Challenge = { challenge_id: string; expires_in_seconds: number; email_masked?: string; secret?: string; otpauth_uri?: string };

export class ApiError extends Error {
  constructor(public code: string, public status = 0, public retryAt = 0) { super(code); }
}

export function retryAfter(value: string | null, now = Date.now()): number {
  if (!value) return 0;
  const seconds = Number(value);
  const date = /^\d+(?:\.\d+)?$/.test(value.trim()) ? now + seconds * 1000 : Date.parse(value);
  return Number.isFinite(date) ? Math.max(now, date) : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function readPublicConfig(value: unknown = typeof window === "undefined" ? undefined : window.AXI_CONFIG): PublicConfig {
  if (!isRecord(value) || typeof value.backendBaseUrl !== "string" || typeof value.accountDomain !== "string") throw new ApiError("configuration_error");
  const environment = value.environment ?? "production";
  if (environment !== "production" && environment !== "sandbox") throw new ApiError("configuration_error");
  const config: PublicConfig = {
    backendBaseUrl: value.backendBaseUrl.replace(/\/+$/, ""), accountDomain: value.accountDomain.trim(), environment,
    turnstileSiteKey: typeof value.turnstileSiteKey === "string" ? value.turnstileSiteKey : "",
    pollBaseUrl: typeof value.pollBaseUrl === "string" ? value.pollBaseUrl : undefined,
  };
  let url: URL;
  try { url = new URL(config.backendBaseUrl); } catch { throw new ApiError("configuration_error"); }
  const loopback = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);
  if ((url.protocol !== "https:" && !(loopback && url.protocol === "http:")) || url.username || url.password || url.search || url.hash || !config.accountDomain) throw new ApiError("configuration_error");
  if (config.environment === "production" && (loopback || url.hostname === "stage.axi.im")) throw new ApiError("configuration_error");
  if (config.environment === "sandbox" && url.hostname === "axi.im") throw new ApiError("configuration_error");
  return config;
}

export function signupIdentity(payload: unknown): { username: string; email: string } {
  const record = payload as Record<string, unknown> | null;
  if (!record || typeof record.username !== "string" || !record.username || typeof record.email !== "string" || !record.email) throw new ApiError("invalid_response");
  // Deliberately discard legacy setup tokens and any other response fields.
  return { username: record.username, email: record.email };
}

export { signupUsernamePattern, signupUsernameMessage } from "./signup-username";

export function parseChallenge(payload: unknown, method: "email" | "totp"): Challenge {
  const p = payload as Challenge | null;
  if (!p || typeof p.challenge_id !== "string" || !p.challenge_id || !Number.isFinite(p.expires_in_seconds) || p.expires_in_seconds <= 0) throw new ApiError("invalid_response");
  const challenge = { challenge_id: p.challenge_id, expires_in_seconds: p.expires_in_seconds };
  if (method === "email") return typeof p.email_masked === "string" ? { ...challenge, email_masked: p.email_masked } : challenge;
  if (typeof p.secret !== "string" || !p.secret || typeof p.otpauth_uri !== "string" || !p.otpauth_uri.startsWith("otpauth://totp/")) throw new ApiError("invalid_response");
  return { ...challenge, secret: p.secret, otpauth_uri: p.otpauth_uri };
}

function recoveryStatusFrom(payload: unknown): RecoveryStatus | null {
  if (!isRecord(payload) || typeof payload.email_enabled !== "boolean" || typeof payload.totp_enabled !== "boolean") return null;
  return {
    email_enabled: payload.email_enabled,
    email_masked: payload.email_enabled && typeof payload.email_masked === "string" ? payload.email_masked : undefined,
    totp_enabled: payload.totp_enabled,
  };
}

function savedRecoveryStatus(payload: unknown): RecoveryStatus | null {
  if (!isRecord(payload) || payload.ok !== true) throw new ApiError("invalid_response");
  return recoveryStatusFrom(payload);
}

export type AccountSession = {
  token: string; username: string; idleMs: number; storage: boolean; recovery: RecoveryStatus | null;
};

const accountAction = /^\/api\/account\/(?:activity|logout|recovery\/(?:email|totp)\/(?:start|confirm|remove)|storage\/(?:status|messages|preview|download|export|delete\/(?:preview|confirm)))$/;
const validToken = (token: unknown): token is string => typeof token === "string" && /^[A-Za-z0-9._~+/-]+=*$/.test(token);
const seconds = (value: unknown, max: number): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= max;

export class AccountApi {
  constructor(public config: PublicConfig, private fetcher: typeof fetch = globalThis.fetch.bind(globalThis)) {}
  async request<T>(path: string, options: {
    method?: "GET" | "POST"; body?: unknown; idempotencyKey?: string; signal?: AbortSignal; timeoutMs?: number;
    accountToken?: string; accept?: string; read?: (response: Response, signal: AbortSignal) => Promise<T>;
  } = {}): Promise<T> {
    const headers = new Headers({ Accept: options.accept ?? "application/json" });
    if (options.body !== undefined) headers.set("Content-Type", "application/json");
    if (options.idempotencyKey) headers.set("Idempotency-Key", options.idempotencyKey);
    if (options.accountToken !== undefined) {
      if (!accountAction.test(path) || options.method !== "POST" || !validToken(options.accountToken)) throw new ApiError("invalid_request");
      headers.set("Authorization", "Bearer " + options.accountToken);
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) controller.abort();
    let timeout = false;
    const timer = setTimeout(() => { timeout = true; controller.abort(); }, options.timeoutMs ?? 45000);
    try {
      const response = await this.fetcher(`${this.config.backendBaseUrl}${path}`, { method: options.method ?? "GET", credentials: "omit", cache: "no-store", redirect: "error", signal: controller.signal,
        referrerPolicy: "no-referrer", headers, keepalive: path === "/api/account/logout",
        body: options.body === undefined ? undefined : JSON.stringify(options.body) });
      if (options.read) return await options.read(response, controller.signal);
      const retryAt = retryAfter(response.headers.get("Retry-After"));
      let payload: unknown;
      try { payload = await response.json(); }
      catch (error) {
        if (controller.signal.aborted) throw error;
        throw new ApiError(response.status === 429 ? "rate_limited" : "invalid_response", response.status, retryAt);
      }
      if (!response.ok) throw new ApiError(isRecord(payload) && typeof payload.error === "string" ? payload.error : "service_error", response.status, retryAt);
      return payload as T;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(timeout ? "request_timeout" : controller.signal.aborted ? "cancelled" : "network_error");
    } finally { clearTimeout(timer); options.signal?.removeEventListener("abort", abort); }
  }
  async login(credentials: Credentials, signal?: AbortSignal): Promise<AccountSession> {
    const data = await this.request<unknown>("/api/account/login", {
      method: "POST", body: { username: credentials.username.trim(), password: credentials.password }, signal, timeoutMs: 15000,
    });
    if (!isRecord(data) || !validToken(data.token) || typeof data.username !== "string" || !data.username ||
        /[@\s]/.test(data.username) || !seconds(data.idleTimeoutSeconds, 600) ||
        typeof data.storage !== "boolean") throw new ApiError("invalid_response");
    const recovery = recoveryStatusFrom(data.recovery);
    if (data.recovery !== null && !recovery) throw new ApiError("invalid_response");
    return { token: data.token, username: data.username, storage: data.storage, recovery,
      idleMs: data.idleTimeoutSeconds * 1000 };
  }

  async activity(token: string, signal: AbortSignal) {
    const data = await this.request<unknown>("/api/account/activity", {
      method: "POST", accountToken: token, body: {}, signal, timeoutMs: 10000,
    });
    if (!isRecord(data) || data.ok !== true || !seconds(data.idleTimeoutSeconds, 600)) throw new ApiError("invalid_response");
    return data.idleTimeoutSeconds * 1000;
  }

  logout(token: string) {
    return this.request("/api/account/logout", { method: "POST", accountToken: token, body: {}, timeoutMs: 5000 });
  }

  async startRecovery(method: "email" | "totp", token: string, recoveryEmail: string, signal?: AbortSignal) {
    return parseChallenge(await this.request(`/api/account/recovery/${method}/start`, {
      method: "POST", accountToken: token, body: method === "email" ? { recovery_email: recoveryEmail.trim() } : {}, signal,
    }), method);
  }

  confirmRecovery(method: "email" | "totp", token: string, challengeId: string, code: string, signal?: AbortSignal) {
    return this.request(`/api/account/recovery/${method}/confirm`, {
      method: "POST", accountToken: token, body: { challenge_id: challengeId, code }, signal,
    }).then(savedRecoveryStatus);
  }

  removeRecovery(method: "email" | "totp", token: string, signal?: AbortSignal) {
    return this.request(`/api/account/recovery/${method}/remove`, {
      method: "POST", accountToken: token, body: {}, signal,
    }).then(savedRecoveryStatus);
  }
}

export function errorMessage(error: unknown): string {
  const code = error instanceof ApiError ? error.code : "internal_error";
  const messages: Record<string, string> = {
    auth_failed: "The account credentials were not accepted. Enter your current username and password again.",
    invalid_code: "That verification code is incorrect. Try again.",
    challenge_failed: "Too many incorrect codes. Start this recovery method again.",
    challenge_expired: "This verification challenge expired. Start this recovery method again.",
    invalid_recovery_email: "Enter a valid recovery address outside your Axichat account.",
    recovery_email_unavailable: "The recovery email could not be sent right now. Try again later.",
    recovery_not_configured: "This recovery method is unavailable on this deployment.",
    rate_limited: "Too many requests. Wait before trying again.",
    email_and_password_required: "Enter your username and current account password.",
    username_required: "Enter your username or full account address.",
    identity_mismatch: "Check that you entered the correct account address.",
    bad_json: "This request could not be read. Reload the page and try again.",
    configuration_error: "This page is not configured correctly. Please contact support.",
    request_timeout: "The request timed out. Its result may be unknown; check the current status before trying again.",
    network_error: "Could not reach the service. Check your connection and try again.",
    invalid_response: "The service returned an unexpected response. Please try again later.",
  };
  return messages[code] ?? "The service is temporarily unavailable. Please try again later.";
}
