import { setUpDownloadGrid } from "./downloads";
import { fetchMaintenanceWindows } from "./maintenance";
import {
  completeRegistrationPreflight,
  registrationGate,
} from "./registration-gate";
import {
  RegistrationStatusMonitor,
  type RegistrationStatusSnapshot,
} from "./registration-monitor";
import { signupIdentity, signupUsernamePattern, signupUsernameMessage } from "./account-api";
import { normalizeSignupUsername } from "./signup-username";
import { OperationScope } from "./account-ui";
import { setUpPricingCatalog } from "./pricing-catalog";
import { setUpRecoverySettings } from "./recovery-settings";
import { resetPasswordFields, setUpAccountFields } from "./account-fields";

type PublicAxiConfig = {
  backendBaseUrl: string;
  accountDomain: string;
  turnstileSiteKey: string;
  pollBaseUrl?: string;
};

type ApiSuccess<T> = {
  ok: true;
  status: number;
  payload: T;
};

type ApiFailure = {
  ok: false;
  status?: number;
  error: string;
  network?: boolean;
  timeout?: boolean;
};

type ApiResult<T> = ApiSuccess<T> | ApiFailure;

type SignupSuccess = { email: string; username: string };

type SignupAttempt = {
  key: string;
  localpart: string;
  password: string;
  captchaVerified: boolean;
  turnstileToken: string;
};

const discoveryPollOptions = [
  { source: "app_store", label: "App Store" },
  { source: "play_store", label: "Play Store" },
  { source: "fdroid", label: "F-Droid" },
  { source: "friends_family", label: "Friends and family" },
  { source: "web_search", label: "Web search" },
  { source: "social_media", label: "Social media" },
  { source: "other", label: "Other" },
] as const;

type DiscoveryPollSource = (typeof discoveryPollOptions)[number]["source"];

type DiscoveryPollStandings = {
  results?: Array<{
    source?: string;
    ratio?: number;
  }>;
};

type SignupFieldName = "localpart" | "password" | "passwordConfirmation" | "turnstile";
type SignupFieldErrors = Partial<Record<SignupFieldName, string>>;

const localpartPattern = signupUsernamePattern;
const localpartErrorMessage = signupUsernameMessage;
const passwordMaxLength = 64;
const weakEntropyBits = 50;
const strongerEntropyBits = 80;
const maxEntropyBits = 120;
const signupTemporaryErrors = new Set([
  "signup_service_unavailable",
  "mail_service_unavailable",
  "xmpp_service_unavailable",
]);
const captchaErrors = new Set(["captcha_required", "captcha_invalid", "captcha_failed", "captcha_unavailable"]);
const spinnerHtml =
  '<span aria-hidden="true" class="h-4 w-4 animate-spin rounded-full border-2 border-current border-r-transparent"></span>';

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`missing element: ${id}`);
  }
  return element as T;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function passwordEntropyBits(password: string) {
  if (!password) {
    return 0;
  }
  let pool = 0;
  if (/[0-9]/.test(password)) {
    pool += 10;
  }
  if (/[a-z]/.test(password)) {
    pool += 26;
  }
  if (/[A-Z]/.test(password)) {
    pool += 26;
  }
  if (/[^0-9a-zA-Z]/.test(password)) {
    pool += 33;
  }
  return password.length * Math.log2(Math.max(pool, 1));
}

function passwordStrengthLevel(password: string) {
  if (!password) {
    return { label: "None", textClass: "text-rose-600", barClass: "bg-rose-600" };
  }
  const bits = passwordEntropyBits(password);
  if (bits < weakEntropyBits) {
    return { label: "Weak", textClass: "text-rose-600", barClass: "bg-rose-600" };
  }
  if (bits < strongerEntropyBits) {
    return { label: "Medium", textClass: "text-[#FD7E14]", barClass: "bg-[#FD7E14]" };
  }
  return { label: "Stronger", textClass: "text-[#00C853]", barClass: "bg-[#00C853]" };
}

