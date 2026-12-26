import { AccountApi, ApiError, errorMessage, type AccountSession, type Capabilities, type Challenge } from "./account-api";
import { busy, byId, clearFields, message, OperationScope } from "./account-ui";
import { createQrSvg } from "./qr";

type Method = keyof Capabilities;
type Edit = { method: Method; remove: boolean; origin: HTMLButtonElement };
const methods: Method[] = ["email", "totp"];
const unknown = "We couldn’t confirm the result. Sign in again and check your recovery methods before trying again.";

export function setUpRecoverySettings(api: AccountApi, signOut: (reason: string) => void, expired: () => void, beforeChange: () => void) {
  const input = (id: string) => byId<HTMLInputElement>(id);
  const button = (id: string) => byId<HTMLButtonElement>(id);
  const form = byId<HTMLFormElement>("recovery-form");
  const verify = byId<HTMLFormElement>("challenge-form");
  const back = button("recovery-back");
  const code = input("verification-code");
  const notice = byId("recovery-message");
  const retry = button("capabilities-retry");
  const availability = byId("capabilities-message");
  let account: AccountSession | undefined;
  let capabilities: Capabilities | undefined;
  let edit: Edit | undefined;
  let challenge: Challenge | undefined;
  let pending = false;
  let countdown: number | undefined;
  let retryTimer: number | undefined;
  let retryAt = 0;
  let capabilitiesRetryAt = 0;

  function render() {
    const status = account?.recovery;
    byId("recovery-status").hidden = !status || !!edit;
    byId("recovery-entry").hidden = !edit || !!challenge;
    byId("challenge-panel").hidden = !challenge;
    back.hidden = !edit;
    byId(challenge ? "challenge-feedback" : edit ? "recovery-feedback" : "status-feedback").append(notice);
    busy(form, pending || !edit || !!challenge);
    busy(verify, pending || !challenge);
    const email = edit?.method === "email" && !edit.remove;
    byId("recovery-email-wrap").hidden = !email;
    input("recovery-email").required = email;
    byId("removal-wrap").hidden = !edit?.remove;
    input("removal-confirm").required = !!edit?.remove;
    byId("status-email").textContent = status ? status.email_enabled ? status.email_masked || "Enabled" : "Not configured" : "";
    byId("status-totp").textContent = status ? status.totp_enabled ? "Enabled" : "Not configured" : "";
    for (const method of methods) {
      const available = !!status && !!capabilities?.[method] && !edit;
      const enabled = status?.[`${method}_enabled`];
      const start = button(method + "-start");
      const remove = button(method + "-remove");
      start.parentElement!.hidden = start.disabled = !available;
      start.textContent = enabled ? "Replace" : "Add";
      start.setAttribute("aria-label", start.textContent + (method === "email" ? " recovery email" : " authenticator app"));
      remove.hidden = remove.disabled = !available || !enabled;
      form.closest("section")!.querySelector<HTMLElement>(`[data-recovery-help="${method}"]`)!.hidden = edit?.method !== method || edit.remove;
    }
    if (Date.now() < retryAt) for (const f of [form, verify]) f.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled = true;
    retry.disabled = retry.hidden || Date.now() < capabilitiesRetryAt;
    clearTimeout(retryTimer);
    const next = Math.min(...[retryAt, capabilitiesRetryAt].filter(time => time > Date.now()));
    if (Number.isFinite(next)) retryTimer = window.setTimeout(render, Math.min(next - Date.now(), 2147483647));
  }

  const scope = new OperationScope(() => {
    pending = false;
    edit = challenge = undefined;
    clearInterval(countdown);
    clearFields(form);
    clearFields(verify);
    input("removal-confirm").checked = false;
    for (const id of ["totp-qr", "totp-secret", "challenge-description", "challenge-timer"]) byId(id).replaceChildren();
    message(notice, "");
    render();
  });

  function deadline(error: unknown) {
    return error instanceof ApiError ? error.retryAt || (error.status === 429 ? Date.now() + 60000 : 0) : 0;
  }

  async function loadCapabilities() {
    if (!account) return;
    if (Date.now() < capabilitiesRetryAt) {
      retry.hidden = false;
      message(availability, "Too many requests. Wait before trying again.", "error");
      render();
      return;
    }
    const operation = scope.begin();
    retry.hidden = true;
    message(availability, "Loading supported recovery methods…");
    try {
      const p = await api.request<Capabilities>("/api/recovery/capabilities", { signal: operation.signal, timeoutMs: 10000 });
      if (!operation.current()) return;
      if (typeof p?.email !== "boolean" || typeof p?.totp !== "boolean") throw new ApiError("invalid_response");
      capabilities = p;
      message(availability, p.email || p.totp ? "" : "No recovery methods are currently supported by this deployment.");
    } catch (error) {
      if (!operation.current()) return;
      retry.hidden = false;
      capabilitiesRetryAt = deadline(error);
      message(availability, error instanceof ApiError && error.code === "request_timeout" ? "Loading recovery options timed out." : errorMessage(error), "error");
    }
    render();
  }

  function focus(target: HTMLElement) {
    back.scrollIntoView({ block: "start", behavior: "instant" });
    target.focus({ preventScroll: true });
  }

  const outcome = () => pending && (challenge || edit?.remove) ? unknown : "";
  function overview(fromHistory = false, text = "", error = false) {
    if (!edit) return;
    const origin = edit.origin;
    if (!fromHistory && history.state?.recoveryEdit) history.back();
    if (outcome()) return signOut(unknown);
    scope.clear();
    message(notice, text, error ? "error" : "neutral");
    (text ? byId("status-title") : origin).focus();
  }

  function showChallenge(method: Method, data: Challenge) {
    challenge = data;
    render();
    byId("replacement-note").hidden = !account?.recovery?.[`${method}_enabled`];
    byId("challenge-title").textContent = method === "email" ? "Confirm recovery email" : "Confirm TOTP recovery";
    byId("challenge-description").textContent = method === "email"
      ? `Enter the code sent to ${data.email_masked || "your new recovery address"}. Check your spam or junk folder if it has not arrived.`
      : "Scan this code in your authenticator app, or enter the manual setup secret. Then enter its six-digit code.";
    byId("totp-setup").hidden = method !== "totp";
    if (method === "totp") {
      byId("totp-secret").textContent = data.secret!;
      try { byId("totp-qr").innerHTML = createQrSvg(data.otpauth_uri!); }
      catch { byId("totp-qr").textContent = "The QR code could not be generated. Use the manual setup secret."; }
    }
    const expires = Date.now() + data.expires_in_seconds * 1000;
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((expires - Date.now()) / 1000));
      message(byId("challenge-timer"), `Challenge expires in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}.`);
      if (!seconds && !pending) overview(false, "This challenge expired. Start the method again.", true);
    };
    countdown = window.setInterval(tick, 1000);
    tick();
    focus(method === "email" ? code : byId("challenge-title"));
  }

  async function submit() {
    if (!edit || !account || pending || Date.now() < retryAt) return;
    const { method, remove } = edit;
    const { token } = account;
    const updating = !!challenge || remove;
    const operation = scope.begin();
    const signal = operation.signal;
    beforeChange();
    pending = true;
    render();
    message(notice, "Working…");
    try {
      if (!updating) {
        const start = api.startRecovery(method, token, input("recovery-email").value, signal);
        clearFields(form);
        const data = await start;
        if (!operation.current()) return;
        pending = false;
        message(notice, "");
        showChallenge(method, data);
        return;
      }
      const saving = remove ? api.removeRecovery(method, token, signal)
        : api.confirmRecovery(method, token, challenge!.challenge_id, code.value, signal);
      clearFields(verify);
      const result = await saving;
      if (!operation.current()) return;
      pending = false;
      if (!result) return signOut("Recovery method saved. Sign in again to check your current settings.");
      account.recovery = result;
      overview(false, remove ? "Recovery method removed." : "Recovery method confirmed.");
    } catch (error) {
      if (!operation.current()) return;
      pending = false;
      if (error instanceof ApiError) {
        if (error.status === 401) return expired();
        if (error.code === "feature_unavailable") {
          account.recovery = null;
          if (history.state?.recoveryEdit) history.back();
          scope.clear();
          message(byId("unavailable"), "Recovery settings are unavailable for this session.", "error");
          return;
        }
        if (["challenge_expired", "challenge_failed"].includes(error.code)) return overview(false, errorMessage(error), true);
        if (updating && (error.code === "invalid_response" || error.status >= 500 || !error.status)) return signOut(unknown);
      }
      retryAt = deadline(error);
      render();
      message(notice, errorMessage(error), "error");
      (challenge ? code : notice).focus();
    }
  }

  for (const method of methods) for (const remove of [false, true]) {
    const origin = button(method + (remove ? "-remove" : "-start"));
    origin.onclick = () => {
      if (!account?.recovery || !capabilities?.[method] || edit || origin.disabled) return;
      history.pushState({ recoveryEdit: true }, "");
      edit = { method, remove, origin };
      byId("credentials-title").textContent = origin.getAttribute("aria-label");
      form.querySelector("button[type=submit]")!.textContent = remove ? (method === "email" ? "Remove recovery email" : "Remove TOTP recovery")
        : (method === "email" ? "Send verification email" : "Set up TOTP recovery");
      message(notice, "");
      render();
      focus(byId("credentials-title"));
    };
  }
  form.onsubmit = event => {
    event.preventDefault();
    if (!challenge && (!edit?.remove || input("removal-confirm").checked)) void submit();
  };
  verify.onsubmit = event => {
    event.preventDefault();
    if (challenge && /^[0-9]{6}$/.test(code.value)) void submit();
  };
  byId<HTMLFieldSetElement>("recovery-controls").disabled = false;
  byId<HTMLFieldSetElement>("challenge-controls").disabled = false;
  back.onclick = () => overview();
  retry.onclick = () => { void loadCapabilities(); };
  return {
    open(session: AccountSession) {
      account = session;
      render();
      if (!capabilities && retry.hidden) void loadCapabilities();
    },
    navigate: () => overview(true),
    changing: () => pending,
    leave: () => scope.clear(),
    outcome,
    clear() {
      account = capabilities = undefined;
      scope.clear();
      retry.hidden = true;
      message(availability, "");
      clearTimeout(retryTimer);
    },
  };
}
