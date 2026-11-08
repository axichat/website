import { AccountApi, ApiError, errorMessage, formatPackage, readPublicConfig } from "./account-api";
import { byId, message, retryControl } from "./account-ui";
import { BillingCatalog } from "./billing-catalog";

if (new URLSearchParams(location.search).has("checkout")) {
  location.replace(`${import.meta.env.BASE_URL}billing/${location.search}${location.hash}`);
} else {
  const notice = byId("catalog-message");
  const retry = byId<HTMLButtonElement>("catalog-retry");
  const section = byId("pricing-catalog");
  const packages = byId("catalog-packages");
  let cancelCooldown = () => {};

  try {
    const api = new AccountApi(readPublicConfig());
    const catalog = new BillingCatalog(api);
    byId("deployment-notice").hidden = api.config.environment !== "sandbox";

    async function loadCatalog() {
      if (catalog.pending || Date.now() < catalog.retryAt) return;
      cancelCooldown();
      retry.disabled = true;
      packages.setAttribute("aria-busy", "true");
      section.dataset.state = catalog.current ? "refreshing" : "loading";
      const next = await catalog.load();
      if (next) {
        packages.replaceChildren();
        for (const item of next.packages) {
          const formatted = formatPackage(item);
          const card = byId<HTMLTemplateElement>("catalog-package-template").content.cloneNode(true) as DocumentFragment;
          card.querySelector("[data-package-name]")!.textContent = item.display_name;
          card.querySelector("[data-package-price]")!.textContent = formatted.price;
          card.querySelector("[data-package-period]")!.textContent = `Billed ${formatted.period}.`;
          card.querySelector("[data-package-tax]")!.textContent = formatted.tax;
          packages.append(card);
        }
        section.dataset.state = next.stale ? "stale" : "ready";
        message(notice, next.stale ? "These cached prices may be outdated. New purchases are paused until fresh prices are available." : "Current prices. Choose your plan in hosted checkout.");
      } else {
        if (!catalog.current) packages.replaceChildren();
        section.dataset.state = catalog.current ? "stale" : "error";
        message(notice, `${errorMessage(catalog.error)}${catalog.current ? " Displayed prices may be outdated; new purchases are paused." : ""}`);
      }
      packages.setAttribute("aria-busy", "false");
      retry.disabled = false;
      cancelCooldown = retryControl(retry, new ApiError("rate_limited", 429, catalog.retryAt));
    }

    retry.addEventListener("click", () => { void loadCatalog(); });
    void loadCatalog();
  } catch (error) {
    retry.disabled = true;
    section.dataset.state = "error";
    packages.replaceChildren();
    packages.setAttribute("aria-busy", "false");
    message(notice, errorMessage(error));
  }
}
