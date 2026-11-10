import { AccountApi, ApiError, errorMessage, readPublicConfig, type Capabilities, type Challenge, type Credentials } from "./account-api";
import { busy, byId as elementById, clearFields, credentialsFrom, message, OperationScope } from "./account-ui";
import { createQrSvg } from "./qr";
import { setUpAccountFields } from "./account-fields";

function setUpEmbeddedRecovery(root: HTMLElement) {
  const byId = <T extends HTMLElement = HTMLElement>(id: string) => elementById<T>(id, root);
  const form = byId<HTMLFormElement>("recovery-form");
  const section = form.closest<HTMLElement>(".account-section")!;
  const heading = section.querySelector<HTMLElement>(".account-section__heading")!;
  const action = byId("recovery-action");
  const controls = byId("recovery-controls");
  for (const region of [section, byId("recovery-status"), byId("challenge-panel")]) region.classList.add("account-section--embedded");
  for (const id of ["credentials-title", "status-title", "challenge-title"]) {
    const original = byId(id);
    const subheading = document.createElement("h3");
    for (const attribute of original.attributes) subheading.setAttribute(attribute.name, attribute.value);
    subheading.append(...original.childNodes);
    original.replaceWith(subheading);
  }
  action.hidden = true;
  form.noValidate = true;
  const availability = action.querySelector(".inline-status")!;
  controls.before(availability);
  const credentials = document.createElement("div");
  credentials.className = "form-field recovery-credentials";
  const fields = document.createElement("div");
  fields.className = "recovery-credential-fields";
  fields.append(byId("recovery-username").closest(".form-field")!, byId("recovery-password").closest(".form-field")!);
  const help = document.createElement("p");
  help.className = "account-help";
  help.textContent = "Enter your password to add a recovery method.";
  credentials.append(byId("credentials-title"), help, fields);
  const tasks = new Map<string, HTMLElement>();
  for (const [method, title, label] of [["email", "Recovery email", "Send verification email"], ["totp", "Authenticator app", "Set up TOTP recovery"]]) {
    const task = document.createElement("section");
    task.className = "recovery-setup-task form-stack";
    task.dataset.recoverySetupTask = method;
    const titleElement = document.createElement("h3");
    titleElement.id = `recovery-${method}-title`;
    titleElement.className = "account-section-heading";
    titleElement.textContent = title;
    task.setAttribute("aria-labelledby", titleElement.id);
    task.append(titleElement);
    if (method === "email") task.append(byId("recovery-email-wrap"), heading.querySelector('[data-recovery-help="email"]')!);
    else task.append(heading.querySelector('[data-recovery-help="totp"]')!);
    const actions = document.createElement("div");
    actions.className = "form-actions";
    const button = document.createElement("button");
    button.type = "submit";
    button.className = method === "email" ? "primary-action" : "secondary-action";
    button.dataset.recoverySetup = `${method}-start`;
    button.textContent = label;
    actions.append(button);
    task.append(actions);
    tasks.set(method, task);
  }
  controls.querySelector('button[type="submit"]')!.remove();
  controls.prepend(credentials);
  byId("removal-wrap").before(...tasks.values());
  byId("challenge-panel").querySelector<HTMLElement>('[data-recovery-help="challenge"]')!.textContent = "Your previous method remains active until confirmation succeeds. If this challenge expires, start setup again.";
  heading.remove();
  return { tasks, credentials };
}

