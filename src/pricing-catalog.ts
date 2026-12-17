import { readPublicConfig } from "./account-api";
import { byId as elementById } from "./account-ui";

// The current offering is included access. Catalog responses, cached offers and
// query parameters must not restore prices, checkout links or expiring trials.
export function setUpPricingCatalog(root: HTMLElement, options: { presentation?: "comparison" | "completion" } = {}) {
  const section = elementById("pricing-catalog", root);
  section.querySelector<HTMLElement>("[data-pricing-registration]")!.hidden = options.presentation === "completion";
  const deploymentNotice = root.querySelector<HTMLElement>("#deployment-notice");
  if (deploymentNotice) {
    try { deploymentNotice.hidden = readPublicConfig().environment !== "sandbox"; }
    catch { deploymentNotice.hidden = true; }
  }
}
