import { AccountApi, ApiError, type AccountSession } from "./account-api";
import { byId, message } from "./account-ui";
import { download, pageSize, parseExport, parsePage, parsePreview, parseResult, parseStatus, parseTextPreview, selectionLimit,
  partsOverlap, storageError, transferTimeoutMs, type DownloadRequest, type ExportPlan, type Filter, type Mail, type Page, type Parts, type Preview, type StorageStatus } from "./storage-api";

const input = (id: string) => byId<HTMLInputElement>(id);
const button = (id: string) => byId<HTMLButtonElement>(id);
const filters = byId<HTMLFormElement>("filters");
const mailActions = byId("mail-actions");
const folder = byId<HTMLSelectElement>("folder");
const sort = byId<HTMLSelectElement>("sort");
const storagePanel = byId("storage-panel");
const workspace = byId<HTMLFieldSetElement>("workspace");
const browse = byId<HTMLFieldSetElement>("browse");
const reviewPanel = byId("review-panel");
const archive = byId("archive");
const backupWarning = byId("backup-warning");
const parts = byId<HTMLFieldSetElement>("parts");
const feedback = byId("feedback");
const pending = byId("pending");
const cancelRequest = button("cancel-request");
const selection = new Set<string>();
const references = new Map<string, number>();
const urls = new Set<string>();
let api: AccountApi;
let session: AccountSession | undefined;
let endSession: () => void;
let deleting = false;
let request: AbortController | undefined;
let folders = new Map<string, string>();
let page: Page | undefined;
const defaultQuery: { filter: Filter; sort: string } = { filter: {}, sort: "largest" };
const views = new Map<string, { offset: number; query: typeof defaultQuery }>();
let viewId: string | undefined;
let query = defaultQuery;
let filtersEdited = false;
let preview: Preview | undefined;
let deletionReport: { text: string; failed: boolean } | undefined;
let panelTimer: number | undefined;

function size(bytes: number) {
  if (bytes > 0 && bytes < 0.01 * 1024 ** 2) return "<0.01 MiB";
  return (bytes / 1024 ** 2).toLocaleString(undefined, { maximumFractionDigits: 2 }) + " MiB";
}

function showPanel(panel: "browse" | "review-panel" | "archive" | "retry-refresh") {
  clearTimeout(panelTimer);
  storagePanel.prepend(feedback, pending);
  closeText();
  if (panel === "archive" || panel === "review-panel") {
    const hash = panel === "archive" ? "#export" : "#review";
    if (history.state?.storage) history.replaceState({ storage: true }, "", hash);
    else history.pushState({ storage: true }, "", hash);
  } else if ((!reviewPanel.hidden || !archive.hidden) && history.state?.storage && session) {
    history.back();
  }
  browse.disabled = browse.hidden = panel !== "browse";
  byId("mailbox-info").hidden = panel === "retry-refresh";
  button("retry-refresh").hidden = panel !== "retry-refresh";
  reviewPanel.hidden = panel !== "review-panel";
  archive.hidden = panel !== "archive";
  preview = undefined;
  byId("preview").replaceChildren();
  parts.replaceChildren();
  for (const id of ["summary", "prompt", "export-summary", "export-progress"]) byId(id).textContent = "";
  input("count").value = "";
  button("delete").disabled = true;
}

function clearSelection() {
  selection.clear();
  message(backupWarning, "");
}

function clearMailbox() {
  page = undefined;
  views.clear();
  viewId = undefined;
  showPanel("retry-refresh");
  clearSelection();
  folders.clear();
  query = defaultQuery;
  filtersEdited = false;
  filters.reset();
  byId<HTMLDetailsElement>("options").open = false;
  input("select-page").checked = input("select-page").indeterminate = false;
  folder.replaceChildren();
  byId("messages").replaceChildren();
  for (const id of ["results", "capacity", "selected", "applied"]) byId(id).textContent = "";
  byId("usage").removeAttribute("value");
  byId("usage").removeAttribute("max");
}

