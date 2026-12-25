import { AccountApi, ApiError, readPublicConfig } from "./account-api";
import { setUpAccountFields } from "./account-fields";
import { byId, clearFields, credentialsFrom, message } from "./account-ui";
import { download, pageSize, parseExport, parsePage, parsePreview, parseResult, parseStatus, selectionLimit,
  storageError, transferTimeoutMs, type DownloadRequest, type ExportPlan, type Filter, type Mail, type Page, type Parts, type Preview, type StorageCredentials, type StorageStatus } from "./storage-api";

const input = (id: string) => byId<HTMLInputElement>(id);
const button = (id: string) => byId<HTMLButtonElement>(id);
const form = byId<HTMLFormElement>("login-form");
const chatFields = byId<HTMLFieldSetElement>("chat-fields");
const loginFields = form.querySelector("fieldset")!;
const filters = byId<HTMLFormElement>("filters");
const folder = byId<HTMLSelectElement>("folder");
const workspace = byId<HTMLFieldSetElement>("workspace");
const browse = byId<HTMLFieldSetElement>("browse");
const archive = byId("archive");
const feedback = byId("feedback");
const selection = new Set<string>();
const urls = new Set<string>();
let api: AccountApi;
let credentials: StorageCredentials | undefined;
let request: AbortController | undefined;
let folders = new Map<string, string>();
let page: Page | undefined;
const defaultQuery: { filter: Filter; sort: string } = { filter: {}, sort: "largest" };
let query = defaultQuery;
let filtersEdited = false;
let preview: Preview | undefined;
let deletionReport: { text: string; failed: boolean } | undefined;
let idleAt = Date.now();
let hiddenAt: number | undefined;
let expiry: number | undefined;
let panelTimer: number | undefined;

function size(bytes: number) {
  if (bytes > 0 && bytes < 0.01 * 1024 ** 2) return "<0.01 MiB";
  return (bytes / 1024 ** 2).toLocaleString(undefined, { maximumFractionDigits: 2 }) + " MiB";
}

function showPanel(panel: "browse" | "review-panel" | "archive" | "retry-refresh") {
  clearTimeout(panelTimer);
  browse.disabled = browse.hidden = panel !== "browse";
  byId("mailbox-info").hidden = panel === "retry-refresh";
  button("retry-refresh").hidden = panel !== "retry-refresh";
  byId("review-panel").hidden = panel !== "review-panel";
  archive.hidden = panel !== "archive";
  preview = undefined;
  byId("preview").replaceChildren();
  byId("parts").replaceChildren();
  for (const id of ["summary", "prompt", "export-summary", "export-progress"]) byId(id).textContent = "";
  input("count").value = "";
  button("delete").disabled = true;
}

function clearMailbox() {
  page = undefined;
  showPanel("retry-refresh");
  selection.clear();
  folders.clear();
  query = defaultQuery;
  filtersEdited = false;
  filters.reset();
  byId<HTMLDetailsElement>("options").open = false;
  input("select-page").checked = input("select-page").indeterminate = false;
  folder.replaceChildren();
  byId("messages").replaceChildren();
  for (const id of ["results", "capacity", "selected"]) byId(id).textContent = "";
  byId("usage").removeAttribute("value");
  byId("usage").removeAttribute("max");
}

function signOut(reason = "") {
  request?.abort();
  request = undefined;
  credentials = undefined;
  deletionReport = undefined;
  clearTimeout(expiry);
  clearMailbox();
  urls.forEach(url => URL.revokeObjectURL(url));
  urls.clear();
  form.reset();
  chatFields.hidden = chatFields.disabled = true;
  clearFields(form);
  input("storage-username").value = "";
  byId("address").textContent = "";
  byId("mailbox").hidden = true;
  byId("login").hidden = false;
  loginFields.disabled = !api;
  workspace.disabled = false;
  if (reason) notify(reason);
  else message(feedback, "");
}

function checkTime(activity = false) {
  const now = Date.now();
  const sensitive = credentials || input("storage-password").value || input("storage-chat-password").value || input("storage-username").value;
  if (sensitive &&
      (now - idleAt >= 600000 || (hiddenAt !== undefined && now - hiddenAt >= 60000))) {
    signOut("Session cleared. Sign in again to check storage.");
    idleAt = now;
    hiddenAt = undefined;
    return;
  }
  if (activity || now - idleAt >= 600000) idleAt = now;
  hiddenAt = document.hidden ? hiddenAt ?? now : undefined;
  clearTimeout(expiry);
  if (!sensitive) return;
  expiry = window.setTimeout(checkTime, Math.min(idleAt + 600000, (hiddenAt ?? Infinity) + 60000) - now);
}

