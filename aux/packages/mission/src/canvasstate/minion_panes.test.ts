// D34 (v0.10.14): what the owner's page gets for a minion's browser-extension tab: its list row carries when it came up, and
// "no picture yet" is said as waiting (409 E_UNAVAILABLE), never as closed (404).
import { test } from "node:test";
import assert from "node:assert/strict";
import { listMinionPanes, minionPaneFrame, setMinionPaneSource } from "./minion_panes.ts";

test("a list row keeps active_at; a tab with no first picture is waiting, not closed", async () => {
  setMinionPaneSource(async (op) => {
    if (op.kind === "list") return JSON.stringify([{ pane_id: "x-1-a", title: "God's Eye View", source: "browser_ext", opened_by: "owner", active_at: "2026-11-29T10:00:00.000Z" }]);
    throw Object.assign(new Error("E_UNAVAILABLE: waiting for the first picture of this tab"), { code: "E_UNAVAILABLE" });
  });
  try {
    const rows = await listMinionPanes("n_eff");
    assert.equal((rows[0] as { active_at?: string }).active_at, "2026-11-29T10:00:00.000Z");
    await assert.rejects(minionPaneFrame("n_eff", "x-1-a"), (e: { code: string; status: number; message: string }) => e.code === "E_UNAVAILABLE" && e.status === 409 && /first picture/.test(e.message));
  } finally { setMinionPaneSource(null); }
});

test("D49: listMinionPanes deduplicates by pane_id, keeping the browser_ext entry", async () => {
  setMinionPaneSource(async () => JSON.stringify([
    { pane_id: "x-1-a", title: "Tab", source: "mission_task" },
    { pane_id: "x-1-a", title: "Tab", source: "browser_ext", opened_by: "owner" },
    { pane_id: "p2", title: "Console", source: "mission_task" },
  ]));
  try {
    const rows = await listMinionPanes("n_eff");
    assert.deepEqual(rows.map((r) => [r.pane_id, r.source]), [
      ["x-1-a", "browser_ext"],
      ["p2", "mission_task"],
    ]);
  } finally { setMinionPaneSource(null); }
});
