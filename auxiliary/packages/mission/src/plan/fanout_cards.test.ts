// mission.start for a cards plan (docs/v1.3.0/mission-cards-design.md 8.2, 8.3, ADR-v130-02; item MC5 slice S3b): one A9 task per
// card, chained by `after` and by machine; a minion older than aux 1.3.0 gets the steps fan-out. Real SQLite for both the mission
// store and the queue, so `ready` / `todo` and the parent links are the queue's own.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { type LedgerAppendEventInput, type LedgerAppendReceipt } from "@trellis/aux-sdk";
import { FleetTasks, TaskStore } from "@trellis/fleet";
import { validateCard } from "../card/validate.ts";
import { Missions } from "../store/api.ts";
import { MissionStore } from "../store/store.ts";
import { missionStart, type FanoutDeps } from "./fanout.ts";

const APP = "https://routes.example.test";
const APP2 = "https://eye.example.test";

let seq = 0;
async function append(input: LedgerAppendEventInput[]): Promise<LedgerAppendReceipt[]> {
  return input.map(() => ({ seq: ++seq, event_id: `ev-${seq}`, hash: `h${seq}`, ts: new Date(0).toISOString() }));
}

/** fleet.status with Laptop (n1) and Desk (n2), each on the given aux version ("" = the heartbeat names none), and this main machine (n0, no heartbeat). */
function fleet(n1 = "1.3.0", n2 = "1.3.0"): unknown {
  const node = (node_id: string, name: string) => ({ node_id, name, state: "active", scopes: ["work"] });
  const beat = (node_id: string, aux_version: string) => ({ node_id, state: "online", info: { aux_version } });
  return { node_id: "n0", nodes: [node("n1", "Laptop"), node("n2", "Desk")], health: [beat("n1", n1), beat("n2", n2)] };
}

interface CardSpec {
  title: string;
  assignee: string;
  after?: number[];
  apps?: string[];
}

function cardRow(mission_id: string, n: number, of: number, c: CardSpec): Record<string, unknown> {
  const apps = c.apps ?? [APP];
  const after = c.after ?? [];
  return {
    step_no: n,
    instruction: c.title,
    assignee: c.assignee,
    app_origin: apps[0],
    criterion_refs: [],
    after,
    card: {
      card_version: 1,
      card_id: `${mission_id}/c${n}`,
      mission_id,
      mission_name: "",
      card_no: n,
      cards: of,
      title: c.title,
      objective: "Find the route to {place} and report the minutes",
      apps: apps.map((origin) => ({ app_id: origin, source: "web", origin, where: "either", owner_tab_rules: false })),
      constraints: [],
      limits: { wall_s: 600, idle_s: 150, soft_requests: 30 },
      information: { inputs: { place: "Sentosa" }, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] },
      gates: [{ id: "g1", says: "The route shows", check: "page", expect: ["Route"], required: true }],
      returns: {},
      watch: null,
      mode: "operator",
      plan_approved: false,
      after,
    },
  };
}

interface Rig {
  id: string;
  deps: FanoutDeps;
  missions: Missions;
  tasks: FleetTasks;
  said: string[];
  status: { value: unknown };
  run: { value: number };
  start(plan_approved?: boolean): ReturnType<typeof missionStart>;
  task(key: string): { task_id: string; title: string; state: string; assignee: string; parents: string[]; body: Record<string, unknown>; app: Record<string, unknown> };
  count(): number;
}

