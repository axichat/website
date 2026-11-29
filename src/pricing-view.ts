import { formatPackage, type CatalogPackage } from "./account-api";

export function pricingView(packages: readonly CatalogPackage[], locale?: string) {
  const months = (item: CatalogPackage) => item.interval_count * (item.interval === "year" ? 12 : 1);
  const sharedTax = packages.length > 0 && packages.every(item => item.tax_behavior === packages[0].tax_behavior);
  const description = (item: CatalogPackage) => {
    const suffix = months(item) === 1 ? "Billed monthly." : months(item) === 12 ? "Billed annually." : "";
    return suffix && item.display_name.endsWith(` ${suffix}`)
      ? item.display_name.slice(0, -suffix.length).trimEnd() : item.display_name;
  };
  const options = [...packages].sort((left, right) => months(left) - months(right)).map(item => ({
    item,
    label: months(item) === 1 ? "Monthly" : months(item) === 12 ? "Annual" : `Every ${item.interval_count} ${item.interval}s`,
    description: description(item),
    price: formatPackage(item, locale).price,
    interval: months(item) === 12 ? "year" : item.interval_count === 1 ? item.interval : `${item.interval_count} ${item.interval}s`,
    tax: sharedTax ? "" : formatPackage(item, locale).tax,
  }));
  return {
    description: options.length > 0 && options.every(option => option.description === options[0].description) ? options[0].description : "",
    tax: sharedTax && packages[0].tax_behavior !== "unspecified" ? formatPackage(packages[0], locale).tax : "",
    options,
  };
}