async function sha1HexUpper(text: string) {
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

async function isPasswordPwned(password: string): Promise<boolean> {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timeoutId = controller ? window.setTimeout(() => controller.abort(), 10000) : 0;
  try {
    const hash = await sha1HexUpper(password);
    const prefix = hash.slice(0, 5);
    const suffix = hash.slice(5);
    const response = await fetch(
      `https://api.pwnedpasswords.com/range/${prefix}`,
      controller ? { signal: controller.signal } : undefined
    );
    if (!response.ok) {
      return false;
    }
    const body = await response.text();
    return body.split(/\r?\n/).some((line) => line.split(":")[0]?.trim().toUpperCase() === suffix);
  } catch {
    return false;
  } finally {
    if (timeoutId) {
      window.clearTimeout(timeoutId);
    }
  }
}

function isPlaceholder(value: string) {
  const trimmed = value.trim();
  return trimmed === "" || /^<[^>]+>$/.test(trimmed) || trimmed.includes("example.com");
}

function readConfig(): { config: PublicAxiConfig; error: string | null } {
  const fallback: PublicAxiConfig = {
    backendBaseUrl: "",
    accountDomain: "axi.im",
    turnstileSiteKey: "",
    pollBaseUrl: "",
  };
  const config = typeof window !== "undefined" && window.AXI_CONFIG ? window.AXI_CONFIG : fallback;
  const normalized = {
    backendBaseUrl: String(config.backendBaseUrl ?? "").replace(/\/+$/, ""),
    accountDomain: String(config.accountDomain ?? "axi.im").trim() || "axi.im",
    turnstileSiteKey: String(config.turnstileSiteKey ?? "").trim(),
    pollBaseUrl: String(config.pollBaseUrl ?? "").replace(/\/+$/, ""),
  };

  if (isPlaceholder(normalized.backendBaseUrl) || isPlaceholder(normalized.accountDomain)) {
    return { config: normalized, error: "Registration is not configured yet. Set backendBaseUrl in /config.js." };
  }
  if (normalized.turnstileSiteKey !== "" && isPlaceholder(normalized.turnstileSiteKey)) {
    return {
      config: normalized,
      error: "Turnstile site key is invalid. Set a real site key in /config.js or leave it empty to disable verification.",
    };
  }
  try {
    const url = new URL(normalized.backendBaseUrl);
    const localHttp = url.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);
    if (url.protocol !== "https:" && !localHttp) {
      return { config: normalized, error: "Registration backend must use HTTPS." };
    }
  } catch {
    return { config: normalized, error: "Registration backend URL is invalid." };
  }
  return { config: normalized, error: null };
}

function createIdempotencyKey() {
  if (typeof crypto === "undefined") {
    throw new Error("crypto_unavailable");
  }
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  if (typeof crypto.getRandomValues !== "function") {
    throw new Error("crypto_unavailable");
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function apiBaseUrl(config: PublicAxiConfig) {
  return config.backendBaseUrl;
}

function validOptionalHttpsUrl(value: string) {
  if (!value || isPlaceholder(value)) {
    return "";
  }
  try {
    const url = new URL(value);
    const localHttp = url.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);
    return url.protocol === "https:" || localHttp ? value : "";
  } catch {
    return "";
  }
}

async function apiRequest<T>(
  config: PublicAxiConfig,
  path: string,
  options: {
    method: "GET" | "POST";
    baseUrl?: string;
    body?: unknown;
    idempotencyKey?: string;
    timeoutMs?: number;
  }
): Promise<ApiResult<T>> {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timedOut = false;
  let timeoutId = 0;

  const headers = new Headers();
  if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  if (options.idempotencyKey) {
    headers.set("Idempotency-Key", options.idempotencyKey);
  }

  try {
    const request = fetch(`${options.baseUrl ?? apiBaseUrl(config)}${path}`, {
      method: options.method,
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller?.signal,
    });
    const timeout = new Promise<Response>((_, reject) => {
      timeoutId = window.setTimeout(() => {
        timedOut = true;
        controller?.abort();
        reject(new Error("request_timeout"));
      }, options.timeoutMs ?? 30000);
    });
    const response = await Promise.race([request, timeout]);
    const text = await response.text();
    let payload: unknown = {};
    if (text.trim() !== "") {
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        return { ok: false, status: response.status, error: "bad_json" };
      }
    }
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: typeof payload === "object" && payload && "error" in payload ? String(payload.error) : `http_${response.status}`,
      };
    }
    return { ok: true, status: response.status, payload: payload as T };
  } catch (error) {
    return { ok: false, error: timedOut ? "request_timeout" : "network_error", network: true, timeout: timedOut };
  } finally {
    if (timeoutId) {
      window.clearTimeout(timeoutId);
    }
  }
}

function signupErrorMessage(code: string) {
  switch (code) {
    case "idempotency_key_required":
    case "invalid_idempotency_key":
      return "Registration could not start because the browser generated an invalid request. Try again.";
    case "idempotency_conflict":
      return "This signup retry no longer matches the original request. Submit again to start a fresh attempt.";
    case "localpart_and_password_required":
      return "Enter a username and password.";
    case "invalid_localpart":
      return localpartErrorMessage;
    case "password_too_short":
      return "Use at least 8 characters for the password.";
    case "captcha_required":
      return "Complete the verification before creating the account.";
    case "captcha_invalid":
    case "captcha_failed":
      return "Verification failed. Try the challenge again.";
    case "captcha_unavailable":
      return "Verification is temporarily unavailable. Try again in a moment.";
    case "localpart_restricted":
      return "Usernames shorter than 4 characters are not available through website registration.";
    case "localpart_reserved":
      return "That username is temporarily reserved by another attempt. Wait a moment or choose another.";
    case "account_exists":
      return "That username is unavailable.";
    case "rate_limited":
      return "Too many signup attempts. Wait before trying again.";
    case "signup_service_unavailable":
    case "mail_service_unavailable":
    case "xmpp_service_unavailable":
      return "Account creation is temporarily unavailable. Retry with the same username and password.";
    case "repair_required":
      return "The account service needs operator attention. Contact support if this continues.";
    case "internal_error":
      return "The registration service hit an internal error. Try again later.";
    case "request_timeout":
      return "The request timed out. Retry with the same username and password.";
    case "network_error":
      return "Could not reach the registration service. Check your connection and retry.";
    case "crypto_unavailable":
      return "This browser cannot generate secure signup identifiers.";
    default:
      return "Registration failed. Try again.";
  }
}

