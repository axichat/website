import assert from "node:assert/strict";
import test from "node:test";
import { selectPlatformReleases } from "../src/downloads.ts";

const exe = "axichat-windows-setup.exe";
const zip = "axichat-windows.zip";
const mac = "axichat-macos.dmg";
const apk = "app-arm64-v8a-production-release.apk";

function release(day: number, ...names: string[]) {
  const tag = "v" + day;
  const repo = "https://github.com/axichat/axichat";
  return {
    tag_name: tag,
    published_at: "2026-12-" + day + "T12:00:00Z",
    html_url: repo + "/releases/tag/" + tag,
    zipball_url: repo + "/zipball/" + tag,
    tarball_url: repo + "/tarball/" + tag,
    assets: names.map(name => ({ name, browser_download_url: repo + "/releases/download/" + tag + "/" + name })),
  };
}

test("staggered releases keep platform downloads and their own checksums together", () => {
  const latest = release(22, apk, mac + ".sha256", exe + ".sha256");
  const result = selectPlatformReleases([
    release(20, exe, mac), latest, release(21, mac, mac + ".sha256"),
    { ...release(23, exe), prerelease: true }, { ...release(24, mac), draft: true },
  ]);
  assert.equal(result.tag_name, latest.tag_name);
  assert.equal(result.zipball_url, latest.zipball_url);
  assert.deepEqual(result.assets.map(a => a.browser_download_url.split("/download/")[1]).sort(),
    ["v20/" + exe, "v21/" + mac, "v21/" + mac + ".sha256", "v22/" + apk]);
});

test("newer Windows ZIP wins over an older installer and unfinished uploads are skipped", () => {
  const incomplete = release(22, exe);
  const assets = incomplete.assets.map(asset => ({ ...asset, state: "starter" }));
  const result = selectPlatformReleases([{ ...incomplete, assets }, release(21, zip), release(20, exe)]);
  assert.deepEqual(result.assets.map(a => a.name), [zip]);
});

test("an empty list or only unpublished versions cannot replace a cached release", () => {
  assert.throws(() => selectPlatformReleases([]));
  assert.throws(() => selectPlatformReleases([{ ...release(22, mac), prerelease: true }]));
});