function notify(text: string, error = false) {
  message(feedback, text, error ? "error" : "neutral");
  feedback.focus();
}

async function run(task: (signal: AbortSignal) => Promise<void>, failure = "") {
  if (request || !credentials) return;
  const controller = request = new AbortController();
  loginFields.disabled = workspace.disabled = true;
  workspace.setAttribute("aria-busy", "true");
  if (!deletionReport) message(feedback, "");
  try {
    await task(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) return;
    const reason = (deletionReport ? deletionReport.text + ". " : failure) + storageError(error);
    const status = error instanceof ApiError ? error.status : 0;
    if (!byId("login").hidden || status === 401) return signOut(reason);
    if (!archive.hidden && status === 409) {
      showPanel("browse");
      return notify("Export expired or unavailable. Prepare a new export.", true);
    }
    message(byId("export-progress"), "");
    notify(reason, true);
  } finally {
    if (request === controller) request = undefined;
    if (!request) {
      loginFields.disabled = workspace.disabled = false;
      workspace.setAttribute("aria-busy", "false");
    }
  }
}

function post<T>(signal: AbortSignal, path: string, fields: Record<string, unknown> = {}) {
  return api.request<T>("/api/storage/" + path, {
    method: "POST", body: { ...fields, ...credentials }, signal,
    timeoutMs: path === "export" ? transferTimeoutMs : undefined,
  });
}

function updateSelection() {
  const rows = byId("messages").querySelectorAll<HTMLInputElement>("input");
  let checked = 0;
  rows.forEach((box, i) => {
    box.checked = selection.has(page!.messages[i].id);
    box.disabled = !box.checked && selection.size >= selectionLimit;
    if (box.checked) checked++;
  });
  const toggle = input("select-page");
  toggle.checked = checked > 0 && checked === rows.length;
  toggle.indeterminate = checked > 0 && checked < rows.length;
  toggle.disabled = !rows.length || (!checked && selection.size >= selectionLimit);
  byId("selected").textContent = selection.size + " of " + selectionLimit + " selected across pages";
  button("clear").hidden = byId("selection-actions").hidden = !selection.size;
}

async function save(signal: AbortSignal, fields: DownloadRequest) {
  const blob = await download(api, credentials!, signal, fields);
  if (signal.aborted) return;
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  urls.add(url);
  link.href = url;
  link.download = "id" in fields ? "message.eml" : "email-part-" + fields.part + ".zip";
  link.click();
  window.setTimeout(() => { URL.revokeObjectURL(url); urls.delete(url); }, 10000);
}

function renderMail(mail: Mail, selectable: boolean) {
  const row = document.createElement("li");
  const label = document.createElement(selectable ? "label" : "div");
  const details = document.createElement("span");
  const subject = mail.subject || "(No subject)";
  for (const value of [subject, mail.from, new Date(mail.receivedAt).toLocaleString(), size(mail.size),
    [...mail.folderIds.map(id => folders.get(id) ?? id), mail.hasAttachment ? "Attachment" : ""].filter(Boolean).join(" · ")]) {
    const field = document.createElement(details.childElementCount ? "small" : "strong");
    field.textContent = value;
    details.append(field);
  }
  row.append(label);
  if (selectable) {
    label.className = "account-check";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.onchange = () => select([mail], box.checked);
    label.append(box);
    const original = document.createElement("button");
    original.className = "text-action";
    original.textContent = "Save .eml";
    original.setAttribute("aria-label", "Save .eml for " + subject);
    original.onclick = () => run(signal => save(signal, { id: mail.id }));
    row.append(original);
  }
  label.append(details);
  return row;
}

function select(messages: Mail[], checked: boolean) {
  for (const { id } of messages) {
    if (!checked) selection.delete(id);
    else if (selection.size < selectionLimit) selection.add(id);
  }
  updateSelection();
}

function showStatus(data: StorageStatus) {
  const { usedBytes, limitBytes } = data;
  const usage = byId<HTMLProgressElement>("usage");
  usage.hidden = !limitBytes;
  const capacity = byId("capacity");
  if (limitBytes && usedBytes !== null) {
    usage.max = limitBytes;
    usage.value = usedBytes;
    capacity.textContent = size(usedBytes) + " used · " + size(Math.max(0, limitBytes - usedBytes)) + " free of " + size(limitBytes);
  } else {
    usage.removeAttribute("max");
    usage.removeAttribute("value");
    capacity.textContent = (usedBytes === null ? "" : size(usedBytes) + " used · ") + "No configured limit";
  }
  folders = new Map(data.folders.map(f => [f.id, f.name]));
  folder.replaceChildren(new Option("All folders", ""), ...data.folders.map(f => new Option(f.name, f.id)));
}