function disabledTurnstileSignupErrorMessage(code: string) {
  if (captchaErrors.has(code)) {
    return "Registration verification is disabled on this page, but the backend still requires Turnstile.";
  }
  return signupErrorMessage(code);
}

function validateSignupFields({
  canonicalLocalpart,
  password,
  passwordConfirmation,
  turnstileAccepted,
}: {
  canonicalLocalpart: string;
  password: string;
  passwordConfirmation: string;
  turnstileAccepted: boolean;
}): SignupFieldErrors {
  const errors: SignupFieldErrors = {};
  if (!canonicalLocalpart) {
    errors.localpart = "Enter a username.";
  } else if (!localpartPattern.test(canonicalLocalpart)) {
    errors.localpart = localpartErrorMessage;
  }

  if (!password) {
    errors.password = "Enter a password.";
  } else if (password.length < 8) {
    errors.password = "Use at least 8 characters.";
  } else if (password.length > passwordMaxLength) {
    errors.password = "Must be 64 characters or fewer.";
  }

  if (!passwordConfirmation) {
    errors.passwordConfirmation = "Confirm your password.";
  } else if (password !== passwordConfirmation) {
    errors.passwordConfirmation = "Passwords do not match.";
  }

  if (!turnstileAccepted) {
    errors.turnstile = "Complete the verification before creating the account.";
  }
  return errors;
}

function signupServerFieldErrors(code: string, turnstileEnabled: boolean): SignupFieldErrors {
  switch (code) {
    case "localpart_and_password_required":
      return { localpart: "Enter a username.", password: "Enter a password." };
    case "invalid_localpart":
    case "localpart_restricted":
    case "localpart_reserved":
    case "account_exists":
      return { localpart: signupErrorMessage(code) };
    case "password_too_short":
      return { password: signupErrorMessage(code) };
    case "captcha_required":
    case "captcha_invalid":
    case "captcha_failed":
    case "captcha_unavailable":
      return turnstileEnabled ? { turnstile: signupErrorMessage(code) } : {};
    default:
      return {};
  }
}

const { config, error: configError } = readConfig();
const registrationDisabled = Boolean(configError);
const turnstileEnabled = config.turnstileSiteKey !== "";
const pollBaseUrl = validOptionalHttpsUrl(config.pollBaseUrl ?? "");
const pollEnabled = !registrationDisabled && pollBaseUrl !== "";
const shell = byId<HTMLDivElement>("register-shell");
const heading = byId<HTMLDivElement>("register-heading");
const headingTitle = byId<HTMLHeadingElement>("register-title");
const headingDescription = byId<HTMLDivElement>("register-description");
const viewContainer = byId<HTMLDivElement>("register-view-container");
const signupView = byId<HTMLDivElement>("signup-view");
const altView = byId<HTMLDivElement>("alt-view");
const form = byId<HTMLFormElement>("signup-form");
const configErrorBox = byId<HTMLDivElement>("config-error");
const maintenanceNotice = byId<HTMLDivElement>("maintenance-notice");
const registrationUnavailableNotice = byId<HTMLDivElement>("registration-unavailable");
const localpartInput = byId<HTMLInputElement>("signup-localpart");
const localpartGroup = byId<HTMLDivElement>("signup-localpart-group");
const localpartError = byId<HTMLParagraphElement>("signup-localpart-error");
const passwordInput = byId<HTMLInputElement>("signup-password");
const passwordError = byId<HTMLParagraphElement>("signup-password-error");
const confirmInput = byId<HTMLInputElement>("signup-password-confirm");
const confirmError = byId<HTMLParagraphElement>("signup-password-confirm-error");
const strengthLabel = byId<HTMLSpanElement>("strength-label");
const strengthBar = byId<HTMLDivElement>("strength-bar");
const riskNotice = byId<HTMLDivElement>("risk-notice");
const breachBlock = byId<HTMLDivElement>("breach-block");
const privacyToggle = byId<HTMLButtonElement>("privacy-toggle");
const privacyNote = byId<HTMLParagraphElement>("breach-privacy-note");
const riskCheckbox = byId<HTMLInputElement>("risk-checkbox");
const riskSublabel = byId<HTMLSpanElement>("risk-sublabel");
const riskErrorEl = byId<HTMLParagraphElement>("signup-risk-error");
const turnstileWrap = byId<HTMLDivElement>("turnstile-wrap");
const turnstileContainer = byId<HTMLDivElement>("turnstile-container");
const turnstileErrorEl = byId<HTMLParagraphElement>("signup-turnstile-error");
const signupErrorEl = byId<HTMLParagraphElement>("signup-error");
const discoveryPoll = byId<HTMLElement>("discovery-poll");
const discoveryResultsError = byId<HTMLParagraphElement>("discovery-results-error");
const discoveryButtons = Array.from(
  discoveryPoll.querySelectorAll<HTMLButtonElement>("button[data-discovery-source]")
);
const discoveryRows = new Map(
  discoveryPollOptions.map(({ source }) => {
    const row = discoveryPoll.querySelector<HTMLElement>(`[data-discovery-source="${source}"]`);
    const button = row instanceof HTMLButtonElement ? row : null;
    const fill = row?.querySelector<HTMLElement>("[data-discovery-fill]");
    const standing = discoveryPoll.querySelector<HTMLElement>(`[data-discovery-standing="${source}"]`);
    if (!button || !fill || !standing) {
      throw new Error(`missing discovery poll row: ${source}`);
    }
    return [source, { button, fill, standing }] as const;
  })
);
const submitButton = byId<HTMLButtonElement>("signup-submit");
const submitLabel = byId<HTMLSpanElement>("signup-submit-label");

