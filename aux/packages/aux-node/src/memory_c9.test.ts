// v1.1.0 C9 (docs/78-v110-design.md 1 M1, 6.4, 6.5, 6.9 'C9'): owner edits through the agent in chat, end to end on the real
// paths: the chat tools from @trellis/tools' default registry (the registry loop.ts builds) -> ToolCore.busRequest -> the bus
// handlers registerMemoryBusHandlers puts on an agent's peer -> MemoryService (real node.db, real projection, the fake in-memory
// ledger of memory/src/testdata/helpers.ts). The queued owner change runs through the background agent's JOB_RUNNERS. The Memory
// page's GET routes are fetched over real 127.0.0.1 servers on the minion (startMinionPages) and the overlord (startMissions).
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { fixture, type FakeLedger } from "../../memory/src/testdata/helpers.ts";
import { Notes } from "@trellis/skills";
import { createDefaultRegistry, type ToolContext } from "../../tools/src/index.ts";
import { JOB_RUNNERS, type JobEnv } from "../../agent-runtime/src/background/jobs.ts";
import { setNodeMemoryView } from "../../mission/src/memory/memory_http.ts";
import { attachBackground, nodeBackground, resetNodeBackground } from "./background.ts";
import { BUS_EXTENSION_METHODS } from "./agents.ts";
import { MEMORY_BUS_METHODS, MemoryService, registerMemoryBusHandlers } from "./memory.ts";
import { startMinionPages } from "./minion_pages.ts";
import type { FleetDelivery } from "./fleet.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

async function open(t: Parameters<typeof fixture>[0]) {
  const { ledger, dir } = await fixture(t, { vectors: false });
  ledger.clock = Date.parse("2026-12-09T10:00:00.000Z");
  const homes = path.join(dir, "homes");
  const mem = await MemoryService.open({
    stateDir: path.join(dir, "state"),
    embedder: "off",
    read: ledger.read,
    append: ledger.append,
    agentHome: (a) => path.join(homes, a),
    now: () => ledger.clock,
  });
  t.after(async () => {
    await mem.close();
    resetNodeBackground();
    setNodeMemoryView(null);
  });
  return { ledger, mem, homes, dir };
}

/** The bus as one agent's peer serves it: the handlers registerMemoryBusHandlers registers (what AgentManager calls on bus.hello). */
function peerBus(svc: MemoryService, agent: string, seen?: Array<{ method: string; answer?: unknown }>): (method: string, params: unknown) => Promise<unknown> {
  const handlers = new Map<string, (p: unknown) => unknown>();
  registerMemoryBusHandlers({ handle: (m: string, fn: (p: unknown) => unknown) => void handlers.set(m, fn) } as never, agent, svc);
  return async (method, params) => {
    const h = handlers.get(method);
    if (!h) throw Object.assign(new Error(`${method}: not served`), { code: "E_NOT_FOUND" });
    const answer = await h(params);
    seen?.push({ method, answer });
    return answer;
  };
}

/** One chat turn's tool context for `agent` (loop.ts toolCtx: core.busRequest = the agent's bus peer). */
function chatCtx(svc: MemoryService, agent: string, sessionId = "s-chat"): ToolContext & { toolCallId: string } {
  const bus = peerBus(svc, agent);
  return { agentId: agent, sessionId, turnId: "t-chat", workspace: os.tmpdir(), toolCallId: "call-1", core: { busRequest: (m, p) => bus(m, p) } };
}

const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("");

async function remembered(ledger: FakeLedger, mem: MemoryService, said: string, fact: string) {
  const src = ledger.userMsg(said, { agent_id: "overlord", session_id: "s1" });
  const r = await mem.remember("overlord", { text: fact, session_id: "s1", source_event_ids: [src.event_id] });
  await mem.sync();
  return { src, item: r.item_id };
}

