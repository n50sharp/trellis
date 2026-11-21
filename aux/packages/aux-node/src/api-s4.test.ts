// T033 step 4: aux.v1 memory.list and skills.list tests (with full server + bus wiring).
// Specification references:
// - schema/v1/aux-api.json methods memory.list, skills.list; bus skills.list, memory.remember
// - docs/spec/01-prd.md E03-S03 (closed items in memory.list), E02-S02 (skills.list)

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { CoreClient, CoreError } from "@trellis/aux-sdk";

import { startAuxApiServer } from "./api.ts";
import { connect, helloAgent, startFakeCore, tempDir, tempEndpoint, waitFor, writeConfig } from "./testutil.ts";

const AGENT_TOML = `schema_version = 1
persona = "Coder"
role = "coder"
model = "claude-sonnet-4-6"
`;

test("aux.v1 memory.list returns active items and include_closed shows superseded items; skills.list forwards or returns E_UNAVAILABLE", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, {
    "agents/coder.toml": AGENT_TOML,
  });

  const fakeSkills = [
    {
      name: "deploy",
      description: "Deploy workflow",
      version: "1.0.0",
      pinned: true,
      state: "active",
      path: "/home/coder/skills/deploy/SKILL.md",
    },
    {
      name: "old-tool",
      description: "Archived skill",
      version: "0.2.0",
      pinned: false,
      state: "archived",
      path: "/home/coder/skills/.archive/old-tool/SKILL.md",
    },
  ];

  const agentPeers = new Map<string, import("@trellis/aux-sdk").JsonRpcPeer>();
  const core = await startFakeCore(dir, {
    onAgent: helloAgent(
      (ctx) => {
        agentPeers.set(ctx.agent, ctx.peer);
      },
      (ctx) => {
        ctx.peer.handle("skills.list", () => ({ skills: fakeSkills }));
      },
    ),
  });
  const client = new CoreClient({ endpoint: core.endpoint });
  const srv = await startAuxApiServer({
    core: client,
    socketPath: tempEndpoint(dir, "aux"),
    configDir,
    stateDir: path.join(dir, "state"),
  });
  const cli = await connect(srv.socketPath);

  try {
    // 1. skills.list returns E_UNAVAILABLE while agent is stopped.
    await assert.rejects(
      () => cli.call("skills.list", { agent: "coder" }),
      (err: unknown) => err instanceof CoreError && err.code === "E_UNAVAILABLE",
    );

    // Bad agent name -> E_BAD_REQUEST.
    await assert.rejects(
      () => cli.call("skills.list", { agent: "../evil" }),
      (err: unknown) => err instanceof CoreError && err.code === "E_BAD_REQUEST",
    );
    await assert.rejects(
      () => cli.call("memory.list", { agent: "../evil" }),
      (err: unknown) => err instanceof CoreError && err.code === "E_BAD_REQUEST",
    );

    // 2. Start agent and verify skills.list forwards over bus.
    await cli.call("agent.start", { agent: "coder" });
    await waitFor(() => agentPeers.has("coder"), 2000, "coder bus.hello");

    const skillsRes = await cli.call<{ skills: unknown[] }>("skills.list", { agent: "coder" });
    assert.deepEqual(skillsRes.skills, fakeSkills);

    // 3. Remember + supersede over the agent bus, then inspect via aux.v1 memory.list.
    const src = core.push({
      kind: "user_msg",
      agent_id: "coder",
      session_id: "s-1",
      payload: { content: [{ type: "text", text: "Deploy target notes" }] },
    });
    const coderPeer = agentPeers.get("coder")!;
    const oldItem = await coderPeer.call<{ item_id: string }>("memory.remember", {
      text: "Legacy endpoint is alpha-99",
      scope: "project",
      project: "trellis",
      session_id: "s-1",
      source_event_ids: [src.event_id],
    });
    const newItem = await coderPeer.call<{ item_id: string; closed?: string }>("memory.remember", {
      text: "Current endpoint is beta-88",
      scope: "project",
      project: "trellis",
      supersedes: oldItem.item_id,
      session_id: "s-1",
      source_event_ids: [src.event_id],
    });
    assert.equal(newItem.closed, oldItem.item_id);

    const activeOnly = await cli.call<{ items: Array<{ item_id: string; valid_to?: string }> }>("memory.list", {
      agent: "coder",
    });
    assert.deepEqual(
      activeOnly.items.map((i) => i.item_id),
      [newItem.item_id],
    );

    const withClosed = await cli.call<{ items: Array<{ item_id: string; valid_to?: string }> }>("memory.list", {
      agent: "coder",
      include_closed: true,
    });
    assert.equal(withClosed.items.length, 2);
    const closedRow = withClosed.items.find((i) => i.item_id === oldItem.item_id);
    assert.ok(closedRow?.valid_to, "closed item must carry valid_to");

    // Query + include_closed via hybrid recall.
    const queried = await cli.call<{ items: Array<{ item_id: string }> }>("memory.list", {
      agent: "coder",
      query: "alpha-99",
      scope: "project",
      include_closed: true,
    });
    assert.equal(queried.items.length, 1);
    assert.equal(queried.items[0]!.item_id, oldItem.item_id);

    // 4. Pause agent -> skills.list returns E_UNAVAILABLE; stop -> E_UNAVAILABLE.
    await cli.call("agent.signal", { agent: "coder", signal: "pause" });
    await assert.rejects(
      () => cli.call("skills.list", { agent: "coder" }),
      (err: unknown) => err instanceof CoreError && err.code === "E_UNAVAILABLE",
    );
    await cli.call("agent.signal", { agent: "coder", signal: "stop" });
    await waitFor(() => !agentPeers.has("coder") || agentPeers.get("coder")!.isClosed, 2000, "coder closed");
    await assert.rejects(
      () => cli.call("skills.list", { agent: "coder" }),
      (err: unknown) => err instanceof CoreError && err.code === "E_UNAVAILABLE",
    );
  } finally {
    cli.close();
    await srv.close();
    await client.close();
    await core.close();
  }
});
