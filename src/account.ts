import { AccountApi, ApiError, errorMessage, readPublicConfig, type AccountSession } from "./account-api";
import { setUpAccountFields } from "./account-fields";
import { busy, byId, clearFields, credentialsFrom, message } from "./account-ui";
import { setUpRecoverySettings } from "./recovery-settings";
import { setUpStorage } from "./storage";

const main = byId("main-content");
const title = byId("account-title");
const login = byId("login");
const form = byId<HTMLFormElement>("login-form");
const username = byId<HTMLInputElement>("account-username");
const cancel = byId("cancel-login");
const feedback = byId("login-status");
const nav = byId("account-nav");
const activityInterval = 30000;
const root = import.meta.env.BASE_URL + "account/";
const names = { account: "Account", security: "Recovery settings", storage: "Email storage" };
type View = keyof typeof names;
const routes = new Map<string, View>([[root, "account"], [root + "security/", "security"], [root + "storage/", "storage"]]);

function route(): View {
  const path = location.pathname.replace(/index\.html$/, "").replace(/\/?$/, "/");
  const key = routes.get(path);
  if (key) return key;
  return path.endsWith("/storage/") ? "storage" : "security";
}

function mount(api: AccountApi) {
  let session: AccountSession | undefined;
  let pending: AbortController | undefined;
  let current: "security" | "storage" | undefined;
  let idleAt = Date.now();
  let activityTimer: number | undefined;
  let activityRequest: AbortController | undefined;
  let nextActivity = 0;
  let expiry: number | undefined;
  let retryAt = 0;
  let retryTimer: number | undefined;
  const expired = () => signOut("Your session ended. Please sign in again.", false, true);
  const recovery = setUpRecoverySettings(api, signOut, expired, cancelActivity);
  const storage = setUpStorage(api, expired);
  const outcome = () => recovery.outcome() || storage.outcome();
  const active = () => current === "storage" ? storage : recovery;

  function cancelActivity() {
    clearTimeout(activityTimer);
    activityTimer = undefined;
    activityRequest?.abort();
    activityRequest = undefined;
    nextActivity = Date.now() + activityInterval;
  }

  async function sendActivity() {
    activityTimer = undefined;
    checkTime();
    if (!session || recovery.changing() || Date.now() - idleAt > 2 * activityInterval) return;
    const controller = activityRequest = new AbortController();
    nextActivity = Date.now() + activityInterval;
    try {
      const idleMs = await api.activity(session.token, controller.signal);
      if (controller.signal.aborted || !session) return;
      session.idleMs = idleMs;
      checkTime();
    } catch (error) {
      if (!controller.signal.aborted && error instanceof ApiError && error.status === 401) expired();
    } finally {
      if (activityRequest === controller) activityRequest = undefined;
    }
  }

  function checkTime(activity = false) {
    const now = Date.now();
    clearTimeout(expiry);
    if (session || pending || username.value || byId<HTMLInputElement>("account-password").value) {
      const idle = session?.idleMs ?? 600000;
      if (now - idleAt >= idle) {
        signOut("Session cleared. Please sign in again.");
        return;
      }
      if (activity) {
        idleAt = now;
        if (session && activityTimer === undefined) {
          activityTimer = window.setTimeout(sendActivity, Math.max(0, nextActivity - now));
        }
      }
      expiry = window.setTimeout(checkTime, idleAt + idle - now);
    } else if (activity) idleAt = now;
  }

  function updateLogin() {
    busy(form, !!pending);
    cancel.hidden = !pending;
    const wait = retryAt - Date.now();
    form.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled = !!pending || wait > 0;
    clearTimeout(retryTimer);
    if (wait > 0) retryTimer = window.setTimeout(updateLogin, Math.min(wait, 2147483647));
  }

  function signOut(reason = "", leaving = false, revoked = false) {
    const token = session?.token;
    const result = outcome();
    if (result && result !== reason) reason = result.replace(/\.$/, "") + ". " + (reason || "Sign in again to check your account.");
    session = current = undefined;
    pending?.abort();
    pending = undefined;
    clearTimeout(expiry);
    cancelActivity();
    idleAt = Date.now();
    storage.clear();
    recovery.clear();
    form.reset();
    clearFields(form);
    username.value = "";
    if (!leaving) {
      history.scrollRestoration = "auto";
      history.replaceState(null, "", location.pathname);
    }
    updateLogin();
    show();
    message(feedback, reason, "error");
    if (!leaving) (reason ? feedback : username).focus();
    if (token && !revoked) void api.logout(token).catch(() => {
      if (!leaving && !session && !pending && feedback.hidden) message(feedback, "Signed out on this device. The server couldn’t confirm sign-out.", "error");
    });
  }

  function selection() {
    const view = route();
    return view === "account" ? (session?.recovery ? "security" : "storage") : view;
  }

  function show() {
    const view = route();
    const selected = selection();
    const heading = names[view];
    document.title = heading + " - Axichat";
    title.textContent = session ? "Account" : heading;
    byId("login-description").textContent = view === "security" ? "Add, replace, or remove a recovery method. Recovery setup is optional."
      : view === "storage" ? "Check mailbox space, export email and remove messages from your Axichat account." : "Manage recovery settings and email storage.";
    login.hidden = byId("login-description").hidden = !!session;
    nav.hidden = byId("identity").hidden = !session;
    byId("address").textContent = session ? session.username + "@" + api.config.accountDomain : "";
    main.classList.toggle("signed-in", !!session);
    main.classList.toggle("storage-page", !!session && selected === "storage");
    byId("security-panel").hidden = !session?.recovery || selected !== "security";
    byId("storage-panel").hidden = !session?.storage || selected !== "storage";
    const available = selected === "security" ? session?.recovery : session?.storage;
    message(byId("unavailable"), session && !available ? names[selected] + " is unavailable for this session. Sign in again to check access." : "", "error");
    if (!session) return;
    for (const link of nav.querySelectorAll("a")) {
      if (routes.get(link.pathname) === selected) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    current = selected;
    title.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: "instant" });
    if (available) active().open(session);
  }

  function navigate() {
    if (outcome()) return signOut();
    if (!session) clearFields(form);
    if (current) active().leave();
    if (location.hash || history.state?.recoveryEdit || history.state?.storage) history.replaceState(null, "", location.pathname);
    show();
  }

  form.onsubmit = async event => {
    event.preventDefault();
    if (pending || session || Date.now() < retryAt) return;
    const controller = pending = new AbortController();
    const attempt = api.login(credentialsFrom(form), controller.signal);
    clearFields(form);
    updateLogin();
    message(feedback, "Signing in…");
    checkTime(true);
    try {
      const opened = await attempt;
      if (controller.signal.aborted) {
        void api.logout(opened.token).catch(() => {});
        return;
      }
      session = opened;
      nextActivity = Date.now() + activityInterval;
      checkTime();
      if (!session) return;
      message(feedback, "");
      history.scrollRestoration = "manual";
      show();
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError) retryAt = error.retryAt;
      message(feedback, errorMessage(error), "error");
      feedback.focus();
    } finally {
      if (pending === controller) {
        pending = undefined;
        updateLogin();
      }
    }
  };
  cancel.onclick = byId("sign-out").onclick = () => signOut();
  document.addEventListener("click", event => {
    if (!session) return;
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    if (!link || link.target || event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
        link.origin !== location.origin || !routes.has(link.pathname) || link.hash || link.search) return;
    event.preventDefault();
    if (link.pathname === location.pathname && !history.state?.storage && !history.state?.recoveryEdit) return;
    history.pushState(null, "", link.pathname);
    navigate();
  });
  window.addEventListener("popstate", event => {
    checkTime();
    if (pending) signOut();
    if (session && current && selection() === current) active().navigate(event.state);
    else navigate();
  });
  for (const event of ["keydown", "pointerdown", "click", "input", "wheel"]) {
    document.addEventListener(event, input => {
      if (input.isTrusted && !document.hidden) checkTime(true);
    }, { capture: true, passive: true });
  }
  document.addEventListener("visibilitychange", () => checkTime());
  window.addEventListener("pagehide", () => signOut("", true));
  window.addEventListener("pageshow", event => { if (event.persisted) signOut(); });
  byId("deployment-notice").hidden = api.config.environment !== "sandbox";
  setUpAccountFields(form, api.config.accountDomain);
  form.querySelector("fieldset")!.disabled = false;
  history.replaceState(null, "", route() === "account" ? root : root + route() + "/");
  show();
}

try {
  mount(new AccountApi(readPublicConfig()));
} catch {
  message(feedback, "Account settings are unavailable. Reload the page to try again.", "error");
}
