import { AccountApi, ApiError, billingDecision, checkoutUrl, errorMessage, hasPaidAccess, httpsUrl, readPublicConfig, type Catalog, type Credentials } from "./account-api";
import { busy, byId, clearFields, credentialsFrom, message, OperationScope, retryControl } from "./account-ui";
import { BillingCatalog } from "./billing-catalog";
import { setUpAccountFields } from "./account-fields";

const form = byId<HTMLFormElement>("billing-form");
const notice = byId("billing-message");
const catalogNotice = byId("catalog-message");
const retry = byId<HTMLButtonElement>("catalog-retry");
const checkout = byId<HTMLButtonElement>("billing-checkout");
const purchasePanel = byId("purchase-panel");
const catalogStatus = byId("billing-catalog-status");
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
let purchase: { credentials: Credentials; expiresAt: number } | null = null;
let purchaseTimer: ReturnType<typeof setTimeout> | undefined;
const returnMode = new URLSearchParams(location.search).has("checkout");
const scope = new OperationScope(() => {
  if (inFlightCredentials) inFlightCredentials.password = "";
  inFlightCredentials = null;
  clearPurchase();
  clearFields(form); pending = false; syncForm();
  message(notice, "Credentials cleared. Enter them again to continue.");
});
scope.bind();

function syncForm() {
  const feedback = byId(purchase ? "purchase-feedback" : "billing-feedback");
  if (notice.parentElement !== feedback) feedback.append(notice);
  const catalogTarget = byId(purchase ? "purchase-actions" : "management-conditions");
  if (catalogStatus.parentElement !== catalogTarget.parentElement) catalogTarget.before(catalogStatus);
  if (catalog && !catalog.pending) {
    if (purchase && catalog.error) {
      message(catalogNotice, errorMessage(catalog.error), "error");
      retry.hidden = false;
    } else if (purchase && catalog.current?.stale) {
      message(catalogNotice, "These cached prices may be outdated. New purchases are paused until fresh prices are available.");
      retry.hidden = false;
    } else if (!purchase && !portal.hidden) {
      message(catalogNotice, "");
      retry.hidden = true;
    }
  }
  busy(form, pending || configurationError);
  checkout.disabled = pending || configurationError || !purchase || Boolean(catalog?.pending);
  if (retryTimer) clearTimeout(retryTimer);
  if (Date.now() < billingRetryAt) {
    form.querySelectorAll<HTMLButtonElement>('button[type="submit"]').forEach(button => { button.disabled = true; });
    retryTimer = setTimeout(syncForm, Math.min(billingRetryAt - Date.now(), 2147483647));
  }
}