test("registration: the C9 methods are memory-bus methods on every agent's peer (not bus extensions); the job kinds are runners", () => {
  for (const m of ["memory.forget", "memory.edit", "memory.manage", "skill.health", "memory.owner_change"]) {
    assert.ok((MEMORY_BUS_METHODS as readonly string[]).includes(m), m);
    assert.ok(!(BUS_EXTENSION_METHODS as readonly string[]).includes(m), `${m} is not listed twice (the extension loop would shadow it)`);
  }
  assert.equal(typeof JOB_RUNNERS.owner_change, "function");
  assert.equal(typeof JOB_RUNNERS.health_rollback, "function", "C14's runner is a default job kind too");
  const reg = createDefaultRegistry();
  assert.equal(reg.get("memory_manage")?.toolset, "memory");
  assert.equal(reg.get("skill_health")?.toolset, "memory");
});

test("edit then forget through memory_manage in a chat turn: recall returns the new text, never the old; then nothing; the ledger keeps the source", async (t) => {
  const { ledger, mem } = await open(t);
  const { src, item } = await remembered(ledger, mem, "I deploy with pnpm, remember that", "Owner deploys with pnpm.");
  const reg = createDefaultRegistry();
  const ctx = chatCtx(mem, "overlord");

  // the owner asked to see what is remembered; the ref comes from the list
  const listed = await reg.runTool("memory_manage", { action: "list" }, ctx);
  assert.match(text(listed), new RegExp(`item:${item}: Owner deploys with pnpm\\.`));

  const edited = await reg.runTool("memory_manage", { action: "edit", ref: `item:${item}`, text: "Owner deploys with bun." }, ctx);
  assert.equal(edited.isError, undefined, text(edited));
  const newId = (edited.details as { data?: { item_id?: string } }).data?.item_id;
  assert.ok(newId && newId !== item);
  await mem.sync();
  const hits = (await mem.recall("overlord", { query: "deploys", sources: ["item"] })).hits;
  assert.deepEqual(hits.map((h) => h.text), ["Owner deploys with bun."], "the new text, never the old");
  const writes = ledger.events.filter((e) => e.kind === "memory_write");
  assert.deepEqual(writes.map((e) => (e.payload as { op: string }).op), ["add", "add", "close"], "one supersede write: the new item and the old one closed");
  assert.equal((writes[2]!.payload as { superseded_by?: string }).superseded_by, newId);
  assert.deepEqual((writes[1]!.payload as { source_event_ids: string[] }).source_event_ids, [src.event_id], "the new item keeps the source");

  const forgot = await reg.runTool("memory_manage", { action: "forget", ref: `item:${newId}` }, ctx);
  assert.match(text(forgot), /no longer used.*record of the chat it came from is kept/);
  await mem.sync();
  assert.equal((await mem.recall("overlord", { query: "deploys", sources: ["item"] })).hits.length, 0, "0 hits after forget");
  assert.ok(ledger.events.some((e) => e.event_id === src.event_id), "the ledger still holds the owner's message");
  assert.ok(ledger.events.some((e) => e.kind === "memory_write" && (e.payload as { text?: string }).text === "Owner deploys with pnpm."), "and the old text's record");
  // the page lists the closed item with its source head when asked for closed ones
  const rows = await mem.readView().items({ agent: "overlord", include_closed: true });
  const old = rows.find((r) => r.ref === `item:${item}`)!;
  assert.equal(old.state, "closed");
  assert.match(old.source, /you said.*I deploy with pnpm, remember that/);
});

test("a note entry is edited by its fingerprint after another entry was removed first (the stale index case)", async (t) => {
  const { ledger, mem, homes } = await open(t);
  const home = path.join(homes, "overlord");
  const notes = new Notes({ home, append: async () => undefined });
  for (const e of ["Owner likes short answers.", "The server is effi01.", "Deploys run at night."]) await notes.apply({ action: "add", file: "memory", text: e });
  const reg = createDefaultRegistry();
  const ctx = chatCtx(mem, "overlord");
  const listed = await reg.runTool("memory_manage", { action: "list" }, ctx);
  const ref = /note:overlord:memory:2:[0-9a-f]{12}/.exec(text(listed))?.[0];
  assert.ok(ref, text(listed));
  // the agent removed the first entry after the owner read the list: index 2 now points past the end
  await notes.apply({ action: "remove", file: "memory", old_text: "Owner likes short answers." });
  const r = await reg.runTool("memory_manage", { action: "edit", ref, text: "Deploys run at 02:00." }, ctx);
  assert.equal(r.isError, undefined, text(r));
  assert.deepEqual((await notes.read("memory")).split(/\n§\n/).map((s) => s.trim()), ["The server is effi01.", "Deploys run at 02:00."]);
  assert.ok(ledger.events.some((e) => e.agent_id === "overlord" && JSON.stringify(e.payload).includes("Deploys run at 02:00.")), "the notes op is ledgered as the agent's");
  // the same ref again: its text is gone, so it is stale (never "whatever is at index 2 now")
  const again = await reg.runTool("memory_manage", { action: "forget", ref }, ctx);
  assert.equal(again.isError, true);
  assert.match(text(again), /not there any more/);
});

