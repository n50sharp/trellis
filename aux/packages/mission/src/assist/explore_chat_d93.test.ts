// D93 (Kheira v1.0.4): "explore <url>" explores THAT page in a new pane (opened as Open app does), not the tab the owner attached.
// Only "explore" without an address or an app name uses the attached / current pane.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createExploreChat, extractExploreUrl, type ExplorePaneRow, type ExploreSessionPort } from "./explore_chat.ts";

const GEV: ExplorePaneRow = { pane_id: "ext:tab-1", app: "http://127.0.0.1:42003", title: "God's Eye View", url: "http://127.0.0.1:42003/", owner_opened: true, in_canvas: true, via_addon: true };

function rig(o: { open?: ExploreSessionPort["open"] | null } = {}) {
  const started: Array<{ pane_id: string; minutes: number }> = [];
  const opened: string[] = [];
  const turns: string[] = [];
  const port: ExploreSessionPort = {
    panes: () => [GEV],
    start: async (p) => {
      started.push({ pane_id: p.pane_id, minutes: p.minutes });
      return { session_id: "s1", pane_id: p.pane_id, app: p.pane_id === GEV.pane_id ? "God's Eye View" : "Example Domain", ends_at: new Date(Date.now() + 120_000).toISOString(), minutes: p.minutes };
    },
    status: () => ({ active: false, steps: 1 }),
    finish: async () => ({ saved: [{ title: "Example Domain", steps: 1 }], steps: 1, refused: 0 }),
    ...(o.open === null
      ? {}
      : {
          open:
            o.open ??
            (async (url) => {
              opened.push(url);
              return { pane_id: "p-new", app: "https://example.com", title: "Example Domain", url, owner_opened: true, in_canvas: false };
            }),
        }),
  };
  const ask = createExploreChat({ session: port, turn: async (t) => (turns.push(t.prompt), { text: "done" }) });
  return { ask, started, opened, turns };
}

test("D93: extractExploreUrl finds the address in the owner's words", () => {
  assert.equal(extractExploreUrl("explore https://example.com for 2 minutes"), "https://example.com");
  assert.equal(extractExploreUrl("please explore http://192.168.1.5:8080/app, then tell me"), "http://192.168.1.5:8080/app");
  assert.equal(extractExploreUrl("explore www.example.com"), "https://www.example.com");
  assert.equal(extractExploreUrl("explore example.org"), "https://example.org");
  assert.equal(extractExploreUrl("explore the God's Eye View app for 8 minutes"), undefined);
  assert.equal(extractExploreUrl("explore this app. Then look at the map"), undefined);
});

test("D93: 'explore <url>' opens that address in a new pane and explores it, not the attached tab", async () => {
  const t = rig();
  const say = await t.ask({ text: "explore https://example.com for 2 minutes", session_id: "c1", addonPane: GEV.pane_id, agent: "missioner" });
  assert.deepEqual(t.opened, ["https://example.com"]);
  assert.equal(t.started.length, 1);
  assert.equal(t.started[0]!.pane_id, "p-new");
  assert.equal(t.started[0]!.minutes, 2);
  assert.match(t.turns[0]!, /on pane p-new, the app Example Domain/);
  assert.match(say ?? "", /Example Domain/);
  assert.doesNotMatch(say ?? "", /God's Eye View/);
});

test("D93: 'explore' without an address still explores the attached tab", async () => {
  const t = rig();
  await t.ask({ text: "explore this app for 2 minutes", session_id: "c1", addonPane: GEV.pane_id, agent: "missioner" });
  assert.deepEqual(t.opened, []);
  assert.equal(t.started[0]!.pane_id, GEV.pane_id);
});

test("D93: an address that cannot be opened is a plain line, nothing starts, and the attached tab is left alone", async () => {
  const t = rig({
    open: async () => {
      throw new Error("only http:// and https:// addresses can be opened");
    },
  });
  const say = await t.ask({ text: "explore https://example.com", session_id: "c1", addonPane: GEV.pane_id, agent: "missioner" });
  assert.equal(t.started.length, 0);
  assert.equal(t.turns.length, 0);
  assert.match(say ?? "", /could not open https:\/\/example\.com/);
  assert.match(say ?? "", /only http/);
});

test("D93: a port that cannot open a pane says so instead of exploring the attached tab", async () => {
  const t = rig({ open: null });
  const say = await t.ask({ text: "explore https://example.com", session_id: "c1", addonPane: GEV.pane_id, agent: "missioner" });
  assert.equal(t.started.length, 0);
  assert.match(say ?? "", /cannot open/i);
});
