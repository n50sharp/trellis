// v1.1.0 C8 (docs/78-v110-design.md 1 M4 "Profile data / hooks / migration", 2 C8, 6.9 C8): one owner profile per machine.
// Real files in temp dirs; the ledger is a recording append (the core is a process edge).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Notes, type UserWriteFn } from "@trellis/skills";
import {
  BACKUP_NAME,
  OwnerProfile,
  mergeUserCopies,
  mirrorOwnerProfile,
  orderAgents,
  ownerProfilePath,
  profileCopies,
  profileMerged,
  profileStatus,
  type OwnerAppend,
} from "./owner_profile.ts";
import { startSkillsSync } from "./skills_home.ts";
import { CoreClient } from "@trellis/aux-sdk";
import { AgentManager, BUS_EXTENSION_METHODS } from "./agents.ts";
import { helloAgent, startFakeCore, writeConfig, type FakeAgentCtx } from "./testutil.ts";

type Ev = Parameters<OwnerAppend>[0][number];

function setup(agents: Record<string, string | null>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-c8-"));
  const stateDir = path.join(root, "state");
  const homesDir = path.join(root, "agents");
  fs.mkdirSync(stateDir, { recursive: true });
  for (const [agent, text] of Object.entries(agents)) {
    fs.mkdirSync(path.join(homesDir, agent, "notes"), { recursive: true });
    if (text !== null) fs.writeFileSync(path.join(homesDir, agent, "notes", "USER.md"), text);
  }
  const events: Ev[] = [];
  const append: OwnerAppend = async (evs) => {
    events.push(...evs);
  };
  const userFile = (agent: string) => path.join(homesDir, agent, "notes", "USER.md");
  return { root, stateDir, homesDir, events, append, userFile, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const now = () => new Date("2026-12-09T12:00:00.000Z");

test("C8: three homes with overlapping USER.md merge to one file; exact duplicates gone; backups written; one memory_write", async () => {
  const t = setup({
    "mission-shop": "Owner is in Paris.\n§\nOwner wants plain words.\n",
    zeta: "Zeta only fact.\n",
    overlord: "Owner is Cheng.\n§\nOwner wants plain words.\n",
    "overlord-assist": "﻿Owner is Cheng.  \r\n§\r\nAssist knows the shop.\r\n",
    empty: null,
  });
  try {
    const before = profileCopies(t.stateDir, t.homesDir);
    console.log(`MEMEVAL m4_profile_copies=${before}`);
    assert.equal(before, 4);
    assert.equal(profileMerged(t.stateDir), false);
    const originals = Object.fromEntries(["overlord", "overlord-assist", "mission-shop", "zeta"].map((a) => [a, fs.readFileSync(t.userFile(a), "utf8")]));

    const r = await mergeUserCopies({ stateDir: t.stateDir, homesDir: t.homesDir, append: t.append, now });
    assert.equal(r.status, "merged");
    assert.equal(r.copies, 4);
    assert.equal(r.duplicates, 2);
    assert.equal(r.over_budget, false);
    assert.deepEqual(r.agents, ["overlord", "overlord-assist", "mission-shop", "zeta"]);
    // order: overlord, assist, mission, rest; first spelling kept
    assert.equal(
      fs.readFileSync(ownerProfilePath(t.stateDir), "utf8"),
      "Owner is Cheng.\n§\nOwner wants plain words.\n§\nAssist knows the shop.\n§\nOwner is in Paris.\n§\nZeta only fact.\n",
    );
    for (const [a, text] of Object.entries(originals)) assert.equal(fs.readFileSync(path.join(t.homesDir, a, "notes", BACKUP_NAME), "utf8"), text, `backup of ${a}`);
    assert.equal(fs.existsSync(path.join(t.homesDir, "empty", "notes", BACKUP_NAME)), false);
    assert.equal(t.events.length, 1);
    const ev = t.events[0]!;
    assert.equal(ev.kind, "memory_write");
    assert.equal(ev.agent_id, "background");
    const p = ev.payload as Record<string, unknown>;
    assert.equal(p.item_id, "notes:user");
    assert.equal(p.scope, "node");
    assert.equal(p.by, "background");
    assert.deepEqual(p.merged_from, ["overlord", "overlord-assist", "mission-shop", "zeta"]);
    // every home now holds the read-only mirror of the one file
    for (const a of ["overlord", "overlord-assist", "mission-shop", "zeta", "empty"]) assert.equal(fs.readFileSync(t.userFile(a), "utf8"), fs.readFileSync(ownerProfilePath(t.stateDir), "utf8"), `mirror in ${a}`);

    const after = profileCopies(t.stateDir, t.homesDir);
    console.log(`MEMEVAL m4_profile_copies=${after}`);
    assert.equal(after, 1);
    // safe to repeat: the second run changes nothing and ledgers nothing
    const again = await mergeUserCopies({ stateDir: t.stateDir, homesDir: t.homesDir, append: t.append, now });
    assert.equal(again.status, "already");
    assert.equal(t.events.length, 1);
  } finally {
    t.done();
  }
});

test("C8: over budget keeps every entry and flags it; nothing is cut", async () => {
  const t = setup({ overlord: "A".repeat(40) + "\n", "overlord-assist": "B".repeat(40) + "\n" });
  try {
    const r = await mergeUserCopies({ stateDir: t.stateDir, homesDir: t.homesDir, append: t.append, now, limit: 50 });
    assert.equal(r.over_budget, true);
    assert.equal(r.chars, 83);
    assert.equal(fs.readFileSync(ownerProfilePath(t.stateDir), "utf8"), `${"A".repeat(40)}\n§\n${"B".repeat(40)}\n`);
    assert.equal((t.events[0]!.payload as Record<string, unknown>).over_budget, true);
    const st = profileStatus(t.stateDir, 50);
    assert.equal(st.merged, true);
    assert.equal(st.over_budget, true);
    assert.match(st.flag ?? "", /over budget, please trim/);
  } finally {
    t.done();
  }
});

test("C8: agent A's notes user add shows in agent B's next session; B's frozen snapshot is unchanged mid-session", async () => {
  const t = setup({ overlord: "Owner is Cheng.\n", worker: "Owner is Cheng.\n" });
  try {
    const svc = new OwnerProfile({ stateDir: t.stateDir, homesDir: t.homesDir, append: t.append, now });
    // before the merge: the node answers local, the agent keeps its own copy
    assert.deepEqual(await svc.apply("overlord", { action: "add", text: "x" }), { local: true });
    await svc.migrate("background", {});
    const userWrite = (agent: string): UserWriteFn => async (a) => {
      const r = await svc.apply(agent, a);
      return "local" in r ? null : r;
    };
    const home = (a: string) => path.join(t.homesDir, a);
    const a = new Notes({ home: home("overlord"), append: async () => assert.fail("agent A must not ledger a user write itself"), userWrite: userWrite("overlord") });
    const b = new Notes({ home: home("worker"), append: async () => undefined, userWrite: userWrite("worker") });
    const bOld = await b.snapshot("b-session-1");
    assert.equal(bOld.user, "Owner is Cheng.");

    const res = await a.apply({ action: "add", file: "user", text: "Owner prefers tea." });
    assert.equal(res.changed, true);
    await svc.settled();
    assert.equal(fs.readFileSync(ownerProfilePath(t.stateDir), "utf8"), "Owner is Cheng.\n§\nOwner prefers tea.\n");
    assert.equal(fs.readFileSync(t.userFile("worker"), "utf8"), "Owner is Cheng.\n§\nOwner prefers tea.\n");
    const ev = t.events.at(-1)!;
    assert.equal(ev.kind, "memory_write");
    assert.equal(ev.agent_id, "overlord");
    assert.equal((ev.payload as Record<string, unknown>).item_id, "notes:user");

    assert.equal((await b.snapshot("b-session-1")).block, bOld.block, "frozen snapshot unchanged mid-session");
    assert.equal((await b.snapshot("b-session-2")).user, "Owner is Cheng.\n§\nOwner prefers tea.");

    // the same Notes rules on the node file: unknown old_text is refused with its code
    await assert.rejects(b.apply({ action: "remove", file: "user", old_text: "nothing like this" }), (e: { code?: string }) => e.code === "E_NOT_FOUND");
    // only the background agent may act for another agent
    await assert.rejects(svc.apply("worker", { agent: "overlord", action: "add", text: "y" }), (e: { code?: string }) => e.code === "E_FORBIDDEN");
  } finally {
    t.done();
  }
});

test("C8: before the merge the mirror leaves every agent's own copy alone", async () => {
  const t = setup({ overlord: "Mine.\n", worker: "Theirs.\n" });
  try {
    const r = await mirrorOwnerProfile({ stateDir: t.stateDir, homesDir: t.homesDir, append: t.append });
    assert.deepEqual(r, { mirrored: 0, folded: 0 });
    assert.equal(fs.readFileSync(t.userFile("overlord"), "utf8"), "Mine.\n");
    assert.equal(fs.readFileSync(t.userFile("worker"), "utf8"), "Theirs.\n");
  } finally {
    t.done();
  }
});

test("C8: an entry written into a home copy after the merge is folded into the one file, not lost", async () => {
  const t = setup({ overlord: "One.\n", worker: "One.\n" });
  try {
    await mergeUserCopies({ stateDir: t.stateDir, homesDir: t.homesDir, append: t.append, now });
    fs.writeFileSync(t.userFile("worker"), "One.\n§\nWritten in the home.\n");
    const r = await mirrorOwnerProfile({ stateDir: t.stateDir, homesDir: t.homesDir, append: t.append, now });
    assert.equal(r.folded, 1);
    assert.equal(fs.readFileSync(ownerProfilePath(t.stateDir), "utf8"), "One.\n§\nWritten in the home.\n");
    assert.equal(fs.readFileSync(t.userFile("overlord"), "utf8"), "One.\n§\nWritten in the home.\n");
    assert.equal(t.events.length, 2);
    assert.equal(t.events[1]!.agent_id, "worker");
    // nothing new: the next pass writes nothing
    const n = await mirrorOwnerProfile({ stateDir: t.stateDir, homesDir: t.homesDir, append: t.append, now });
    assert.deepEqual(n, { mirrored: 0, folded: 0 });
  } finally {
    t.done();
  }
});

test("C8: owner.migrate is for the background agent only and waits while an agent is in a turn", async () => {
  const t = setup({ overlord: "One.\n" });
  try {
    let busy = true;
    const svc = new OwnerProfile({ stateDir: t.stateDir, homesDir: t.homesDir, append: t.append, now, inUse: (a) => busy && a === "overlord" });
    await assert.rejects(svc.migrate("overlord", {}), (e: { code?: string }) => e.code === "E_FORBIDDEN");
    await assert.rejects(svc.migrate("background", {}), (e: { code?: string }) => e.code === "E_CONFLICT");
    assert.equal(profileMerged(t.stateDir), false);
    busy = false;
    const r = await svc.migrate("background", {});
    assert.equal(r.status, "merged");
    const handlers = svc.busHandlers();
    assert.deepEqual(Object.keys(handlers).sort(), ["owner.migrate", "owner.profile"]);
  } finally {
    t.done();
  }
});

test("C8: order is overlord, then assist, then mission, then the rest by name", () => {
  assert.deepEqual(orderAgents(["b", "mission-x", "overlord-assist", "a", "overlord"]), ["overlord", "overlord-assist", "mission-x", "a", "b"]);
});

test("C8: startSkillsSync runs the extra pass (the owner profile mirror) on its timer", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-c8-sync-"));
  try {
    let n = 0;
    const stop = startSkillsSync(path.join(root, "skills"), path.join(root, "agents"), () => {}, 10, () => {
      n++;
    });
    const until = Date.now() + 2000;
    while (n < 2 && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
    stop();
    assert.ok(n >= 2, `extra pass ran ${n} times`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("C8 wire: an agent's owner.profile and the background agent's owner.migrate reach the node over the real agent bus", async () => {
  // the agent manager serves only the bus methods listed in BUS_EXTENSION_METHODS: every owner-profile handler must be listed
  const t = setup({ overlord: "Owner is Cheng.\n", background: null });
  const svc = new OwnerProfile({ stateDir: t.stateDir, homesDir: t.homesDir, append: t.append, now });
  for (const m of Object.keys(svc.busHandlers())) assert.ok((BUS_EXTENSION_METHODS as readonly string[]).includes(m), `${m} is served on the agent bus`);
  const AGENT = `persona = "P"\nrole = "r"\nmodel = "m"\n`;
  const configDir = writeConfig(t.root, { "agents/overlord.toml": AGENT, "agents/background.toml": AGENT });
  const peers = new Map<string, FakeAgentCtx>();
  const core = await startFakeCore(t.root, { onAgent: helloAgent((ctx) => void peers.set(ctx.agent, ctx)) });
  const client = new CoreClient({ endpoint: core.endpoint });
  const mgr = new AgentManager({ core: client, configDir, busAttachTimeoutMs: 2000, busExtensions: { handlers: svc.busHandlers() } });
  try {
    await mgr.startAgent("overlord");
    await mgr.startAgent("background");
    const call = <R>(agent: string, method: string, params: unknown) => peers.get(agent)!.peer.call<R>(method, params as Record<string, unknown>);
    // before the merge the node answers local: the agent keeps its own copy
    assert.deepEqual(await call("overlord", "owner.profile", { action: "add", text: "x" }), { local: true });
    // only the background agent may run the merge
    await assert.rejects(call("overlord", "owner.migrate", {}), (e: { code?: unknown; message?: string }) => /background|E_FORBIDDEN/.test(`${e.code} ${e.message}`));
    const m = await call<{ status: string }>("background", "owner.migrate", { job_id: "j1" });
    assert.equal(m.status, "merged");
    // after it: notes user add from the agent is one owner.profile bus call that lands in the node file
    const r = await call<Record<string, unknown>>("overlord", "owner.profile", { action: "add", text: "Owner prefers tea." });
    assert.equal("local" in r, false);
    await svc.settled();
    assert.equal(fs.readFileSync(ownerProfilePath(t.stateDir), "utf8"), "Owner is Cheng.\n§\nOwner prefers tea.\n");
  } finally {
    mgr.closeAll();
    await client.close();
    await core.close();
    t.done();
  }
});
