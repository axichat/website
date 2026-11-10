import { setUpPricingCatalog } from "./pricing-catalog";

if (new URLSearchParams(location.search).has("checkout")) {
  location.replace(`${import.meta.env.BASE_URL}billing/${location.search}${location.hash}`);
} else {
  setUpPricingCatalog(document.querySelector("main")!, { presentation: "comparison" });
}