let busy = false;
let breachChecking = false;
let signupInFlight = false;
let signupSubmitted = false;
const signupTouched: Partial<Record<SignupFieldName, boolean>> = {};
let signupServerErrors: SignupFieldErrors = {};
let attempt: SignupAttempt | null = null;
let turnstileToken = "";
let turnstileWidgetId: string | null = null;
let turnstileLoadError = "";
let pwnedCheck: { password: string; pwned: boolean } | null = null;
let riskError = "";
let weakSubmittedPassword = "";
let signupGeneration = 0;
let maintenanceActive = false;
let activeMaintenanceWindows: RegistrationStatusSnapshot["windows"] = [];
let maintenanceCountdown = 0;

function receiveRegistrationStatus(snapshot: RegistrationStatusSnapshot) {
  if (snapshot.maintenanceActive && !maintenanceActive) {
    clearSensitiveSession();
    if (turnstileWidgetId && window.turnstile) window.turnstile.remove(turnstileWidgetId);
    turnstileWidgetId = null;
    turnstileWrap.hidden = true;
  }
  if (!snapshot.maintenanceActive && maintenanceActive) { maintenanceActive = false; setUpTurnstile(); }
  maintenanceActive = snapshot.maintenanceActive;
  activeMaintenanceWindows = snapshot.windows;
  if (maintenanceCountdown) window.clearInterval(maintenanceCountdown);
  const paintWindow = () => {
    const now = Date.now();
    const active = activeMaintenanceWindows.filter(w => w.startsAt <= now && now < w.endsAt);
    const detail = document.getElementById("maintenance-detail");
    if (!detail || !active.length) { if (detail) detail.textContent = ""; return; }
    const start = Math.min(...active.map(w => w.startsAt));
    const end = Math.max(...active.map(w => w.endsAt));
    const format = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
    const remaining = Math.max(0, Math.ceil((end - now) / 1000));
    detail.textContent = `${format.format(start)} – ${format.format(end)}. Expected return in ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}.`;
  };
  paintWindow();
  if (maintenanceActive) maintenanceCountdown = window.setInterval(paintWindow, 1000);
  syncRegistrationAvailability();
}

const registrationStatusMonitor = new RegistrationStatusMonitor({
  readMaintenanceWindows: (signal) => fetchMaintenanceWindows({ signal }),
  onChange: receiveRegistrationStatus,
});

function canonicalLocalpart() {
  return normalizeSignupUsername(localpartInput.value);
}

function passwordWeak() {
  return passwordInput.value !== "" && passwordEntropyBits(passwordInput.value) < weakEntropyBits;
}

function passwordBreached() {
  return pwnedCheck !== null && pwnedCheck.password === passwordInput.value && pwnedCheck.pwned;
}

function showRiskNotice() {
  return (passwordWeak() && weakSubmittedPassword === passwordInput.value) || passwordBreached();
}

function turnstileAccepted() {
  const sameAttempt =
    attempt !== null && attempt.localpart === canonicalLocalpart() && attempt.password === passwordInput.value;
  return !turnstileEnabled || Boolean(turnstileToken) || Boolean(sameAttempt && attempt?.captchaVerified);
}

function clientErrors(): SignupFieldErrors {
  return validateSignupFields({
    canonicalLocalpart: canonicalLocalpart(),
    password: passwordInput.value,
    passwordConfirmation: confirmInput.value,
    turnstileAccepted: turnstileAccepted(),
  });
}

