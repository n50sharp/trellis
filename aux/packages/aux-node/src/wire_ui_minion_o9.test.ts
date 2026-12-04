// O9 (Kheira v1.0.4): JEV watch mode records the minion page chat and the add-on side panel chat.
// Real files in temp dirs, the real page server (wireMinionPages), a fake JEV decider and a fake agent. No network.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildSkillText } from "../../mission/src/learn/skillfile.ts";
import type { LearnedSkillData, LearnStep } from "../../mission/src/learn/types.ts";
import { FAST_SHADOW_FILE, readShadowCounts } from "./fast_route.ts";
import type { TurnEvent } from "./wire_turns.ts";

const APP = { name: "Maps", origin: "https://maps.example.test" };
const click = (name: string): LearnStep => ({ kind: "click", target: { role: "button", name, point: { x: 1, y: 1 }, vw: 100, vh: 100 } });

function rig(mode: "off" | "shadow") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "o9-"));
  const state = path.join(dir, "state");
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const skillDir = path.join(state, "skills", "learned-maps-cloud");
  fs.mkdirSync(skillDir, { recursive: true });
  const data: LearnedSkillData = { v: 1, app: APP, name: "show cloud layer", start_url: `${APP.origin}/`, steps: [click("Layers"), click("Cloud")] };
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), buildSkillText(data));
  const ledger: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const port = {
    async hello() { return { role: "minion" }; },
    async call(method: string, params?: any) {
      if (method === "ledger.append") ledger.push(...(params?.events ?? []));
      return method === "fleet.status" ? { state: "connected", overlord: "ov-1", node_id: "n-1" } : {};
    },
    subscribe() { return () => {}; },
    async ledgerAppend(e: any[]) { ledger.push(...e); return []; },
    async reply() {},
  };
  const turnCalls: Array<{ text: string; session_id?: string }> = [];
  const turns = async () => ({
    listAgents: async () => ["worker"],
    turn: async (_agent: string, text: string, opts?: { session_id?: string; onEvent?: (e: TurnEvent) => void }) => {
      turnCalls.push({ text, ...(opts?.session_id ? { session_id: opts.session_id } : {}) });
      // the big model runs the learned skill the owner named: this is what the watch compares with JEV's pick
      opts?.onEvent?.({ type: "tool_execution_start", data: { tool_call_id: "c1", tool: "run_skill", args: { pane_id: "p1", name: "show cloud layer" } } });
      opts?.onEvent?.({ type: "tool_execution_end", data: { tool_call_id: "c1", ok: true } });
      return { stop_reason: "end", text: "The layer is on." };
    },
  });
  const decider = { choose: async () => ({ pick: "", confidence: 0.9, margin: 0.8, model: "jev-1.14", ms: 1, mode: "shadow" as const }), yesno: async () => ({ p: 0.9, model: "jev-1.14", ms: 1, mode: "shadow" as const }) };
  return { dir, state, configDir, port, turns, ledger, turnCalls, wiring: { port, runner: null, turns, stateDir: state, configDir, onError: (e: unknown) => { throw e; }, fast: { settings: () => ({ mode }), decider } } };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const post = (port: number, body: unknown) => fetch(`http://127.0.0.1:${port}/mission/api/assist`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("O9: a minion page chat turn and an add-on chat turn each record one fast_decision, and the answers are unchanged", async () => {
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const r = rig("shadow");
  const w = await wireMinionPages(r.wiring as never);
  assert.ok(w);
  try {
    const page = await post(w.handle.port, { text: "run show cloud layer" });
    assert.match(await page.text(), /The layer is on\./);
    for (let i = 0; i < 100 && r.ledger.filter((e) => e.kind === "fast_decision").length < 1; i++) await sleep(5);
    assert.equal(r.ledger.filter((e) => e.kind === "fast_decision").length, 1);

    // the browser add-on's side panel: the same route, with the tabs it has attached
    const addon = await post(w.handle.port, { screen: "browser", text: "run show cloud layer please", context: { active_tab: { tab_id: 4, title: "Maps", url: `${APP.origin}/` }, attached_tabs: [] } });
    assert.match(await addon.text(), /The layer is on\./);
    for (let i = 0; i < 100 && r.ledger.filter((e) => e.kind === "fast_decision").length < 2; i++) await sleep(5);
    const fds = r.ledger.filter((e) => e.kind === "fast_decision");
    assert.equal(fds.length, 2);
    for (const fd of fds) {
      assert.equal(fd.payload["use"], "route");
      assert.equal(fd.payload["decided"], "learned-maps-cloud");
      assert.equal(fd.payload["agree"], true);
    }
    assert.equal(readShadowCounts(path.join(r.state, FAST_SHADOW_FILE))!.exact.cases, 1 + 1);
    // the agent got the owner's words as before (no hint, no change to the session)
    assert.equal(r.turnCalls.length, 2);
    assert.match(r.turnCalls[0]!.text, /run show cloud layer/);
    assert.equal(r.turnCalls[0]!.session_id, "minion-page");
  } finally {
    await w.close();
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test("O9: with JEV off the minion page chat records nothing and answers as before", async () => {
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const r = rig("off");
  const w = await wireMinionPages(r.wiring as never);
  assert.ok(w);
  try {
    const page = await post(w.handle.port, { text: "run show cloud layer" });
    assert.match(await page.text(), /The layer is on\./);
    await sleep(60);
    assert.deepEqual(r.ledger.filter((e) => e.kind === "fast_decision"), []);
    assert.equal(fs.existsSync(path.join(r.state, FAST_SHADOW_FILE)), false);
  } finally {
    await w.close();
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test("O9: wireUiMinion and wireMinionPages on one node share one fast route (one watch, one count)", async () => {
  const { minionFastRoute } = await import("./wire_ui_minion.ts");
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "o9s-"));
  const mk = () => minionFastRoute({ stateDir: state, append: async () => [], agent: async () => "a", panes: () => null, onError: (e) => { throw e; } });
  const a = mk();
  const b = mk();
  assert.ok(a);
  assert.equal(a, b);
  fs.rmSync(state, { recursive: true, force: true });
});
