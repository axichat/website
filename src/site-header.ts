import { AccountApi, ApiError, readPublicConfig } from "./account-api";

const githubStarCacheStorageKey = "axichat.github-stars.v1";
const githubStarCacheTtlMs = 60 * 60 * 1000;

type GitHubStarCacheRecord = {
  count: number;
  fetchedAt: number;
};

function isGitHubStarCacheRecord(value: unknown): value is GitHubStarCacheRecord {
  if (!value || typeof value !== "object") {
    return false;
  }
  const entry = value as Partial<GitHubStarCacheRecord>;
  return (
    typeof entry.count === "number" &&
    Number.isInteger(entry.count) &&
    entry.count >= 0 &&
    typeof entry.fetchedAt === "number" &&
    Number.isFinite(entry.fetchedAt)
  );
}

function readGitHubStarCache(): GitHubStarCacheRecord | null {
  try {
    const rawValue = window.localStorage.getItem(githubStarCacheStorageKey);
    if (!rawValue) {
      return null;
    }
    const parsed = JSON.parse(rawValue) as unknown;
    return isGitHubStarCacheRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeGitHubStarCache(entry: GitHubStarCacheRecord) {
  try {
    window.localStorage.setItem(githubStarCacheStorageKey, JSON.stringify(entry));
  } catch {
    return;
  }
}

function formatGitHubStarCount(count: number) {
  try {
    return new Intl.NumberFormat("en-US", {
      notation: "compact",
      maximumFractionDigits: 1,
    }).format(count);
  } catch {
    return count.toLocaleString("en-US");
  }
}

function showGitHubStarCount(count: number) {
  const link = document.getElementById("github-link");
  const container = document.getElementById("github-star-count");
  const value = document.getElementById("github-star-count-value");
  if (!link || !container || !value) {
    return;
  }
  value.textContent = formatGitHubStarCount(count);
  container.setAttribute("data-visible", "true");
  link.setAttribute("aria-label", `Open Axichat on GitHub, ${count.toLocaleString("en-US")} stars`);
}

async function loadGitHubStarCount() {
  const cached = readGitHubStarCache();
  if (cached) {
    showGitHubStarCount(cached.count);
    if (Date.now() - cached.fetchedAt <= githubStarCacheTtlMs) {
      return;
    }
  }
  try {
    const api = new AccountApi(readPublicConfig());
    const payload = await api.request<{ stars?: unknown }>("/api/github/stars").catch(async error => {
      if (!(error instanceof ApiError) || error.status !== 404 || document.getElementById("account-nav")) throw error;
      const response = await fetch("https://api.github.com/repos/axichat/axichat", {
        credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw error;
      return { stars: (await response.json()).stargazers_count };
    });
    if (typeof payload.stars !== "number" || !Number.isInteger(payload.stars) || payload.stars < 0) return;
    const entry = { count: payload.stars, fetchedAt: Date.now() };
    writeGitHubStarCache(entry);
    showGitHubStarCount(entry.count);
  } catch (error) {
    const delay = error instanceof ApiError && error.retryAt > Date.now() ? error.retryAt - Date.now() : 60000;
    window.setTimeout(() => { if (!document.hidden) void loadGitHubStarCount(); }, Math.min(delay, 2147483647));
  }
}

void loadGitHubStarCount();
