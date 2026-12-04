// D85 (Kheira v1.0.4 follow-up): the agent's pane list always includes the owner's add-on tabs; while the add-on link is down they show
// as "reconnecting", never as gone. Fakes only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ADDON_RECONNECTING_PANE_ID, createAddonLink } from "./panes.ts";

const TAB = { pane_id: "x-7-abcdef", app: "127.0.0.1", url: "http://127.0.0.1:42003/", title: "God's Eye View", source: "browser_ext", lease: { state: "human", holder: "owner" } };
const CANVAS = { pane_id: "p1", app: "http://box", url: "http://box/", source: "owner_open_app", lease: { state: "agent", holder: "a" } };

function rig(o: { mission?: string } = {}) {
  const s = { clock: 1_000, connected: true, paired: true, rows: [TAB, CANVAS] as Array<Record<string, unknown>>, snapshots: 0 };
  const base = {
    list: (_a?: string) => s.rows.slice(),
    snapshot: async (_id: string) => (s.snapshots++, { text: "ok" }),
    act: async (_id: string) => ({ ok: true }),
    other: () => "kept",
  };
  const link = createAddonLink({
    isExtId: (id) => /^x-[A-Za-z0-9_-]+-[0-9a-f]{6}$/.test(id),
    connected: () => s.connected,
    paired: () => s.paired,
    missionOfAgent: () => o.mission,
    now: () => s.clock,
    windowMs: 90_000,
  });
  return { s, ctl: link.wrap(base) };
}
const ids = (rows: unknown) => (rows as Array<{ pane_id: string }>).map((r) => r.pane_id);

test("D85: connected add-on -> the list is the controller's own (tabs included, nothing marked)", () => {
  const r = rig();
  const rows = r.ctl.list("a") as Array<Record<string, unknown>>;
  assert.deepEqual(ids(rows), ["x-7-abcdef", "p1"]);
  assert.equal(rows.some((x) => x.link !== undefined), false);
  assert.equal(r.ctl.other(), "kept");
});

test("D85: the add-on link drops -> the tabs it had are still listed, marked reconnecting; back again -> the live rows only", () => {
  const r = rig();
  r.ctl.list("a");
  r.s.connected = false;
  r.s.rows = [CANVAS];
  r.s.clock += 30_000;
  const rows = r.ctl.list("a") as Array<Record<string, unknown>>;
  assert.deepEqual(ids(rows), ["p1", "x-7-abcdef"]);
  assert.equal(rows[1]!.link, "reconnecting");
  assert.equal(rows[0]!.link, undefined);
  r.s.connected = true;
  r.s.rows = [CANVAS, { ...TAB, pane_id: "x-7-123456" }];
  assert.deepEqual(ids(r.ctl.list("a")), ["p1", "x-7-123456"]);
  assert.equal(((r.ctl.list("a") as Array<Record<string, unknown>>)[1]!).link, undefined);
});

test("D85: right after a restart (nothing listed yet), a paired add-on that is not back shows one reconnecting row; unpaired shows none; it stops after the window", () => {
  const r = rig();
  r.s.connected = false;
  r.s.rows = [CANVAS];
  const rows = r.ctl.list("a") as Array<Record<string, unknown>>;
  assert.deepEqual(ids(rows), ["p1", ADDON_RECONNECTING_PANE_ID]);
  assert.equal(rows[1]!.source, "browser_ext");
  assert.equal(rows[1]!.link, "reconnecting");
  r.s.paired = false;
  assert.deepEqual(ids(r.ctl.list("a")), ["p1"]);
  r.s.paired = true;
  r.s.clock += 91_000;
  assert.deepEqual(ids(r.ctl.list("a")), ["p1"], "after the window it is not claimed to be reconnecting");
});

test("D85: remembered tabs are forgotten after the window", () => {
  const r = rig();
  r.ctl.list("a");
  r.s.connected = false;
  r.s.rows = [];
  r.s.clock += 91_000;
  assert.deepEqual(ids(r.ctl.list("a")), []);
});

test("D85: a mission's agent gets no placeholder row (it meets only its mission's tabs)", () => {
  const r = rig({ mission: "m1" });
  r.s.connected = false;
  r.s.rows = [CANVAS];
  assert.deepEqual(ids(r.ctl.list("a")), ["p1"]);
});

test("D85: snapshot or act on the reconnecting row says reconnecting (E_UNAVAILABLE), real panes pass through", async () => {
  const r = rig();
  await assert.rejects(() => r.ctl.snapshot(ADDON_RECONNECTING_PANE_ID), (e: Error & { code?: string }) => e.code === "E_UNAVAILABLE" && /reconnecting/.test(e.message) && !/gone/.test(e.message.replace("not gone", "")));
  await assert.rejects(() => r.ctl.act(ADDON_RECONNECTING_PANE_ID), /reconnecting/);
  await r.ctl.snapshot("p1");
  assert.equal(r.s.snapshots, 1);
});