/** A planned mission with the given plan rows in a real mission store, and a real queue to start it into. */
async function withMission(style: "cards" | "steps", rowsFor: (mission_id: string) => Record<string, unknown>[], fn: (rig: Rig) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "fanout-cards-"));
  const missions = new Missions({ store: new MissionStore(join(dir, "mission.db")), append });
  const taskStore = new TaskStore(join(dir, "fleet.db"));
  const tasks = new FleetTasks({ store: taskStore, append });
  try {
    const { mission } = await missions.create({ text: "route to Sentosa", fields: { objective: "Route to Sentosa", apps: [APP, APP2], plan_style: style } as never });
    const id = mission.mission_id;
    await missions.record("mission_planned", { mission_id: id, revision: 1, steps: rowsFor(id), by: "overlord" });
    await missions.transition({ mission_id: id, to: "planned" });
    const said: string[] = [];
    const status = { value: fleet() };
    const run = { value: 1 };
    const deps: FanoutDeps = {
      missions: {
        get: (p: { mission_id: string }) => missions.get(p),
        transition: (p: { mission_id: string; to: string }) => missions.transition(p as never),
        record: (kind: "mission_planned" | "mission_updated", payload: Record<string, unknown>) => missions.record(kind, payload),
        say: async (_mission_id: string, text: string) => void said.push(text),
      } as never,
      fleetStatus: async () => status.value,
      tasks,
      runOf: () => run.value,
    };
    await fn({
      id,
      deps,
      missions,
      tasks,
      said,
      status,
      run,
      start: (plan_approved) => missionStart(deps, { mission_id: id, ...(plan_approved ? { plan_approved } : {}) }),
      task: (key) => {
        const found = taskStore.getByKey(key);
        assert.ok(found, `no task with key ${key}`);
        const t = tasks.get({ task_id: found.task_id }) as unknown as { task: Record<string, unknown>; parents?: string[] };
        const app = found.app as unknown;
        return {
          task_id: found.task_id,
          title: found.title,
          state: found.state,
          assignee: found.assignee,
          parents: [...taskStore.parents(found.task_id)].sort(),
          body: JSON.parse(found.body) as Record<string, unknown>,
          app: (typeof app === "string" ? JSON.parse(app) : (app ?? t.task.app)) as Record<string, unknown>,
        };
      },
      count: () => taskStore.list({}).length,
    });
  } finally {
    missions.store.close();
    taskStore.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const cards =
  (...specs: CardSpec[]) =>
  (id: string) =>
    specs.map((c, i) => cardRow(id, i + 1, specs.length, c));

const twoMachines = cards({ title: "Route to Sentosa", assignee: "minion:n1" }, { title: "Show Sentosa", assignee: "minion:n2", after: [1] });

test("2 cards on 2 machines with after [1]: c1 is ready, c2 waits in todo with parent c1", async () => {
  await withMission("cards", twoMachines, async (rig) => {
    const r = await rig.start();
    assert.equal(rig.count(), 2);
    const c1 = rig.task(`${rig.id}/c1`);
    const c2 = rig.task(`${rig.id}/c2`);
    assert.deepEqual([c1.title, c1.assignee, c1.state, c1.parents], ["Route to Sentosa", "minion:n1", "ready", []]);
    assert.deepEqual([c2.title, c2.assignee, c2.state, c2.parents], ["Show Sentosa", "minion:n2", "todo", [c1.task_id]]);
    assert.deepEqual(r.steps.map((s) => [s.step_no, s.task_id, s.created]), [
      [1, c1.task_id, true],
      [2, c2.task_id, true],
    ]);
    assert.equal(rig.missions.get({ mission_id: rig.id }).mission.state, "running");
    assert.ok(!rig.said.some((l) => l.includes("runs as steps")));
  });
});

test("a card task's body carries the card, its title as the instruction, and a card the minion's validator accepts", async () => {
  await withMission("cards", twoMachines, async (rig) => {
    rig.deps.modes = { effective: (_m, minion) => (minion === "n1" ? "advisor" : "supervisor"), allow: () => ["read"] };
    await rig.start(true);
    const c1 = rig.task(`${rig.id}/c1`);
    const { body } = c1;
    assert.equal(body.mission_id, rig.id);
    assert.equal(body.instruction, "Route to Sentosa");
    assert.equal(body.app_origin, APP);
    assert.deepEqual([body.mode, body.sop_allow, body.plan_approved], ["advisor", ["read"], true]);
    assert.ok(!("steps" in body) && !("steps_meta" in body));
    const checked = validateCard(body.card, { apps: [c1.app as never] });
    assert.ok(checked.ok, checked.ok ? "" : checked.error);
    assert.deepEqual([checked.card.mode, checked.card.plan_approved, checked.card.card_no], ["advisor", true, 1]);
    assert.equal((rig.task(`${rig.id}/c2`).body.card as { mode: string }).mode, "supervisor");
  });
});

test("a card with two apps sends both app records, so the minion's validator accepts it", async () => {
  await withMission("cards", cards({ title: "Compare both maps", assignee: "minion:n1", apps: [APP, APP2] }), async (rig) => {
    await rig.start();
    const c1 = rig.task(`${rig.id}/c1`);
    const checked = validateCard(c1.body.card, { apps: [c1.app as never, ...(c1.body.apps as never[])] });
    assert.ok(checked.ok, checked.ok ? "" : checked.error);
    assert.equal(checked.card.apps.length, 2);
  });
});

test("2 cards on one machine are chained even when neither names the other", async () => {
  await withMission("cards", cards({ title: "Route", assignee: "minion:n1" }, { title: "Search", assignee: "minion:n1" }), async (rig) => {
    await rig.start();
    const c1 = rig.task(`${rig.id}/c1`);
    const c2 = rig.task(`${rig.id}/c2`);
    assert.equal(c1.state, "ready");
    assert.deepEqual([c2.state, c2.parents], ["todo", [c1.task_id]]);
  });
});

test("parents are the after cards plus the previous card on the same machine only, each once", async () => {
  const plan = cards({ title: "Route", assignee: "minion:n1" }, { title: "Search", assignee: "minion:n2" }, { title: "Report", assignee: "minion:n2", after: [1, 2] });
  await withMission("cards", plan, async (rig) => {
    await rig.start();
    const c1 = rig.task(`${rig.id}/c1`);
    const c2 = rig.task(`${rig.id}/c2`);
    assert.equal(c2.state, "ready");
    assert.deepEqual(rig.task(`${rig.id}/c3`).parents, [c1.task_id, c2.task_id].sort());
  });
});

test("rerun keys: run 2 makes <mission_id>/r2/c<n>", async () => {
  await withMission("cards", twoMachines, async (rig) => {
    rig.run.value = 2;
    await rig.start();
    const c1 = rig.task(`${rig.id}/r2/c1`);
    assert.deepEqual(rig.task(`${rig.id}/r2/c2`).parents, [c1.task_id]);
    assert.equal(rig.count(), 2);
  });
});

test("start twice gives the same ids, also when a machine reports an older Kheira by then; the rows keep their card and after", async () => {
  await withMission("cards", twoMachines, async (rig) => {
    const first = await rig.start();
    const rows = rig.missions.get({ mission_id: rig.id }).tasks;
    assert.deepEqual(rows.map((t) => [t.task_id, t.card?.title, t.after]), [
      [first.steps[0]!.task_id, "Route to Sentosa", []],
      [first.steps[1]!.task_id, "Show Sentosa", [1]],
    ]);
    rig.status.value = fleet("1.2.0", "1.2.0");
    const again = await rig.start();
    assert.deepEqual(again.steps.map((s) => [s.task_id, s.created]), first.steps.map((s) => [s.task_id, false]));
    assert.equal(rig.count(), 2);
    assert.ok(!rig.said.some((l) => l.includes("runs as steps")));
  });
});

test("an old minion: the mission runs as steps, with one chat line saying why, also on a second start", async () => {
  await withMission("cards", twoMachines, async (rig) => {
    rig.status.value = fleet("1.3.0", "1.2.0");
    const first = await rig.start();
    assert.equal(rig.count(), 2);
    const t1 = rig.task(`${rig.id}/1`);
    const t2 = rig.task(`${rig.id}/2`);
    assert.ok(!("card" in t1.body) && !("card" in t2.body));
    assert.equal(t2.body.instruction, "Find the route to Sentosa and report the minutes");
    assert.deepEqual([t1.parents, t2.parents], [[], []]);
    assert.deepEqual(rig.said.filter((l) => l.includes("runs as steps")), ["Desk runs Kheira 1.2.0, so this mission runs as steps"]);
    rig.status.value = fleet();
    const again = await rig.start();
    assert.deepEqual(again.steps.map((s) => s.task_id), first.steps.map((s) => s.task_id));
    assert.equal(rig.count(), 2);
    assert.equal(rig.said.filter((l) => l.includes("runs as steps")).length, 1);
  });
});

test("a minion that names no version is not sent cards", async () => {
  await withMission("cards", twoMachines, async (rig) => {
    rig.status.value = fleet("", "1.3.0");
    await rig.start();
    assert.ok(!("card" in rig.task(`${rig.id}/1`).body));
    assert.deepEqual(rig.said.filter((l) => l.includes("runs as steps")), ["Laptop did not say which Kheira it runs, so this mission runs as steps"]);
  });
});

test("fleet.status that cannot be read: steps, and the line says so", async () => {
  await withMission("cards", twoMachines, async (rig) => {
    rig.deps.fleetStatus = async () => {
      throw new Error("core is down");
    };
    await rig.start();
    assert.ok(!("card" in rig.task(`${rig.id}/1`).body));
    assert.deepEqual(rig.said.filter((l) => l.includes("runs as steps")), ["I could not check which Kheira the machines run, so this mission runs as steps"]);
  });
});

test("only the machines a card can go to count: an old minion with no card does not stop cards", async () => {
  await withMission("cards", cards({ title: "Route", assignee: "minion:n1" }), async (rig) => {
    rig.status.value = fleet("1.3.1", "1.2.0");
    await rig.start();
    assert.ok("card" in rig.task(`${rig.id}/c1`).body);
  });
});

test("a capability card can go to any online minion, so one old minion means steps", async () => {
  await withMission("cards", cards({ title: "Route", assignee: "capability:pane" }), async (rig) => {
    rig.status.value = fleet("1.3.0", "1.1.9");
    await rig.start();
    assert.ok(!("card" in rig.task(`${rig.id}/1`).body));
    assert.deepEqual(rig.said.filter((l) => l.includes("runs as steps")), ["Desk runs Kheira 1.1.9, so this mission runs as steps"]);
  });
});

test("the main machine's own minion has no heartbeat and runs this same Kheira: it gets cards", async () => {
  // fleet.status as the core gives it (node_id only) and as planning sees it (plan_self.ts adds a role: overlord row)
  const plan = cards({ title: "Route", assignee: "minion:n0" });
  await withMission("cards", plan, async (rig) => {
    await rig.start();
    assert.ok("card" in rig.task(`${rig.id}/c1`).body);
  });
  await withMission("cards", plan, async (rig) => {
    rig.status.value = { nodes: [{ node_id: "n0", role: "overlord", state: "active", scopes: ["work"], capabilities: ["main-machine", "pane"] }] };
    await rig.start();
    assert.ok("card" in rig.task(`${rig.id}/c1`).body);
  });
});

test("a clean-up goes last on each machine, after that machine's last card", async () => {
  const plan = cards({ title: "Route", assignee: "minion:n1" }, { title: "Search", assignee: "minion:n1" }, { title: "Show Sentosa", assignee: "minion:n2" }, { title: "Clean up: close the apps", assignee: "minion:n1" });
  await withMission("cards", plan, async (rig) => {
    const r = await rig.start();
    assert.equal(rig.count(), 5);
    const own = rig.task(`${rig.id}/c4`);
    const other = rig.task(`${rig.id}/c4/minion:n2`);
    assert.deepEqual(own.parents, [rig.task(`${rig.id}/c2`).task_id]);
    assert.deepEqual([other.assignee, other.parents], ["minion:n2", [rig.task(`${rig.id}/c3`).task_id]]);
    for (const t of [own, other]) {
      assert.equal(t.state, "todo");
      assert.equal(t.body.cleanup, true);
      assert.ok(!("card" in t.body));
    }
    assert.equal(r.steps.find((s) => s.step_no === 4)!.task_id, own.task_id);
  });
});

test("with a capability card, a clean-up also waits for that card, which may have landed on its machine", async () => {
  const plan = cards({ title: "Route", assignee: "minion:n1" }, { title: "Search", assignee: "capability:pane" }, { title: "Clean up: close the apps", assignee: "minion:n1" });
  await withMission("cards", plan, async (rig) => {
    await rig.start();
    const ids = [rig.task(`${rig.id}/c1`).task_id, rig.task(`${rig.id}/c2`).task_id].sort();
    assert.deepEqual(rig.task(`${rig.id}/c3`).parents, ids);
    assert.deepEqual(rig.task(`${rig.id}/c3/minion:n2`).parents, [rig.task(`${rig.id}/c2`).task_id]);
  });
});

test("a steps mission gets today's tasks: the same create calls, no parents, no card, no version check", async () => {
  const rows = () => [
    { step_no: 1, instruction: "Open the map", assignee: "minion:n1", app_origin: APP, criterion_refs: [] },
    { step_no: 2, instruction: "Show the ships", assignee: "minion:n2", app_origin: APP, criterion_refs: [], goal: "Ships show", done_when: "Ships is ON", kind: "once" },
    { step_no: 3, instruction: "Count the ships", assignee: "minion:n2", app_origin: APP, criterion_refs: [] },
  ];
  await withMission("steps", rows, async (rig) => {
    rig.status.value = fleet("1.0.0", "");
    const calls: unknown[] = [];
    const real = rig.tasks;
    rig.deps.tasks = {
      create: (p) => {
        calls.push(structuredClone(p));
        return real.create(p);
      },
    };
    await rig.start();
    const name = { mission_name: rig.task(`${rig.id}/1`).body.mission_name };
    const app = { app_id: APP, source: "web", origin: APP };
    const field = name.mission_name === undefined ? {} : name;
    assert.deepEqual(calls, [
      { idempotency_key: `${rig.id}/1`, title: `${rig.id} step 1: Open the map`, body: JSON.stringify({ ...field, mission_id: rig.id, app_origin: APP, instruction: "Open the map" }), assignee: "minion:n1", mission_id: rig.id, app },
      {
        idempotency_key: `${rig.id}/2`,
        title: `${rig.id} steps 2, 3: Show the ships`,
        body: JSON.stringify({
          ...field,
          mission_id: rig.id,
          app_origin: APP,
          instruction: "Do these steps in this order, one after the other. Do not skip or reorder them.",
          steps: ["Show the ships", "Count the ships"],
          steps_meta: [
            { step_no: 2, instruction: "Show the ships", goal: "Ships show", done_when: "Ships is ON", kind: "once" },
            { step_no: 3, instruction: "Count the ships" },
          ],
        }),
        assignee: "minion:n2",
        mission_id: rig.id,
        app,
      },
    ]);
    assert.ok(!rig.said.some((l) => l.includes("runs as steps")));
  });
});
