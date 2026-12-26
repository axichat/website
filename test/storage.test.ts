import assert from "node:assert/strict";
import test from "node:test";
import { download, parseExport, parsePage, parsePreview, parseResult, parseStatus, parseTextPreview, partsOverlap, storageError } from "../src/storage-api";
import { AccountApi, ApiError } from "../src/account-api";
import { validateArchive } from "../src/storage-archive";
import { folders, messageZip, original, zipFixture } from "./storage-fixtures.mjs";

const mail = { id: "m1", subject: "Hello", from: "Fixture", size: 42, folderIds: ["a"], receivedAt: "2026-12-20T00:00:00Z", hasAttachment: false };
const other = { ...mail, id: "m2" };
const ids = ["m1", "m2"];
const session = { token: "account-test" };

test("Account login bounds inactivity and confines the token to Account routes", async () => {
  const credentials = { username: "+001alice", password: "synthetic" };
  const valid = { token: session.token, idleTimeoutSeconds: 600, username: "+001alice", storage: true, recovery: null };
  let response = valid;
  const api = new AccountApi({ backendBaseUrl: "https://example.invalid", accountDomain: "example.invalid", environment: "sandbox", turnstileSiteKey: "" }, async (url, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(init?.credentials, "omit");
    assert.equal(init?.redirect, "error");
    if (String(url).endsWith("/logout")) {
      assert.equal(init?.keepalive, true);
      assert.equal(headers.get("authorization"), "Bearer account-test");
      assert.equal(init?.body, "{}");
      return Response.json({ ok: true });
    }
    assert.equal(url, "https://example.invalid/api/account/login");
    assert.equal(headers.has("authorization"), false);
    assert.deepEqual(JSON.parse(String(init?.body)), credentials);
    return Response.json(response);
  });
  const signIn = () => api.login(credentials, new AbortController().signal);
  const opened = await signIn();
  assert.deepEqual(Object.keys(opened).sort(), ["idleMs", "recovery", "storage", "token", "username"]);
  await api.logout(opened.token);
  await assert.rejects(api.request("/api/recovery/status", { method:"POST", accountToken: opened.token }), /invalid_request/);
  for (const change of [{ token: "" }, { token: "bad token" }, { idleTimeoutSeconds: undefined }, { idleTimeoutSeconds: 0 }, {idleTimeoutSeconds: 601}, {username: ""}, {username: "a@b"}, {storage: "yes"}, {recovery: {}}, {recovery: undefined}]) {
    response = { ...valid, ...change };
    await assert.rejects(signIn(), /invalid_response/);
  }
});

test("plain text previews are bounded by Unicode code points", () => {
  const text = "📨".repeat(1000);
  assert.equal(parseTextPreview({ text, truncated: true }).text, text);
  assert.equal(parseTextPreview({ text: "", truncated: false }).text, "");
  for (const invalid of [{ text: text + "a", truncated: true }, { text }, { text: 1, truncated: false }]) {
    assert.throws(() => parseTextPreview(invalid as Parameters<typeof parseTextPreview>[0]));
  }
});

test("unknown storage usage is valid only for an explicit zero limit", () => {
  const unlimited = { usedBytes: null, limitBytes: 0, folders: [] };
  assert.equal(parseStatus(unlimited).usedBytes, null);
  for (const change of [{ limitBytes: 1 }, { limitBytes: undefined }, { limitBytes: "0" },
    { usedBytes: undefined }, { usedBytes: -1 }, { usedBytes: "0" }]) {
    assert.throws(() => parseStatus({ ...unlimited, ...change } as Parameters<typeof parseStatus>[0]));
  }
});

test("unlimited and over-limit usage are valid, malformed storage status is rejected", () => {
  for (const limitBytes of [0, 1, 200]) assert.equal(parseStatus({ limitBytes, usedBytes: 100, folders: [] }).limitBytes, limitBytes);
  assert.throws(() => parseStatus({ limitBytes: -1, usedBytes: 0, folders: [] }));
  assert.throws(() => parseStatus({ limitBytes: 1, usedBytes: 0, folders: [{id:"1",name:"a"}, {id:"1",name:"b"}] }));
});

test("message pages reject malformed, truncated, duplicate and mismatched results", () => {
  const page = { messages: [mail], total: 51, offset: 50 };
  assert.equal(parsePage(page, 50), page);
  assert.throws(() => parsePage(page, 0));
  assert.throws(() => parsePage({ ...page, total: 52 }, 50));
  assert.throws(() => parsePage({ ...page, total: 52, messages: [mail, mail] }, 50));
  for (const field of [{ receivedAt: "invalid" }, { size: -1 }, { from: {} }, { subject: null }, { hasAttachment: 1 }]) {
    assert.throws(() => parsePage({ ...page, messages: [{ ...mail, ...field }] } as typeof page, 50));
  }
});

