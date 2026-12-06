// R134 SHARE-2 (docs/design/2026-12-06-r134-use-source-code.md 1.2, 1.7): the wiring of skill sharing. The real
// wireUiOverlord and wireUiMinion over fake core ports joined in memory (terminal.run / terminal.out), real temp dirs,
// the real adopter and change check. No network.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { buildSkillText, parseSkillText } from "../../mission/src/learn/skillfile.ts";
import type { LearnedSkillData } from "../../mission/src/learn/types.ts";
import { SHARED_SKILLS_ENV } from "../../skills/src/skills.ts";
import type { FleetDelivery } from "./fleet.ts";
import { wireUiMinion } from "./wire_ui_minion.ts";
import { wireUiOverlord } from "./wire_ui_overlord.ts";

const APP = "Quake Map";
const LINT = fs.readFileSync(new URL("../../../../core/internal/gate/defaults/lint.json", import.meta.url), "utf8");
const OVER = "n_over";
const MIN = "n_min";

type Sub = (d: FleetDelivery) => void;
type Ledger = { kind: string; payload: Record<string, unknown> };

/** One end of the fleet channel: the core calls the sharing wiring makes, and fleet.send delivered to the other end. */
function fakePort(onSend: (kind: string, payload: unknown, to: string | undefined) => void) {
  const subs: Array<{ kinds: string[]; cb: Sub }> = [];
  const events: Ledger[] = [];
  const port = {
    async call(method: string, params?: { kind?: string; to?: string; payload?: unknown }): Promise<unknown> {
      if (method === "fleet.send") {
        const payload = JSON.parse(JSON.stringify(params!.payload)) as unknown;
        setImmediate(() => onSend(params!.kind!, payload, params!.to));
        return {};
      }
      if (method === "gate.run") return { run_id: "r1", kind: "t1", files: [{ name: "lint.json", content: LINT }] };
      if (method === "gate.report") return { ok: true };
      if (method === "core.hello") return { node_id: OVER };
      return {};
    },
    subscribe(kinds: string[], cb: Sub) {
      const sub = { kinds, cb };
      subs.push(sub);
      return () => void subs.splice(subs.indexOf(sub), 1);
    },
    async ledgerAppend(e: Ledger[]) {
      events.push(...e);
      return e.map((_, i) => ({ event_id: `e${i}`, seq: i + 1, hash: "h" }));
    },
    async ledgerRead() { return []; },
    async ledgerReadImported() { return []; },
    async reply() {},
  };
  const deliver = (kind: string, payload: unknown, from: string): void => {
    for (const s of [...subs]) if (s.kinds.includes(kind)) s.cb({ from, envelope: { kind, payload, sender: from } } as unknown as FleetDelivery);
  };
  return { port, deliver, events };
}

async function realm(t: TestContext, o: { overlordToml?: string } = {}) {
  const env = process.env[SHARED_SKILLS_ENV];
  delete process.env[SHARED_SKILLS_ENV];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "share-wire-"));
  const side = (name: string, port: number, toml?: string) => {
    const stateDir = path.join(root, name, "state");
    const configDir = path.join(root, name, "config");
    const skills = path.join(stateDir, "skills");
    fs.mkdirSync(skills, { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });
    if (toml) fs.writeFileSync(path.join(configDir, "aux.toml"), toml);
    const origin = `http://127.0.0.1:${port}`;
    return { name, stateDir, configDir, skills, origin, panes: { list: () => [{ title: APP, app: origin }] } };
  };
  const over = side("overlord", 42000, o.overlordToml);
  const min = side("minion", 42003);

  const errors: unknown[] = [];
  const toMinion: unknown[] = [];
  const overEnd = fakePort((kind, payload, to) => {
    if (kind !== "terminal.run" || to !== MIN) return;
    toMinion.push(payload);
    minEnd.deliver(kind, payload, OVER);
  });
  const minEnd = fakePort((kind, payload) => {
    if (kind === "terminal.out") overEnd.deliver(kind, payload, MIN);
  });

  const minion = wireUiMinion({
    port: minEnd.port as never,
    agent: async () => "worker",
    onError: (e) => void errors.push(e),
    panes: min.panes as never,
    stateDir: min.stateDir,
    configDir: min.configDir,
    machineName: min.name,
  });
  const overlord = wireUiOverlord({
    port: overEnd.port as never,
    append: async (e: Ledger[]) => overEnd.port.ledgerAppend(e),
    router: {},
    ledger: overEnd.port as never,
    fleetStatus: async () => ({ node_id: OVER, nodes: [{ node_id: MIN, state: "active" }] }),
    config: {},
    onError: (e: unknown) => void errors.push(e),
    stateDir: over.stateDir,
    configDir: over.configDir,
    machineName: over.name,
    localPanes: over.panes,
  } as never);
  t.after(async () => {
    await overlord();
    await minion();
    if (env !== undefined) process.env[SHARED_SKILLS_ENV] = env;
    fs.rmSync(root, { recursive: true, force: true });
  });
  assert.ok(overlord.skillSync, "the overlord wiring has a skill sync");
  return { over, min, sync: overlord.skillSync, overEnd, minEnd, toMinion, errors };
}

