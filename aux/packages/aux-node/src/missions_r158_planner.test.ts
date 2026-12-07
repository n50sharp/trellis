// R158 on the overlord (missions.ts startOverlord): a remote minion's task.progress envelope whose chat line carries step_try reaches the
// planner journal in <stateDir>/planner (once, however often it is delivered), and the owner reads and edits the lessons through the
// overlord's own http (GET/POST /mission/api/planner/lessons*). Real startMissions on a temp state dir; a fake core at the edge (the
// harness of missions_report.test.ts); a real 127.0.0.1 server in front of handle.http.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { PlanJournalStore } from "../../mission/src/learn/plan_journal.ts";
import { APP, APP_FOLDER, APP_NAME, LIVE, LIVE_PAGE_76, SEARCH, SEARCH_PAGE, SEARCH_SAID } from "../../mission/src/learn/r158_changi.test-util.ts";
import type { FleetDelivery } from "./fleet.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

interface Ev {
  seq: number;
  event_id: string;
  kind: string;
  ts: string;
  payload: Record<string, unknown>;
}

class FakeCore implements MissionsCorePort {
  ledger: Ev[] = [];
  subscribers: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  readonly role = "overlord";
  readonly nodeId = "overlord-1";
  async hello() {
    return { role: this.role, node_id: this.nodeId };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.send") return { msg_id: "msg-1" } as T;
    if (method === "fleet.status") return { node_id: this.nodeId, nodes: [] } as T;
    if (method === "ledger.append") return (await this.ledgerAppend((params as { events: Array<{ kind: string; payload: Record<string, unknown> }> }).events)) as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) {
    const sub = { kinds, cb };
    this.subscribers.push(sub);
    return () => {
      const i = this.subscribers.indexOf(sub);
      if (i >= 0) this.subscribers.splice(i, 1);
    };
  }
  emit(d: FleetDelivery) {
    for (const sub of [...this.subscribers]) if (sub.kinds.includes(d.envelope.kind)) sub.cb(d);
  }
  async reply() {}
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      this.ledger.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: "2026-12-07T03:00:00Z", payload: (e.payload ?? {}) as Record<string, unknown> });
      return { event_id: `ev-${seq}`, seq };
    });
  }
  async ledgerRead(from: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from).slice(0, limit);
  }
}

/** effibit01's paused question on run 3 step 3, as its runner sends it (run.ts #pause with step_try). */
const progress = (seq: number, extra: Record<string, unknown> = {}): FleetDelivery =>
  ({
    from: "n_eff",
    envelope: {
      kind: "task.progress",
      sender: "n_eff",
      payload: {
        task_id: "t-run3",
        run_id: "run-3",
        mission_id: "m-run3",
        text: "I stopped at step 3 of 5: ...",
        step_try: {
          step: 3,
          seq,
          app: APP,
          app_name: APP_NAME,
          instruction: SEARCH.instruction,
          goal: SEARCH.goal,
          done_when: SEARCH.done_when,
          way: { kind: "agent" },
          used: "agent",
          tried: ["agent"],
          outcome: "refused",
          evidence: "the page does not name Changi Airport",
          page: SEARCH_PAGE,
          said: SEARCH_SAID,
        },
        ...extra,
      },
    },
  }) as unknown as FleetDelivery;

