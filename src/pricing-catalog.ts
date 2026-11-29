import { AccountApi, ApiError, errorMessage, readPublicConfig } from "./account-api";
import { byId as elementById, message, retryControl } from "./account-ui";
import { BillingCatalog } from "./billing-catalog";
import { pricingView } from "./pricing-view";

export function setUpPricingCatalog(root: HTMLElement, options: { openBillingInNewTab?: boolean; presentation?: "comparison" | "completion" } = {}) {
  const byId = <T extends HTMLElement = HTMLElement>(id: string) => elementById<T>(id, root);
  const notice = byId("catalog-message");
  const retry = byId<HTMLButtonElement>("catalog-retry");
  const section = byId("pricing-catalog");
  const packages = byId("catalog-packages");
  const description = byId("catalog-description");
  const inheritance = section.querySelector<HTMLElement>("[data-free-inheritance]")!;
  const tax = byId("catalog-tax");
  section.querySelector<HTMLElement>("[data-pricing-free-context]")!.hidden = options.presentation !== "completion";
  let cancelCooldown = () => {};
  if (options.openBillingInNewTab) {
    const help = section.querySelector<HTMLElement>(".pricing-actions > p")!;
    const hint = document.createElement("span");
    hint.id = "catalog-new-tab-hint";
    hint.textContent = "Billing opens in a new tab.";
    help.append(" ", hint);
    section.querySelectorAll<HTMLAnchorElement>(".pricing-actions > a").forEach(link => {
      link.target = "_blank";
      link.relList.add("noopener");
      link.setAttribute("aria-describedby", hint.id);
    });
  }
  if (options.presentation === "comparison") {
    section.querySelector<HTMLElement>("[data-pricing-registration]")!.hidden = false;
    const comparison = section.closest<HTMLElement>(".pricing-options")!;
    const disclosures = section.querySelector<HTMLElement>(".pricing-disclosures")!;
    const management = section.querySelector<HTMLAnchorElement>(".pricing-actions > .text-action")!;
    const billing = section.querySelector<HTMLElement>(".pricing-billing")!;
    billing.after(description.parentElement!);
    disclosures.classList.add("pricing-comparison-disclosures");
    disclosures.append(management);
    comparison.after(disclosures);
  }

  try {
    const api = new AccountApi(readPublicConfig());
    const catalog = new BillingCatalog(api);
    const deploymentNotice = root.querySelector<HTMLElement>("#deployment-notice");
    if (deploymentNotice) deploymentNotice.hidden = api.config.environment !== "sandbox";

    async function loadCatalog() {
      if (catalog.pending || Date.now() < catalog.retryAt) return;
      cancelCooldown();
      retry.disabled = true;
      packages.setAttribute("aria-busy", "true");
      section.dataset.state = catalog.current ? "refreshing" : "loading";
      const next = await catalog.load();
      const snapshot = catalog.current;
      if (snapshot) {
        packages.replaceChildren();
        const view = pricingView(snapshot.packages);
        for (const option of view.options) {
          const card = byId<HTMLTemplateElement>("catalog-package-template").content.cloneNode(true) as DocumentFragment;
          card.querySelector<HTMLElement>(".price-card")!.dataset.packageId = option.item.package_id;
          card.querySelector("[data-package-label]")!.textContent = option.label;
          message(card.querySelector<HTMLElement>("[data-package-name]")!, view.description ? "" : option.description);
          const price = card.querySelector<HTMLElement>("[data-package-price]")!;
          if (!snapshot.stale && option.item.trial_duration) {
            price.className = "price-card__trial account-help";
            const rate = document.createElement("span");
            rate.className = "whitespace-nowrap";
            rate.textContent = `${option.price}/${option.interval}.`;
            const duration = option.item.trial_duration === "P1M" ? "1 month" : "30 days";
            price.append(`${duration} free, then `, rate);
          } else {
            price.textContent = option.price;
          }
          const cardTax = card.querySelector<HTMLElement>("[data-package-tax]")!;
          message(cardTax, option.tax);
          packages.append(card);
        }
        message(description, view.description);
        inheritance.hidden = options.presentation !== "comparison" || !view.options.some(option => option.description.trim());
        message(tax, view.tax);
      }
      if (next) {
        retry.hidden = !next.stale;
        section.dataset.state = next.stale ? "stale" : "ready";
        message(notice, next.stale ? "These cached prices may be outdated. New purchases are paused until fresh prices are available." : "");
      } else {
        retry.hidden = false;
        if (!catalog.current) { packages.replaceChildren(); message(tax, ""); message(description, ""); inheritance.hidden = true; }
        section.dataset.state = catalog.current ? "stale" : "error";
        message(notice, `${catalog.current ? "" : "Pro prices and details could not be loaded. "}${errorMessage(catalog.error)}${catalog.current ? " Displayed prices may be outdated; new purchases are paused." : ""}`);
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
    message(tax, "");
    message(description, "");
    inheritance.hidden = true;
    packages.setAttribute("aria-busy", "false");
    message(notice, `Pro prices and details could not be loaded. ${errorMessage(error)}`);
  }
}
