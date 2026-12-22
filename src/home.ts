import { setUpDownloadGrid } from "./downloads";

function formatReleaseDate(value: string) {
  if (!value) {
    return "";
  }
  const releasedAt = new Date(value);
  if (Number.isNaN(releasedAt.getTime())) {
    return "";
  }
  const parts = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).formatToParts(releasedAt);
  const day = parts.find((part) => part.type === "day")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const year = parts.find((part) => part.type === "year")?.value;
  return day && month && year ? `${day} ${month} ${year}` : "";
}

const featuredVersion = document.getElementById("latest-version")?.textContent;
const preview = document.querySelector(".hero-preview");
const full = document.querySelector(".hero-release .hero-updates-list");
const featuredPreview = Array.from(preview?.childNodes ?? []);
const featuredNotes = Array.from(full?.childNodes ?? []);

function showRelease(version: string, publishedAt: string, body?: string) {
  const versionEl = document.getElementById("latest-version");
  const dateEl = document.getElementById("latest-release-date");
  const link = document.querySelector<HTMLAnchorElement>("#release-link");
  if (!versionEl || !dateEl || !link || !preview || !full) return;

  if (version === featuredVersion) {
    preview.replaceChildren(...featuredPreview);
    full.replaceChildren(...featuredNotes);
  } else {
    const lines = typeof body === "string" ? body.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : [];
    const bullets = lines.filter(line => /^[-*+]\s/.test(line));
    const notes = (bullets.length ? bullets : lines).map(line =>
      line.replace(/^([-*+]|#+)\s+/, "").replace(/\*\*/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1"));
    const items = notes.map(note => {
      const item = document.createElement("li");
      item.textContent = note;
      return item;
    });
    full.replaceChildren(...items);
    preview.replaceChildren(...items.slice(0, 3).map(item => item.cloneNode(true)));
    const last = preview.lastElementChild;
    if (last && items.length > 3) last.textContent = last.textContent?.replace(/[.\s…]+$/, "") + "…";
  }
  versionEl.textContent = version;
  const date = formatReleaseDate(publishedAt);
  dateEl.textContent = date ? `, released ${date}` : "";
  link.href = "https://github.com/axichat/axichat/releases/tag/" + encodeURIComponent(version);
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
  onRelease: (release) => showRelease(release.tag_name, release.published_at, release.body),
});
setUpHeroVideo();
