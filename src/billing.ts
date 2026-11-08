import { AccountApi, ApiError, billingDecision, checkoutUrl, errorMessage, hasPaidAccess, httpsUrl, readPublicConfig, type Catalog, type Credentials } from "./account-api";
import { busy, byId, clearFields, credentialsFrom, message, OperationScope, retryControl } from "./account-ui";
import { BillingCatalog } from "./billing-catalog";

const form = byId<HTMLFormElement>("billing-form");
const notice = byId("billing-message");
const catalogNotice = byId("catalog-message");
const retry = byId<HTMLButtonElement>("catalog-retry");
const check = byId<HTMLButtonElement>("billing-check");
const compatible = byId<HTMLInputElement>("compatible-client");
const portal = byId<HTMLAnchorElement>("management-link");
let accountUsername = byId<HTMLInputElement>("billing-username").value.trim();
let api: AccountApi;
let catalog: BillingCatalog;
let pending = false;
let configurationError = false;
let inFlightCredentials: Credentials | null = null;
let cancelCatalogCooldown = () => {};
let billingRetryAt = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
const returnMode = new URLSearchParams(location.search).has("checkout");
const scope = new OperationScope(() => {
  if (inFlightCredentials) inFlightCredentials.password = "";
  inFlightCredentials = null;
  clearFields(form); pending = false; syncForm();
  message(notice, "Credentials cleared. Enter them again to continue.");
});
scope.bind();

function syncForm() {
  busy(form, pending || configurationError);
  if (retryTimer) clearTimeout(retryTimer);
  if (Date.now() < billingRetryAt) {
    form.querySelectorAll<HTMLButtonElement>('button[type="submit"]').forEach(button => { button.disabled = true; });
    retryTimer = setTimeout(syncForm, Math.min(billingRetryAt - Date.now(), 2147483647));
  }
}

function showPortal(url: string) {
  const safe = httpsUrl(url);
  if (!safe) return;
  portal.href = safe; portal.hidden = false;
  message(byId("management-message"), "Use the billing email you entered at checkout. Stripe verifies it separately from your Axichat account.");
}

async function loadCatalog(): Promise<Catalog | null> {
  if (catalog.pending || Date.now() < catalog.retryAt) return null;
  cancelCatalogCooldown();
  retry.disabled = true;
  message(catalogNotice, "Loading billing configuration…");
  const next = await catalog.load();
  if (next) {
    showPortal(next.management.url);
    message(catalogNotice, next.stale ? "These cached prices may be outdated. New purchases are paused until fresh prices are available." : "");
  } else {
    message(catalogNotice, errorMessage(catalog.error), "error");
  }
  retry.disabled = false;
  cancelCatalogCooldown = retryControl(retry, new ApiError("rate_limited", 429, catalog.retryAt));
  return next;
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (pending || configurationError || Date.now() < billingRetryAt) return;
  const checking = (event as SubmitEvent).submitter === check || returnMode;
  const credentials = credentialsFrom(form);
  inFlightCredentials = credentials;
  const confirmation = compatible.checked;
  pending = true; busy(form, true); message(notice, "Checking your account…");
  const operation = scope.begin();
  try {
    const identity = await api.billing(credentials, operation.signal);
    if (!operation.current()) return;
    // The account password is no longer needed after this request.
    credentials.password = ""; clearFields(form);
    const paid = hasPaidAccess(identity);
    const access = paid ? `External sending is active until ${new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeStyle: "short" }).format(identity.access_expires_at * 1000)}.` : "External sending is not currently active.";
    if (identity.billing_action === "manage" || identity.subscription_management_required) {
      showPortal(catalog.current?.management.url || identity.management_url || "");
      message(notice, `${access} Manage the existing subscription in Stripe; do not buy another one.${!identity.billing_synced ? " Billing updates are temporarily delayed." : ""}`);
      if (!portal.hidden) portal.focus();
      else message(byId("management-message"), "The management link is temporarily unavailable. Contact support for help with cancellation; do not buy another subscription.");
      return;
    }
    if (checking) {
      message(notice, paid ? access : "Payment is pending or not yet confirmed by our backend. Check again later with your credentials. A checkout success page does not activate access.");
      return;
    }
    if (identity.billing_action !== "purchase" || !identity.checkout_ready || !identity.billing_synced) {
      message(notice, `${access} Billing is temporarily unavailable. Please try again later.`); return;
    }
    if (!confirmation) { message(notice, "Only buy after installing Axichat v0.9.0 or later. Confirm that you have a compatible client before starting a purchase."); return; }
    const fresh = await loadCatalog();
    if (!operation.current()) return;
    if (billingDecision(identity, fresh, api.config.environment ?? "production", confirmation) !== "purchase" || !fresh) {
      message(notice, "A purchase cannot start until fresh prices are available. Your free account is unchanged."); return;
    }
    const url = checkoutUrl(fresh, identity);
    scope.clear();
    location.assign(url);
  } catch (error) {
    if (!operation.current()) return;
    billingRetryAt = error instanceof ApiError ? error.retryAt : 0;
    if (error instanceof ApiError && error.code === "rate_limited" && !billingRetryAt) billingRetryAt = Date.now() + 60000;
    message(notice, errorMessage(error), "error");
  } finally {
    credentials.password = "";
    if (inFlightCredentials === credentials) inFlightCredentials = null;
    if (operation.current()) {
      clearFields(form); pending = false; syncForm();
    }
  }
});
byId("billing-cancel").addEventListener("click", () => scope.clear());
byId("billing-username").addEventListener("input", () => {
  const next = byId<HTMLInputElement>("billing-username").value.trim();
  if (next === accountUsername) return;
  accountUsername = next;
  scope.clear(); message(notice, "");
});
retry.addEventListener("click", () => { void loadCatalog(); });
try {
  api = new AccountApi(readPublicConfig());
  catalog = new BillingCatalog(api);
  byId<HTMLFieldSetElement>("billing-controls").disabled = false;
  syncForm();
  byId("deployment-notice").hidden = api.config.environment !== "sandbox";
  if (returnMode) {
    byId("billing-continue").textContent = "Check paid status";
    byId("checkout-return-help").hidden = false;
    check.hidden = true;
    message(notice, "After checkout, enter your credentials again to check whether payment has been confirmed.");
  }
  void loadCatalog();
} catch (error) {
  configurationError = true; syncForm(); retry.disabled = true;
  message(catalogNotice, errorMessage(error));
  message(notice, errorMessage(error), "error");
}