type Side = Awaited<ReturnType<typeof realm>>["over"];

/** "This machine learned a skill": the files a learned skill has. */
function learn(m: Side, folder: string, objective: string): void {
  const data: LearnedSkillData = {
    v: 1,
    app: { name: APP, origin: m.origin },
    name: objective.toLowerCase(),
    start_url: `${m.origin}/map`,
    steps: [{ kind: "navigate", url: `${m.origin}/map?range=day` }],
    goal: { text: objective.toLowerCase(), objective },
    inputs: [],
  };
  fs.mkdirSync(path.join(m.skills, folder), { recursive: true });
  fs.writeFileSync(path.join(m.skills, folder, "SKILL.md"), buildSkillText(data, { id: folder }));
}

const folders = (m: Side): string[] => fs.readdirSync(m.skills).filter((n) => !n.startsWith(".")).sort();
const arrived = (m: Side, folder: string): LearnedSkillData => parseSkillText({ id: folder, text: fs.readFileSync(path.join(m.skills, folder, "SKILL.md"), "utf8") })!.data;

const QUAKES = "learned-quake-map-show-earthquakes";
const VOLCANOES = "learned-quake-map-show-volcanoes";

test("one tick copies a skill from the minion to the overlord and one from the overlord to the minion", async (t) => {
  const { over, min, sync, overEnd, minEnd, errors } = await realm(t);
  learn(min, QUAKES, "Earthquakes in the last day");
  learn(over, VOLCANOES, "Volcanoes in the last day");
  await sync.tick();

  assert.deepEqual(errors, []);
  assert.deepEqual(sync.machines().map((m) => [m.node, m.shares]).sort(), [[MIN, true], ["self", true]]);
  assert.deepEqual(folders(over), [QUAKES, VOLCANOES]);
  assert.deepEqual(folders(min), [QUAKES, VOLCANOES]);
  const onOver = arrived(over, QUAKES);
  assert.deepEqual([onOver.app.origin, onOver.made_on], [over.origin, "minion"]);
  const onMin = arrived(min, VOLCANOES);
  assert.deepEqual([onMin.app.origin, onMin.made_on], [min.origin, "overlord"]);
  for (const end of [overEnd, minEnd]) assert.equal(end.events.filter((e) => e.kind === "skill_share_installed").length, 1);
});

test("[skills] share = false in the overlord's aux.toml: nothing is asked and nothing is copied", async (t) => {
  const { over, min, sync, toMinion, errors } = await realm(t, { overlordToml: "[skills]\nshare = false\n" });
  learn(min, QUAKES, "Earthquakes in the last day");
  learn(over, VOLCANOES, "Volcanoes in the last day");
  await sync.tick();

  assert.deepEqual(errors, []);
  assert.deepEqual(toMinion, []);
  assert.deepEqual(folders(over), [VOLCANOES]);
  assert.deepEqual(folders(min), [QUAKES]);
});
