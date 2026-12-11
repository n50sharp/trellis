// R200 F6 (docs/ux/v112/r200-chat-speed.md section 3, card F6): the chat helper's fixed rules (PLAIN_REPLY, PANE_HELP,
// HANDOFF_HELP) sit once in the overlord-assist system prompt; each plain chat turn sends only what changed. A profile
// without the rules (old install, owner's multi-line persona) keeps the old full message, so the helper never loses them.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { ASSIST_PERSONA, ensureOverlordAgentProfiles, PANE_HELP } from "../../../aux-node/src/agent_profiles.ts";
import { PLAIN_REPLY } from "../chat/plain_reply.ts";
import { assistPrompt, createAssist as createAssistReal, HANDOFF_HELP } from "./assist.ts";

const createAssist = (d: Parameters<typeof createAssistReal>[0]) => createAssistReal({ agentName: () => "", ...d });
const now = () => new Date("2026-12-11T10:00:00Z");
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

/** A config dir whose overlord-assist profile carries the rules (written by ensureOverlordAgentProfiles, as on a start). */
function cfgWithRules(): string {
  const cfg = tmp("r200f6-cfg-");
  fs.mkdirSync(path.join(cfg, "agents"));
  fs.writeFileSync(path.join(cfg, "agents", "overlord.toml"), 'persona = "p"\nrole = "overlord"\nmodel = "m1"\ntoolsets = ["memory"]\n');
  ensureOverlordAgentProfiles(cfg);
  return cfg;
}
/** An older install: the assist profile has only the short persona (no rules in the system prompt). */
function cfgWithoutRules(): string {
  const cfg = tmp("r200f6-old-");
  fs.mkdirSync(path.join(cfg, "agents"));
  fs.writeFileSync(path.join(cfg, "agents", "overlord-assist.toml"), `persona = ${JSON.stringify(ASSIST_PERSONA)}\nrole = "assistant"\nmodel = "m1"\ntoolsets = ["pane"]\n`);
  return cfg;
}
function scripted(replies: string[]) {
  const prompts: string[] = [];
  return { prompts, runTurn: async (p: string) => (prompts.push(p), replies.shift() ?? "") };
}
const timingOf = (logs: string[]): Record<string, unknown> => {
  for (const raw of logs) {
    try {
      const j = JSON.parse(raw) as Record<string, unknown>;
      if (j.msg === "assist timing") return j;
    } catch { /* not JSON */ }
  }
  return {};
};
const RULES = { PLAIN_REPLY, PANE_HELP, HANDOFF_HELP };

test("R200 F6: assistPrompt leaves the fixed rules out when the system prompt holds them, and keeps them otherwise", () => {
  const extras = { machines: ["effibit01 (online)"], named: ["effibit01"] };
  const full = assistPrompt("operate", "hi", {}, undefined, [], undefined, [], undefined, [], extras);
  for (const [n, r] of Object.entries(RULES)) assert.ok(full.includes(r), `the full message still carries ${n}`);
  const slim = assistPrompt("operate", "hi", {}, undefined, [], undefined, [], undefined, [], { ...extras, rulesInSystem: true });
  for (const [n, r] of Object.entries(RULES)) assert.ok(!slim.includes(r), `the slim message has no ${n}`);
  // what changes per turn stays: the fleet's machines, the named agent, the owner's words, the JSON shape
  assert.match(slim, /Machines of this fleet: effibit01 \(online\)\./);
  assert.match(slim, /names the agent of: effibit01/);
  assert.match(slim, /Owner: hi/);
  assert.match(slim, /Answer with JSON only/);
});

test("R200 F6: a plain chat turn's user message is under 1.5k chars and does not carry the rules; the system prompt has them once", async () => {
  const cfg = cfgWithRules();
  const state = tmp("r200f6-state-");
  try {
    const persona = /^persona = (".*")$/m.exec(fs.readFileSync(path.join(cfg, "agents", "overlord-assist.toml"), "utf8"))![1]!;
    const system = JSON.parse(persona) as string;
    for (const [n, r] of Object.entries(RULES)) assert.equal(system.split(r).length - 1, 1, `the system prompt holds ${n} once`);
    const s = scripted([JSON.stringify({ say: "Hello.", patch: null })]);
    const logs: string[] = [];
    const a = createAssist({ runTurn: s.runTurn, now, stateDir: state, configDir: cfg, log: (l: string) => logs.push(l) });
    const r = await a.ask({ screen: "operate", text: "hi" });
    assert.equal(r.say, "Hello.");
    const p = s.prompts[0]!;
    assert.ok(p.length < 1500, `user message is ${p.length} chars:\n${p}`);
    for (const [n, rule] of Object.entries(RULES)) assert.ok(!p.includes(rule), `the user message carries no ${n}`);
    assert.match(p, /Owner: hi/);
    const t = timingOf(logs);
    assert.equal(t.prompt_chars, p.length, "the assist timing line says how big the message was");
    assert.equal(t.rules_in_system, 1);
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
    fs.rmSync(state, { recursive: true, force: true });
  }
});