test("a skill restore asked in chat is queued; while the skill is in use it waits, and it is applied after", async (t) => {
  const { ledger, mem, homes } = await open(t);
  const skillsDir = path.join(homes, "overlord", "skills");
  const archived = path.join(skillsDir, ".archive", "deploy-20261208T100000Z");
  fs.mkdirSync(archived, { recursive: true });
  fs.writeFileSync(path.join(archived, "SKILL.md"), "---\nname: deploy\ndescription: Deploy the site.\n---\nRun the deploy script.\n");
  attachBackground({ db: () => mem.db, sync: () => mem.sync(), append: ledger.append as never });

  const reg = createDefaultRegistry();
  const ctx = chatCtx(mem, "overlord");
  const asked = await reg.runTool("memory_manage", { action: "restore", ref: "skill:deploy" }, ctx);
  assert.equal(asked.isError, undefined, text(asked));
  assert.match(text(asked), /I will do it as soon as deploy is not in use; you will see it under Changes made in the background/);
  const job = ledger.events.find((e) => e.kind === "bg_job")!;
  assert.deepEqual({ kind: (job.payload as { kind: string }).kind, for_agent: (job.payload as { for_agent?: string }).for_agent, ref: (job.payload as { ref: string }).ref }, { kind: "owner_change", for_agent: "overlord", ref: "skill:deploy restore" });
  assert.ok(!fs.existsSync(path.join(skillsDir, "deploy")), "nothing changed in the turn");

  // a run of the skill is in flight (design 6.4 inUse); the background agent picks the job up
  let busy = true;
  const off = nodeBackground().gate.addInUse((ref) => busy && ref === "skill:deploy");
  t.after(off);
  const answers: Array<{ method: string; answer?: unknown }> = [];
  const bg = peerBus(mem, "background", answers);
  const env = { bus: { request: async (m: string, p: unknown) => {
    const a = await bg(m, p);
    if (m === "memory.owner_change") busy = false; // the run ends after the first answer
    return a;
  } } } as unknown as JobEnv;
  const res = await JOB_RUNNERS.owner_change!(env, {
    job: { job_id: (job.payload as { job_id: string }).job_id, kind: "owner_change", for_agent: "overlord", ref: "skill:deploy restore", attempt: 1 },
    signal: new AbortController().signal,
    usage: async () => undefined,
    touch: () => undefined,
  });
  assert.deepEqual(answers.map((a) => (a.answer as { status: string }).status), ["waiting", "applied"], "it waited while in use, then applied");
  assert.equal(res.status, "done");
  assert.deepEqual(res.changes, ["restored skill deploy from the archive"]);
  assert.ok(fs.existsSync(path.join(skillsDir, "deploy", "SKILL.md")), "back out of .archive");
  const w = ledger.events.find((e) => e.kind === "skill_write")!;
  assert.equal(w.agent_id, "overlord");
  assert.deepEqual([(w.payload as { op: string }).op, (w.payload as { by?: string }).by], ["create", "background"]);
  // a chat agent may not apply owner changes itself
  await assert.rejects(() => mem.ownerChange("overlord", { ref: "skill:deploy retire" }), (e: Error & { code?: string }) => e.code === "E_FORBIDDEN");
});

