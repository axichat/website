import { setUpDownloadGrid } from "./downloads";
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
    const payload = await api.request<{ stars?: unknown }>("/api/github/stars");
    if (typeof payload.stars !== "number" || !Number.isInteger(payload.stars) || payload.stars < 0) return;
    const entry = { count: payload.stars, fetchedAt: Date.now() };
    writeGitHubStarCache(entry);
    showGitHubStarCount(entry.count);
  } catch (error) {
    const delay = error instanceof ApiError && error.retryAt > Date.now() ? error.retryAt - Date.now() : 60000;
    window.setTimeout(() => { if (!document.hidden) void loadGitHubStarCount(); }, Math.min(delay, 2147483647));
  }
}

function formatReleaseDate(value: string) {
  if (!value) {
    return "";
  }
  const releasedAt = new Date(value);
  if (Number.isNaN(releasedAt.getTime())) {
    return "";
  }
  const parts = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).formatToParts(releasedAt);
  const day = parts.find((part) => part.type === "day")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const year = parts.find((part) => part.type === "year")?.value;
  return day && month && year ? `${day} ${month} ${year}` : "";
}

function showRelease(version: string, publishedAt: string) {
  const versionEl = document.getElementById("latest-version");
  const dateEl = document.getElementById("latest-release-date");
  if (versionEl) {
    versionEl.textContent = version || "unavailable";
  }
  const formatted = formatReleaseDate(publishedAt);
  if (dateEl) {
    dateEl.textContent = formatted ? `Released ${formatted}` : "";
    dateEl.hidden = !formatted;
  }
}

function setUpHeroVideo() {
  const video = document.getElementById("hero-video") as HTMLVideoElement | null;
  const playButton = document.getElementById("hero-video-play");
  if (!video || !playButton) return;
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let manualPlaybackRequested = false;
  const tryPlay = async (manual = false) => {
    if (manual) manualPlaybackRequested = true;
    video.controls = true;
    if (!manualPlaybackRequested && motion.matches) {
      video.autoplay = false;
      playButton.hidden = !video.paused;
      return;
    }
    try {
      await video.play();
      playButton.hidden = true;
    } catch {
      playButton.hidden = false;
    }
  };
  video.autoplay = !motion.matches;
  if (motion.matches) video.pause();
  video.addEventListener("canplay", () => void tryPlay());
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void tryPlay();
  });
  motion.addEventListener("change", () => {
    video.autoplay = !motion.matches;
    if (motion.matches && !manualPlaybackRequested) video.pause();
    void tryPlay();
  });
  playButton.addEventListener("click", () => void tryPlay(true));
  video.addEventListener("play", () => {
    if (motion.matches) manualPlaybackRequested = true;
    playButton.hidden = true;
  });
  video.addEventListener("pause", () => {
    manualPlaybackRequested = false;
    playButton.hidden = false;
  });
  void tryPlay();
}

setUpDownloadGrid(document, {
  onRelease: (release) => showRelease(release.version, release.publishedAt),
  onReleaseUnavailable: () => showRelease("unavailable", ""),
});
void loadGitHubStarCount();
setUpHeroVideo();
