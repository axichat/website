import { readPublicConfig } from "./account-api";

const challenge = document.getElementById("challenge")!;
const status = document.getElementById("verification-status")!;
const retry = document.querySelector<HTMLButtonElement>("#retry")!;
let pending: TurnstileEvent | undefined;
let finished = false;

function deliver() {
  const bridge = window.flutter_inappwebview;
  if (!pending || !bridge?.callHandler) return;
  const event = pending;
  pending = undefined;
  void bridge.callHandler("axichatTurnstile", event).catch(() => {
    if (event.status === "verified" && !finished) fail("error");
  });
}

function report(event: TurnstileEvent) {
  pending = event;
  deliver();
}

function fail(reason: "expired" | "error") {
  if (finished) return;
  finished = true;
  window.clearTimeout(loadTimeout);
  challenge.hidden = true;
  status.dataset.tone = "error";
  status.textContent = reason === "expired"
    ? "Verification expired. Try again."
    : "Verification failed. Try the challenge again.";
  retry.hidden = false;
  report({ status: reason });
}

function start() {
  const sitekey = readPublicConfig().turnstileSiteKey.trim();
  if (!sitekey || window.top !== window) return fail("error");
  const script = document.createElement("script");
  script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  script.async = true;
  script.onerror = () => fail("error");
  script.onload = () => {
    if (finished) return;
    if (!window.turnstile) return fail("error");
    status.textContent = "";
    try {
      window.turnstile.render(challenge, {
        sitekey,
        action: "signup",
        size: challenge.clientWidth < 300 ? "compact" : "normal",
        "response-field": false,
        "before-interactive-callback": () => window.clearTimeout(loadTimeout),
        retry: "never",
        "refresh-expired": "never",
        "refresh-timeout": "never",
        callback(token) {
          if (finished) return;
          window.clearTimeout(loadTimeout);
          if (!token) return fail("error");
          report({ status: "verified", token });
        },
        "expired-callback": () => fail("expired"),
        "timeout-callback": () => fail("expired"),
        "error-callback": () => fail("error"),
      });
    } catch {
      fail("error");
    }
  };
  document.head.appendChild(script);
}

const loadTimeout = window.setTimeout(() => fail("error"), 30000);
window.addEventListener("flutterInAppWebViewPlatformReady", deliver);
window.addEventListener("pagehide", () => {
  pending = undefined;
  finished = true;
  window.clearTimeout(loadTimeout);
});
window.addEventListener("pageshow", event => {
  if (event.persisted) window.location.reload();
});
retry.addEventListener("click", () => window.location.reload());
try {
  start();
} catch {
  fail("error");
}