test("R158: a remote minion's step_try reaches the overlord's planner journal once, and the owner reads and edits it over the overlord's http", async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "r158-overlord-"));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "r158-overlord-cfg-"));
  const core = new FakeCore();
  const errors: unknown[] = [];
  const h = (await startMissions({
    core: null,
    missionsCore: core,
    stateDir,
    configDir,
    pollMs: 60_000,
    appHost: { open: async () => ({ pane_id: "p1" }), close: async () => {} } as never,
    onError: (e: unknown) => void errors.push(e),
  })) as MissionsHandle;
  assert.ok(h?.http, "the overlord serves http");
  const srv = http.createServer((req, res) => {
    void h.http!(req, res).then((done) => {
      if (!done) res.writeHead(418).end();
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  t.after(async () => {
    srv.closeAllConnections();
    srv.close();
    await h.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mission/api/planner/lessons`;
  const call = async (method: string, p = "", body?: unknown) => {
    const r = await fetch(`${base}${p}`, { method, headers: { "trellis-login": "owner" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json()) as Record<string, any> };
  };

  // nothing learned yet
  const empty = await call("GET");
  assert.equal(empty.status, 200, JSON.stringify(empty.body));
  assert.deepEqual(empty.body.apps, []);

  // the paused question arrives over the fleet bus, twice (a redelivery), then the second refusal of the same step
  core.emit(progress(1));
  core.emit(progress(1));
  core.emit(progress(2));
  // a plain progress line (no step_try) adds nothing
  core.emit(({ from: "n_eff", envelope: { kind: "task.progress", sender: "n_eff", payload: { task_id: "t-run3", mission_id: "m-run3", text: "Step 4 of 5: ..." } } }) as unknown as FleetDelivery);

  const journal = new PlanJournalStore(path.join(stateDir, "planner")).read(APP);
  assert.equal(journal.entries.length, 2, "the redelivered try counts once");
  assert.ok(fs.existsSync(path.join(stateDir, "planner", APP_FOLDER, "SKILL.md")));
  assert.ok(!fs.existsSync(path.join(stateDir, "skills", APP_FOLDER)), "not in the skills folder");

  const got = await call("GET");
  assert.equal(got.status, 200);
  assert.equal(got.body.apps.length, 1);
  assert.equal(got.body.apps[0].app, APP);
  assert.equal(got.body.apps[0].app_name, APP_NAME);
  const lessons = got.body.apps[0].lessons as Array<{ id: string; kind: string; text: string; refused?: number }>;
  const words = lessons.find((l) => l.kind === "words")!;
  assert.equal(words.refused, 2);
  assert.equal(words.text, 'the app did not show "Changi", "Airport" for "the map flies to Singapore Changi Airport" (refused 2 times); it showed: text "1.35N 103.99E"; text "Serangoon, Singapore"');

  // the owner: "This was done" on it, then Delete the agent's failed way
  const acc = await call("POST", "/accept", { app: APP, id: words.id });
  assert.equal(acc.status, 200, JSON.stringify(acc.body));
  const way = lessons.find((l) => l.kind === "way")!;
  const del = await call("POST", "/delete", { app: APP, id: way.id });
  assert.equal(del.status, 200, JSON.stringify(del.body));
  const after = (await call("GET")).body.apps[0].lessons as Array<{ id: string; kind: string; accepted?: string }>;
  assert.deepEqual(after.map((l) => [l.id, l.accepted]), [[words.id, "owner"]]);
  // the planner's learned state for a step like this one is now there for the next plan's steps
  assert.equal(new PlanJournalStore(path.join(stateDir, "planner")).learnedShows(APP, SEARCH).length, 1);

  // a remote Live Flights refusal of another mission lands in the same app's journal
  core.emit(progress(1, { task_id: "t-run1", mission_id: "m-run1", step_try: { step: 3, seq: 1, app: APP, instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when, way: { kind: "agent" }, used: "agent", tried: ["agent"], outcome: "refused", evidence: "no ON", page: LIVE_PAGE_76 } }));
  assert.ok(((await call("GET")).body.apps[0].lessons as Array<{ text: string }>).some((l) => l.text.includes('did not show "ON"')));

  // clearing needs the exact words
  assert.equal((await call("POST", "/clear", { confirm: "yes" })).status, 400);
  const cleared = await call("POST", "/clear", { confirm: "delete all planner lessons" });
  assert.equal(cleared.status, 200);
  assert.deepEqual((await call("GET")).body.apps[0].lessons, []);
  assert.ok(!errors.some((e) => /plan_journal/.test(String((e as Error)?.stack ?? e))), errors.map((e) => String((e as Error)?.stack ?? e)).join("\n"));
});
