import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
async function fixture(context: TestContext) {
  const scratch = resolve(repository, ".ui-review");
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(resolve(scratch, "design-system-test-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const pages = JSON.parse(await readFile(resolve(repository, "src/pages.json"), "utf8"));
  for (const file of ["src/pages.json", "src/account-section.html", "src/storage-section.html", "src/recovery-section.html", "public/sitemap.xml", "public/_redirects", "design/page-template.html", "design/components.html", "scripts/new-page.mjs", "scripts/check-design.mjs", ...pages.map((page: { file: string }) => page.file)]) {
    await mkdir(dirname(resolve(root, file)), { recursive: true });
    await copyFile(resolve(repository, file), resolve(root, file));
  }
  return root;
}
const generate = (root: string, route = "example") => execFileSync(process.execPath, [resolve(root, "scripts/new-page.mjs"), route, "--title", 'A "quoted" title & account', "--description", "An existing product description.", "--layout", "form"], { cwd: root, encoding: "utf8", stdio: "pipe" });
const check = (root: string) => spawnSync(process.execPath, [resolve(root, "scripts/check-design.mjs")], { cwd: root, encoding: "utf8" });

test("new pages inherit the form recipe and join routing, build inputs, and checks", async context => {
  const root = await fixture(context);
  generate(root, "settings/example");
  const html = await readFile(resolve(root, "settings/example/index.html"), "utf8");
  assert.match(html, /A &quot;quoted&quot; title &amp; account/);
  assert.match(html, /AXICHAT_BRAND_HEAD/);
  assert.match(html, /class="form-stack page-form" method="post"/);
  const pages = JSON.parse(await readFile(resolve(root, "src/pages.json"), "utf8"));
  assert(pages.some((page: { file: string; route: string; layout: string }) => page.file === "settings/example/index.html" && page.route === "/settings/example/" && page.layout === "form"));
  assert.match(await readFile(resolve(root, "public/sitemap.xml"), "utf8"), /https:\/\/axi.chat\/settings\/example\//);
  const redirects = await readFile(resolve(root, "public/_redirects"), "utf8");
  assert(redirects.indexOf("/settings/example/") < redirects.indexOf("/*"));
  const result = check(root);
  assert.equal(result.status, 0, result.stderr);
});

test("page generation refuses an existing route without overwriting it", async context => {
  const root = await fixture(context);
  const before = await readFile(resolve(root, "recovery/index.html"));
  assert.throws(() => generate(root, "recovery"));
  assert.deepEqual(await readFile(resolve(root, "recovery/index.html")), before);
});

test("page generation refuses reserved source and asset directories", async context => {
  const root = await fixture(context);
  const before = await readFile(resolve(root, "src/pages.json"));
  for (const route of ["public", "src/example", "../escape", "plans", "pricing", "billing"]) assert.throws(() => generate(root, route));
  assert.deepEqual(await readFile(resolve(root, "src/pages.json")), before);
});

test("an unregistered page fails the design check instead of silently bypassing it", async context => {
  const root = await fixture(context);
  await mkdir(resolve(root, "unregistered"));
  await writeFile(resolve(root, "unregistered/index.html"), "<!doctype html><h1>Example</h1>");
  const result = check(root);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /register this page in src\/pages.json/);
});

test("standalone and nested HTML pages cannot bypass registration", async context => {
  const root = await fixture(context);
  await writeFile(resolve(root, "unregistered.html"), "<!doctype html><h1>Example</h1>");
  const result = check(root);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unregistered.html: register this page in src\/pages.json/);
  await rm(resolve(root, "unregistered.html"));
  await mkdir(resolve(root, "resources/design"), { recursive: true });
  await writeFile(resolve(root, "resources/design/unregistered.html"), "<!doctype html><h1>Example</h1>");
  const nested = check(root);
  assert.notEqual(nested.status, 0);
  assert.match(nested.stderr, /resources\/design\/unregistered.html: register this page in src\/pages.json/);
});

test("new pages cannot bypass shared typography and action roles", async context => {
  const root = await fixture(context);
  generate(root);
  const path = resolve(root, "example/index.html");
  const source = await readFile(path, "utf8");
  await writeFile(path, source.replace('data-page-content></form>', 'data-page-content><button>Continue</button></form>'));
  assert.match(check(root).stderr, /button must use a shared action role/);
  await writeFile(path, source.replace('class="page-heading"', 'class="page-heading text-[90px]"'));
  assert.match(check(root).stderr, /shared type and spacing roles/);
  await writeFile(path, source.replace('class="content-page"', 'class="private-page"'));
  assert.match(check(root).stderr, /shared content typography/);
  await writeFile(path, source.replace('<h1>', '<h1 style="color: red">'));
  assert.match(check(root).stderr, /instead of inline styles/);
  const registry = resolve(root, "src/pages.json");
  const pages = JSON.parse(await readFile(registry, "utf8"));
  pages.find((page: { id: string }) => page.id === "example").layout = "landing";
  await writeFile(registry, JSON.stringify(pages));
  assert.match(check(root).stderr, /instead of inline styles/);
});

test("shared account sections are validated wherever they are embedded", async context => {
  const root = await fixture(context);
  const path = resolve(root, "src/recovery-section.html");
  const source = await readFile(path, "utf8");
  await writeFile(path, source.replace('class="field-control"', 'class="private-field"'));
  assert.match(check(root).stderr, /field must use the shared field-control/);
});

test("new credential forms must reuse account fields and the shared footer", async context => {
  const root = await fixture(context);
  generate(root);
  const path = resolve(root, "example/index.html");
  const source = await readFile(path, "utf8");
  await writeFile(path, source.replace('data-page-content></form>', 'data-page-content><input type="password" class="field-control" /></form>'));
  assert.match(check(root).stderr, /reuse AXICHAT_USERNAME and AXICHAT_PASSWORD/);
  await writeFile(path, source.replace('</main>', '<p class="page-links"><a href="/downloads/">Downloads</a></p></main>'));
  assert.match(check(root).stderr, /shared footer instead of a duplicate navigation row/);
});
