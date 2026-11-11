import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderAccountFields } from "../src/account-field-template";
import { normalizeSignupUsername, signupUsernamePattern } from "../src/signup-username";

const cases = JSON.parse(readFileSync(new URL("./fixtures/signup-usernames.json", import.meta.url), "utf8")) as { valid: string[]; invalid: string[] };

test("HTML and JavaScript enforce the approved ordinary and leading-plus username contract", () => {
  const html = renderAccountFields('<!-- AXICHAT_USERNAME {"id":"signup-name","registration":true} -->');
  const pattern = new RegExp(`^(?:${html.match(/pattern="([^"]+)"/)![1]})(?![\\s\\S])`, "v");
  const min = Number(html.match(/minlength="(\d+)"/)![1]);
  const max = Number(html.match(/maxlength="(\d+)"/)![1]);
  for (const [names, expected] of [[cases.valid, true], [cases.invalid, false]] as const) {
    for (const name of names) {
      assert.equal(signupUsernamePattern.test(name), expected, `JavaScript: ${name}`);
      assert.equal(pattern.test(name) && name.length >= min && name.length <= max, expected, `HTML: ${name}`);
    }
  }
  for (const name of ["alice\n", "+alice\r", "alice\u2028"]) assert(!signupUsernamePattern.test(name), name);
});

test("ASCII validation precedes lowercase normalization and preserves literal account identity", () => {
  for (const name of cases.valid) assert.equal(normalizeSignupUsername(name), name.toLowerCase());
  for (const name of cases.invalid) assert.equal(normalizeSignupUsername(name), name);
  assert.equal(normalizeSignupUsername("+001Alice.Work"), "+001alice.work");
  assert.notEqual(normalizeSignupUsername("+Alice"), normalizeSignupUsername("Alice"));
});
