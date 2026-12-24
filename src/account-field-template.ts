import { signupUsernameHtmlPattern, signupUsernameMinLength, signupUsernameMaxLength } from "./signup-username";

type FieldOptions = {
  id: string;
  name?: string;
  groupId?: string;
  domainId?: string;
  describedBy?: string;
  class?: string;
  registration?: boolean;
  confirmation?: boolean;
  passwordLabel?: string;
};

const escape = (value: string) => value.replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);

export function renderAccountFields(html: string): string {
  return html.replace(/<!-- AXICHAT_(USERNAME|PASSWORD) (\{[^\n]*?\}) -->/g, (_match, kind: string, json: string) => {
    const options: FieldOptions = JSON.parse(json);
    if (!options.id || !/^[a-z][\w-]*$/.test(options.id)) throw new Error("Account fields require a unique HTML id.");
    const id = escape(options.id);
    const description = options.describedBy ? ` aria-describedby="${escape(options.describedBy)}"` : "";
    const classes = `form-field${options.class ? ` ${escape(options.class)}` : ""}`;
    const disabled = options.registration ? " disabled" : "";
    if (kind === "USERNAME") {
      const domainId = escape(options.domainId || `${options.id}-domain`);
      const descriptions = escape([options.domainId || `${options.id}-domain`, options.describedBy].filter(Boolean).join(" "));
      const constraints = options.registration ? ` minlength="${signupUsernameMinLength}" maxlength="${signupUsernameMaxLength}" pattern="${escape(signupUsernameHtmlPattern)}"` : "";
      const hint = options.registration && options.describedBy ? ` data-field-hint="${escape(options.describedBy.split(" ")[0])}"` : "";
      return `<div class="${classes}">
        <label for="${id}">Username</label>
        <div id="${escape(options.groupId || `${options.id}-group`)}" class="field-control username-control">
          <input id="${id}" name="${escape(options.name || "username")}" class="field-control" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" data-account-username="${options.registration ? "registration" : "existing"}" aria-describedby="${descriptions}"${hint}${constraints}${disabled} required />
          <span class="username-domain"><span id="${domainId}" data-account-domain class="username-shimmer">@axi.im</span></span>
        </div>
      </div>`;
    }
    const label = escape(options.passwordLabel ?? (options.confirmation ? "Confirm password" : "Password"));
    const toggleLabel = options.confirmation ? "password confirmation" : label.toLowerCase();
    const constraints = options.registration ? ' minlength="8" maxlength="64"' : "";
    return `<div class="${classes}">
      <label for="${id}">${label}</label>
      <div class="password-control">
        <input id="${id}" name="${escape(options.name || "password")}" class="field-control" type="password" autocomplete="${options.registration ? "new-password" : "current-password"}" data-password-field${description}${constraints}${disabled} required />
        <button type="button" class="password-visibility" data-password-toggle="${id}" data-password-label="${toggleLabel}" aria-label="Show ${toggleLabel}" aria-pressed="false" aria-controls="${id}"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/><path class="password-visibility__slash" d="M4 4l16 16"/></svg></button>
      </div>
    </div>`;
  });
}
