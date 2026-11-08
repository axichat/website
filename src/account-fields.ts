export function accountLocalpart(value: string, domain: string): string {
  const address = value.trim();
  const suffix = `@${domain}`;
  return address.toLowerCase().endsWith(suffix.toLowerCase()) ? address.slice(0, -suffix.length) : address;
}

function setPasswordVisibility(input: HTMLInputElement, button: HTMLButtonElement, visible: boolean) {
  input.type = visible ? "text" : "password";
  button.setAttribute("aria-pressed", String(visible));
  button.setAttribute("aria-label", `${visible ? "Hide" : "Show"} ${button.dataset.passwordLabel || "password"}`);
}

export function resetPasswordFields(root: ParentNode) {
  root.querySelectorAll<HTMLInputElement>("input[data-password-field]").forEach(input => {
    input.value = "";
    const button = input.parentElement?.querySelector<HTMLButtonElement>("[data-password-toggle]");
    if (button) setPasswordVisibility(input, button, false);
  });
}

export function setUpAccountFields(root: ParentNode, domain: string) {
  root.querySelectorAll<HTMLElement>("[data-account-domain]").forEach(label => { label.textContent = `@${domain}`; });
  root.querySelectorAll<HTMLInputElement>('[data-account-username="existing"]').forEach(input => {
    const normalize = () => {
      const localpart = accountLocalpart(input.value, domain);
      if (input.value !== localpart) input.value = localpart;
      input.setCustomValidity(localpart.includes("@") ? `Use your @${domain} account.` : "");
    };
    normalize();
    input.addEventListener("input", normalize, { capture: true });
    input.addEventListener("change", normalize, { capture: true });
  });
  root.querySelectorAll<HTMLButtonElement>("[data-password-toggle]").forEach(button => {
    const input = root.querySelector<HTMLInputElement>(`#${button.dataset.passwordToggle}`);
    if (!input) return;
    button.addEventListener("click", () => {
      if (input.matches(":disabled")) return;
      setPasswordVisibility(input, button, input.type === "password");
      input.focus();
    });
  });
}