async function list(signal: AbortSignal, offset: number, next?: typeof defaultQuery, status?: StorageStatus) {
  const data = parsePage(await post<Page>(signal, "messages", { ...(next ?? query), offset }), offset);
  if (signal.aborted) return;
  if (status) showStatus(status);
  if (next) {
    query = next;
    if (next === defaultQuery) filters.reset();
    selection.clear();
    filtersEdited = false;
  }
  page = data;
  const filtered = Object.keys(query.filter).length > 0;
  byId<HTMLDetailsElement>("options").open = filtersEdited;
  button("previous").disabled = !offset;
  button("next").disabled = offset + pageSize >= data.total;
  button("export-filter").hidden = !filtered;
  button("export-filter").disabled = filtersEdited || !data.total;
  byId("results").textContent = data.messages.length ?
    (offset + 1) + "–" + (offset + data.messages.length) + " of " + data.total +
    (filtered ? " matching messages" : " messages") : "No messages on this page.";
  byId("messages").replaceChildren(...data.messages.map(m => renderMail(m, true)));
  updateSelection();
  if (status) showPanel("browse");
}

async function refresh(signal: AbortSignal) {
  const status = parseStatus(await post<StorageStatus>(signal, "status"));
  if (signal.aborted) return;
  await list(signal, 0, defaultQuery, status);
  if (signal.aborted) return;
  if (deletionReport) {
    notify(deletionReport.text, deletionReport.failed);
    deletionReport = undefined;
  }
}

function renderParts(plan: ExportPlan, checked: Parts, first = 1) {
  const parts = byId("parts");
  parts.replaceChildren();
  const action = (name: string, handler: () => void) => {
    const item = document.createElement("button");
    item.textContent = name;
    item.className = "secondary-action";
    item.onclick = handler;
    parts.append(item);
  };
  if (first > 1) action("Previous parts", () => renderParts(plan, checked, first - 10));
  for (let part = first; part < first + 10 && part <= plan.parts; part++) {
    action("Download part " + part + (checked.has(part) ? " ✓" : ""), () => run(async signal => {
      const progress = byId("export-progress");
      message(progress, "Downloading part " + part + "…");
      await save(signal, { plan, part, checked });
      if (signal.aborted) return;
      renderParts(plan, checked, first);
      const repeated = new Set([...checked.values()].map(p => p.inventory)).size < checked.size;
      message(progress, repeated ? "Two ZIP parts appear to contain the same messages. Check your backup before deleting email." :
        checked.size + " of " + plan.parts + " requested. Check your downloads before deleting email.", repeated ? "error" : "neutral");
      progress.focus();
    }));
  }
  if (first + 10 <= plan.parts) action("More parts", () => renderParts(plan, checked, first + 10));
}

function prepare(origin: string, fields: { ids?: string[]; filter?: Filter }) {
  return run(async signal => {
    if (preview) showPanel("browse");
    notify("Preparing export…");
    const plan = parseExport(await post<ExportPlan>(signal, "export", fields), fields.ids);
    if (signal.aborted) return;
    message(feedback, "");
    showPanel("archive");
    button("close").value = origin;
    byId("archive-title").focus();
    byId("export-summary").textContent = plan.count + (plan.count === 1 ? " message" : " messages") +
      " · " + size(plan.bytes) + " · " + plan.parts + (plan.parts === 1 ? " ZIP file" : " ZIP files");
    renderParts(plan, new Map());
    panelTimer = window.setTimeout(() => {
      request?.abort();
      showPanel("browse");
      notify("Export expired. Prepare a new export.");
    }, 1800000);
  });
}

