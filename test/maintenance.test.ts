import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  maintenanceStateAt,
  parseMaintenanceFeed,
  statusFeedResourceNames,
  type MaintenanceWindow,
} from "../src/maintenance";

const start = "2026-08-01T10:00:00.000Z";
const end = "2026-08-01T11:00:00.000Z";
const startMs = Date.parse(start);
const endMs = Date.parse(end);

type ReportOptions = {
  id?: string;
  reportType?: string;
  startsAt?: unknown;
  endsAt?: unknown;
  affectedResourceIds?: string[];
};

function report({
  id = "report-1",
  reportType = "maintenance",
  startsAt = start,
  endsAt = end,
  affectedResourceIds = ["backend-resource"],
}: ReportOptions = {}) {
  return {
    id,
    type: "status_report",
    attributes: {
      report_type: reportType,
      starts_at: startsAt,
      ends_at: endsAt,
      affected_resources: affectedResourceIds.map((statusPageResourceId) => ({
        status_page_resource_id: statusPageResourceId,
        status: "maintenance",
      })),
    },
  };
}

function feed(reports: ReturnType<typeof report>[] = [report()]) {
  return {
    data: {
      id: "page-1",
      type: "status_page",
      relationships: {
        sections: { data: [] },
        resources: {
          data: [
            { id: "website-resource", type: "status_page_resource" },
            { id: "backend-resource", type: "status_page_resource" },
          ],
        },
        status_reports: {
          data: reports.map(({ id }) => ({ id, type: "status_report" })),
        },
      },
    },
    included: [
      ...reports,
      {
        id: "website-resource",
        type: "status_page_resource",
        attributes: { public_name: "axi.chat", ignored: "safe" },
      },
      {
        id: "backend-resource",
        type: "status_page_resource",
        attributes: { public_name: "axi.im", ignored: "safe" },
      },
    ],
    unknown_top_level_field: true,
  };
}

describe("parseMaintenanceFeed", () => {
  it("resolves recreated resource IDs from public_name", () => {
    const payload = feed();
    assert.deepEqual(statusFeedResourceNames(payload), new Set(["axi.chat", "axi.im"]));
    assert.deepEqual(parseMaintenanceFeed(payload), [
      { id: "report-1", startsAt: startMs, endsAt: endMs },
    ]);
  });

  it("ignores incidents, irrelevant resources, and malformed maintenance timestamps", () => {
    const payload = feed([
      report({ id: "manual", reportType: "manual" }),
      report({ id: "irrelevant", affectedResourceIds: ["other-resource"] }),
      report({ id: "missing-end", endsAt: null }),
      report({ id: "backwards", startsAt: end, endsAt: start }),
    ]);
    payload.data.relationships.resources.data.push({
      id: "other-resource",
      type: "status_page_resource",
    });
    payload.included.push({
      id: "other-resource",
      type: "status_page_resource",
      attributes: { public_name: "unrelated.example" },
    } as (typeof payload.included)[number]);

    assert.deepEqual(parseMaintenanceFeed(payload), []);
  });

  it("returns no windows after cancellation or early completion removes the report", () => {
    assert.deepEqual(parseMaintenanceFeed(feed([])), []);
  });

  it("fails open for malformed top-level JSON:API data", () => {
    assert.equal(parseMaintenanceFeed(null), null);
    assert.equal(parseMaintenanceFeed({ data: {}, included: [] }), null);
    assert.equal(parseMaintenanceFeed({ data: { type: "status_page", relationships: {} }, included: [] }), null);
  });
});

describe("maintenanceStateAt", () => {
  const windows: MaintenanceWindow[] = [{ id: "report-1", startsAt: startMs, endsAt: endMs }];

  it("keeps future maintenance hidden and transitions at the scheduled start", () => {
    assert.deepEqual(maintenanceStateAt(windows, startMs - 1), {
      active: false,
      nextTransitionAt: startMs,
    });
    assert.deepEqual(maintenanceStateAt(windows, startMs), {
      active: true,
      nextTransitionAt: endMs,
    });
  });

  it("removes expired maintenance locally", () => {
    assert.deepEqual(maintenanceStateAt(windows, endMs), {
      active: false,
      nextTransitionAt: null,
    });
  });

  it("recomputes at each boundary for overlapping windows", () => {
    const overlapping = [
      ...windows,
      { id: "report-2", startsAt: startMs + 1000, endsAt: endMs + 1000 },
    ];
    assert.deepEqual(maintenanceStateAt(overlapping, startMs + 1000), {
      active: true,
      nextTransitionAt: endMs,
    });
    assert.deepEqual(maintenanceStateAt(overlapping, endMs), {
      active: true,
      nextTransitionAt: endMs + 1000,
    });
  });
});
