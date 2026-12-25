import { AccountApi, ApiError, type Credentials } from "./account-api";

export type Filter = { folderId?: string; after?: string; before?: string; minBytes?: number };
export type Mail = {
  id: string; subject: string; from: string; receivedAt: string;
  size: number; folderIds: string[]; hasAttachment: boolean;
};
export type StorageStatus = { usedBytes: number | null; limitBytes: number; folders: { id: string; name: string }[] };
export type Page = { messages: Mail[]; total: number; offset: number };
export type Preview = { messages: Mail[]; token: string; count: number; bytes: number };
export type TextPreview = { text: string; truncated: boolean };
export type ExportPlan = { token: string; count: number; parts: number; bytes: number };
type PartSummary = { count: number; inventory: string };
export type Parts = Map<number, PartSummary>;
type ExportPart = { plan: ExportPlan; part: number; checked: Parts };
export type DownloadRequest = { id: string } | ExportPart;
export const pageSize = 50;
export const selectionLimit = 100;
export const transferTimeoutMs = 180_000;

function check(ok: unknown): asserts ok {
  if (!ok) throw new ApiError("invalid_response");
}

export type StorageSession = { token: string; expiresAt: number };

export async function login(api: AccountApi, credentials: Credentials, signal: AbortSignal): Promise<StorageSession> {
  const started = Date.now();
  const result = await api.protectedPost<{ token: string; expiresInSeconds: number; idleTimeoutSeconds: number }>(
    "/api/storage/login", credentials, {}, signal,
  );
  check(typeof result?.token === "string" && /^[A-Za-z0-9._~+/-]+=*$/.test(result.token));
  check(Number.isSafeInteger(result.expiresInSeconds) && result.expiresInSeconds > 0 && result.expiresInSeconds <= 1800 && result.idleTimeoutSeconds === 600);
  return { token: result.token, expiresAt: started + result.expiresInSeconds * 1000 };
}

export function logout(api: AccountApi, session: StorageSession) {
  return api.request("/api/storage/logout", { method: "POST", storageToken: session.token, body: {}, timeoutMs: 5000 });
}
function number(value: number) { return Number.isSafeInteger(value) && value >= 0; }
function identifier(value: string) { return typeof value === "string" && value.length > 0; }
function unique(ids: string[]) {
  return Array.isArray(ids) && ids.every(identifier) && new Set(ids).size === ids.length;
}
function sameIds(expected: string[], actual: string[]) {
  check(expected.length > 0 && expected.length <= selectionLimit && unique(expected));
  check(unique(actual) && expected.length === actual.length && expected.every(id => actual.includes(id)));
}
function mailIds(messages: Mail[]) {
  check(Array.isArray(messages) && messages.every(m => m && typeof m.subject === "string" &&
    typeof m.from === "string" && identifier(m.receivedAt) && Number.isFinite(Date.parse(m.receivedAt)) &&
    number(m.size) && unique(m.folderIds) && typeof m.hasAttachment === "boolean"));
  const ids = messages.map(m => m.id);
  check(unique(ids));
  return ids;
}

export function parseStatus(data: StorageStatus) {
  check(data && number(data.limitBytes) && Array.isArray(data.folders));
  check(data.usedBytes === null ? data.limitBytes === 0 : number(data.usedBytes));
  check(data.folders.every(f => f && typeof f.name === "string") && unique(data.folders.map(f => f.id)));
  return data;
}

export function parsePage(data: Page, offset: number) {
  check(data && number(data.total) && data.offset === offset && number(offset));
  const ids = mailIds(data.messages);
  check(ids.length === Math.min(pageSize, Math.max(0, data.total - offset)));
  return data;
}

export function parsePreview(data: Preview, ids: string[]) {
  check(data && identifier(data.token) && number(data.bytes) && data.count === ids.length);
  sameIds(ids, mailIds(data.messages));
  return data;
}

export function parseTextPreview(data: TextPreview) {
  check(data && typeof data.text === "string" && typeof data.truncated === "boolean");
  check(data.text.length <= 2000 && Array.from(data.text).length <= 1000);
  return data;
}

export function parseResult(data: { deleted: string[]; failed: string[] }, ids: string[]) {
  check(data && Array.isArray(data.deleted) && Array.isArray(data.failed));
  sameIds(ids, [...data.deleted, ...data.failed]);
  return data;
}

export function parseExport(data: ExportPlan, selected?: string[]) {
  check(data && identifier(data.token) && number(data.bytes) && number(data.parts) && data.parts > 0 &&
    number(data.count) && data.count > 0 && data.parts <= data.count && (!selected || data.count === selected.length));
  return data;
}

function recordPart({ plan, part, checked }: ExportPart, summary: PartSummary) {
  const others = [...checked].filter(([index]) => index !== part);
  const total = others.reduce((n, [, item]) => n + item.count, summary.count);
  const remaining = plan.parts - others.length - 1;
  if (total > plan.count - remaining || (!remaining && total !== plan.count)) throw new ApiError("export_count_mismatch");
  checked.set(part, summary);
}

export async function download(api: AccountApi, session: StorageSession, signal: AbortSignal,
  request: DownloadRequest) {
  const original = "id" in request;
  const mime = original ? "message/rfc822" : "application/zip";
  const fields = original ? { id: request.id } : { token: request.plan.token, part: request.part };
  return api.request<Blob>("/api/storage/" + (original ? "download" : "export"), {
    method: "POST", storageToken: session.token, body: fields, accept: mime, signal, timeoutMs: transferTimeoutMs,
    async read(response, transfer) {
      if (response.status !== 200) throw new ApiError("download_failed", response.status);
      check(response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() === mime);
      const blob = await response.blob();
      const length = response.headers.get("Content-Length");
      check(blob.size > 0);
      if (length !== null && response.type !== "cors" && !response.headers.has("Content-Encoding")) {
        check(blob.size === Number(length));
      }
      if (!original) {
        const { validateArchive } = await import("./storage-archive");
        let summary;
        try {
          summary = await validateArchive(blob, transfer);
        } catch {
          throw new ApiError("invalid_archive");
        }
        recordPart(request, summary);
      }
      return blob;
    },
  });
}

export function storageError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === "export_count_mismatch") return "The message count doesn’t match the export. Prepare a new export before deleting any email.";
    if (error.code === "invalid_archive") return "Could not verify this ZIP. Download the part again before deleting any email.";
    if (error.status === 401) return "Check your username and password and sign in again.";
    if (error.status === 409) return "The mailbox or request has changed. Refresh your mailbox and start again.";
    if (error.status === 413) return "This export is too large. Choose a shorter date range, a single folder or fewer messages.";
    if (error.status === 429) return "Email storage is busy. Try again in a moment.";
    if (error.status === 400) return "Check the request and try again.";
    if (error.status === 503) return "Email storage is temporarily unavailable. Try again later.";
  }
  return "Could not verify the server response. Check your connection and try again.";
}
