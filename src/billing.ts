import { AccountApi, ApiError, errorMessage, hasExternalSendingAccess, httpsUrl, readPublicConfig, type Credentials } from "./account-api";
import { busy, byId, clearFields, credentialsFrom, message, OperationScope, retryControl } from "./account-ui";
import { BillingCatalog } from "./billing-catalog";
import { setUpAccountFields } from "./account-fields";

const form = byId<HTMLFormElement>("billing-form");
const notice = byId("billing-message");
const catalogNotice = byId("catalog-message");
const retry = byId<HTMLButtonElement>("catalog-retry");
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
  message(catalogNotice, "");
  retry.hidden = true;
}

async function loadCatalog() {
  if (catalog.pending || Date.now() < catalog.retryAt) return;
  cancelCatalogCooldown();
  retry.disabled = true;
  message(catalogNotice, "Loading subscription management…");
  const next = await catalog.load();
  if (next) {
    showPortal(next.management.url);
  } else if (portal.hidden) {
    retry.hidden = false;
    message(catalogNotice, "The public billing configuration is unavailable. Enter your credentials above to look up an existing subscription, or contact support for help cancelling.", "error");
  } else {
    message(catalogNotice, "");
    retry.hidden = true;
  }
  retry.disabled = false;
  cancelCatalogCooldown = retryControl(retry, new ApiError("rate_limited", 429, catalog.retryAt));
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (pending || configurationError || Date.now() < billingRetryAt) return;
  const credentials = credentialsFrom(form);
  inFlightCredentials = credentials;
  pending = true; syncForm(); message(notice, "Checking your account…");
  const operation = scope.begin();
  try {
    const identity = await api.billing(credentials, operation.signal);
    if (!operation.current()) return;
    clearFields(form);
    const active = hasExternalSendingAccess(identity);
    if (identity.billing_action === "manage" || identity.subscription_management_required) {
      showPortal(catalog.current?.management.url || identity.management_url || "");
      message(notice, `Manage the existing subscription in Stripe.${active ? " External sending is active." : ""}${!identity.billing_synced ? " Billing updates are temporarily delayed." : ""}`);
      if (!portal.hidden) portal.focus();
      else message(byId("management-message"), "The management link is temporarily unavailable. Contact support for help with cancellation.");
      return;
    }
    if (returnMode) {
      message(notice, active
        ? "External sending is active."
        : "The server has not confirmed external sending access. Check again later or contact support if a payment was made. New purchases remain paused.");
    } else if (!identity.billing_synced || identity.billing_action === "unavailable") {
      message(notice, "Subscription status is temporarily unavailable. Try again later or contact support for help with an existing subscription. New purchases remain paused.");
    } else {
      message(notice, "No existing subscription was reported for this account. New purchases are paused. You can continue using your free account.");
    }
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
  setUpAccountFields(form, api.config.accountDomain);
  catalog = new BillingCatalog(api);
  byId<HTMLFieldSetElement>("billing-controls").disabled = false;
  syncForm();
  byId("deployment-notice").hidden = api.config.environment !== "sandbox";
  if (returnMode) {
    byId("checkout-return-help").hidden = false;
    message(notice, "Enter your credentials again to check the server's subscription record.");
  }
  void loadCatalog();
} catch (error) {
  configurationError = true; syncForm(); retry.disabled = true;
  message(catalogNotice, errorMessage(error));
  message(notice, errorMessage(error), "error");
}
