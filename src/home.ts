import { setUpDownloadGrid } from "./downloads";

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
  onRelease: (release) => showRelease(release.tag_name, release.published_at),
  onReleaseUnavailable: () => showRelease("unavailable", ""),
});
setUpHeroVideo();
