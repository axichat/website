import assert from "node:assert/strict";
import { test } from "node:test";
import { renderAccountFields } from "../src/account-field-template";
import { accountLocalpart } from "../src/account-fields";

test("existing-account fields share registration controls without new-account restrictions", () => {
  const existing = renderAccountFields('<!-- AXICHAT_USERNAME {"id":"account-name"} --><!-- AXICHAT_PASSWORD {"id":"account-password"} -->');
  assert.match(existing, /class="field-control username-control"/);
  assert.match(existing, /data-account-domain/);
  assert.match(existing, /data-password-toggle="account-password"/);
  assert.match(existing, /autocomplete="current-password"/);
  assert.doesNotMatch(existing, /minlength|maxlength|pattern=| disabled/);
  const signup = renderAccountFields('<!-- AXICHAT_USERNAME {"id":"signup-name","registration":true,"describedBy":"name-help name-error"} --><!-- AXICHAT_PASSWORD {"id":"signup-confirm","registration":true,"confirmation":true} -->');
  assert.match(signup, /minlength="4" maxlength="20"/);
  assert.match(signup, /data-field-hint="name-help"/);
  assert.match(signup, /autocomplete="new-password"/);
  assert.match(signup, /aria-label="Show password confirmation"/);
  assert.match(signup, / disabled required/);
});

test("pasted account addresses retain literal plus names, zeroes, and legacy localparts", () => {
  assert.equal(accountLocalpart(" +000123@AXI.IM ", "axi.im"), "+000123");
  assert.equal(accountLocalpart("+alice.work@axi.im", "axi.im"), "+alice.work");
  assert.equal(accountLocalpart("+001Alice.Work@AXI.IM", "axi.im"), "+001Alice.Work");
  assert.equal(accountLocalpart("a@axi.im", "axi.im"), "a");
  assert.equal(accountLocalpart("legacy_name", "axi.im"), "legacy_name");
  assert.equal(accountLocalpart("name@another.example", "axi.im"), "name@another.example");
  assert.equal(accountLocalpart("name@custom.example", "custom.example"), "name");
});