function clearStorage() {
  abortRequest();
  session = undefined;
  deletionReport = undefined;
  deleting = false;
  clearMailbox();
  references.clear();
  showFailures([]);
  urls.forEach(url => URL.revokeObjectURL(url));
  urls.clear();
  byId("mailbox").hidden = true;
  message(feedback, "");
}

function notify(text: string, error = false) {
  message(feedback, text, error ? "error" : "neutral");
  feedback.focus();
}

function setBusy(busy: boolean, reading = false) {
  const preparing = busy && !reviewPanel.hidden && !preview;
  reviewPanel.classList.toggle("preparing", preparing);
  workspace.disabled = busy && archive.hidden && !preparing && (reviewPanel.hidden || !reading);
  byId("skip-review").hidden = busy;
  byId("preview").querySelectorAll("button").forEach(item => { item.disabled = busy; });
  button("backup").disabled = input("count").disabled = busy;
  button("delete").disabled = busy || !preview || input("count").value !== String(preview.count);
  parts.disabled = busy;
  button("close").textContent = busy && !archive.hidden ? "Cancel export" : "Close";
  workspace.setAttribute("aria-busy", String(busy));
  if (!busy) {
    pending.hidden = true;
    cancelRequest.onclick = null;
  }
}

function abortRequest() {
  request?.abort();
  request = undefined;
  setBusy(false);
}

function dismissPanel() {
  const origin = reviewPanel.hidden ? button("close").value : "review";
  abortRequest();
  if (archive.hidden) message(feedback, "");
  showPanel("browse");
  button(origin).focus();
}

async function run(task: (signal: AbortSignal) => Promise<void>, {
  anchor = byId("mailbox"), progress = "Checking storage…", failure = "", focus, cancelLabel = "",
}: { anchor?: HTMLElement; progress?: string; failure?: string; focus?: () => HTMLElement | null; cancelLabel?: string } = {}) {
  if (request || !session) return;
  const controller = request = new AbortController();
  setBusy(true, !!cancelLabel);
  if (!deletionReport) message(feedback, "");
  anchor.after(feedback);
  if (cancelLabel) workspace.before(pending);
  else feedback.after(pending);
  const timer = window.setTimeout(() => {
    if (request !== controller || (!cancelLabel && (!feedback.hidden || !workspace.disabled))) return;
    byId("pending-text").textContent = progress;
    cancelRequest.hidden = !cancelLabel;
    cancelRequest.textContent = cancelLabel;
    cancelRequest.onclick = () => {
      if (request !== controller || !cancelLabel) return;
      abortRequest();
      (focus?.() ?? anchor).focus();
    };
    pending.hidden = false;
  }, 350);
  try {
    await task(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) return;
    const status = error instanceof ApiError ? error.status : 0;
    const prefix = deletionReport ? deletionReport.text + ". " : failure;
    if (session && status === 401) {
      return endSession();
    }
    const reason = prefix + storageError(error);
    if (status === 403) {
      session!.storage = false;
      clearStorage();
      return notify("Email storage is unavailable for this session. Sign in again to check access.", true);
    }
    if (!archive.hidden && exportingSelection() && error instanceof ApiError &&
        ["invalid_archive", "export_count_mismatch", "invalid_response"].includes(error.code)) {
      message(backupWarning, "The backup of this selection could not be verified. Export it again before deleting email.", "error");
    }
    if (!reviewPanel.hidden && (!preview || status === 409)) showPanel("browse");
    if (!archive.hidden && !parts.childElementCount) showPanel("browse");
    if (!archive.hidden && status === 409) {
      showPanel("browse");
      return notify("Export expired or unavailable. Prepare a new export.", true);
    }
    message(byId("export-progress"), "");
    notify(reason, true);
  } finally {
    clearTimeout(timer);
    if (request === controller) {
      deleting = false;
      request = undefined;
      setBusy(false);
      if (!controller.signal.aborted && feedback.hidden) focus?.()?.focus();
    }
  }
}

