export type PublicConfig = AxiPublicConfig;
export type Credentials = { username: string; password: string };
export type CatalogPackage = {
  package_id: string; display_name: string; currency: string; amount: string;
  interval: "month" | "year"; interval_count: number; tax_behavior: "inclusive" | "exclusive" | "unspecified";
  trial_days?: number;
  trial_duration?: "P1M" | "P30D";
};
export type Catalog = {
  environment: string; packages: CatalogPackage[]; stale: boolean; refreshed_at: string;
  checkout: { identified_purchase_link: string }; management: { url: string };
};
export type BillingIdentity = {
  customer_id: string; external_sending: boolean; entitlements: string[];
  access_expires_at: number; billing_action: "purchase" | "manage" | "unavailable";
  checkout_ready: boolean; billing_synced: boolean; subscription_management_required: boolean;
  management_url?: string;
};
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

export function httpsUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password ? url.href : ""; }
  catch { return ""; }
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

export function parseCatalog(payload: unknown): Catalog {
  if (!isRecord(payload)) throw new ApiError("invalid_response");
  const p = payload;
  if (typeof p.environment !== "string" || p.entitlement !== "external_sending" || !Array.isArray(p.packages) || typeof p.stale !== "boolean" || !isRecord(p.checkout) || !isRecord(p.management)) throw new ApiError("invalid_response");
  const checkout = p.checkout;
  const management = p.management;
  if (!httpsUrl(checkout.identified_purchase_link) || !httpsUrl(management.url)) throw new ApiError("invalid_response");
  const packages: CatalogPackage[] = p.packages.map((item: unknown) => {
    if (!isRecord(item) || typeof item.package_id !== "string" || typeof item.display_name !== "string" || typeof item.currency !== "string" || typeof item.amount !== "string" || !/^\d+(?:\.\d+)?$/.test(item.amount) || !Number.isFinite(Number(item.amount)) || (item.interval !== "month" && item.interval !== "year") || typeof item.interval_count !== "number" || !Number.isInteger(item.interval_count) || item.interval_count < 1 || (item.tax_behavior !== "inclusive" && item.tax_behavior !== "exclusive" && item.tax_behavior !== "unspecified")) throw new ApiError("invalid_response");
    try { new Intl.NumberFormat(undefined, { style: "currency", currency: item.currency }).format(Number(item.amount)); } catch { throw new ApiError("invalid_response"); }
    return { package_id: item.package_id, display_name: item.display_name, currency: item.currency, amount: item.amount, interval: item.interval, interval_count: item.interval_count, tax_behavior: item.tax_behavior,
      trial_duration: item.trial_duration === undefined && item.trial_days === 30 ? "P30D"
        : item.trial_duration === "P1M" || item.trial_duration === "P30D" ? item.trial_duration : undefined,
      trial_days: typeof item.trial_days === "number" && Number.isSafeInteger(item.trial_days) && item.trial_days > 0 ? item.trial_days : 0 };
  });
  if (!packages.some(p => p.interval === "month" && p.interval_count === 1) || !packages.some(p => (p.interval === "year" && p.interval_count === 1) || (p.interval === "month" && p.interval_count === 12))) throw new ApiError("invalid_response");
  const purchaseLink = new URL(httpsUrl(checkout.identified_purchase_link));
  if (purchaseLink.search || purchaseLink.hash) throw new ApiError("invalid_response");
  return { environment: p.environment, packages, stale: p.stale, refreshed_at: typeof p.refreshed_at === "string" ? p.refreshed_at : "", checkout: { identified_purchase_link: purchaseLink.href }, management: { url: httpsUrl(management.url) } };
}

export function formatPackage(item: CatalogPackage, locale?: string) {
  const price = new Intl.NumberFormat(locale, { style: "currency", currency: item.currency }).format(Number(item.amount));
  const interval = item.interval_count === 1 ? item.interval : `${item.interval_count} ${item.interval}s`;
  return { price, period: `every ${interval}`, tax: item.tax_behavior === "inclusive" ? "Includes applicable tax." : item.tax_behavior === "exclusive" ? "Applicable taxes are added at checkout." : "Final taxes are shown at checkout." };
}

export function parseBillingIdentity(payload: unknown): BillingIdentity {
  const p = payload as Partial<BillingIdentity> | null;
  if (!p || typeof p.external_sending !== "boolean" || typeof p.access_expires_at !== "number" || !Number.isFinite(p.access_expires_at)) throw new ApiError("invalid_response");
  return { customer_id: typeof p.customer_id === "string" ? p.customer_id : "", external_sending: p.external_sending,
    entitlements: Array.isArray(p.entitlements) ? p.entitlements.filter((v): v is string => typeof v === "string") : [],
    access_expires_at: p.access_expires_at, billing_action: ["purchase", "manage"].includes(p.billing_action ?? "") ? p.billing_action as BillingIdentity["billing_action"] : "unavailable",
    checkout_ready: p.checkout_ready === true, billing_synced: p.billing_synced === true,
    subscription_management_required: p.subscription_management_required === true,
    management_url: httpsUrl(p.management_url) || undefined };
}

