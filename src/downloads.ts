const repository = "https://github.com/axichat/axichat";
const releaseApiUrl = "https://api.github.com/repos/axichat/axichat/releases";
const releaseCacheStorageKey = "axichat.platform-releases.v1";
const releaseCacheTtlMs = 5 * 60 * 1000;

type ReleaseAsset = {
  name: string;
  browser_download_url: string;
  size?: number;
  state?: string;
  version?: string;
};

type Release = {
  tag_name: string;
  body?: string;
  published_at: string;
  draft?: boolean;
  prerelease?: boolean;
  html_url: string;
  zipball_url: string;
  tarball_url: string;
  assets: ReleaseAsset[];
};

type DownloadGridOptions = {
  onRelease?: (release: Release) => void;
  onReleaseUnavailable?: () => void;
};

const linuxFormats = {
  "axichat-x86_64.AppImage": "AppImage",
  "axichat-linux-amd64.deb": ".deb",
  "axichat-linux.tar.gz": "tar.gz",
};

const platforms = [
  Object.keys(linuxFormats),
  ["axichat-windows-setup.exe", "axichat-windows.zip"],
  ["axichat-macos.dmg"],
  ["app-production-release.apk", "app-arm64-v8a-production-release.apk"],
];

function usableAsset(asset: ReleaseAsset) {
  return typeof asset?.name === "string" && (!asset.state || asset.state === "uploaded") &&
    typeof asset.browser_download_url === "string" && asset.browser_download_url.startsWith(repository + "/releases/download/");
}

export function selectPlatformReleases(releases: Release[]): Release {
  const stable = releases
    .filter(r => r?.tag_name && !r.draft && !r.prerelease && Array.isArray(r.assets))
    .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at));
  const latest = stable[0];
  if (!latest) throw new Error("No published release");

  const baseName = (asset: ReleaseAsset) => asset.name.replace(/\.(sha256|sha1)$/i, "");
  const assets = latest.assets.filter(a => usableAsset(a) && !platforms.some(names => names.includes(baseName(a))));
  for (const names of platforms) {
    const release = stable.find(r => r.assets.some(a => usableAsset(a) && names.includes(a.name)));
    if (!release) continue;
    const files = release.assets.filter(usableAsset);
    const selected = files.filter(a => names.includes(a.name)).map(a => a.name);
    for (const file of files) {
      if (!selected.includes(baseName(file))) continue;
      assets.push(release === latest ? file : { ...file, version: release.tag_name });
    }
  }
  return { ...latest, assets };
}

function readReleaseCache(): { fetchedAt: number; release: Release } | null {
  try {
    const entry = JSON.parse(window.localStorage.getItem(releaseCacheStorageKey) || "null");
    if (Number.isFinite(entry?.fetchedAt) && entry.release?.tag_name &&
        Array.isArray(entry.release.assets) && entry.release.assets.every(usableAsset)) return entry;
  } catch {
    return null;
  }
  return null;
}

function applyRelease(root: ParentNode, options: DownloadGridOptions, release: Release) {
  const find = (name: string) => release.assets.find(a => a.name === name);
  const windows = find("axichat-windows-setup.exe") ?? find("axichat-windows.zip");
  const button = root.querySelector<HTMLAnchorElement>("#hero-windows-download, #primary-windows-download");
  const label = root.querySelector("#hero-windows-download-format, #primary-windows-download-format");
  if (button && label && windows) {
    button.href = windows.browser_download_url;
    label.textContent = windows.name.endsWith(".zip") ? "ZIP" : "EXE";
  }
  const mac = find("axichat-macos.dmg");
  const macButton = root.querySelector<HTMLAnchorElement>(".hero-macos-download, .primary-download-button.apple");
  if (mac && macButton) macButton.href = mac.browser_download_url;
  const linuxButton = root.querySelector<HTMLAnchorElement>("[data-linux-download]");
  const linuxFormat = linuxButton?.querySelector(".platform-download__format");
  if (linuxButton && linuxFormat) {
    for (const [name, format] of Object.entries(linuxFormats)) {
      const asset = find(name);
      if (!asset) continue;
      linuxButton.href = asset.browser_download_url;
      linuxFormat.textContent = format;
      break;
    }
  }
  options.onRelease?.(release);
}

export async function setUpDownloadGrid(root: ParentNode, options: DownloadGridOptions = {}) {
  const cached = readReleaseCache();
  if (cached) {
    applyRelease(root, options, cached.release);
    if (Date.now() - cached.fetchedAt <= releaseCacheTtlMs) return;
  }

  let release: Release;
  try {
    const response = await fetch(releaseApiUrl, { headers: { Accept: "application/vnd.github+json" } });
    if (!response.ok) throw new Error("Release lookup failed");
    release = selectPlatformReleases(await response.json());
  } catch {
    if (!cached) options.onReleaseUnavailable?.();
    return;
  }
  applyRelease(root, options, release);
  try {
    window.localStorage.setItem(releaseCacheStorageKey, JSON.stringify({ release, fetchedAt: Date.now() }));
  } catch {
    return;
  }
}
