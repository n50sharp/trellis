// R112b review fix (in R112d): the overlord's ask for a machine's learned skills (the planner's app card): its own through the node's
// learning service, another machine through the node's remote ask when there is one, and no answer when there is none.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readAssistChatsSync } from "../../mission/src/assist/assist.ts";
import { isSkillsOp } from "../../mission/src/plan/index.ts";
import { wireUiMinion } from "./wire_ui_minion.ts";
import { overlordAskSkills, startMissions, type MissionsHandle } from "./missions.ts";
import { FakeMissionsCore } from "./testutil.ts";

const goTo = { name: "Go to [place]", inputs: ["place"], goal: "Show a place on the map", status: "working" as const };

test("the main machine answers from its own skills; another machine is asked over the remote ask", async () => {
  const ask = overlordAskSkills({
    isSelf: (n) => n === "main",
    local: async (app) => (app === "http://maps.test" ? [goTo] : []),
    remote: async (node, app) => ({ skills: [{ name: `remote ${node} ${app}`, inputs: [], goal: "g" }] }),
  });
  assert.deepEqual(await ask("main", "http://maps.test"), { skills: [goTo] });
  assert.deepEqual(await ask("main", "http://other.test"), { skills: [] });
  assert.deepEqual((await ask("n2", "http://maps.test")).skills[0]!.name, "remote n2 http://maps.test");
});

test("with no remote ask another machine gives no answer (planning goes on without its skills)", async () => {
  const ask = overlordAskSkills({ isSelf: () => false, local: async () => [] });
  await assert.rejects(() => ask("n2", "http://maps.test"), /no way to ask n2/);
});

// The real wiring (review rework): on a real fleet the working skill lives on the minion that will run the step. The overlord (startMissions ->
// wireUiOverlord) asks it over terminal.run, the minion (wireUiMinion) answers on terminal.out, and the planning prompt names the skill and its blank.
function fleet(o: { silent?: string[]; skillsOf: (node: string, app: string) => unknown[] }) {
  const asked: Array<{ to?: string; payload: Record<string, unknown> }> = [];
  const minionCores = new Map<string, FakeMissionsCore>();
  const core = new FakeMissionsCore("overlord", "ov", {
    nodes: [
      { node_id: "n2", name: "Laptop", state: "active", capabilities: [] },
      { node_id: "n3", name: "Tablet", state: "active", capabilities: [] },
    ],
    onCall: (method, params) => {
      if (method !== "fleet.send") return undefined;
      const m = params as { kind: string; to?: string; payload: Record<string, unknown> };
      asked.push({ ...(m.to ? { to: m.to } : {}), payload: m.payload });
      minionCores.get(m.to ?? "")?.deliver(m.kind, "ov", m.payload);
      return {};
    },
  });
  const unwire: Array<() => void> = [];
  for (const node of ["n2", "n3"]) {
    if (o.silent?.includes(node)) continue; // an online machine whose node does not answer
    const port = new FakeMissionsCore("minion", node, {
      onCall: (method, params) => {
        const m = params as { kind: string; payload: unknown } | undefined;
        if (method === "fleet.send" && m?.kind === "terminal.out") core.deliver("terminal.out", node, m.payload);
        return {};
      },
    });
    minionCores.set(node, port);
    unwire.push(wireUiMinion({ port: port as never, agent: async () => "a", onError: (e) => { throw e; }, skillCard: async (app) => o.skillsOf(node, app) as never }) as never);
  }
  return { core, asked, stop: () => unwire.forEach((u) => (u as () => void)()) };
}

async function planPrompt(f: ReturnType<typeof fleet>, dir: string) {
  const prompts: string[] = [];
  const h = (await startMissions({ core: null, missionsCore: f.core, stateDir: dir, configDir: dir, pollMs: 60_000, abilitiesTimeoutMs: 150, runTurn: (async (req: { prompt: string }) => { prompts.push(req.prompt); return { text: "no plan" }; }) as never })) as MissionsHandle;
  const created = (await (h.web as any).createMission({ text: "Show Changi on the map", fields: { apps: ["http://maps.test"] } }, "human:owner")) as { mission: { mission_id: string } };
  for (let i = 0; i < 100 && prompts.length < 1; i++) await new Promise((r) => setTimeout(r, 20));
  return { h, prompt: prompts[0] ?? "", id: created.mission.mission_id };
}

test("a plan for an app whose working 'Go to [place]' skill lives on a minion: the overlord asks that minion through the real wires and the planner prompt names the skill and its input", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "abilities-wire-"));
  const goToSkill = { name: "Go to [place]", inputs: ["place"], goal: "The map's place readout shows the place", status: "working" };
  const f = fleet({ skillsOf: (node, app) => (node === "n2" && app === "http://maps.test" ? [goToSkill, { name: "Old way", inputs: [], goal: "x", status: "not_working" }] : []) });
  const { h, prompt } = await planPrompt(f, dir);
  try {
    const skillAsks = f.asked.filter((a) => isSkillsOp(a.payload));
    assert.deepEqual(skillAsks.map((a) => a.to).sort(), ["n2", "n3"], "each online minion was asked, once");
    assert.equal(skillAsks[0]!.payload.command, "skills_op");
    assert.match(prompt, /Go to \[place\]/, "the planning prompt names the minion's working skill");
    assert.match(prompt, /place/, "and its input");
    assert.doesNotMatch(prompt, /Old way/, "a skill that is not working is not offered");
  } finally {
    await h.close();
    f.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a minion that does not answer is left out and the owner gets one plain note in the mission chat; planning goes on", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "abilities-silent-"));
  const f = fleet({ silent: ["n3"], skillsOf: (node) => (node === "n2" ? [{ name: "Go to [place]", inputs: ["place"], goal: "g", status: "working" }] : []) });
  const { h, prompt, id } = await planPrompt(f, dir);
  try {
    assert.match(prompt, /Go to \[place\]/, "the machine that answered still counts");
    // R200 F9: the mission's chat is its own file under assist-chats/
    for (let i = 0; i < 50 && !readAssistChatsSync(dir)[`assist-mission-${id}`]; i++) await new Promise((r) => setTimeout(r, 20));
    const hist = readAssistChatsSync(dir);
    const notes = (hist[`assist-mission-${id}`] ?? []).map((m) => m.text).filter((t) => /could not ask/.test(t));
    assert.equal(notes.length, 1, "told once");
    assert.match(notes[0]!, /Tablet.*did not answer.*without its saved skills/);
    assert.doesNotMatch(notes[0]!, /Laptop/);
  } finally {
    await h.close();
    f.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
