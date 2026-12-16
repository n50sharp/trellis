// R112c: overlord startMissions posts one plain plan approval message in Agent Chat; Approve starts with plan_approved, Change re-plans, Cancel archives.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createChatApprovals } from "../../mission/src/assist/approvals.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

class FakeCore implements MissionsCorePort {
  ledger: Array<{ seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> }> = [];
  createdTasks: Array<Record<string, unknown>> = [];
  private seq = 0;

  async hello() {
    return { role: "overlord", node_id: "ov-1" };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.status") {
      return { node_id: "ov-1", nodes: [{ node_id: "ryzen", status: "online", capabilities: ["web"] }] } as T;
    }
    if (method === "fleet.send") return { msg_id: "m-1" } as T;
    if (method === "fleet.tasks.create") {
      const p = params as Record<string, unknown>;
      this.createdTasks.push(p);
      return { task: { task_id: `t-${this.createdTasks.length}` }, created: true } as T;
    }
    if (method === "ledger.append") {
      const events = (params as { events: Array<{ kind: string; payload: Record<string, unknown> }> }).events;
      return (await this.ledgerAppend(events)) as T;
    }
    throw new Error(`unexpected ${method}`);
  }
  subscribe() {
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = ++this.seq;
      const ev = { seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> };
      this.ledger.push(ev);
      return { event_id: ev.event_id, seq, hash: "h" };
    });
  }
  async ledgerRead(fromSeq: number) {
    return { events: this.ledger.filter((e) => e.seq > fromSeq), next_seq: this.seq };
  }
}