test("R200 F6: a profile without the rules keeps the full message (before/after sizes from the assist timing line)", async (t) => {
  const oldCfg = cfgWithoutRules();
  const newCfg = cfgWithRules();
  const state = tmp("r200f6-state-");
  try {
    const sizes: Record<string, number> = {};
    for (const [label, cfg] of [["before", oldCfg], ["after", newCfg]] as const) {
      const s = scripted([JSON.stringify({ say: "Hello.", patch: null })]);
      const logs: string[] = [];
      const a = createAssist({ runTurn: s.runTurn, now, stateDir: path.join(state, label), configDir: cfg, log: (l: string) => logs.push(l) });
      await a.ask({ screen: "operate", text: "hi" });
      const tl = timingOf(logs);
      sizes[label] = Number(tl.prompt_chars);
      if (label === "before") {
        for (const [n, r] of Object.entries(RULES).filter(([n]) => n !== "HANDOFF_HELP")) assert.ok(s.prompts[0]!.includes(r), `the old profile still gets ${n} in the message`);
        assert.equal(tl.rules_in_system, 0);
      }
    }
    const line = `R200 F6 assist timing prompt_chars before=${sizes.before} after=${sizes.after}`;
    t.diagnostic(line);
    console.log(line); // the spec reporter hides diagnostics of passing tests; the handoff quotes this line
    assert.ok(sizes.after! < 1500 && sizes.after! * 3 < sizes.before!, JSON.stringify(sizes));
  } finally {
    for (const d of [oldCfg, newCfg, state]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test("R200 F6: with the rules in the system prompt the pane_act loop still runs: snapshot, click by ref, plain answer", async () => {
  const cfg = cfgWithRules();
  const state = tmp("r200f6-state-");
  try {
    const pane = { node: "n_min", pane_id: "p1" };
    const s = scripted([
      JSON.stringify({ say: "Reading the page.", patch: null, pane_act: { ...pane, kind: "snapshot" } }),
      JSON.stringify({ say: "Clicking Agents.", patch: null, pane_act: { ...pane, kind: "click", ref: "e7", intent: "open Agents" } }),
      JSON.stringify({ say: "I clicked Agents; the page now shows Nine agents.", patch: null }),
    ]);
    const ops: Array<Record<string, unknown>> = [];
    const a = createAssist({
      runTurn: s.runTurn, now, stateDir: state, configDir: cfg,
      paneAct: async (op) => (ops.push(op), op.kind === "snapshot" ? '<untrusted source="pane">[e7] link "Agents"</untrusted>' : "step 1 click: ok (Agents)"),
    });
    const r = await a.ask({ screen: "operate", text: "Click Agents in the left menu", mission_id: "m1" });
    assert.deepEqual(ops.map((o) => [o.kind, o.ref]), [["snapshot", undefined], ["click", "e7"], ["snapshot", undefined]]);
    for (const p of s.prompts) assert.ok(!p.includes(PANE_HELP), "no follow-up repeats the pane rules");
    assert.match(s.prompts[1]!, /Owner: Click Agents in the left menu/);
    assert.match(r.say, /^I clicked Agents; the page now shows Nine agents\./);
    assert.equal(r.acted?.op.kind, "click");
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
    fs.rmSync(state, { recursive: true, force: true });
  }
});

test("R200 F6: with the rules in the system prompt a hand-off still goes out as ONE take_work with every step", async () => {
  const cfg = cfgWithRules();
  const state = tmp("r200f6-state-");
  try {
    const STEPS = ["open the console", "read the model", "clean up"];
    const takes: Array<{ node: string; steps?: string[] }> = [];
    const s = scripted([
      JSON.stringify({ say: "Handing the steps to effibit01.", take_work: { machine: "effibit01", instruction: "the steps", steps: STEPS } }),
      JSON.stringify({ say: "effibit01 did the steps.", patch: null }),
    ]);
    const a = createAssist({
      runTurn: s.runTurn, now, stateDir: state, configDir: cfg,
      missionBrief: () => "Mission: t\nObjective: ask effibit01 agent to open the console, read the model, clean up.",
      machines: () => [{ node: "n_eff", name: "effibit01 (Windows)", online: true }, { node: "n-local", name: "main machine", online: true }],
      work: {
        take: async (i: { node: string; request: { instruction: string; steps?: string[] } }) => {
          takes.push({ node: i.node, ...(i.request.steps ? { steps: i.request.steps } : {}) });
          return { task_id: "t1", moved_to_running: true, was: "draft", done: Promise.resolve({ text: "ok", outcome: "done" as const }) };
        },
        stop: async () => 0,
        status: () => "",
      },
    });
    const r = await a.ask({ screen: "operate", text: "run the mission", mission_id: "m1" });
    assert.equal(takes.length, 1);
    assert.equal(takes[0]!.node, "n_eff");
    assert.deepEqual(takes[0]!.steps, STEPS);
    assert.ok(!s.prompts[0]!.includes(HANDOFF_HELP), "the hand-off rule is in the system prompt, not the message");
    assert.match(s.prompts[0]!, /Machines of this fleet: .*effibit01/);
    assert.match(r.say, /did the steps/);
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
    fs.rmSync(state, { recursive: true, force: true });
  }
});