function clearPurchase() {
  if (purchase) purchase.credentials.password = "";
  purchase = null;
  if (purchaseTimer) clearTimeout(purchaseTimer);
  purchasePanel.hidden = true;
  checkout.disabled = true;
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
    retry.hidden = !next.stale;
    showPortal(next.management.url);
    message(catalogNotice, next.stale ? "These cached prices may be outdated. New purchases are paused until fresh prices are available." : "");
  } else {
    retry.hidden = false;
    message(catalogNotice, errorMessage(catalog.error), "error");
  }
  retry.disabled = false;
  cancelCatalogCooldown = retryControl(retry, new ApiError("rate_limited", 429, catalog.retryAt));
  syncForm();
  return next;
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (pending || configurationError || Date.now() < billingRetryAt) return;
  clearPurchase();
  const credentials = credentialsFrom(form);
  inFlightCredentials = credentials;
  pending = true; syncForm(); message(notice, "Checking your account…");
  const operation = scope.begin();
  try {
    const identity = await api.billing(credentials, operation.signal);
    if (!operation.current()) return;
    clearFields(form);
    const paid = hasPaidAccess(identity);
    const access = paid ? `External sending is active until ${new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeStyle: "short" }).format(identity.access_expires_at * 1000)}.` : "External sending is not currently active.";
    if (identity.billing_action === "manage" || identity.subscription_management_required) {
      showPortal(catalog.current?.management.url || identity.management_url || "");
      message(notice, `${access} Manage the existing subscription in Stripe.${!identity.billing_synced ? " Billing updates are temporarily delayed." : ""}`);
      if (!portal.hidden) portal.focus();
      else message(byId("management-message"), "The management link is temporarily unavailable. Contact support for help with cancellation; do not buy another subscription.");
      return;
    }
    if (returnMode) {
      message(notice, paid ? access : "Payment is pending or not yet confirmed by our backend. Check again later with your credentials. A checkout success page does not activate access.");
      return;
    }
    if (identity.billing_action !== "purchase" || !identity.checkout_ready || !identity.billing_synced || !identity.customer_id) {
      message(notice, `${access} Billing is temporarily unavailable. Please try again later.`); return;
    }
    purchase = { credentials, expiresAt: Date.now() + 5 * 60 * 1000 };
    purchaseTimer = setTimeout(() => {
      scope.clear();
      message(notice, "This account check expired. Enter your credentials again to continue.");
      byId<HTMLInputElement>("billing-password").focus();
    }, 5 * 60 * 1000);
    purchasePanel.hidden = false;
    message(notice, "");
    byId("purchase-title").focus();
  } catch (error) {
    if (!operation.current()) return;
    billingRetryAt = error instanceof ApiError ? error.retryAt : 0;
    if (error instanceof ApiError && error.code === "rate_limited" && !billingRetryAt) billingRetryAt = Date.now() + 60000;
    message(notice, errorMessage(error), "error");
  } finally {
    if (purchase?.credentials !== credentials) credentials.password = "";
    if (inFlightCredentials === credentials) inFlightCredentials = null;
    if (operation.current()) {
      clearFields(form); pending = false; syncForm();
    }
  }
});
checkout.addEventListener("click", async () => {
  if (pending || configurationError || !purchase || returnMode) return;
  if (Date.now() >= purchase.expiresAt) {
    scope.clear();
    message(notice, "This account check expired. Enter your credentials again to continue.");
    byId<HTMLInputElement>("billing-password").focus();
    return;
  }
  const context = purchase;
  pending = true; syncForm(); message(notice, "Checking current prices…");
  const operation = scope.begin();
  try {
    const fresh = await loadCatalog();
    if (!operation.current()) return;
    if (Date.now() >= context.expiresAt) {
      scope.clear();
      message(notice, "This account check expired. Enter your credentials again to continue.");
      return;
    }
    if (!fresh || fresh.stale || fresh.environment !== (api.config.environment ?? "production")) {
      message(notice, "A purchase cannot start until fresh prices are available. Your free account is unchanged.");
      return;
    }
    inFlightCredentials = context.credentials;
    const identity = await api.billing(context.credentials, operation.signal);
    context.credentials.password = "";
    if (!operation.current()) return;
    if (identity.billing_action === "manage" || identity.subscription_management_required) {
      scope.clear();
      showPortal(fresh.management.url || identity.management_url || "");
      message(notice, "Manage the existing subscription in Stripe.");
      if (!portal.hidden) portal.focus();
      return;
    }
    if (billingDecision(identity, fresh, api.config.environment ?? "production", true) !== "purchase") {
      scope.clear();
      message(notice, "Billing is temporarily unavailable. Please check your account again.");
      return;
    }
    const url = checkoutUrl(fresh, identity);
    scope.clear();
    location.assign(url);
  } catch (error) {
    if (operation.current()) {
      scope.clear();
      billingRetryAt = error instanceof ApiError ? error.retryAt : 0;
      if (error instanceof ApiError && error.code === "rate_limited" && !billingRetryAt) billingRetryAt = Date.now() + 60000;
      syncForm();
      message(notice, errorMessage(error), "error");
    }
  } finally {
    if (operation.current()) { pending = false; syncForm(); }
  }
});
byId("purchase-cancel").addEventListener("click", () => {
  scope.clear();
  byId<HTMLInputElement>("billing-username").focus();
});
byId("billing-cancel").addEventListener("click", () => scope.clear());
byId("billing-username").addEventListener("input", () => {
  const next = byId<HTMLInputElement>("billing-username").value.trim();
  if (next === accountUsername) return;
  accountUsername = next;
  scope.clear(); message(notice, "");
});
byId("billing-password").addEventListener("input", () => {
  if (!purchase) return;
  clearPurchase(); syncForm(); message(notice, "");
});
retry.addEventListener("click", () => { void loadCatalog(); });
try {
  api = new AccountApi(readPublicConfig());
  setUpAccountFields(form, api.config.accountDomain);
  catalog = new BillingCatalog(api);
  byId<HTMLFieldSetElement>("billing-controls").disabled = false;
  syncForm();
  byId("deployment-notice").hidden = api.config.environment !== "sandbox";
  if (returnMode) {
    byId("billing-continue").textContent = "Check paid status";
    byId("checkout-return-help").hidden = false;
    message(notice, "After checkout, enter your credentials again to check whether payment has been confirmed.");
  }
  void loadCatalog();
} catch (error) {
  configurationError = true; syncForm(); retry.disabled = true;
  message(catalogNotice, errorMessage(error));
  message(notice, errorMessage(error), "error");
}