function paintFieldError(input: HTMLInputElement, errorEl: HTMLElement, message: string, borderTarget?: HTMLElement) {
  errorEl.textContent = message;
  errorEl.hidden = !message;
  const target = borderTarget ?? input;
  target.classList.toggle("field-control-invalid", Boolean(message));
  input.setAttribute("aria-invalid", String(Boolean(message)));
  const descriptions = [input.dataset.fieldHint, message ? errorEl.id : ""].filter(Boolean).join(" ");
  if (descriptions) {
    input.setAttribute("aria-describedby", descriptions);
  } else {
    input.removeAttribute("aria-describedby");
  }
}

function paintSignupErrors() {
  const errors = clientErrors();
  const visible = (field: SignupFieldName) =>
    signupServerErrors[field] || (signupTouched[field] || signupSubmitted ? errors[field] ?? "" : "");
  paintFieldError(localpartInput, localpartError, visible("localpart"), localpartGroup);
  paintFieldError(passwordInput, passwordError, visible("password"));
  paintFieldError(confirmInput, confirmError, visible("passwordConfirmation"));
  const turnstileMessage = turnstileEnabled ? turnstileLoadError || visible("turnstile") : "";
  turnstileErrorEl.textContent = turnstileMessage;
  turnstileErrorEl.hidden = !turnstileMessage;
}

function paintStrength() {
  const strength = passwordStrengthLevel(passwordInput.value);
  strengthLabel.textContent = strength.label;
  strengthLabel.className = `font-semibold ${strength.textClass}`;
  const fillPercent = Math.min(100, (passwordEntropyBits(passwordInput.value) / maxEntropyBits) * 100);
  strengthBar.style.width = `${fillPercent}%`;
  strengthBar.className = `h-full rounded-full transition-[width,background-color] duration-300 ${strength.barClass}`;
  const group = strengthBar.closest<HTMLElement>(".password-strength");
  if (group) group.dataset.empty = String(passwordInput.value === "");
}

function paintRiskNotice() {
  const show = showRiskNotice();
  riskNotice.hidden = !show;
  breachBlock.hidden = !passwordBreached();
  riskSublabel.textContent = passwordBreached()
    ? "Allow this password even though it appeared in a breach."
    : "Allow this password even though it is considered weak.";
  riskErrorEl.textContent = riskError;
  riskErrorEl.hidden = !riskError;
  riskCheckbox.setAttribute("aria-invalid", String(Boolean(riskError)));
  if (riskError) {
    riskCheckbox.setAttribute("aria-describedby", "signup-risk-error");
  } else {
    riskCheckbox.removeAttribute("aria-describedby");
  }
}

function paintSignupError(message: string) {
  signupErrorEl.textContent = message;
  signupErrorEl.hidden = !message;
}

function currentRegistrationGate() {
  return registrationGate({
    configError: registrationDisabled,
    maintenanceActive,
  });
}

function paintRegistrationAvailability() {
  const notice = currentRegistrationGate().notice;
  maintenanceNotice.hidden = notice !== "maintenance";
  registrationUnavailableNotice.hidden = true;
}

function renderDiscoveryStandings(standings: DiscoveryPollStandings | null, unavailable = false) {
  const ratios = new Map<DiscoveryPollSource, number>();
  for (const option of discoveryPollOptions) {
    ratios.set(option.source, 0);
  }

  let ready = false;
  if (standings) {
    for (const result of Array.isArray(standings.results) ? standings.results : []) {
      const option = discoveryPollOptions.find(({ source }) => source === result.source);
      const ratio =
        typeof result.ratio === "number" && Number.isFinite(result.ratio)
          ? Math.max(0, Math.min(100, result.ratio))
          : null;
      if (option && ratio !== null) {
        ratios.set(option.source, ratio);
        ready = true;
      }
    }
  }

  for (const { source } of discoveryPollOptions) {
    const ratio = ratios.get(source) ?? 0;
    const row = discoveryRows.get(source)!;
    row.fill.style.width = `${ratio.toFixed(0)}%`;
    row.standing.textContent =
      unavailable
        ? "Current standing unavailable."
        : ready
          ? `Current standing: ${ratio.toFixed(0)} percent of the longest bar.`
          : "Standings loading.";
  }
  discoveryPoll.setAttribute("aria-busy", String(!ready && !unavailable));
  discoveryResultsError.hidden = !unavailable;
}

function selectedDiscoverySource(): DiscoveryPollSource | null {
  const selected = discoveryButtons.find((button) => button.getAttribute("aria-pressed") === "true")?.dataset
    .discoverySource;
  return discoveryPollOptions.some(({ source }) => source === selected)
    ? (selected as DiscoveryPollSource)
    : null;
}

async function loadDiscoveryStandings() {
  if (!pollEnabled) {
    return;
  }
  const result = await apiRequest<DiscoveryPollStandings>(config, "", {
    method: "GET",
    baseUrl: pollBaseUrl,
    timeoutMs: 10000,
  });
  if (!result.ok) {
    renderDiscoveryStandings(null, true);
    return;
  }
  renderDiscoveryStandings(result.payload);
}

