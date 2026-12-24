import assert from "node:assert/strict";
import { test } from "node:test";
import { paneLabel } from "./pane-label.mjs";

test("D49: two console panes of different missions get different labels", () => {
  const missions = new Map([
    ["m-1", "Check orders"],
    ["m-2", "Verify billing"],
  ]);
  const opts = { missionName: (id) => missions.get(id) || "", utc: true };
  const a = paneLabel({
    pane_id: "p1",
    title: "localhost:51763",
    url: "http://127.0.0.1:51763/very/long/path?token=secret",
    source: "mission_task",
    mission_id: "m-1",
    opened_at: "2026-11-30T10:05:00.000Z",
  }, opts);
  const b = paneLabel({
    pane_id: "p2",
    title: "localhost:51763",
    url: "http://127.0.0.1:51763/very/long/path?token=other",
    source: "mission_task",
    mission_id: "m-2",
    opened_at: "2026-11-30T10:12:00.000Z",
  }, opts);
  assert.notEqual(a, b);
  assert.equal(a, "localhost:51763 · Check orders · 10:05");
  assert.equal(b, "localhost:51763 · Verify billing · 10:12");
  assert.doesNotMatch(a, /very\/long\/path/);
});

test("D49: labels show you, extension, overlord, and 'by mission' only when a mission opened it", () => {
  assert.equal(
    paneLabel({ pane_id: "p1", title: "My app", url: "http://127.0.0.1:5000/a/b/c", opened_by: "owner", opened_at: "2026-11-30T08:30:00.000Z" }, { utc: true }),
    "My app · you · 08:30",
  );
  assert.equal(
    paneLabel({ pane_id: "x-1", title: "God's Eye View", source: "browser_ext", opened_by: "owner", active_at: "2026-11-30T09:15:00.000Z" }, { utc: true }),
    "God's Eye View · owner tab · 09:15", // R180: an attached tab is the owner's tab
  );
  assert.equal(
    paneLabel({ pane_id: "p2", title: "Grafana", opened_by: "overlord" }, { utc: true }),
    "Grafana · overlord",
  );
  assert.equal(
    paneLabel({ pane_id: "p3", title: "Tool", source: "mission_task" }, { utc: true }),
    "Tool · by mission",
  );
  assert.equal(
    paneLabel({ pane_id: "p4", url: "https://shop.example.com/orders/12345/details" }, { utc: true }),
    "shop.example.com",
  );
});