export function setUpRecoverySettings(root: HTMLElement, options: { username?: string; preferSetup?: boolean; presentation?: "page" | "embedded" } = {}) {
  const byId = <T extends HTMLElement = HTMLElement>(id: string) => elementById<T>(id, root);
  const setup = options.presentation === "embedded" ? setUpEmbeddedRecovery(root) : null;
  if (options.username) byId<HTMLInputElement>("recovery-username").value = options.username;
  let preferSetup = Boolean(options.preferSetup);
  const form = byId<HTMLFormElement>("recovery-form");
  const challengeForm = byId<HTMLFormElement>("challenge-form");
  const action = byId<HTMLFieldSetElement>("recovery-action");
  const choices = Array.from(action.querySelectorAll<HTMLInputElement>('input[name="action"]'));
  const statusChoice = choices.find(choice => choice.value === "status")!;
  const selectedAction = () => choices.find(choice => choice.checked)!.value;
  const notice = byId("recovery-message");
  const code = byId<HTMLInputElement>("verification-code");
  const retry = byId<HTMLButtonElement>("capabilities-retry");
  let accountUsername = byId<HTMLInputElement>("recovery-username").value.trim();
  let api: AccountApi;
  let capabilities: Capabilities = { email: false, totp: false };
  let active: { method: "email" | "totp"; credentials: Credentials; challenge: Challenge; expiresAt: number } | null = null;
  let pending = false;
  let configurationError = false;
  let inFlightCredentials: Credentials | null = null;
  let countdown: ReturnType<typeof setInterval> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryAt = 0;
  let capabilitiesRetryAt = 0;
  let capabilitiesPending = false;
  let capabilitiesRetryTimer: ReturnType<typeof setTimeout> | undefined;
  const scope = new OperationScope(() => {
    const returnToSetup = Boolean(setup && byId("challenge-panel").contains(document.activeElement));
    if (active) active.credentials.password = "";
    if (inFlightCredentials) inFlightCredentials.password = "";
    inFlightCredentials = null;
    active = null; pending = false;
    if (countdown) clearInterval(countdown);
    clearFields(form); clearFields(challengeForm);
    byId("totp-qr").replaceChildren(); byId("totp-secret").textContent = "";
    byId("challenge-panel").hidden = true;
    byId<HTMLInputElement>("removal-confirm").checked = false;
    syncForms(); syncAction();
    if (returnToSetup) byId<HTMLInputElement>("recovery-password").focus();
  });
  scope.bind();

  function syncForms() {
    if (setup) {
      form.hidden = Boolean(active);
      for (const [method, task] of setup.tasks) task.hidden = !capabilities[method as "email" | "totp"];
      setup.credentials.hidden = !capabilities.email && !capabilities.totp;
      byId("recovery-cancel").hidden = !capabilities.email && !capabilities.totp;
    }
    const feedback = byId(active ? "challenge-feedback" : "recovery-feedback");
    if (notice.parentElement !== feedback) feedback.append(notice);
    busy(form, pending || configurationError || Boolean(setup && active));
    busy(challengeForm, pending || configurationError || !active);
    for (const choice of choices) {
      const method = choice.dataset.method as "email" | "totp" | undefined;
      const unavailable = Boolean(method && !capabilities[method]);
      choice.closest("label")!.hidden = unavailable;
      choice.disabled = pending || configurationError || unavailable;
      if (unavailable && choice.checked) statusChoice.checked = true;
    }
    if (setup) {
      for (const [method, task] of setup.tasks) task.querySelector<HTMLButtonElement>("button[data-recovery-setup]")!.disabled = pending || configurationError || Boolean(active) || !capabilities[method as "email" | "totp"];
      const first = setup.tasks.get(!capabilities.email && capabilities.totp ? "totp" : "email")!;
      const second = setup.tasks.get(!capabilities.email && capabilities.totp ? "email" : "totp")!;
      if (first.nextElementSibling !== second) second.before(first);
      if (!active) {
        const task = setup.tasks.get(selectedAction().split("-")[0]);
        if (task && !task.hidden) task.querySelector(".form-actions")!.before(feedback);
      }
    }
    if (capabilitiesRetryTimer) clearTimeout(capabilitiesRetryTimer);
    retry.disabled = pending || configurationError || capabilitiesPending || Date.now() < capabilitiesRetryAt;
    if (Date.now() < capabilitiesRetryAt) {
      capabilitiesRetryTimer = setTimeout(syncForms, Math.min(capabilitiesRetryAt - Date.now(), 2147483647));
    }
    if (retryTimer) clearTimeout(retryTimer);
    if (Date.now() < retryAt) {
      for (const root of [form, challengeForm]) root.querySelectorAll<HTMLButtonElement>('button[type="submit"]').forEach(button => { button.disabled = true; });
      retryTimer = setTimeout(syncForms, Math.min(retryAt - Date.now(), 2147483647));
    }
  }

  function syncAction() {
    const selected = selectedAction();
    const labels: Record<string, string> = {
      status: "Check recovery methods",
      "email-start": "Send verification email",
      "email-remove": "Remove recovery email",
      "totp-start": "Set up TOTP recovery",
      "totp-remove": "Remove TOTP recovery",
    };
    if (!setup) form.querySelector<HTMLButtonElement>('button[type="submit"]')!.textContent = labels[selected];
    byId("recovery-email-wrap").hidden = !setup && selected !== "email-start";
    byId<HTMLInputElement>("recovery-email").required = selected === "email-start";
    byId("removal-wrap").hidden = !selected.endsWith("-remove");
    byId<HTMLInputElement>("removal-confirm").required = selected.endsWith("-remove");
  }

  function rateLimit(error: unknown) {
    if (!(error instanceof ApiError)) return;
    retryAt = error.retryAt;
    if (error.code === "rate_limited" && !retryAt) retryAt = Date.now() + 60000;
    syncForms();
  }

  async function loadCapabilities() {
    if (capabilitiesPending || Date.now() < capabilitiesRetryAt) return;
    capabilitiesPending = true;
    syncForms();
    try {
      const p = await api.request<Capabilities>("/api/recovery/capabilities");
      if (typeof p?.email !== "boolean" || typeof p?.totp !== "boolean") throw new ApiError("invalid_response");
      capabilities = { email: p.email, totp: p.totp };
      retry.hidden = true;
      if (preferSetup) {
        const method = p.email ? "email-start" : p.totp ? "totp-start" : "status";
        choices.find(choice => choice.value === method)!.checked = true;
        preferSetup = false;
      }
      syncForms();
      syncAction();
      message(byId("capabilities-message"), capabilities.email || capabilities.totp ? "" : "No recovery methods are currently supported by this deployment.");
    } catch (error) {
      retry.hidden = false;
      capabilitiesRetryAt = error instanceof ApiError ? error.retryAt : 0;
      if (error instanceof ApiError && error.code === "rate_limited" && !capabilitiesRetryAt) capabilitiesRetryAt = Date.now() + 60000;
      message(byId("capabilities-message"), errorMessage(error));
    } finally {
      capabilitiesPending = false;
      syncForms();
    }
  }

  async function refreshStatus(credentials: Credentials, signal: AbortSignal, current: () => boolean) {
    const status = await api.recoveryStatus(credentials, signal);
    if (!current()) return;
    byId("status-email").textContent = status.email_enabled ? `Recovery email: ${status.email_masked || "enabled"}` : "Recovery email: not configured";
    byId("status-totp").textContent = status.totp_enabled ? "TOTP recovery: enabled" : "TOTP recovery: not configured";
    byId("recovery-status").hidden = false;
    byId("status-title").focus();
  }

  function showChallenge() {
    if (!active) return;
    const { method, challenge } = active;
    byId("challenge-panel").hidden = false;
    byId("challenge-title").textContent = method === "email" ? "Confirm recovery email" : "Confirm TOTP recovery";
    byId("challenge-description").textContent = method === "email" ? `Enter the code sent to ${challenge.email_masked || "your new recovery address"}. Check your spam or junk folder if it has not arrived.` : "Scan this code in your authenticator app, or enter the manual setup secret. Then enter its six-digit code.";
    byId("totp-setup").hidden = method !== "totp";
    if (method === "totp") {
      byId("totp-secret").textContent = challenge.secret!;
      try { byId("totp-qr").innerHTML = createQrSvg(challenge.otpauth_uri!); }
      catch { byId("totp-qr").textContent = "The QR code could not be generated. Use the manual setup secret."; }
    }
    const tick = () => {
      if (!active) return;
      const seconds = Math.max(0, Math.ceil((active.expiresAt - Date.now()) / 1000));
      message(byId("challenge-timer"), `Challenge expires in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}.`);
      if (!seconds) { scope.clear(); message(notice, "This challenge expired. Enter your credentials to start the method again."); }
    };
    tick(); countdown = setInterval(tick, 1000);
    queueMicrotask(() => {
      if (!active) return;
      if (method === "email") code.focus();
      else {
        byId("challenge-title").focus({ preventScroll: true });
        byId("challenge-panel").scrollIntoView({ block: "start" });
      }
    });
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (pending || configurationError || Date.now() < retryAt) return;
    if (setup) {
      if (active) return;
      const requested = (event as SubmitEvent).submitter as HTMLButtonElement | null;
      const selected = requested?.dataset.recoverySetup || selectedAction();
      if (!["email-start", "totp-start"].includes(selected)) return;
      choices.find(choice => choice.value === selected)!.checked = true;
      syncAction();
      const fields = [byId<HTMLInputElement>("recovery-username"), byId<HTMLInputElement>("recovery-password")];
      if (selected === "email-start") fields.push(byId<HTMLInputElement>("recovery-email"));
      if (fields.some(field => !field.reportValidity())) return;
    }
    const credentials = credentialsFrom(form);
    const selected = selectedAction();
    const method = selected.startsWith("email") ? "email" : "totp";
    if (selected !== "status" && !capabilities[method]) { credentials.password = ""; clearFields(form); message(notice, "This recovery method is not available."); return; }
    if (selected.endsWith("-remove") && !byId<HTMLInputElement>("removal-confirm").checked) return;
    // Starting another action cancels and clears any earlier challenge.
    const email = byId<HTMLInputElement>("recovery-email").value;
    scope.clear();
    inFlightCredentials = credentials;
    pending = true; busy(form, true); message(notice, "Working…");
    const operation = scope.begin();
    let failure: unknown;
    try {
      if (selected === "status") {
        await refreshStatus(credentials, operation.signal, operation.current);
        if (operation.current()) message(notice, "Recovery settings loaded. Enter your password again for another action.");
      } else if (selected.endsWith("-remove")) {
        const response = await api.removeRecovery(method, credentials, operation.signal);
        if (!response?.ok) throw new ApiError("invalid_response");
        if (!operation.current()) return;
        byId("recovery-status").hidden = true;
        message(notice, "Recovery method removed. Refreshing current settings…");
        try {
          await refreshStatus(credentials, operation.signal, operation.current);
          if (operation.current()) message(notice, "Recovery method removed. Current settings are shown below.");
        } catch (error) {
          if (operation.current()) {
            rateLimit(error);
            message(notice, `Recovery method removed. ${errorMessage(error)} Check existing methods again later.`);
          }
        }
      } else {
        const challenge = await api.startRecovery(method, credentials, email, operation.signal);
        if (!operation.current()) return;
        active = { method, credentials, challenge, expiresAt: Date.now() + challenge.expires_in_seconds * 1000 };
        showChallenge(); message(notice, "");
      }
    } catch (error) { failure = error; if (operation.current()) message(notice, errorMessage(error), "error"); }
    finally {
      if (active?.credentials !== credentials) credentials.password = "";
      if (inFlightCredentials === credentials) inFlightCredentials = null;
      if (operation.current()) { clearFields(form); pending = false; syncForms(); syncAction(); rateLimit(failure); }
    }
  });

  challengeForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (pending || !active || Date.now() < retryAt) return;
    const verificationCode = code.value;
    if (!/^[0-9]{6}$/.test(verificationCode)) { message(notice, "Enter all six digits of the verification code."); return; }
    const context = active;
    inFlightCredentials = context.credentials;
    pending = true; busy(challengeForm, true); busy(form, true);
    const operation = scope.begin();
    let failure: unknown;
    try {
      const response = await api.confirmRecovery(context.method, context.credentials, context.challenge.challenge_id, verificationCode, operation.signal);
      if (!response?.ok) throw new ApiError("invalid_response");
      if (!operation.current()) return;
      // Confirmation is already committed even if the subsequent status read fails.
      byId("recovery-status").hidden = true;
      message(notice, "Recovery method confirmed. Refreshing current settings…");
      try { await refreshStatus(context.credentials, operation.signal, operation.current); }
      catch (error) {
        if (operation.current()) {
          rateLimit(error);
          message(notice, `Recovery method confirmed. ${errorMessage(error)} Check existing methods again later.`);
        }
      }
      if (!operation.current()) return;
      const text = notice.textContent?.includes("Check existing") ? notice.textContent : "Recovery method confirmed. Current settings are shown below.";
      scope.clear(); message(notice, text || "Recovery method confirmed.");
      if (setup && !byId("recovery-status").hidden) {
        byId("status-title").focus({ preventScroll: true });
        byId("status-title").scrollIntoView({ block: "start" });
      }
    } catch (error) {
      failure = error;
      if (!operation.current()) return;
      if (error instanceof ApiError && ["auth_failed", "challenge_expired", "challenge_failed"].includes(error.code)) scope.clear();
      rateLimit(error);
      message(notice, errorMessage(error), "error");
    } finally {
      if (inFlightCredentials === context.credentials) inFlightCredentials = null;
      if (operation.current()) { code.value = ""; pending = false; syncForms(); syncAction(); rateLimit(failure); }
    }
  });
  action.addEventListener("change", () => {
    preferSetup = false;
    if (active || pending) scope.clear();
    byId<HTMLInputElement>("removal-confirm").checked = false;
    if (selectedAction() !== "email-start") byId<HTMLInputElement>("recovery-email").value = "";
    syncAction(); message(notice, "");
  });
  byId("recovery-username").addEventListener("input", () => {
    const next = byId<HTMLInputElement>("recovery-username").value.trim();
    if (next === accountUsername) return;
    accountUsername = next;
    scope.clear();
    byId("recovery-status").hidden = true;
    message(notice, "");
  });
  for (const id of ["recovery-cancel", "challenge-cancel"]) {
    byId(id).addEventListener("click", () => {
      scope.clear(); message(notice, "Action cancelled and credentials cleared.");
      byId<HTMLInputElement>("recovery-password").focus();
    });
  }
  retry.addEventListener("click", () => { void loadCapabilities(); });
  try {
    api = new AccountApi(readPublicConfig());
    setUpAccountFields(form, api.config.accountDomain);
    accountUsername = byId<HTMLInputElement>("recovery-username").value.trim();
    byId<HTMLFieldSetElement>("recovery-controls").disabled = false;
    byId<HTMLFieldSetElement>("challenge-controls").disabled = false;
    syncForms();
    const deploymentNotice = root.querySelector<HTMLElement>("#deployment-notice");
    if (deploymentNotice) deploymentNotice.hidden = api.config.environment !== "sandbox";
    void loadCapabilities();
  } catch (error) { configurationError = true; syncForms(); retry.disabled = true; message(notice, errorMessage(error)); }
}