async function submitDiscoveryPoll(source: DiscoveryPollSource) {
  if (!pollEnabled) {
    return;
  }
  const result = await apiRequest<DiscoveryPollStandings>(config, "", {
    method: "POST",
    baseUrl: pollBaseUrl,
    body: { source },
    timeoutMs: 10000,
  });
  if (result.ok) {
    renderDiscoveryStandings(result.payload);
  }
}

function paintSubmit() {
  if (busy) {
    submitLabel.innerHTML = `${spinnerHtml}Creating account...`;
  } else if (breachChecking) {
    submitLabel.innerHTML = `${spinnerHtml}Checking password safety...`;
  } else {
    submitLabel.textContent = "Create account";
  }
}

function syncDisabled() {
  const disabled = busy || breachChecking || currentRegistrationGate().blocked;
  localpartInput.disabled = disabled;
  passwordInput.disabled = disabled;
  confirmInput.disabled = disabled;
  riskCheckbox.disabled = disabled;
  discoveryButtons.forEach((button) => {
    button.disabled = disabled || !pollEnabled;
  });
  submitButton.disabled = disabled;
}

function syncRegistrationAvailability() {
  paintRegistrationAvailability();
  syncDisabled();
}

function syncRegistrationStatusPolling() {
  if (document.hidden || signupView.hidden || registrationDisabled) {
    stopRegistrationStatusPolling();
  } else {
    registrationStatusMonitor.start();
  }
}

function stopRegistrationStatusPolling() {
  registrationStatusMonitor.stop();
}

function refreshRegistrationStatus() {
  if (document.hidden || signupView.hidden || registrationDisabled) {
    stopRegistrationStatusPolling();
    return;
  }
  if (!registrationStatusMonitor.start()) {
    registrationStatusMonitor.refresh();
  }
}

function resetTurnstile() {
  turnstileToken = "";
  if (turnstileWidgetId && window.turnstile) {
    window.turnstile.reset(turnstileWidgetId);
  }
}

function renderTurnstile() {
  if (!window.turnstile || turnstileWidgetId || maintenanceActive) {
    return;
  }
  turnstileWidgetId = window.turnstile.render(turnstileContainer, {
    sitekey: config.turnstileSiteKey,
    action: "signup",
    callback: (token: string) => {
      turnstileToken = token;
      signupServerErrors = { ...signupServerErrors, turnstile: "" };
      turnstileLoadError = "";
      paintSignupErrors();
    },
    "expired-callback": () => {
      turnstileToken = "";
      paintSignupErrors();
    },
    "error-callback": () => {
      turnstileToken = "";
      turnstileLoadError = "Verification failed. Try the challenge again.";
      paintSignupErrors();
    },
  });
}

function setUpTurnstile() {
  if (maintenanceActive) return;
  if (!turnstileEnabled || registrationDisabled) {
    return;
  }
  turnstileWrap.hidden = false;
  if (window.turnstile) {
    renderTurnstile();
    return;
  }
  const existing = document.querySelector<HTMLScriptElement>('script[data-axi-turnstile="true"]');
  if (existing) {
    existing.addEventListener("load", renderTurnstile);
    return;
  }
  const script = document.createElement("script");
  script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  script.async = true;
  script.defer = true;
  script.dataset.axiTurnstile = "true";
  script.addEventListener("load", renderTurnstile);
  script.addEventListener("error", () => {
    turnstileLoadError = "Verification could not load. Check your connection and try again.";
    paintSignupErrors();
  });
  document.head.appendChild(script);
}

function clearSensitiveSession() {
  signupGeneration++;
  resetPasswordFields(form);
  attempt = null;
  turnstileToken = "";
  pwnedCheck = null;
  riskCheckbox.checked = false;
  riskError = "";
  weakSubmittedPassword = "";
}

function showHeading(title: string, descriptionHtml: string, centered = false, compact = false) {
  heading.hidden = false;
  heading.classList.toggle("text-center", centered);
  headingDescription.classList.toggle("mt-4", centered);
  headingDescription.classList.toggle("mt-2", !centered);
  viewContainer.classList.toggle("mt-3", compact);
  viewContainer.classList.toggle("mt-6", !compact);
  headingTitle.textContent = title;
  headingDescription.innerHTML = descriptionHtml;
}

function showAltView(html: string, wide: boolean) {
  stopRegistrationStatusPolling();
  signupView.hidden = true;
  altView.hidden = false;
  altView.innerHTML = html;
  shell.dataset.registerView = "followup";
  shell.classList.toggle("max-w-2xl", wide);
  shell.classList.toggle("max-w-md", !wide);
}