function post<T>(signal: AbortSignal, path: string, fields: Record<string, unknown> = {}) {
  return api.request<T>("/api/account/storage/" + path, {
    method: "POST", accountToken: session!.token, body: fields, signal,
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
  byId("selected").textContent = selection.size ? selection.size + " selected · " + selectionLimit + " max" : "";
  button("clear").hidden = !selection.size;
  byId("selection-actions").hidden = !rows.length && !selection.size;
  button("review").disabled = button("export-selected").disabled = !selection.size;
}

async function save(signal: AbortSignal, fields: DownloadRequest) {
  const blob = await download(api, session!, signal, fields);
  if (signal.aborted) return;
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  urls.add(url);
  link.href = url;
  link.download = "id" in fields ? "message-" + reference(fields.id) + ".eml" : "email-part-" + fields.part + ".zip";
  link.click();
  window.setTimeout(() => { URL.revokeObjectURL(url); urls.delete(url); }, 10000);
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

function reference(id: string) {
  if (!references.has(id)) references.set(id, references.size + 1);
  return references.get(id)!;
}

function showFailures(messages: Mail[]) {
  const failed = byId<HTMLDetailsElement>("failed");
  failed.hidden = !messages.length;
  failed.open = messages.length > 0 && messages.length <= 5;
  byId("failed-list").replaceChildren(...messages.map(mail => {
    const item = document.createElement("li");
    item.textContent = "#" + reference(mail.id) + " · " + (mail.subject || "(No subject)") + " · " + mail.from;
    return item;
  }));
}

function closeText() {
  document.getElementById("mail-text")?.remove();
  const toggle = workspace.querySelector("button[aria-expanded=true]");
  if (toggle) {
    toggle.setAttribute("aria-expanded", "false");
    toggle.removeAttribute("aria-controls");
  }
}

function toggleText(row: HTMLTableRowElement, toggle: HTMLButtonElement, id: string) {
  const open = toggle.getAttribute("aria-expanded") === "true";
  closeText();
  if (open) return;
  run(async signal => {
    const data = parseTextPreview(await post(signal, "preview", { id }));
    if (signal.aborted || !row.isConnected) return;
    const excerpt = document.createElement("tr");
    excerpt.id = "mail-text";
    const cell = excerpt.insertCell();
    cell.colSpan = row.cells.length;
    cell.setAttribute("role", "status");
    row.after(excerpt);
    const body = document.createElement("p");
    body.dir = "auto";
    body.textContent = data.text.trim() ? data.text : "No plain-text preview available.";
    cell.append(body);
    if (data.truncated) cell.append("Preview shortened.");
    toggle.setAttribute("aria-expanded", "true");
    toggle.setAttribute("aria-controls", excerpt.id);
  }, { anchor: toggle.parentElement!, progress: "Loading preview…", focus: () => toggle, cancelLabel: "Cancel preview" });
}

function renderMail(mail: Mail, selectable: boolean) {
  const row = document.createElement("tr");
  const first = row.insertCell();
  const label = document.createElement(selectable ? "label" : "div");
  first.append(label);
  const subject = mail.subject || "(No subject)";
  const ref = "#" + reference(mail.id);
  const detail = document.createElement("strong");
  detail.textContent = subject;
  if (mail.hasAttachment) {
    const badge = document.createElement("small");
    badge.textContent = "Attachment";
    detail.append(badge);
  }
  row.insertCell().textContent = mail.from;
  row.insertCell().textContent = mail.folderIds.map(id => folders.get(id) ?? id).join(", ") || "—";
  const date = row.insertCell();
  date.textContent = dateFormat.format(new Date(mail.receivedAt));
  date.title = mail.receivedAt;
  const amount = row.insertCell();
  amount.textContent = size(mail.size);
  const bytes = document.createElement("small");
  bytes.textContent = mail.size.toLocaleString() + " bytes";
  amount.append(bytes);
  if (selectable) {
    label.className = "account-check";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.setAttribute("aria-label", "Select message " + ref + ", " + subject + (mail.hasAttachment ? ", attachment" : ""));
    box.onchange = () => select([mail], box.checked);
    label.append(box);
  }
  label.append(detail);
  const tools = document.createElement("div");
  tools.className = "mail-tools";
  tools.append(ref);
  first.append(tools);
  const action = (parent: HTMLElement, name: string) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "text-action";
    item.textContent = name;
    item.setAttribute("aria-label", name + " for message " + ref + ", " + subject);
    parent.append(item);
    return item;
  };
  const toggle = action(tools, "Preview");
  toggle.setAttribute("aria-expanded", "false");
  toggle.onclick = () => toggleText(row, toggle, mail.id);
  const actions = row.insertCell();
  const original = action(actions, "Save .eml");
  original.onclick = () => run(signal => save(signal, { id: mail.id }), {
    anchor: tools, progress: "Downloading .eml…", focus: () => original, cancelLabel: "Cancel download",
  });
  if (!selectable) action(actions, "Keep").onclick = () => keep(mail);
  return row;
}

function select(messages: Mail[], checked: boolean) {
  const previous = selection.size;
  for (const { id } of messages) {
    if (!checked) selection.delete(id);
    else if (selection.size < selectionLimit) selection.add(id);
  }
  if (selection.size !== previous) message(backupWarning, "");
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
    const free = document.createElement("strong");
    free.textContent = usedBytes >= limitBytes ? "Mailbox full" : size(limitBytes - usedBytes) + " free";
    capacity.replaceChildren(free, size(usedBytes) + " used of " + size(limitBytes));
  } else {
    usage.removeAttribute("max");
    usage.removeAttribute("value");
    capacity.textContent = (usedBytes === null ? "" : size(usedBytes) + " used · ") + "No configured limit";
  }
  folders = new Map(data.folders.map(f => [f.id, f.name]));
  folder.replaceChildren(new Option("All folders", ""), ...data.folders.map(f => new Option(f.name, f.id)));
}

function readQuery() {
  const filter: Filter = {};
  if (folder.value) filter.folderId = folder.value;
  if (input("minimum").value) filter.minBytes = Math.ceil(input("minimum").valueAsNumber * 1024 ** 2);
  if (input("after").value) filter.after = input("after").valueAsDate!.toISOString();
  if (input("before").value) filter.before = input("before").valueAsDate!.toISOString();
  const next = { filter, sort: sort.value };
  return JSON.stringify(next) === JSON.stringify(query) ? query : next;
}

function restoreFilters() {
  const { folderId, minBytes, after, before } = query.filter;
  folder.value = folderId ?? "";
  input("minimum").value = minBytes === undefined ? "" : String(Math.round(minBytes * 100 / 1024 ** 2) / 100);
  input("after").value = after?.slice(0, 10) ?? "";
  input("before").value = before?.slice(0, 10) ?? "";
  sort.value = query.sort;
  filtersEdited = false;
}

function updateFilterExport() {
  const action = button("export-filter");
  button("discard-filters").hidden = !filtersEdited;
  action.disabled = filtersEdited || !page?.total;
  byId("filter-hint").textContent = filtersEdited && !action.hidden ? "Apply filters to update the export." : "";
}

async function list(signal: AbortSignal, offset: number, {
  next, status, restoring,
}: { next?: typeof defaultQuery; status?: StorageStatus; restoring?: string } = {}) {
  const data = parsePage(await post<Page>(signal, "messages", { ...(next ?? query), offset }), offset);
  if (signal.aborted) return;
  if (status) showStatus(status);
  if (next) {
    query = next;
    clearSelection();
    restoreFilters();
  }
  page = data;
  if (restoring) {
    viewId = restoring;
  } else {
    const previous = viewId ? views.get(viewId) : undefined;
    viewId = crypto.randomUUID();
    views.set(viewId, { offset, query });
    if (status || (previous?.offset === offset && previous.query === query)) history.replaceState({ mailView: viewId }, "");
    else history.pushState({ mailView: viewId }, "");
  }
  closeText();
  const filtered = Object.keys(query.filter).length > 0;
  const { folderId, after, before, minBytes } = query.filter;
  byId("applied").textContent = [
    sort.querySelector<HTMLOptionElement>(`option[value="${query.sort}"]`)!.text,
    folderId && folders.get(folderId), after && "After " + after.slice(0, 10), before && "Before " + before.slice(0, 10),
    minBytes !== undefined && "≥ " + size(minBytes),
  ].filter(Boolean).join(" · ");
  byId("size-heading").setAttribute("aria-sort", query.sort === "largest" ? "descending" : "none");
  byId("received-heading").setAttribute("aria-sort", query.sort === "largest" ? "none" : query.sort === "newest" ? "descending" : "ascending");
  byId<HTMLDetailsElement>("options").open = filtersEdited;
  button("top-previous").disabled = button("previous").disabled = !offset;
  button("top-next").disabled = button("next").disabled = offset + pageSize >= data.total;
  button("top-previous").hidden = button("top-next").hidden = byId("pages").hidden = !offset && data.total <= pageSize;
  byId("mail-table").hidden = byId("select-label").hidden = !data.messages.length;
  button("export-all").disabled = !filtered && !data.total;
  button("export-filter").hidden = !filtered;
  button("reset-filters").hidden = !filtered && query.sort === defaultQuery.sort;
  updateFilterExport();
  const range = data.total > pageSize ? (offset + 1) + "–" + (offset + data.messages.length) + " of " : "";
  byId("results").textContent = data.messages.length
    ? range + data.total + (filtered ? " matching" : "") + (data.total === 1 ? " message" : " messages")
    : offset ? "No messages on this page." : filtered ? "No messages match these filters." : "Your mailbox is empty.";
  byId("messages").replaceChildren(...data.messages.map(m => renderMail(m, true)));
  updateSelection();
  if (status) showPanel("browse");
}

function goToPage(offset: number, restoring?: string) {
  const target = restoring ? views.get(restoring)?.query : query;
  return run(async signal => {
    await list(signal, offset, { next: target === query ? undefined : target, restoring });
    if (!signal.aborted) mailActions.scrollIntoView({ block: "start", behavior: "instant" });
  }, { anchor: byId("top-pages"), progress: "Loading messages…", cancelLabel: "Cancel", focus: () => byId("results") });
}

async function refresh(signal: AbortSignal) {
  const status = parseStatus(await post<StorageStatus>(signal, "status"));
  if (signal.aborted) return;
  await list(signal, 0, { next: defaultQuery, status });
  if (signal.aborted) return;
  if (deletionReport) {
    notify(deletionReport.text, deletionReport.failed);
    deletionReport = undefined;
  }
}

function exportingSelection() {
  return ["review", "export-selected"].includes(button("close").value);
}

function partLabel(plan: ExportPlan, part: number, checked: Parts) {
  const name = plan.parts === 1 ? "Download ZIP" : "Download part " + part;
  return checked.has(part) ? name + " again" : name;
}

async function requestPart(signal: AbortSignal, plan: ExportPlan, part: number, checked: Parts) {
  const progress = byId("export-progress");
  message(progress, plan.parts === 1 ? "Downloading ZIP…" : "Downloading part " + part + " of " + plan.parts + "…");
  byId("archive-title").scrollIntoView({ block: "nearest", behavior: "instant" });
  await save(signal, { plan, part, checked });
  if (signal.aborted) return;
  button("part-" + part).textContent = partLabel(plan, part, checked);
  const warning = partsOverlap(checked) ? "Two ZIP parts appear to contain the same messages. Check your backup before deleting email." : "";
  const complete = checked.size === plan.parts;
  if (exportingSelection() && (warning || complete)) message(backupWarning, warning, "error");
  const requested = plan.parts === 1 ? "ZIP requested." : checked.size + " of " + plan.parts + " requested.";
  message(progress, warning || requested + (complete ? " Check your downloads before deleting email." : " Download the remaining parts below."),
    warning ? "error" : "neutral");
}

function renderParts(plan: ExportPlan, checked: Parts, first = 1) {
  parts.replaceChildren();
  const action = (name: string, handler: (button: HTMLButtonElement) => void) => {
    const item = document.createElement("button");
    item.textContent = name;
    item.className = "secondary-action";
    item.onclick = () => handler(item);
    parts.append(item);
    return item;
  };
  if (first > 1) action("Previous parts", () => renderParts(plan, checked, first - 10));
  for (let part = first; part < first + 10 && part <= plan.parts; part++) {
    const control = action(partLabel(plan, part, checked), item =>
      run(signal => requestPart(signal, plan, part, checked), { anchor: byId("export-progress"), focus: () => item }));
    control.id = "part-" + part;
  }
  if (first + 10 <= plan.parts) action("More parts", () => renderParts(plan, checked, first + 10));
  if (!parts.disabled) parts.querySelectorAll("button")[Number(first > 1)]?.focus();
}

function prepare(origin: string, fields: { ids?: string[]; filter?: Filter }) {
  showPanel("archive");
  button("close").value = origin;
  return run(async signal => {
    const summary = byId("export-summary");
    summary.textContent = "Preparing export…";
    byId("archive-title").focus();
    const plan = parseExport(await post<ExportPlan>(signal, "export", fields), fields.ids);
    if (signal.aborted) return;
    summary.textContent = plan.count + (plan.count === 1 ? " message" : " messages") +
      " · " + size(plan.bytes) + " · " + plan.parts + (plan.parts === 1 ? " ZIP file" : " ZIP files");
    const checked: Parts = new Map();
    renderParts(plan, checked);
    panelTimer = window.setTimeout(() => {
      abortRequest();
      showPanel("browse");
      notify("Export expired. Prepare a new export.");
    }, 1800000);
    await requestPart(signal, plan, 1, checked);
  }, { anchor: byId("export-progress") });
}

function keep(mail: Mail) {
  select([mail], false);
  if (selection.size) return reviewSelection();
  showPanel("browse");
  notify("No messages selected. Nothing was deleted.");
}

function reviewSelection() {
  showFailures([]);
  showPanel("review-panel");
  byId("summary").textContent = "Preparing review…";
  const title = byId("review-title");
  title.focus({ preventScroll: true });
  title.scrollIntoView({ block: "start", behavior: "instant" });
  run(async signal => {
    const ids = [...selection];
    const data = parsePreview(await post<Preview>(signal, "delete/preview", { ids }), ids);
    if (signal.aborted) return;
    preview = data;
    byId("summary").textContent = data.count + " selected · " + size(data.bytes) + " (" + data.bytes.toLocaleString() + " bytes) · Preview valid for five minutes";
    byId("preview").replaceChildren(...data.messages.map(m => renderMail(m, false)));
    byId("prompt").textContent = "Type " + data.count + " to confirm permanent deletion";
    panelTimer = window.setTimeout(() => {
      showPanel("browse");
      notify("Preview expired. Review the selection again.");
    }, 300000);
  });
}

function loadMailbox() {
  return run(refresh, { anchor: button("retry-refresh"), cancelLabel: "Cancel", focus: () => page ? null : button("retry-refresh") });
}

function applyFilters(next: typeof defaultQuery) {
  return run(signal => list(signal, 0, { next }), {
    anchor: mailActions, cancelLabel: "Cancel", focus: () => byId("options").querySelector("summary"),
  });
}

function bindings() {
  button("retry-refresh").onclick = loadMailbox;
  button("refresh").onclick = () => run(refresh, { anchor: mailActions, cancelLabel: "Cancel", focus: () => button("refresh") });
  filters.oninput = filters.onchange = () => {
    filtersEdited = filters.matches(":invalid") || readQuery() !== query;
    updateFilterExport();
  };
  button("discard-filters").onclick = () => {
    restoreFilters();
    updateFilterExport();
    if (feedback.previousElementSibling === mailActions) message(feedback, "");
    byId<HTMLDetailsElement>("options").open = false;
    byId("options").querySelector("summary")!.focus();
  };
  filters.onsubmit = event => {
    event.preventDefault();
    const next = readQuery();
    if (next.filter.after && next.filter.before && next.filter.after >= next.filter.before) {
      mailActions.after(feedback);
      notify("Choose a start date earlier than the end date.", true);
      return;
    }
    applyFilters(next);
  };
  button("reset-filters").onclick = () => applyFilters(defaultQuery);
  for (const [id, increment] of [["previous", -pageSize], ["next", pageSize]] as const) {
    button("top-" + id).onclick = button(id).onclick = () => goToPage(page!.offset + increment);
  }
  input("select-page").onchange = () => select(page!.messages, input("select-page").checked && selection.size < selectionLimit);
  button("clear").onclick = () => { clearSelection(); updateSelection(); };
  button("export-all").onclick = () => prepare("export-all", {});
  button("export-filter").onclick = () => prepare("export-filter", { filter: query.filter });
  button("export-selected").onclick = () => prepare("export-selected", { ids: [...selection] });
  button("backup").onclick = () => prepare("review", { ids: [...selection] });
  button("close").onclick = button("cancel").onclick = button("back").onclick = dismissPanel;
  button("review").onclick = reviewSelection;
  byId("skip-review").onclick = event => {
    event.preventDefault();
    input("count").focus();
  };
  input("count").oninput = () => {
    button("delete").disabled = !preview || input("count").value !== String(preview.count);
  };
  byId<HTMLFormElement>("confirm").onsubmit = event => {
    event.preventDefault();
    if (!preview || input("count").value !== String(preview.count)) return;
    const { token, count, messages } = preview;
    const ids = [...selection];
    run(async signal => {
      deleting = true;
      clearMailbox();
      const result = parseResult(await post<{ deleted: string[]; failed: string[] }>(signal, "delete/confirm", { token, count }), ids);
      if (signal.aborted) return;
      showFailures(messages.filter(mail => result.failed.includes(mail.id)));
      deletionReport = {
        text: result.deleted.length + " deleted · " + result.failed.length + " failed",
        failed: result.failed.length > 0,
      };
      message(feedback, deletionReport.text, deletionReport.failed ? "error" : "neutral");
      await refresh(signal);
    }, { progress: "Deleting messages…", failure: "Deletion could not be confirmed. Refresh the mailbox before taking further action. " });
  };
}

function navigate(state: HistoryState) {
  if (state?.storage) history.replaceState(viewId ? { mailView: viewId } : null, "", location.pathname);
  if (!reviewPanel.hidden || !archive.hidden) dismissPanel();
  const target = state?.mailView && views.get(state.mailView);
  if (!session || !page || !target) return;
  abortRequest();
  if (state.mailView !== viewId) void goToPage(target.offset, state.mailView);
}

type HistoryState = { storage?: boolean; mailView?: string } | null;

export function setUpStorage(client: AccountApi, signOut: () => void) {
  api = client;
  endSession = signOut;
  bindings();
  byId("messages").addEventListener("focusin", event => {
    const control = event.target as HTMLElement;
    if (control.matches(":focus-visible") && control.getBoundingClientRect().top < byId("selection").getBoundingClientRect().bottom + 6) {
      control.scrollIntoView({ block: "center", behavior: "instant" });
    }
  });
  return {
    open(account: AccountSession) {
      session = account;
      byId("mailbox").hidden = false;
      if (page) {
        if (views.has(history.state?.mailView)) navigate(history.state);
        else history.replaceState({ mailView: viewId }, "", location.pathname);
        return;
      }
      showPanel("retry-refresh");
      loadMailbox();
    },
    navigate,
    leave() {
      abortRequest();
      closeText();
      if (page) showPanel("browse");
    },
    outcome: () => deleting ? deletionReport?.text ?? "Deletion could not be confirmed. Check the mailbox before taking further action." : "",
    clear: clearStorage,
  };
}
