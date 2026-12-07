// R178 (Changi run on Ryzen v1.0.17, 8 Dec 05:21, mission m-01M9964DHRTMYF9JDVVPTCYV5H; Ryzen node.db events): the mission agent's pane calls
// failed three ways although its app pane p-01M9965BJK9P7AK4GCHF0RNWKQ was open and named in its prompt:
//   pane_act {"intent":"Type Changi airport in the map search","kind":"type","ref":"e8",...}  -> Validation failed: pane_id: missing
//   pane_snapshot {"pane_id":"p_placeholder","full":true}                                     -> E_NOT_FOUND no open pane p_placeholder
//   pane_snapshot {"full":true,"pane_id":"01M9965BQ"}                                          -> E_NOT_FOUND no open pane 01M9965BQ
// Now the pane it meant is used (the only pane its id starts like, else the mission's app pane, else its only open pane) and the result
// says which. Real tools and registry; a fake pane controller (A10) at the edge that, like the real one, knows only open panes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Registry } from "./registry.ts";
import { paneTools, type PaneToolHost, type PaneView } from "./pane.ts";
import { makeCtx, rmrf, tempDir, text } from "./testutil.ts";

const REAL = "p-01M9965BJK9P7AK4GCHF0RNWKQ";
const APP = "http://127.0.0.1:42003";
const view = (pane_id: string): PaneView => ({ pane_id, app: APP, url: `${APP}/`, lease: { state: "agent", holder: "agent" } });

function host(open: string[]) {
  const seen: Array<{ m: string; id: string }> = [];
  const known = (id: string) => {
    if (!open.includes(id)) throw Object.assign(new Error(`no open pane ${id}`), { code: "E_NOT_FOUND" });
  };
  const h: PaneToolHost = {
    async open() {
      throw new Error("not used");
    },
    async snapshot(id) {
      known(id);
      seen.push({ m: "snapshot", id });
      return { text: `[e8] combobox "Search places, layers and things on the map, or ask GEV"\n[e43] button "Live Flights: ON"`, url: `${APP}/` };
    },
    async act(id, _agent, request) {
      known(id);
      seen.push({ m: "act", id });
      return { ok: true, step: 1, kind: String(request["kind"]), summary: "Typed and submitted" };
    },
    async yieldLease() {
      return { state: "paused", holder: "none" };
    },
    async canvasShow(id, _a, canvas) {
      return { pane_id: id, canvas };
    },
    list: () => open.map(view),
  };
  return { h, seen };
}

function setup(open: string[], mission?: { pane_id?: string }) {
  const f = host(open);
  const reg = new Registry();
  for (const t of paneTools(() => f.h, { settleMs: [] })) reg.register(t);
  const ws = tempDir();
  const ctx = makeCtx(ws, mission ? { mission: { mission_id: "m-01M9964DHRTMYF9JDVVPTCYV5H", task_id: "t-1", ...mission } } : {});
  let i = 0;
  return { seen: f.seen, call: (n: string, a: unknown) => reg.runTool(n, a, { ...ctx, toolCallId: `tc-${++i}` }), done: () => rmrf(ws) };
}

test("R178: pane_act with no pane_id runs in the mission's app pane and says so (run: 'the call was not valid: pane_id: missing')", async () => {
  const s = setup([REAL, "p-OTHERAPP000000000000000000"], { pane_id: REAL });
  const r = await s.call("pane_act", { intent: "Type Changi airport in the map search", kind: "type", ref: "e8", text: "Singapore Changi Airport", clear: true, submit: true });
  assert.equal(r.details.isError, false, text(r));
  assert.deepEqual(s.seen, [{ m: "act", id: REAL }]);
  assert.match(text(r), new RegExp(`no pane_id was given: used pane ${REAL}, this mission's app pane`));
  s.done();
});

test("R178: pane_snapshot 'p_placeholder' reads the mission's app pane; with no mission, the only open pane", async () => {
  const s = setup([REAL], { pane_id: REAL });
  const r = await s.call("pane_snapshot", { pane_id: "p_placeholder", full: true });
  assert.equal(r.details.isError, false, text(r));
  assert.match(text(r), /Live Flights: ON/);
  assert.match(text(r), new RegExp(`pane "p_placeholder" is not open: used pane ${REAL}, this mission's app pane`));
  s.done();
  const solo = setup([REAL]);
  const r2 = await solo.call("pane_snapshot", { pane_id: "p_placeholder", full: true });
  assert.equal(r2.details.isError, false, text(r2));
  assert.match(text(r2), new RegExp(`used pane ${REAL}, your only open pane`));
  solo.done();
});

test("R178: pane_snapshot '01M9965BQ' (a cut-down real id) reads the one pane whose id starts like it, among several", async () => {
  const s = setup(["p-01M99AAAAAAAAAAAAAAAAAAAAA", REAL, "p-7ZZZZZZZZZZZZZZZZZZZZZZZZZ"]);
  const r = await s.call("pane_snapshot", { full: true, pane_id: "01M9965BQ" });
  assert.equal(r.details.isError, false, text(r));
  assert.deepEqual(s.seen.map((x) => x.id), [REAL]);
  assert.match(text(r), new RegExp(`pane "01M9965BQ" is not open: used pane ${REAL}, the only open pane whose id starts like "01M9965BQ"`));
  // its end, or the id without its p- head, works too
  assert.equal((await s.call("pane_snapshot", { pane_id: "RNWKQ" })).details.isError, false);
  assert.equal((await s.call("pane_act", { pane_id: "01M9965BJK9P7AK4GCHF0RNWKQ", kind: "click", ref: "e43" })).details.isError, false);
  assert.deepEqual(s.seen.slice(1).map((x) => x.id), [REAL, REAL]);
  s.done();
});

test("R178: a pane that is open by its own id is used as named, with no note; no guess when several panes fit nothing", async () => {
  const s = setup([REAL, "p-7ZZZZZZZZZZZZZZZZZZZZZZZZZ"]);
  const ok = await s.call("pane_snapshot", { pane_id: REAL });
  assert.ok(!/is not open|used pane/.test(text(ok)), text(ok));
  const none = await s.call("pane_snapshot", { pane_id: "p_placeholder" });
  assert.equal(none.details.isError, true);
  assert.match(text(none), /E_NOT_FOUND no open pane p_placeholder; see pane_list/);
  const missing = await s.call("pane_act", { kind: "click", ref: "e1" });
  assert.equal(missing.details.isError, true);
  assert.match(text(missing), /pane_id is missing and no single open pane fits/);
  assert.deepEqual(s.seen, [{ m: "snapshot", id: REAL }], "nothing ran on a guessed pane");
  s.done();
});
