import { ApiError, type Credentials } from "./account-api";
import { resetPasswordFields } from "./account-fields";

export function byId<T extends HTMLElement>(id: string, root: ParentNode = document): T {
  const element = root.querySelector(`#${id}`);
  if (!element) throw new Error(`Missing interface element: ${id}`);
  return element as T;
}

export function credentialsFrom(form: HTMLFormElement): Credentials {
  return { username: (form.elements.namedItem("username") as HTMLInputElement).value.trim(), password: (form.elements.namedItem("password") as HTMLInputElement).value };
}

export function clearFields(root: ParentNode) {
  resetPasswordFields(root);
  root.querySelectorAll<HTMLInputElement>('input[type="password"], input[data-secret], input[autocomplete="one-time-code"]').forEach(input => { input.value = ""; });
}

export function message(element: HTMLElement, text: string, tone: "neutral" | "error" = "neutral") {
  element.textContent = text;
  element.hidden = !text;
  element.dataset.tone = tone;
}

export function busy(form: HTMLFormElement, value: boolean) {
  form.setAttribute("aria-busy", String(value));
  form.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button:not([data-cancel]), select").forEach(element => { element.disabled = value; });
}

// This is a request lifetime, not an authenticated browser session.
export class OperationScope {
  private generation = 0;
  private controller: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private hiddenAt: number | null = null;
  constructor(private onClear: () => void) {}
  begin() {
    this.controller?.abort();
    this.controller = new AbortController();
    const generation = ++this.generation;
    return { signal: this.controller.signal, current: () => generation === this.generation };
  }
  clear() { this.generation++; this.controller?.abort(); this.controller = null; this.onClear(); }
  visibility(hidden: boolean, now = Date.now()) {
    if (this.timer) clearTimeout(this.timer);
    if (hidden) { this.hiddenAt = now; this.timer = setTimeout(() => this.clear(), 5 * 60 * 1000); }
    else { if (this.hiddenAt !== null && now - this.hiddenAt >= 5 * 60 * 1000) this.clear(); this.hiddenAt = null; }
  }
  bind() {
    window.addEventListener("pagehide", () => this.clear());
    window.addEventListener("pageshow", event => { if (event.persisted) this.clear(); });
    document.addEventListener("visibilitychange", () => this.visibility(document.hidden));
  }
}

export function retryControl(button: HTMLButtonElement, error: unknown): () => void {
  const until = error instanceof ApiError ? error.retryAt : 0;
  if (until <= Date.now()) return () => {};
  button.disabled = true;
  const timer = setTimeout(() => { button.disabled = false; }, Math.min(until - Date.now(), 2147483647));
  return () => clearTimeout(timer);
}
