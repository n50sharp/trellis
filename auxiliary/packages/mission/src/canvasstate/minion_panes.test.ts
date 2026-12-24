// What the owner's page gets for a minion's browser-extension tab: its list row carries when it came up, and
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

// v1.4.0 cu9: a native window's frame carries its last act for the canvas overlay (design section 3), a web pane's never does.
test("cu9: a desktop window's frame answer carries the last act; a web pane's and a plain picture carry none", async () => {
  const pic = "data:image/jpeg;base64,AAAA";
  const act = { verb: "click", label: 'click on Button "Save" at 410,310', at: "2026-12-20T10:00:00.000Z", age_ms: 300, x: 0.5, y: 0.25, box: { x: 0.4, y: 0.2, w: 0.2, h: 0.1 }, win_w: 1600, win_h: 900, app: "Notepad" };
  setMinionPaneSource(async (op) => (op.pane_id === "desktop:300" ? pic : JSON.stringify({ image: pic, act })));
  try {
    const f = await minionPaneFrame("n_eff", "desktop:200", () => 1);
    assert.equal(f.image, pic);
    assert.deepEqual(f.act, act);
    const web = await minionPaneFrame("n_eff", "x-1-a", () => 1);
    assert.equal(web.image, pic);
    assert.equal(web.act, undefined, "a web pane never carries an act");
    const plain = await minionPaneFrame("n_eff", "desktop:300", () => 1);
    assert.equal(plain.image, pic);
    assert.equal(plain.act, undefined, "an older machine answers a plain picture: no act, still a picture");
  } finally { setMinionPaneSource(null); }
});

test("cu9: an act is cleaned before the page sees it: points outside the window and odd fields are dropped, words are capped", async () => {
  const pic = "data:image/jpeg;base64,AAAA";
  const act = { verb: "click", label: "x".repeat(400), at: "2026-12-20T10:00:00.000Z", age_ms: 50, x: 7, y: 0.5, box: { x: 0.1, y: 0.1, w: "w", h: 0.1 }, app: "<b>Notepad</b>", evil: "<script>" };
  setMinionPaneSource(async () => JSON.stringify({ image: pic, act }));
  try {
    const f = await minionPaneFrame("n_eff", "desktop:200", () => 1);
    assert.equal(f.act!.label.length, 160);
    assert.equal(f.act!.x, undefined, "a point outside 0..1 is dropped");
    assert.equal(f.act!.box, undefined, "a box with a bad side is dropped");
    assert.equal((f.act as Record<string, unknown>).evil, undefined);
    assert.equal(f.act!.app, "<b>Notepad</b>".slice(0, 60), "text, never markup: the page sets it as textContent");
  } finally { setMinionPaneSource(null); }
  // a JSON answer with no picture in it is not a picture
  setMinionPaneSource(async () => JSON.stringify({ image: "javascript:alert(1)" }));
  try {
    await assert.rejects(minionPaneFrame("n_eff", "desktop:201", () => 1));
  } finally { setMinionPaneSource(null); }
});

test("cu9: the shared frame cache holds a picture for less than a 4-a-second tick, so a fast view gets a new picture each time", async () => {
  let n = 0;
  setMinionPaneSource(async () => `data:image/jpeg;base64,${++n}`);
  let t = 1000;
  try {
    await minionPaneFrame("n_eff", "desktop:200", () => t);
    t += 240;
    const second = await minionPaneFrame("n_eff", "desktop:200", () => t);
    assert.equal(second.image, "data:image/jpeg;base64,2", "240 ms later the machine is asked again");
    const shared = await minionPaneFrame("n_eff", "desktop:200", () => t);
    assert.equal(shared.image, "data:image/jpeg;base64,2", "two screens asking at the same moment still share one picture");
  } finally { setMinionPaneSource(null); }
});