test("R112c: createMission posts one plan approval message; Change re-plans; Approve starts with plan_approved; Cancel archives", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r112c-ov-"));
  const core = new FakeCore();
  const chatApprovals = createChatApprovals({ runApprovals: null, decide: async () => {} });
  const prompts: string[] = [];
  let rev = 0;
  const runTurn = async (req: { prompt: string }) => {
    prompts.push(req.prompt);
    rev++;
    return {
      text: JSON.stringify({
        steps: [
          {
            instruction: rev === 1 ? "Go to Changi" : "Go to Changi and watch 5 min",
            assignee: "minion:ryzen",
            app_origin: "https://map.example.test",
            goal: "See Changi",
            done_when: "Place readout shows Changi",
            kind: "watch",
            every_s: 30,
            for_min: rev === 1 ? 10 : 5,
          },
        ],
      }),
    };
  };

  const errors: unknown[] = [];
  const h = (await startMissions({
    core: null,
    missionsCore: core,
    stateDir: dir,
    configDir: dir,
    pollMs: 60_000,
    abilitiesTimeoutMs: 20, // the fake minion never answers the skills question; planning must not wait the full default for it
    runTurn: runTurn as never,
    chatApprovals,
    onError: (e) => errors.push(e),
  })) as MissionsHandle;

  try {
    const created = (await h.web.createMission({ text: "track aircraft at Changi", fields: { systems: ["https://map.example.test"] } }, "human:cheng")) as { mission: { mission_id: string } };
    assert.ok(created.mission?.mission_id, "mission created");
    const id = created.mission.mission_id;

    // Wait for async planMission -> postPlan
    for (let i = 0; i < 30; i++) {
      if (chatApprovals.messages().some((m) => m.approval.kind === "plan" && m.approval.mission_id === id)) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const msgs1 = chatApprovals.messages().filter((m) => m.approval.mission_id === id);
    assert.ok(msgs1.length === 1, `expected 1 plan message, got ${msgs1.length}; prompts=${prompts.length} errors=${errors.map(String).join(";")} plan=${JSON.stringify(h.web.getPlan(id))}`);
    assert.equal(msgs1[0]!.approval.state, "pending");
    // R161 (changed on purpose): the card is one short line per step; a watch says how long, the "every 30 s" detail is not in the card
    assert.match(msgs1[0]!.text, /^Step 1: Go to Changi for 10 min$/m);
    assert.doesNotMatch(msgs1[0]!.text, /every 30 s|Done when|Machine:/);

    // Change with owner's words -> re-plans and posts r2
    await chatApprovals.decide(msgs1[0]!.approval.request_id, "change", "cheng", "Watch for 5 minutes instead");
    const msgs2 = chatApprovals.messages().filter((m) => m.approval.mission_id === id);
    assert.equal(msgs2.length, 2);
    assert.equal(msgs2[0]!.approval.state, "changed");
    assert.equal(msgs2[1]!.approval.state, "pending");
    assert.match(msgs2[1]!.text, /for 5 min/);
    assert.match(prompts[1]!, /Watch for 5 minutes instead/);

    // Approve -> starts mission with plan_approved: true
    await chatApprovals.decide(msgs2[1]!.approval.request_id, "approve", "cheng");
    const got = h.web.getPlan(id) as { mission: { state: string } };
    assert.equal(got.mission.state, "running");
    const taskEvents = core.ledger.filter((e) => e.kind === "task_assigned" && e.payload.mission_id === id);
    assert.equal(taskEvents.length, 1);
    const body = JSON.parse(String(taskEvents[0]!.payload.body));
    assert.equal(body.plan_approved, true);

    // Second mission -> Cancel archives it
    const created2 = (await h.web.createMission({ text: "second mission", fields: { systems: ["https://map.example.test"] } }, "human:cheng")) as { mission: { mission_id: string } };
    assert.ok(created2.mission?.mission_id, "second mission created");
    const id2 = created2.mission.mission_id;
    for (let i = 0; i < 30; i++) {
      if (chatApprovals.messages().some((m) => m.approval.kind === "plan" && m.approval.mission_id === id2)) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const m2 = chatApprovals.messages().find((m) => m.approval.mission_id === id2)!;
    await chatApprovals.decide(m2.approval.request_id, "cancel", "cheng");
    const got2 = h.web.getPlan(id2) as { mission: { archived?: boolean } };
    assert.equal(got2.mission.archived, true);
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const MC6_APP1 = "https://osiris.example.test";
const MC6_APP2 = "https://gev.example.test";
const MC6_APPS = [
  { app_id: "osiris", source: "web" as const, origin: MC6_APP1, name: "OSIRIS" },
  { app_id: "gev", source: "web" as const, origin: MC6_APP2, name: "GEV" },
];

const EXPECTED_84_BLOCK = [
  "Plan for MBS to Sentosa route (2 cards, in this order):",
  "1. effibit01 · OSIRIS · Route Marina Bay Sands to Sentosa and report time and distance",
  "   Done when: route shown on the page; minutes and km given; they match the page",
  "2. Ryzen · GEV · Fly to Sentosa and show it in view · waits for card 1",
  "   Done when: Sentosa in view",
].join("\n");

class Mc6FakeCore implements MissionsCorePort {
  ledger: Array<{ seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> }> = [];
  createdTasks: Array<Record<string, unknown>> = [];
  private seq = 0;

  async hello() {
    return { role: "overlord", node_id: "ov-1" };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.status") {
      return {
        node_id: "ov-1",
        nodes: [
          { node_id: "n_eff", name: "trellis-m-effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [MC6_APP1, MC6_APP2] },
          { node_id: "n_ryz", name: "Ryzen", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [MC6_APP1, MC6_APP2] },
        ],
        health: [
          { node_id: "n_eff", state: "online", info: { aux_version: "1.3.0" } },
          { node_id: "n_ryz", state: "online", info: { aux_version: "1.3.0" } },
        ],
      } as T;
    }
    if (method === "fleet.send") return { msg_id: "m-1" } as T;
    if (method === "fleet.tasks.create") {
      const p = params as Record<string, unknown>;
      this.createdTasks.push(p);
      return { task: { task_id: `t-${this.createdTasks.length}` }, created: true } as T;
    }
    if (method === "ledger.append") {
      const events = (params as { events: Array<{ kind: string; payload: Record<string, unknown> }> }).events;
      return (await this.ledgerAppend(events)) as T;
    }
    if (method === "ledger.head") {
      return { seq: this.seq } as T;
    }
    throw new Error(`unexpected ${method}`);
  }
  subscribe() {
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = ++this.seq;
      const ev = { seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> };
      this.ledger.push(ev);
      return { event_id: ev.event_id, seq, hash: "h" };
    });
  }
  async ledgerRead(fromSeq: number) {
    return this.ledger.filter((e) => e.seq >= fromSeq);
  }
  async ledgerReadImported() {
    return [];
  }
}

function twoCardsJson(card1Assignee = "minion:n_eff"): string {
  return JSON.stringify({
    cards: [
      {
        title: "Route Marina Bay Sands to Sentosa and report time and distance",
        objective: "Route MBS to Sentosa.",
        assignee: card1Assignee,
        after: [],
        apps: [{ app_origin: MC6_APP1, where: "either" }],
        criterion_refs: [],
        constraints: [],
        information: { inputs: {}, skills_hint: [], learned: [], owner_notes: [] },
        gates: [
          { id: "g1", says: "route shown on the page", check: "page", expect: ["Sentosa"], required: true },
          { id: "g2", says: "minutes and km given", check: "answer", fields: { minutes: "number" }, required: true },
          { id: "g3", says: "they match the page", check: "page_matches_answer", fields: ["minutes"], required: true },
        ],
        returns: { minutes: "number" },
      },
      {
        title: "Fly to Sentosa and show it in view",
        objective: "Show Sentosa in view.",
        assignee: "minion:n_ryz",
        after: [1],
        apps: [{ app_origin: MC6_APP2, where: "either" }],
        criterion_refs: [],
        constraints: [],
        information: { inputs: {}, skills_hint: [], learned: [], owner_notes: [] },
        gates: [{ id: "g1", says: "Sentosa in view", check: "page", expect: ["Sentosa"], required: true }],
        returns: {},
      },
    ],
  });
}

function stepsJson(): string {
  return JSON.stringify({
    steps: [
      {
        instruction: "Route Marina Bay Sands to Sentosa",
        assignee: "minion:n_eff",
        app_origin: MC6_APP1,
        goal: "See Sentosa route",
        done_when: "Route is shown",
      },
    ],
  });
}

async function waitUntil(fn: () => boolean, what: string, tries = 80): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.fail(`timed out waiting for ${what}`);
}

async function withMc6Overlord(
  defaultMode: "advisor" | "operator" | "supervisor",
  fn: (rig: {
    h: MissionsHandle;
    core: Mc6FakeCore;
    chatApprovals: ReturnType<typeof createChatApprovals>;
    prompts: string[];
    errors: unknown[];
  }) => Promise<void>,
): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `mc6-${defaultMode}-`));
  fs.writeFileSync(path.join(dir, "aux.toml"), `[mission]\ndefault_mode = "${defaultMode}"\n`);
  const core = new Mc6FakeCore();
  const chatApprovals = createChatApprovals({ runApprovals: null, decide: async () => {} });
  const prompts: string[] = [];
  const errors: unknown[] = [];
  const runTurn = async (req: { prompt: string }) => {
    prompts.push(req.prompt);
    if (req.prompt.includes("cut this mission into mission cards")) {
      return { text: twoCardsJson(req.prompt.includes("Use Ryzen for card 1") ? "minion:n_ryz" : "minion:n_eff") };
    }
    return { text: stepsJson() };
  };
  const h = (await startMissions({
    core: null,
    missionsCore: core,
    stateDir: dir,
    configDir: dir,
    pollMs: 60_000,
    abilitiesTimeoutMs: 20,
    runTurn: runTurn as never,
    chatApprovals,
    onError: (e) => errors.push(e),
  })) as MissionsHandle;
  try {
    await fn({ h, core, chatApprovals, prompts, errors });
  } finally {
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("MC6: Apprentice (advisor) cards mission posts one 2-card plan card; startMission asks; Change re-plans; Approve starts with plan_approved; Cancel archives", async () => {
  await withMc6Overlord("advisor", async ({ h, core, chatApprovals, prompts, errors }) => {
    const created = (await h.web!.createMission(
      {
        text: "Route MBS to Sentosa and show it in GEV",
        name: "MBS to Sentosa route",
        fields: { plan_style: "cards", apps: MC6_APPS } as never,
      },
      "human:cheng",
    )) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;

    await waitUntil(
      () => chatApprovals.messages().some((m) => m.approval.kind === "plan" && m.approval.mission_id === id),
      `plan card for ${id}; errors=${errors.map(String).join(";")}`,
    );
    const msgs1 = chatApprovals.messages().filter((m) => m.approval.mission_id === id);
    assert.equal(msgs1.length, 1);
    const card = msgs1[0]!;
    assert.equal(card.approval.state, "pending");
    assert.ok(card.text.includes(EXPECTED_84_BLOCK), `expected design 8.4 block in:\n${card.text}`);

    const asked = await h.web!.startMission(id, "human:cheng");
    assert.deepEqual(asked, { mission_id: id, state: "planned", task_ids: [], awaiting_plan_approval: true });

    await chatApprovals.decide(card.approval.request_id, "change", "cheng", "Use Ryzen for card 1");
    await waitUntil(
      () => chatApprovals.messages().filter((m) => m.approval.kind === "plan" && m.approval.mission_id === id).length === 2,
      "r2 plan card",
    );
    const msgs2 = chatApprovals.messages().filter((m) => m.approval.mission_id === id);
    assert.equal(msgs2[0]!.approval.state, "changed");
    const r2 = msgs2[1]!;
    assert.equal(r2.approval.state, "pending");
    assert.match(prompts[1]!, /Use Ryzen for card 1/);

    await chatApprovals.decide(r2.approval.request_id, "approve", "cheng");
    const got = h.web!.getPlan(id) as { mission: { state: string } };
    assert.equal(got.mission.state, "running");
    const taskEvents = core.ledger.filter((e) => e.kind === "task_assigned" && e.payload.mission_id === id);
    assert.equal(taskEvents.length, 2);
    for (const ev of taskEvents) {
      const body = JSON.parse(String(ev.payload.body));
      assert.equal(body.plan_approved, true);
      assert.equal(body.card.plan_approved, true);
    }

    const created2 = (await h.web!.createMission(
      {
        text: "Second cards mission",
        name: "MBS to Sentosa route",
        fields: { plan_style: "cards", apps: MC6_APPS } as never,
      },
      "human:cheng",
    )) as { mission: { mission_id: string } };
    const id2 = created2.mission.mission_id;
    await waitUntil(
      () => chatApprovals.messages().some((m) => m.approval.kind === "plan" && m.approval.mission_id === id2),
      "second plan card",
    );
    const m2 = chatApprovals.messages().find((m) => m.approval.mission_id === id2)!;
    await chatApprovals.decide(m2.approval.request_id, "cancel", "cheng");
    const got2 = h.web!.getPlan(id2) as { mission: { archived?: boolean } };
    assert.equal(got2.mission.archived, true);
    assert.deepEqual(errors, []);
  });
});

test("MC6: Operator and Supervisor cards missions start at once with no plan card, including startMission; steps missions keep plan card in every mode", async () => {
  for (const mode of ["operator", "supervisor"] as const) {
    await withMc6Overlord(mode, async ({ h, core, chatApprovals, errors }) => {
      const created = (await h.web!.createMission(
        {
          text: "Route MBS to Sentosa and show it in GEV",
          name: "MBS to Sentosa route",
          fields: { plan_style: "cards", apps: MC6_APPS } as never,
        },
        "human:cheng",
      )) as { mission: { mission_id: string } };
      const id = created.mission.mission_id;

      await waitUntil(
        () => (h.web!.getPlan(id) as { mission: { state: string } } | null)?.mission.state === "running",
        `${mode} cards mission running; errors=${errors.map(String).join(";")}`,
      );
      assert.deepEqual(chatApprovals.messages().filter((m) => m.approval.mission_id === id), []);
      const taskEvents = core.ledger.filter((e) => e.kind === "task_assigned" && e.payload.mission_id === id);
      assert.equal(taskEvents.length, 2);
      for (const ev of taskEvents) {
        const body = JSON.parse(String(ev.payload.body));
        assert.notEqual(body.plan_approved, true);
        assert.equal(body.card.plan_approved, false);
      }
      assert.deepEqual(errors, []);
    });

    // Also verify startMission on a planned Operator/Supervisor cards mission starts immediately without a plan card.
    await withMc6Overlord("advisor", async ({ h, chatApprovals, errors }) => {
      const created2 = (await h.web!.createMission(
        {
          text: "Route MBS to Sentosa and show it in GEV",
          name: "MBS to Sentosa route",
          fields: { plan_style: "cards", apps: MC6_APPS } as never,
        },
        "human:cheng",
      )) as { mission: { mission_id: string } };
      const id2 = created2.mission.mission_id;
      await waitUntil(
        () => chatApprovals.messages().some((m) => m.approval.kind === "plan" && m.approval.mission_id === id2),
        `advisor plan card for ${id2}`,
      );
      assert.equal((h.web!.getPlan(id2) as { mission: { state: string } }).mission.state, "planned");
      await (h.web as any).trust.mode.modes.set({ mission_id: id2, mode });

      const started = await h.web!.startMission(id2, "human:cheng");
      assert.equal(started.state, "running");
      assert.notEqual(started.awaiting_plan_approval, true);
      assert.equal((h.web!.getPlan(id2) as { mission: { state: string } }).mission.state, "running");
      assert.equal(chatApprovals.messages().filter((m) => m.approval.mission_id === id2).length, 1);
      assert.deepEqual(errors, []);
    });
  }

  for (const mode of ["advisor", "operator", "supervisor"] as const) {
    await withMc6Overlord(mode, async ({ h, chatApprovals, errors }) => {
      const created = (await h.web!.createMission(
        {
          text: "Route Marina Bay Sands to Sentosa",
          name: "MBS to Sentosa route",
          fields: { apps: MC6_APPS },
        },
        "human:cheng",
      )) as { mission: { mission_id: string } };
      const id = created.mission.mission_id;

      await waitUntil(
        () => chatApprovals.messages().some((m) => m.approval.kind === "plan" && m.approval.mission_id === id),
        `${mode} steps plan card; errors=${errors.map(String).join(";")}`,
      );
      assert.equal((h.web!.getPlan(id) as { mission: { state: string } }).mission.state, "planned");
      const asked = await h.web!.startMission(id, "human:cheng");
      assert.equal(asked.awaiting_plan_approval, true);
      assert.equal(asked.state, "planned");
      assert.deepEqual(errors, []);
    });
  }
});
