// R112e (Kheira v1.0.4): a timed watch step keeps a small picture. The node gives the step port a `snap` that stores a frame of the pane.
import { test } from "node:test";
import assert from "node:assert/strict";
import { withWatchPictures } from "./missions.ts";
import type { StepPort } from "../../mission/src/runner/index.ts";

const base: StepPort = { look: async () => [] };

test("withWatchPictures: snap stores the pane's frame and returns its reference", async () => {
  const stored: Uint8Array[] = [];
  const port = withWatchPictures(base, { frame: async () => new Uint8Array([1, 2, 3]) }, async (jpeg) => (stored.push(jpeg), "sha256:pic1"));
  assert.equal(await port.snap!("pane-1"), "sha256:pic1");
  assert.deepEqual([...stored[0]!], [1, 2, 3]);
  assert.equal(port.look, base.look, "the rest of the port is untouched");
});

test("withWatchPictures: no frame (the pane shows nothing) gives no picture; a node with no pane frames gives the port back as it was", async () => {
  const port = withWatchPictures(base, { frame: async () => null }, async () => "sha256:never");
  assert.equal(await port.snap!("pane-1"), undefined);
  assert.equal(withWatchPictures(base, undefined, async () => "x"), base);
  const own: StepPort = { ...base, snap: async () => "mine" };
  assert.equal(withWatchPictures(own, { frame: async () => null }, async () => "x"), own, "a port with its own snap keeps it");
});

// rework: on a real node nobody sets ctx.pane; the frame comes from the node's own pane controller (web pane) and desktop (Windows window).
import { watchPaneOf } from "./missions.ts";

const b64 = (b: number[]): string => Buffer.from(b).toString("base64");

test("watchPaneOf: a node with only its pane controller (no ctx.pane) still gives a frame of a web pane, taken for the agent that owns it", async () => {
  const asked: Array<{ pane: string; agent: string; kind: string }> = [];
  const localPanes = {
    get: (id: string) => (id === "pane-1" ? { ev: { agentId: "m1" } } : undefined),
    act: async (pane: string, agent: string, req: { kind: string }) => {
      asked.push({ pane, agent, kind: req.kind });
      return { ok: true, screenshot: { media_type: "image/jpeg", base64: b64([7, 8, 9]) } };
    },
  };
  const pane = watchPaneOf({ core: null, localPanes: localPanes as never });
  assert.ok(pane, "a pane source exists without ctx.pane");
  const frame = await pane!.frame("pane-1");
  assert.deepEqual([...frame!], [7, 8, 9]);
  assert.deepEqual(asked, [{ pane: "pane-1", agent: "m1", kind: "screenshot" }]);
  assert.equal(await pane!.frame("nope"), null, "an unknown pane gives no picture");
  const port = withWatchPictures(base, pane, async () => "sha256:p");
  assert.equal(await port.snap!("pane-1"), "sha256:p", "so the step port gets a snap on a real node");
});

test("watchPaneOf: a desktop window is pictured by the node's desktop; a failed shot gives no picture; a node with nothing gives no source; ctx.pane wins", async () => {
  const desktop = { shot: async (id: string) => ({ jpeg: b64([1, 2]), w: 1, h: 1, id }) };
  const pane = watchPaneOf({ core: null, localPanes: { get: () => undefined } as never, localDesktop: () => desktop as never });
  assert.deepEqual([...(await pane!.frame("desktop:w1"))!], [1, 2]);
  const bad = watchPaneOf({ core: null, localPanes: { act: async () => { throw new Error("cdp gone"); }, get: () => ({ ev: { agentId: "m1" } }) } as never });
  assert.equal(await bad!.frame("pane-1"), null);
  assert.equal(watchPaneOf({ core: null }), undefined);
  const own = { snapshot: async () => ({ text: "" }), frame: async () => null };
  assert.equal(watchPaneOf({ core: null, pane: own, localPanes: {} as never }), own);
});

// rework 2: the real context carries the pane source (nobody else sets it)
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodeFindingPane } from "./missions.ts";
import { FakeMissionsCore } from "./testutil.ts";
import { startServices } from "./wire_services.ts";
import { createAuxTurns } from "./wire_turns.ts";

test("nodeFindingPane: snapshot text comes from the controller for the pane's agent; a desktop window has no page text; nothing wired gives no pane", async () => {
  const pane = nodeFindingPane({ get: () => ({ ev: { agentId: "m1" } }), snapshot: async (_id: string, agent: string) => ({ text: `page for ${agent}` }) } as never, undefined);
  assert.deepEqual(await pane!.snapshot("pane-1"), { text: "page for m1" });
  assert.deepEqual(await pane!.snapshot("desktop:w1"), { text: "" });
  assert.equal(nodeFindingPane(null, undefined), undefined);
});

test("wire_services gives startMissions the node's pane source (MissionsContext.pane), so a minion's watch takes pictures", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mwp-"));
  const core = new FakeMissionsCore("minion", "n-1");
  const asked: Array<{ pane: string; agent: string; kind: string }> = [];
  const paneController = {
    get: (id: string) => (id === "pane-1" ? { ev: { agentId: "m1" } } : undefined),
    snapshot: async (_id: string, agent: string) => ({ text: `page for ${agent}` }),
    act: async (pane: string, agent: string, req: { kind: string }) => {
      asked.push({ pane, agent, kind: req.kind });
      return { ok: true, screenshot: { media_type: "image/jpeg", base64: b64([7, 8, 9]) } };
    },
  };
  const svc = await startServices({
    core: null,
    stateDir: dir,
    configDir: dir,
    fleetCore: core,
    missionsCore: core,
    paneController: paneController as never,
    desktop: () => undefined,
    pollMs: 60_000,
    tickMs: 60_000,
    connectTurns: async () => createAuxTurns({ async call() { return { agents: [] } as never; }, onNotification() {} }),
  });
  const abort = new AbortController();
  try {
    await svc.missions!.hook!(
      { task_id: "t1", run_id: "r1", mission_id: "m1", title: "Watch", body: JSON.stringify({ mission_id: "m1", mode: "supervisor", chat_work: true, instruction: "watch" }) } as never,
      { agent: "m1", session_id: "s1", report: {} as never, signal: abort.signal },
    );
    const res = (await svc.handlers["mission.finding"]!({ text: "found", evidence: ["screenshot", "page_text"], pane_id: "pane-1" })) as { evidence_refs: string[] };
    assert.equal(res.evidence_refs.length, 2);
    assert.deepEqual(asked, [{ pane: "pane-1", agent: "m1", kind: "screenshot" }]);
    assert.equal(core.calls.filter((c) => c.method === "blob.put").length, 2);
  } finally {
    abort.abort();
    await svc.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