function bindings() {
  input("split-password").onchange = () => {
    chatFields.hidden = chatFields.disabled = !input("split-password").checked;
    if (chatFields.disabled) clearFields(chatFields);
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (request || !api) return;
    credentials = credentialsFrom(form);
    if (input("split-password").checked) credentials.xmpp_password = input("storage-chat-password").value;
    checkTime(true);
    clearFields(form);
    run(async signal => {
      await refresh(signal);
      if (signal.aborted) return;
      byId("login").hidden = true;
      byId("mailbox").hidden = false;
      byId("address").textContent = credentials!.username + "@" + api.config.accountDomain;
      byId("address").focus();
    });
  };
  button("sign-out").onclick = () => { signOut(); input("storage-username").focus(); };
  button("retry-refresh").onclick = button("refresh").onclick = () => run(refresh);
  filters.oninput = filters.onchange = () => { filtersEdited = button("export-filter").disabled = true; };
  filters.onsubmit = event => {
    event.preventDefault();
    const applied: Filter = {};
    if (folder.value) applied.folderId = folder.value;
    if (input("attachments").checked) applied.hasAttachment = true;
    if (input("minimum").value) applied.minBytes = Math.ceil(input("minimum").valueAsNumber * 1024 ** 2);
    if (input("after").value) applied.after = input("after").valueAsDate!.toISOString();
    if (input("before").value) applied.before = input("before").valueAsDate!.toISOString();
    if (applied.after && applied.before && applied.after >= applied.before) {
      notify("Choose a start date earlier than the end date.", true);
      return;
    }
    run(signal => list(signal, 0, { filter: applied, sort: byId<HTMLSelectElement>("sort").value }));
  };
  button("reset-filters").onclick = () => run(signal => list(signal, 0, defaultQuery));
  for (const [id, increment] of [["previous", -pageSize], ["next", pageSize]] as const) {
    button(id).onclick = () => run(async signal => {
      await list(signal, page!.offset + increment);
      if (!signal.aborted) byId("results").scrollIntoView({ block: "center" });
    });
  }
  input("select-page").onchange = () => select(page!.messages, input("select-page").checked && selection.size < selectionLimit);
  button("clear").onclick = () => { selection.clear(); updateSelection(); };
  button("export-all").onclick = () => prepare("export-all", {});
  button("export-filter").onclick = () => prepare("export-filter", { filter: query.filter });
  button("export-selected").onclick = () => prepare("export-selected", { ids: [...selection] });
  button("backup").onclick = () => prepare("review", { ids: [...selection] });
  button("close").onclick = () => {
    const origin = button("close").value;
    showPanel("browse");
    button(origin).focus();
  };
  button("cancel").onclick = button("back").onclick = () => {
    showPanel("browse");
    message(feedback, "");
    button("review").focus();
  };
  button("review").onclick = () => run(async signal => {
    const ids = [...selection];
    const data = parsePreview(await post<Preview>(signal, "delete/preview", { ids }), ids);
    if (signal.aborted) return;
    showPanel("review-panel");
    preview = data;
    byId("summary").textContent = data.count + " selected · " + size(data.bytes) + " (" + data.bytes.toLocaleString() + " bytes) · Preview valid for five minutes";
    byId("preview").replaceChildren(...data.messages.map(m => renderMail(m, false)));
    byId("prompt").textContent = "Type " + data.count + " to confirm permanent deletion";
    const title = byId("review-title");
    title.focus({ preventScroll: true });
    title.scrollIntoView({ block: "start" });
    panelTimer = window.setTimeout(() => {
      showPanel("browse");
      notify("Preview expired. Review the selection again.");
    }, 300000);
  });
  input("count").oninput = () => {
    button("delete").disabled = !preview || input("count").value !== String(preview.count);
  };
  byId<HTMLFormElement>("confirm").onsubmit = event => {
    event.preventDefault();
    if (!preview || input("count").value !== String(preview.count)) return;
    const { token, count } = preview;
    const ids = [...selection];
    run(async signal => {
      clearMailbox();
      const result = parseResult(await post<{ deleted: string[]; failed: string[] }>(signal, "delete/confirm", { token, count }), ids);
      if (signal.aborted) return;
      deletionReport = {
        text: result.deleted.length + " deleted · " + result.failed.length + " failed",
        failed: result.failed.length > 0,
      };
      message(feedback, deletionReport.text, deletionReport.failed ? "error" : "neutral");
      await refresh(signal);
    }, "Deletion could not be confirmed. Refresh the mailbox before taking further action. ");
  };
}

try {
  api = new AccountApi(readPublicConfig());
  byId("deployment-notice").hidden = api.config.environment !== "sandbox";
  setUpAccountFields(form, api.config.accountDomain);
  bindings();
  loginFields.disabled = false;
  for (const event of ["keydown", "pointerdown", "input", "wheel"]) {
    document.addEventListener(event, () => checkTime(true), { capture: true, passive: true });
  }
  document.addEventListener("visibilitychange", () => checkTime());
  window.addEventListener("pagehide", () => signOut());
  window.addEventListener("pageshow", event => { if (event.persisted) signOut(); });
} catch {
  message(feedback, "Storage is unavailable. Reload the page to try again.", "error");
}
