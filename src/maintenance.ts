export const publicStatusFeedUrl = "https://status.axi.chat/index.json";
export const maintenanceFeedTimeoutMs = 10000;

const relevantResourceNames = new Set(["axi.im", "axi.chat"]);

type JsonRecord = Record<string, unknown>;

export type MaintenanceWindow = {
  id: string;
  startsAt: number;
  endsAt: number;
};

export type MaintenanceState = {
  active: boolean;
  nextTransitionAt: number | null;
};

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonApiIdentity(value: unknown, expectedType: string): string | null {
  if (!isRecord(value) || value.type !== expectedType || typeof value.id !== "string" || value.id === "") {
    return null;
  }
  return value.id;
}

function relationshipData(record: JsonRecord, name: string): unknown[] | null {
  if (!isRecord(record.relationships)) {
    return null;
  }
  const relationship = record.relationships[name];
  if (!isRecord(relationship) || !Array.isArray(relationship.data)) {
    return null;
  }
  return relationship.data;
}

function timestamp(value: unknown): number | null {
  if (typeof value !== "string" || value.trim() === "") {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function statusFeedResourceNames(payload: unknown): Set<string> | null {
  if (!isRecord(payload) || !isRecord(payload.data) || !Array.isArray(payload.included)) {
    return null;
  }
  const resourceRelationships = relationshipData(payload.data, "resources");
  if (!resourceRelationships) {
    return null;
  }
  const resourceIds = new Set(
    resourceRelationships
      .map((entry) => jsonApiIdentity(entry, "status_page_resource"))
      .filter((id): id is string => id !== null)
  );
  const names = new Set<string>();
  for (const entry of payload.included) {
    const id = jsonApiIdentity(entry, "status_page_resource");
    if (!id || !resourceIds.has(id) || !isRecord(entry) || !isRecord(entry.attributes)) {
      continue;
    }
    if (typeof entry.attributes.public_name === "string") {
      names.add(entry.attributes.public_name);
    }
  }
  return names;
}

export function parseMaintenanceFeed(payload: unknown): MaintenanceWindow[] | null {
  if (!isRecord(payload) || !isRecord(payload.data) || !Array.isArray(payload.included)) {
    return null;
  }
  if (payload.data.type !== "status_page") {
    return null;
  }
  const resourceRelationships = relationshipData(payload.data, "resources");
  const reportRelationships = relationshipData(payload.data, "status_reports");
  if (!resourceRelationships || !reportRelationships) {
    return null;
  }

  const relatedResourceIds = new Set(
    resourceRelationships
      .map((entry) => jsonApiIdentity(entry, "status_page_resource"))
      .filter((id): id is string => id !== null)
  );
  const relatedReportIds = new Set(
    reportRelationships
      .map((entry) => jsonApiIdentity(entry, "status_report"))
      .filter((id): id is string => id !== null)
  );
  const relevantResourceIds = new Set<string>();

  for (const entry of payload.included) {
    const id = jsonApiIdentity(entry, "status_page_resource");
    if (!id || !relatedResourceIds.has(id) || !isRecord(entry) || !isRecord(entry.attributes)) {
      continue;
    }
    if (typeof entry.attributes.public_name === "string" && relevantResourceNames.has(entry.attributes.public_name.trim().toLowerCase())) {
      relevantResourceIds.add(id);
    }
  }

  const windows: MaintenanceWindow[] = [];
  for (const entry of payload.included) {
    const id = jsonApiIdentity(entry, "status_report");
    if (!id || !relatedReportIds.has(id) || !isRecord(entry) || !isRecord(entry.attributes)) {
      continue;
    }
    const attributes = entry.attributes;
    if (attributes.report_type !== "maintenance" || !Array.isArray(attributes.affected_resources)) {
      continue;
    }
    const affectsRelevantResource = attributes.affected_resources.some(
      (affected) =>
        isRecord(affected) &&
        typeof affected.status_page_resource_id === "string" &&
        relevantResourceIds.has(affected.status_page_resource_id)
    );
    if (!affectsRelevantResource) {
      continue;
    }
    const startsAt = timestamp(attributes.starts_at);
    const endsAt = timestamp(attributes.ends_at);
    if (startsAt === null || endsAt === null || endsAt <= startsAt) {
      continue;
    }
    windows.push({ id, startsAt, endsAt });
  }

  return windows;
}

export async function fetchMaintenanceWindows({
  signal,
  url = publicStatusFeedUrl,
}: {
  signal?: AbortSignal;
  url?: string;
} = {}): Promise<MaintenanceWindow[]> {
  const response = await fetch(url, {
    cache: "no-store",
    credentials: "omit",
    headers: { Accept: "application/json" },
    signal,
  });
  if (!response.ok) {
    throw new Error(`status_feed_${response.status}`);
  }
  const windows = parseMaintenanceFeed((await response.json()) as unknown);
  if (!windows) {
    throw new Error("invalid_status_feed");
  }
  return windows;
}

export function maintenanceStateAt(windows: MaintenanceWindow[], now = Date.now()): MaintenanceState {
  let active = false;
  let nextTransitionAt: number | null = null;

  for (const window of windows) {
    let transitionAt: number | null = null;
    if (now < window.startsAt) {
      transitionAt = window.startsAt;
    } else if (now < window.endsAt) {
      active = true;
      transitionAt = window.endsAt;
    }
    if (transitionAt !== null && (nextTransitionAt === null || transitionAt < nextTransitionAt)) {
      nextTransitionAt = transitionAt;
    }
  }

  return { active, nextTransitionAt };
}
