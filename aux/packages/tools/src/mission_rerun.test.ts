// R122 (Kheira v1.0.6): the agent tool `mission_rerun` asks the overlord, through one ledger event, to set an ended mission up again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Registry } from "./registry.ts";
import { builtinTools, createDefaultRegistry, missionRerun, MISSION_RERUN_EVENT } from "./index.ts";
import { text } from "./testutil.ts";

let n = 0;
function fakeCore() {
  const appended: Array<{ kind: string; payload: Record<string, unknown>; session_id?: string }> = [];
  return {
    appended,
    core: {
      ledgerAppend: async (events: Array<{ kind: string; payload: unknown; session_id?: string }>) => {
        for (const e of events) appended.push({ kind: e.kind, payload: e.payload as Record<string, unknown>, ...(e.session_id ? { session_id: e.session_id } : {}) });
        return [{ event_id: `ev-${appended.length}` }];
      },
    },
  };
}
const run = (core: unknown, args: unknown) => {
  const reg = new Registry();
  reg.register(missionRerun);
  return reg.runTool("mission_rerun", args, { agentId: "overlord", sessionId: `s-rr-${++n}`, toolCallId: "tc-1", workspace: "/tmp/ws", ...(core ? { core } : {}) } as never);
};

test("mission_rerun: 'run mission Changi again' puts ONE request on the ledger, in plain words back", async () => {
  const f = fakeCore();
  const r = await run(f.core, { mission: "Track Changi flights" });
  assert.equal(f.appended.length, 1);
  assert.equal(f.appended[0]!.kind, MISSION_RERUN_EVENT);
  assert.equal(f.appended[0]!.payload["mission"], "Track Changi flights");
  assert.equal(f.appended[0]!.payload["by"], "overlord");
  assert.match(String(f.appended[0]!.payload["request_id"]), /^rr-/);
  assert.match(text(r), /Asked to set up "Track Changi flights" again/);
  assert.match(text(r), /plan comes to the chat for the owner's yes/);
  assert.doesNotMatch(text(r), /ledger|event|payload|kind/i, "plain words for the owner");
});

test("mission_rerun: an empty name is refused and nothing is put on the ledger; no ledger says so", async () => {
  const f = fakeCore();
  const r = await run(f.core, { mission: "   " });
  assert.equal((r as { details?: { isError?: boolean } }).details?.isError, true);
  assert.equal(f.appended.length, 0);
  const none = await run(undefined, { mission: "x" });
  assert.equal((none as { details?: { isError?: boolean } }).details?.isError, true);
});

test("mission_rerun: only in the 'missions' toolset: an agent that opts in gets it, the built-in list does not carry it", () => {
  assert.equal(missionRerun.toolset, "missions");
  assert.ok(createDefaultRegistry().forAgent(["missions"]).some((t) => t.name === "mission_rerun"));
  assert.ok(!builtinTools().some((t) => t.name === "mission_rerun"));
});