export function billingDecision(identity: BillingIdentity, catalog: Catalog | null, environment: string, purchaseRequested: boolean): "purchase" | "manage" | "unavailable" {
  if (identity.billing_action === "manage" || identity.subscription_management_required) return "manage";
  if (identity.billing_action === "purchase" && identity.checkout_ready && identity.billing_synced && identity.customer_id && catalog && !catalog.stale && catalog.environment === environment && purchaseRequested) return "purchase";
  return "unavailable";
}

export function checkoutUrl(catalog: Catalog, identity: BillingIdentity): string {
  return `${catalog.checkout.identified_purchase_link.replace(/\/$/, "")}/${encodeURIComponent(identity.customer_id)}`;
}

export function hasExternalSendingAccess(identity: BillingIdentity, now = Date.now()): boolean {
  return identity.external_sending && identity.entitlements.includes("external_sending") && identity.access_expires_at * 1000 > now;
}

export function parseChallenge(payload: unknown, method: "email" | "totp"): Challenge {
  const p = payload as Challenge | null;
  if (!p || typeof p.challenge_id !== "string" || !p.challenge_id || !Number.isFinite(p.expires_in_seconds) || p.expires_in_seconds <= 0) throw new ApiError("invalid_response");
  if (method === "totp" && (typeof p.secret !== "string" || !p.secret || typeof p.otpauth_uri !== "string" || !p.otpauth_uri.startsWith("otpauth://totp/"))) throw new ApiError("invalid_response");
  return p;
}

export class AccountApi {
  constructor(public config: PublicConfig, private fetcher: typeof fetch = globalThis.fetch.bind(globalThis)) {}
  async request<T>(path: string, options: { method?: "GET" | "POST"; body?: unknown; idempotencyKey?: string; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) controller.abort();
    let timeout = false;
    const timer = setTimeout(() => { timeout = true; controller.abort(); }, options.timeoutMs ?? 45000);
    try {
      const response = await this.fetcher(`${this.config.backendBaseUrl}${path}`, { method: options.method ?? "GET", credentials: "omit", cache: "no-store", redirect: "error", signal: controller.signal,
        headers: { Accept: "application/json", ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}), ...(options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : {}) },
        body: options.body === undefined ? undefined : JSON.stringify(options.body) });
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
  protectedPost<T>(path: string, credentials: Credentials, fields: Record<string, unknown> = {}, signal?: AbortSignal) {
    return this.request<T>(path, { method: "POST", body: { ...fields, username: credentials.username.trim(), password: credentials.password }, signal });
  }
  async catalog(signal?: AbortSignal) { return parseCatalog(await this.request("/api/billing/catalog", { signal })); }
  async billing(credentials: Credentials, signal?: AbortSignal) { return parseBillingIdentity(await this.protectedPost("/api/billing/identity", credentials, {}, signal)); }
  async recoveryStatus(credentials: Credentials, signal?: AbortSignal): Promise<RecoveryStatus> {
    const p = await this.protectedPost<RecoveryStatus>("/api/recovery/status", credentials, {}, signal);
    if (typeof p?.email_enabled !== "boolean" || typeof p?.totp_enabled !== "boolean") throw new ApiError("invalid_response");
    return { email_enabled: p.email_enabled, email_masked: typeof p.email_masked === "string" ? p.email_masked : undefined, totp_enabled: p.totp_enabled };
  }
  async startRecovery(method: "email" | "totp", credentials: Credentials, recoveryEmail: string, signal?: AbortSignal) {
    return parseChallenge(await this.protectedPost(`/api/recovery/${method}/start`, credentials, method === "email" ? { recovery_email: recoveryEmail.trim() } : {}, signal), method);
  }
  confirmRecovery(method: "email" | "totp", credentials: Credentials, challengeId: string, code: string, signal?: AbortSignal) {
    return this.protectedPost<{ ok: boolean }>(`/api/recovery/${method}/confirm`, credentials, { challenge_id: challengeId, code }, signal);
  }
  removeRecovery(method: "email" | "totp", credentials: Credentials, signal?: AbortSignal) {
    return this.protectedPost<{ ok: boolean }>(`/api/recovery/${method}/remove`, credentials, {}, signal);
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
    billing_not_configured: "Purchasing is unavailable on this deployment.",
    billing_catalog_unavailable: "Current prices are temporarily unavailable. Please try again later.",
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
