import assert from "node:assert/strict";
import { test } from "node:test";
import { type CatalogPackage } from "../src/account-api";
import { pricingView } from "../src/pricing-view";

const monthly: CatalogPackage = { package_id: "monthly", display_name: "Send email from your linked email accounts. Billed monthly.", currency: "USD", amount: "4.99", interval: "month", interval_count: 1, tax_behavior: "unspecified" };
const annual: CatalogPackage = { ...monthly, package_id: "annual", display_name: "Send email from your linked email accounts. Billed annually.", amount: "49.99", interval: "year" };

test("monthly precedes annual without changing catalog order, offer text, or the full billed amounts", () => {
  const packages = [annual, monthly];
  const view = pricingView(packages, "en-US");
  assert.deepEqual(view.options.map(option => [option.item.package_id, option.label, option.price, option.item.display_name]), [
    ["monthly", "Monthly", "$4.99", monthly.display_name],
    ["annual", "Annual", "$49.99", annual.display_name],
  ]);
  assert.deepEqual(packages, [annual, monthly]);
  assert.equal(view.description, "Send email from your linked email accounts.");
  assert(view.options.every(option => option.description === view.description));
  const alternate = pricingView([{ ...annual, interval: "month", interval_count: 12 }, monthly], "en-US");
  assert.equal(alternate.options[1].label, "Annual");
  assert.equal(alternate.options[1].price, "$49.99");
  assert.equal(alternate.options[1].interval, "year");
});

test("unrecognized catalog wording stays intact instead of inferring feature text", () => {
  const name = "A different offer with <em>literal words</em>.";
  const option = pricingView([{ ...monthly, display_name: name }]).options[0];
  assert.equal(option.description, name);
  const mismatched = pricingView([{ ...annual, display_name: monthly.display_name }]).options[0];
  assert.equal(mismatched.description, monthly.display_name);
  const mixed = pricingView([{ ...monthly, display_name: name }, annual]);
  assert.equal(mixed.description, "");
  assert.equal(mixed.options[0].description, name);
  assert.equal(mixed.options[1].description, "Send email from your linked email accounts.");
  assert.equal(pricingView([]).description, "");
});

test("shared tax treatment appears once, while unknown tax treatment uses the existing checkout disclosure", () => {
  const unknown = pricingView([annual, monthly]);
  assert.equal(unknown.tax, "");
  assert(unknown.options.every(option => !option.tax));
  const exclusive = pricingView([annual, monthly].map(item => ({ ...item, tax_behavior: "exclusive" as const })));
  assert.equal(exclusive.tax, "Applicable taxes are added at checkout.");
  assert(exclusive.options.every(option => !option.tax));
});

test("different tax treatments remain attached to the correct billing option", () => {
  const view = pricingView([{ ...annual, tax_behavior: "inclusive" }, { ...monthly, tax_behavior: "exclusive" }]);
  assert.equal(view.tax, "");
  assert.equal(view.options[0].tax, "Applicable taxes are added at checkout.");
  assert.equal(view.options[1].tax, "Includes applicable tax.");
});