test("only an exact selection may proceed to confirmation, in any order", () => {
  const preview = { token: "opaque", count: 2, bytes: 84, messages: [other, mail] };
  assert.equal(parsePreview(preview, ids), preview);
  for (const change of [{ count: 1 }, { token: "" }, { messages: [mail] }, { messages: [mail, mail] }]) {
    assert.throws(() => parsePreview({ ...preview, ...change }, ids));
  }
  assert.throws(() => parsePreview(preview, ["m1", "m3"]));
  const tooMany = Array.from({ length: 101 }, (_, i) => ({ ...mail, id: String(i) }));
  assert.throws(() => parsePreview({ ...preview, count: 101, messages: tooMany }, tooMany.map(m => m.id)));
  assert.deepEqual(parseResult({ deleted: ["m2"], failed: ["m1"] }, ids).failed, ["m1"]);
  assert.throws(() => parseResult({ deleted: ["m2"], failed: ["m2"] }, ids));
  assert.throws(() => parseResult({ deleted: ["m1"], failed: [] }, ids));
});

test("export plans validate selected count, token and part bounds", () => {
  const plan = { token: "opaque", count: 2, bytes: 84, parts: 2 };
  assert.equal(parseExport(plan, ids), plan);
  assert.throws(() => parseExport(plan, ["m1"]));
  for (const parts of [0, 1.5, 3, Infinity]) assert.throws(() => parseExport({ ...plan, parts }));
  assert.throws(() => parseExport({ ...plan, token: "" }));
});

test("storage errors never echo server data", () => {
  for (const status of [400, 401, 409, 429, 503, 500]) assert(!storageError(new ApiError("private", status)).includes("private"));
});

test("original downloads omit cookies, reject redirects, wrong types and truncated bodies", async context => {
  const api = new AccountApi({ backendBaseUrl: "https://example.invalid", accountDomain: "example.invalid", environment: "sandbox", turnstileSiteKey: "" }, (...args) => fetch(...args));
  const signal = new AbortController().signal;
  const run = () => download(api, session, signal, { id: "m1" });
  let mime = "text/html";
  let length = "3";
  context.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, "https://example.invalid/api/account/storage/download");
    assert.equal(options.credentials, "omit");
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "error");
    assert.equal(options.method, "POST");
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer account-test");
    assert.deepEqual(JSON.parse(String(options.body)), { id: "m1" });
    return new Response("eml", { headers: { "Content-Type": mime, "Content-Length": length } });
  });
  await assert.rejects(run);
  mime = "message/rfc822";
  length = "20";
  await assert.rejects(run);
  length = "3";
  assert.equal(await (await run()).text(), "eml");
});

test("ZIP exports require intact messages and a matching folder manifest", async () => {
  const signal = new AbortController().signal;
  const verify = (data: Uint8Array) => validateArchive(new Blob([data]), signal);
  assert.equal((await verify(await zipFixture())).count, 1);
  const stored = await zipFixture(undefined, 0);
  await verify(stored);
  await assert.rejects(verify(stored.slice(0, -15)));
  const offset = Buffer.from(stored).indexOf(original);
  assert(offset > 0);
  stored[offset] ^= 1;
  await assert.rejects(verify(stored));
  for (const entries of [
    { "folders.json": folders },
    { "message.eml": original },
    { "message.eml": original, "folders.json": "{" },
    { "message.eml": original, "folders.json": '{"other.eml":["inbox"]}' },
    { "message.eml": original, "folders.json": '{"message.eml":[42]}' },
    { "message.eml": original, "folders.json": folders, "extra.eml": original },
    { "message.eml": original, "folders.json": folders, "unexpected.txt": "data" },
  ]) await assert.rejects(verify(await zipFixture(entries)));
});

test("ZIP parts match the plan across out-of-order downloads and retries", async context => {
  const api = new AccountApi({ backendBaseUrl: "https://example.invalid", accountDomain: "example.invalid", environment: "sandbox", turnstileSiteKey: "" }, (...args) => fetch(...args));
  const signal = new AbortController().signal;
  const plan = { token: "opaque", count: 5, parts: 2, bytes: 500 };
  const checked = new Map();
  let messages = 0;
  context.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer account-test");
    assert.deepEqual(body, { token: plan.token, part: body.part });
    return new Response(await messageZip(messages, body.part), { headers: { "Content-Type": "application/zip" } });
  });
  const run = (part: number, size: number) => {
    messages = size;
    return download(api, session, signal, { plan, part, checked });
  };
  const mismatch = { code: "export_count_mismatch" };
  await assert.rejects(run(2, 5), mismatch);
  await run(2, 3);
  await run(2, 3);
  await assert.rejects(run(1, 1), mismatch);
  await assert.rejects(run(1, 3), mismatch);
  assert.deepEqual([...checked].map(([part, info]) => [part, info.count]), [[2, 3]]);
  await run(1, 2);
  await run(2, 3);
  assert.equal(partsOverlap(checked), false);
  assert.deepEqual([...checked].map(([part, info]) => [part, info.count]), [[2, 3], [1, 2]]);
  checked.clear();
  plan.parts = 1;
  await assert.rejects(run(1, 4), mismatch);
  await assert.rejects(run(1, 6), mismatch);
  await run(1, 5);
});

test("overlap checks compare individual messages across parts and replace retried parts", () => {
  const part = (...messages: string[]) => ({ count: messages.length, inventory: new Set(messages) });
  const parts = new Map([[1, part("a", "b")], [2, part("b", "c")]]);
  assert.equal(partsOverlap(parts), true);
  parts.set(2, part("c", "d"));
  assert.equal(partsOverlap(parts), false);
});