function showCompleted(account: SignupSuccess) {
  clearSensitiveSession();
  showHeading("Account ready", `${escapeHtml(account.email)} is ready. Use the Axichat app to sign in.`, false, true);
  showAltView("", true);
  const template = byId<HTMLTemplateElement>("signup-complete-template");
  altView.append(template.content.cloneNode(true));
  shell.dataset.registerView = "complete";
  shell.classList.remove("max-w-2xl", "max-w-md");
  altView.classList.add("signup-completion");
  altView.querySelectorAll<HTMLElement>(".completion-step").forEach((section, index) => {
    const title = section.querySelector<HTMLElement>(`#${section.getAttribute("aria-labelledby")}`)!;
    title.classList.add("completion-step-heading");
    title.tabIndex = -1;
    const number = document.createElement("span");
    number.className = "completion-step-number";
    const label = document.createElement("span");
    label.className = "sr-only";
    label.textContent = "Step ";
    number.append(label, String(index + 1));
    title.prepend(number, " ");
    if (section.hasAttribute("data-completion-optional")) {
      const optional = document.createElement("span");
      optional.className = "completion-step-note";
      optional.textContent = "Optional";
      title.append(optional);
    }
  });
  setUpDownloadGrid(altView);
  setUpRecoverySettings(altView, { username: account.email, preferSetup: true, presentation: "embedded" });
  setUpPricingCatalog(altView, { openBillingInNewTab: true, presentation: "completion" });
}

async function handleSignup(event: Event) {
  event.preventDefault();
  if (signupInFlight || busy || currentRegistrationGate().blocked) {
    return;
  }
  signupInFlight = true;
  const generation = signupGeneration;
  signupSubmitted = true;
  signupTouched.localpart = true;
  signupTouched.password = true;
  signupTouched.passwordConfirmation = true;
  signupTouched.turnstile = true;
  signupServerErrors = {};
  const errors = clientErrors();
  if (Object.values(errors).some(Boolean)) {
    paintSignupError("");
    paintSignupErrors();
    signupInFlight = false;
    return;
  }
  paintSignupErrors();

  const password = passwordInput.value;
  if (passwordWeak() && weakSubmittedPassword !== password) {
    weakSubmittedPassword = password;
    riskCheckbox.checked = false;
    riskError = "";
    paintSignupError("");
    paintRiskNotice();
    signupInFlight = false;
    return;
  }

  if (showRiskNotice() && !riskCheckbox.checked) {
    riskError = "Check the box above to continue.";
    paintSignupError("");
    paintRiskNotice();
    signupInFlight = false;
    return;
  }

  if (pwnedCheck === null || pwnedCheck.password !== password) {
    breachChecking = true;
    paintSignupError("");
    syncDisabled();
    paintSubmit();
    const preflight = await completeRegistrationPreflight(
      () => isPasswordPwned(password),
      () => currentRegistrationGate().blocked
    );
    breachChecking = false;
    syncDisabled();
    paintSubmit();
    if (preflight.blocked || currentRegistrationGate().blocked) {
      signupInFlight = false;
      return;
    }
    if (passwordInput.value !== password) {
      signupInFlight = false;
      return;
    }
    const pwned = preflight.value;
    pwnedCheck = { password, pwned };
    if (pwned) {
      riskCheckbox.checked = false;
      riskError = "";
      paintRiskNotice();
      signupInFlight = false;
      return;
    }
  }

  const localpart = canonicalLocalpart();
  const sameAttempt = attempt !== null && attempt.localpart === localpart && attempt.password === password;
  let key = attempt && sameAttempt ? attempt.key : "";
  if (!key) {
    try {
      key = createIdempotencyKey();
    } catch {
      paintSignupError(signupErrorMessage("crypto_unavailable"));
      signupInFlight = false;
      return;
    }
  }
  const attemptTurnstileToken =
    turnstileEnabled && sameAttempt && attempt ? turnstileToken || attempt.turnstileToken : turnstileToken;
  const currentAttempt: SignupAttempt = {
    key,
    localpart,
    password,
    captchaVerified: attempt && sameAttempt ? attempt.captchaVerified : false,
    turnstileToken: attemptTurnstileToken,
  };
  attempt = currentAttempt;
  busy = true;
  paintSignupError("");
  syncDisabled();
  paintSubmit();

  const body: { localpart: string; password: string; turnstile_token?: string } = { localpart, password };
  if (turnstileEnabled) {
    body.turnstile_token = currentAttempt.turnstileToken;
  }
  const discoverySource = selectedDiscoverySource();

  const result = await apiRequest<SignupSuccess>(config, "/api/signup", {
    method: "POST",
    idempotencyKey: key,
    body,
  });
  busy = false;
  signupInFlight = false;
  syncDisabled();
  paintSubmit();

  if (generation !== signupGeneration) {
    clearSensitiveSession();
    resetTurnstile();
    paintSignupError("Credentials were cleared while the request was in progress. Account creation may have succeeded; try signing in before creating another account.");
    return;
  }

  if (!result.ok) {
    const fieldErrors = signupServerFieldErrors(result.error, turnstileEnabled);
    if (Object.values(fieldErrors).some(Boolean)) {
      signupServerErrors = fieldErrors;
      paintSignupError("");
    } else {
      paintSignupError(
        turnstileEnabled ? signupErrorMessage(result.error) : disabledTurnstileSignupErrorMessage(result.error)
      );
    }
    paintSignupErrors();
    if (captchaErrors.has(result.error)) {
      attempt = null;
      if (turnstileEnabled) {
        resetTurnstile();
      }
    } else if (result.network || signupTemporaryErrors.has(result.error)) {
      attempt = { ...currentAttempt, captchaVerified: true };
    } else {
      attempt = null;
    }
    return;
  }

  let account: SignupSuccess;
  try { account = signupIdentity(result.payload); }
  catch {
    clearSensitiveSession();
    paintSignupError(signupErrorMessage("internal_error"));
    resetTurnstile();
    return;
  }
  // Never retain the signup password or legacy recovery setup token.
  clearSensitiveSession();
  localpartInput.value = result.payload.username;
  passwordInput.value = "";
  confirmInput.value = "";
  turnstileToken = "";
  signupSubmitted = false;
  signupTouched.localpart = false;
  signupTouched.password = false;
  signupTouched.passwordConfirmation = false;
  signupTouched.turnstile = false;
  signupServerErrors = {};
  attempt = null;
  pwnedCheck = null;
  riskCheckbox.checked = false;
  riskError = "";
  weakSubmittedPassword = "";
  if (discoverySource && pollEnabled) {
    void submitDiscoveryPoll(discoverySource);
  }
  resetTurnstile();
  showCompleted(account);
}

