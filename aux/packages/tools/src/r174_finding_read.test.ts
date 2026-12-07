// R174 (Changi run 3, 8 Dec): two findings with page_text evidence timed out at 15 s each ("E_TIMEOUT mission_finding timed out after 15s")
// because the evidence waited on a page read of a busy map; and the agent's pane_act {kind: "x"} (it meant a page read) failed validation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Registry } from "./registry.ts";
import { missionTools } from "./mission.ts";
import { paneTools, type PaneToolHost } from "./pane.ts";
import { makeCtx, rmrf, tempDir, text } from "./testutil.ts";

const MISSION = { mission_id: "m-1", task_id: "t-1", pane_id: "p-1" };

function stuckHost(): PaneToolHost & { reads: number } {
  const h = {
    reads: 0,
    async open() {
      throw new Error("not used");
    },
    snapshot() {
      h.reads += 1;
      return new Promise<never>(() => undefined); // the busy page never answers in time
    },
    async act() {
      return new Promise<never>(() => undefined);
    },
    async yieldLease() {
      return { state: "paused" as const, holder: "none" };
    },
    async canvasShow(id: string) {
      return { pane_id: id, canvas: "main" as const };
    },
    list: () => [],
  };
  return h as never;
}

test("R174: a finding whose page_text evidence cannot be read in time is recorded at once without it, and says not to send it again", async () => {
  const host = stuckHost();
  const appended: unknown[] = [];
  const reg = new Registry();
  for (const t of missionTools(() => host, { evidenceCapMs: 50 })) reg.register(t);
  const ws = tempDir();
  const ctx = makeCtx(ws, { mission: MISSION as never, core: { ledgerAppend: async (evs: unknown[]) => (appended.push(...evs), [{ event_id: "ev-1" }]), blobPut: async () => ({ sha256: "a".repeat(64) }) } as never });
  const t0 = Date.now();
  const r = await reg.runTool("mission_finding", { text: "Live Flights reads ON with 11.6K", evidence: ["page_text"] }, { ...ctx, toolCallId: "tc-1" });
  const took = Date.now() - t0;
  assert.ok(took < 2000, `took ${took} ms`);
  assert.equal(r.details.isError, false, text(r));
  assert.match(text(r), /recorded/);
  assert.match(text(r), /page text was not attached/i);
  assert.match(text(r), /do not send it again/i);
  assert.equal(appended.length, 1, "the finding is in the ledger");
  rmrf(ws);
});

test("R174: mission_finding's own time limit is short", () => {
  const spec = missionTools(() => undefined).find((t) => t.name === "mission_finding")!;
  assert.ok(spec.timeoutMs <= 8_000, `timeoutMs ${spec.timeoutMs}`);
});

test("R174: pane_act kind snapshot reads the page like pane_snapshot (the agent's 'I meant a read' call is accepted)", async () => {
  const calls: string[] = [];
  const host: PaneToolHost = {
    async open() {
      throw new Error("not used");
    },
    async snapshot(id) {
      calls.push(`snapshot ${id}`);
      return { text: '[e32] button "Live Flights: ON"', url: "http://127.0.0.1:42003/" };
    },
    async act() {
      calls.push("act");
      throw new Error("not used");
    },
    async yieldLease() {
      return { state: "paused", holder: "none" };
    },
    async canvasShow(id, _a, canvas) {
      return { pane_id: id, canvas };
    },
    list: () => [],
  };
  const reg = new Registry();
  for (const t of paneTools(() => host)) reg.register(t);
  const ws = tempDir();
  const ctx = makeCtx(ws);
  const r = await reg.runTool("pane_act", { pane_id: "p-1", kind: "snapshot" }, { ...ctx, toolCallId: "tc-1" });
  assert.equal(r.details.isError, false, text(r));
  assert.match(text(r), /Live Flights: ON/);
  assert.deepEqual(calls, ["snapshot p-1"]);
  rmrf(ws);
});

test("R174: pane_act with a kind it does not have names the kinds it has", async () => {
  const reg = new Registry();
  for (const t of paneTools(() => ({}) as PaneToolHost)) reg.register(t);
  const ws = tempDir();
  const r = await reg.runTool("pane_act", { pane_id: "RW_GUARD", kind: "x" }, { ...makeCtx(ws), toolCallId: "tc-1" });
  assert.equal(r.details.isError, true);
  assert.match(text(r), /kind/);
  assert.match(text(r), /snapshot/, "the kinds listed include snapshot");
  rmrf(ws);
});