test("skill_health try_again is one skill_hold_lifted event in the turn; status reads the run record", async (t) => {
  const { ledger, mem } = await open(t);
  mem.db.stmt("INSERT INTO skill_health (skill, state, runs, good_runs, bad_runs, held_since, hold_fp, updated_at) VALUES ('deploy', 'failing', 5, 3, 2, '2026-12-09T09:00:00.000Z', 'fp1', '2026-12-09T09:00:00.000Z')").run();
  const reg = createDefaultRegistry();
  const ctx = chatCtx(mem, "overlord");
  assert.match(text(await reg.runTool("skill_health", { action: "status", skill: "deploy" }, ctx)), /deploy: failing, 3 of 5 runs worked.*on hold/);
  const before = ledger.events.length;
  const lifted = await reg.runTool("skill_health", { action: "try_again", skill: "deploy" }, ctx);
  assert.match(text(lifted), /hold on deploy is lifted/);
  const added = ledger.events.slice(before);
  assert.deepEqual(added.map((e) => e.kind), ["skill_hold_lifted"]);
  assert.deepEqual(added[0]!.payload, { skill: "deploy", reason: "owner_try_again", fp: "fp1", by: "owner" });
  await mem.sync();
  assert.equal((mem.db.stmt("SELECT held_since FROM skill_health WHERE skill = 'deploy'").get() as { held_since: string | null }).held_since, null);
});

const SECRET = "ghp_" + "Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4J3i2";

test("the minion mounts the same GET routes; no POST route exists; source text is masked", async (t) => {
  const { ledger, mem } = await open(t);
  const { item } = await remembered(ledger, mem, `use the token ${SECRET} for git`, "Git pushes use a token from the vault.");
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "c9-minion-"));
  const h = await startMinionPages({ stateDir, port: 0, join: async () => ({ state: "joined" }), login: () => "sam" } as never);
  t.after(async () => {
    await h.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${h.port}/mission/api/memory`;
  const r = await fetch(`${base}/items?agent=overlord`);
  assert.equal(r.status, 200);
  const raw = await r.text();
  assert.ok(!raw.includes(SECRET), "masked before it leaves the machine");
  const rows = (JSON.parse(raw) as { items: Array<{ ref: string; source: string }> }).items;
  assert.equal(rows[0]!.ref, `item:${item}`);
  assert.match(rows[0]!.source, /you said.*\[REDACTED\]/);
  for (const list of ["notes", "skills", "changes"]) assert.equal((await fetch(`${base}/${list}?agent=overlord`)).status, 200, list);
  for (const p of ["/items", "/delete", "/edit", "/restore"]) {
    const w = await fetch(`${base}${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ref: `item:${item}` }) });
    assert.equal(w.status, 405, `POST ${p}`);
  }
  await mem.sync();
  assert.equal((await mem.recall("overlord", { query: "vault", sources: ["item"] })).hits.length, 1, "a refused POST changed nothing");
});

class FakeCore implements MissionsCorePort {
  ledger: Array<{ seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> }> = [];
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
  subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) {
    return () => undefined;
  }
  async reply() {}
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      this.ledger.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: "2026-12-09T03:00:00Z", payload: (e.payload ?? {}) as Record<string, unknown> });
      return { event_id: `ev-${seq}`, seq };
    });
  }
  async ledgerRead(from: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from).slice(0, limit);
  }
}

test("the overlord mounts the same GET routes in its missions http() chain; POST answers 405", async (t) => {
  const { ledger, mem } = await open(t);
  const { item } = await remembered(ledger, mem, "the overlord plans at night", "Plans run at night.");
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "c9-overlord-"));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "c9-overlord-cfg-"));
  const h = (await startMissions({
    core: null,
    missionsCore: new FakeCore(),
    stateDir,
    configDir,
    pollMs: 60_000,
    appHost: { open: async () => ({ pane_id: "p1" }), close: async () => {} } as never,
    onError: () => undefined,
  })) as MissionsHandle;
  assert.ok(h?.http);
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
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mission/api/memory`;
  const body = (await (await fetch(`${base}/items?agent=overlord`)).json()) as { items: Array<{ ref: string }> };
  assert.deepEqual(body.items.map((r) => r.ref), [`item:${item}`]);
  assert.equal((await fetch(`${base}/items`, { method: "POST", body: "{}" })).status, 405);
});