function setUpSignupForm() {
  form.addEventListener("submit", (event) => {
    void handleSignup(event);
  });
  showHeading("Create your account", "Choose your new @axi.im address.");
  form.noValidate = true;
  setUpAccountFields(form, config.accountDomain);
  if (configError) {
    configErrorBox.textContent = configError;
    configErrorBox.hidden = false;
  }
  discoveryPoll.hidden = !pollEnabled;
  syncRegistrationAvailability();
  setUpTurnstile();
  renderDiscoveryStandings(null);
  if (pollEnabled) {
    void loadDiscoveryStandings();
  } else {
    renderDiscoveryStandings(null, true);
  }
  discoveryButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const shouldSelect = button.getAttribute("aria-pressed") !== "true";
      discoveryButtons.forEach((candidate) => {
        candidate.setAttribute("aria-pressed", "false");
      });
      if (shouldSelect) {
        button.setAttribute("aria-pressed", "true");
      }
    });
  });

  localpartInput.addEventListener("input", () => {
    const lowered = normalizeSignupUsername(localpartInput.value);
    if (localpartInput.value !== lowered) {
      localpartInput.value = lowered;
    }
    if (attempt && attempt.localpart !== canonicalLocalpart()) attempt = null;
    signupServerErrors = { ...signupServerErrors, localpart: "" };
    paintSignupError("");
    paintSignupErrors();
  });
  localpartInput.addEventListener("blur", () => {
    signupTouched.localpart = true;
    paintSignupErrors();
  });

  passwordInput.addEventListener("input", () => {
    if (attempt && attempt.password !== passwordInput.value) attempt = null;
    if (pwnedCheck && pwnedCheck.password !== passwordInput.value) pwnedCheck = null;
    riskCheckbox.checked = false;
    riskError = "";
    signupServerErrors = { ...signupServerErrors, password: "" };
    paintSignupError("");
    paintSignupErrors();
    paintStrength();
    paintRiskNotice();
  });
  passwordInput.addEventListener("blur", () => {
    signupTouched.password = true;
    paintSignupErrors();
  });

  confirmInput.addEventListener("input", () => {
    signupServerErrors = { ...signupServerErrors, passwordConfirmation: "" };
    paintSignupError("");
    paintSignupErrors();
  });
  confirmInput.addEventListener("blur", () => {
    signupTouched.passwordConfirmation = true;
    paintSignupErrors();
  });

  riskCheckbox.addEventListener("change", () => {
    if (riskCheckbox.checked) {
      riskError = "";
      paintRiskNotice();
    }
  });

  privacyToggle.addEventListener("click", () => {
    const open = privacyToggle.getAttribute("aria-expanded") === "true";
    privacyToggle.setAttribute("aria-expanded", String(!open));
    privacyNote.hidden = open;
  });

  const secretScope = new OperationScope(() => { clearSensitiveSession(); resetTurnstile(); paintSignupErrors(); });
  secretScope.bind();
  document.addEventListener("visibilitychange", syncRegistrationStatusPolling);
  window.addEventListener("online", refreshRegistrationStatus);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      refreshRegistrationStatus();
    }
  });
  syncRegistrationStatusPolling();
  document.documentElement.setAttribute("data-registration-ready", "");
}

if (import.meta.env.DEV && new URLSearchParams(location.search).get("preview") === "signup-success") {
  document.documentElement.setAttribute("data-registration-ready", "");
  showCompleted({ username: "previewuser", email: `previewuser@${config.accountDomain}` });
} else {
  setUpSignupForm();
}
