// CHANGELOG R194 leftovers (Cheng 10 Dec: "do not have cross talk. Approval will go to the mission chat only"):
//  1. "stop" in the Overlord chat closes only approvals of no mission, never a mission's;
//  2. the chat helper's own pane approval stays in the chat that asked, even while a mission runs on that machine;
//  3. in a mission's chat, words sent with Talk to -> a machine reach that machine's agent, not the mission's waiting step.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";

import { createRunApprovals } from "../trust/run_approvals.ts";
import * as api from "./api.ts";
import { createAssist as createAssistReal, type PaneOp } from "./assist.ts";
import { APPROVAL_LIMIT_MS, createChatApprovals, type ApprovalNoticeIn } from "./approvals.ts";

const dirs: string[] = [];
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "r194b-"));
  dirs.push(d);
  return d;
};
test.after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const createAssist = (d: Parameters<typeof createAssistReal>[0]) => createAssistReal({ agentName: () => "Overlord", stateDir: tmp(), ...d });

function fixture() {
  let t = Date.parse("2026-12-10T08:00:00.000Z");
  const now = () => new Date((t += 1000));
  const runs = createRunApprovals(now);
  const chat = createChatApprovals({ runApprovals: runs, decide: async () => undefined, now, timer: () => () => {} });
  const notice = (request_id: string, over: Partial<ApprovalNoticeIn> = {}): void =>
    chat.notice({ request_id, state: "pending", pane_id: "p1", step: 1, kind: "click", label: "Click Pay", summary: "Click the Pay button", wait_ms: APPROVAL_LIMIT_MS, deadline: t + APPROVAL_LIMIT_MS, ...over });
  const missionRun = () => runs.request({ mission_id: "m1", task_id: "t1", minion: "effibit01", what: "Open the price list" }).approval.id;
  const open = (): string[] => (chat.open?.() ?? []).map((o) => o.request_id).sort();
  return { chat, runs, notice, missionRun, open };
}

type Client = { post: (route: string, body: Record<string, unknown>) => Promise<void>; shown: (query: string) => Promise<string[]> };

/** A real handleAssist on 127.0.0.1; the model turn behind it is a fake that only answers. */
async function withChat(deps: Partial<api.AssistApiDeps>, fn: (c: Client) => Promise<void>): Promise<void> {
  const assist = { history: async () => [], ask: async () => ({ msg_id: "x", say: "ok", patch: null }), command: async () => ({ msg_id: "x", say: "Stopped." }) } as never;
  const srv = http.createServer((req, res) => {
    api.handleAssist(req, res, { assist, owner: () => "human:cheng", ...deps }).then(
      (ok) => {
        if (!ok && !res.headersSent) res.writeHead(404).end();
      },
      (err) => {
        if (!res.headersSent) res.writeHead(500).end(String(err));
      },
    );
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    await fn({
      post: async (route, body) => {
        const r = await fetch(`${base}${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        assert.equal(r.status, 200, await r.text());
      },
      shown: async (query) => {
        const r = (await (await fetch(`${base}/mission/api/assist?${query}`)).json()) as { messages: Array<{ approval?: { request_id: string } }> };
        return r.messages.flatMap((m) => (m.approval ? [m.approval.request_id] : [])).sort();
      },
    });
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
}

// ---- 1. "stop" in the Overlord chat -------------------------------------------------------------------------------------------------

for (const [how, route, body] of [
  ["typed", "/mission/api/assist", { screen: "operate", text: "stop" }],
  ["sent as /stop", "/mission/api/assist/command", { screen: "operate", command: "stop" }],
] as const) {
  test(`R194b: 'stop' ${how} in the Overlord chat leaves a mission's run and plan approvals pending and closes the one of no mission`, async () => {
    const f = fixture();
    f.chat.postPlan({ mission_id: "m1", revision: 1, steps: [{ step_no: 1, instruction: "Open the list", assignee: "minion:effibit01" }] });
    const run = f.missionRun();
    f.notice("pane-free");
    await withChat({ approvals: f.chat }, async (c) => {
      await c.post(route, body);
      assert.deepEqual(f.open(), ["plan:m1:r1", run].sort(), "only the approval of no mission is closed");
      assert.equal(f.runs.get(run)!.state, "pending");
    });
  });
}

test("R194b: 'stop' to a machine from the Overlord chat (no mission_id) leaves the selected mission's approval pending", async () => {
  const f = fixture();
  const run = f.missionRun();
  f.notice("pane-free");
  await withChat({ approvals: f.chat, selectedMission: () => ({ id: "m1", name: "M" }) }, async (c) => {
    await c.post("/mission/api/assist", { screen: "operate", text: "stop", to: "machine:x" });
    assert.equal(f.runs.get(run)!.state, "pending", "m1's approval is not the Overlord chat's to close");
    assert.deepEqual(f.open(), [run], "the approval of no mission is closed");
  });
});

// ---- 2. the helper's own pane approval stays in the chat that asked ------------------------------------------------------------------

/** The server's wiring: the chat that asked, else the mission whose run works on that machine (here always m1). */
function helperFixture() {
  const f = fixture();
  const helperAsks = api.createHelperAsks(f.chat);
  const missionOnNode = (_node: string | undefined): string | undefined => "m1";
  const missionOfApproval = (a: { request_id: string; node?: string }) => helperAsks.chatOf(a.request_id) ?? missionOnNode(a.node);
  /** The helper does a pane action for `chat`, and the pane asks the owner while it runs. */
  const helperAsk = (request_id: string, pane: { node?: string; pane_id: string }, chat: string | undefined) => helperAsks.during(pane, chat, async () => f.notice(request_id, pane));
  return { ...f, helperAsks, missionOfApproval, helperAsk };
}

test("R194b: the helper's pane approval shows only in the chat that asked, while a mission run's approval stays in its mission's chat", async () => {
  const f = helperFixture();
  await f.helperAsk("pane-overlord", { node: "n-eff", pane_id: "p-1" }, undefined);
  await f.helperAsk("pane-m2", { node: "n-eff", pane_id: "p-2" }, "m2");
  f.notice("pane-run", { node: "n-eff", pane_id: "p-3" }); // raised by m1's run, outside during
  const run = f.missionRun();
  assert.equal(api.OVERLORD_CHAT, "");
  assert.equal(f.helperAsks.chatOf("pane-overlord"), api.OVERLORD_CHAT);
  assert.equal(f.helperAsks.chatOf("pane-m2"), "m2");
  assert.equal(f.helperAsks.chatOf("pane-run"), undefined);
  await withChat({ approvals: f.chat, missionOfApproval: f.missionOfApproval }, async (c) => {
    assert.deepEqual(await c.shown("screen=operate"), ["pane-overlord"], "the Overlord chat");
    assert.deepEqual(await c.shown("screen=operate&mission_id=m1"), ["pane-run", run].sort(), "m1's chat");
    assert.deepEqual(await c.shown("screen=operate&mission_id=m2"), ["pane-m2"], "m2's chat");
  });
  f.helperAsks.stop();
});

test("R194b: createHelperAsks claims only an approval first announced during the action, on the same pane of the same machine", async () => {
  const f = helperFixture();
  const pane = { node: "n-eff", pane_id: "p1" };
  f.notice("pane-old", pane);
  const out = await f.helperAsks.during(pane, "m2", async () => {
    f.notice("pane-old", pane); // announced again: it was there before
    f.notice("pane-other-pane", { node: "n-eff", pane_id: "p9" });
    f.notice("pane-other-machine", { node: "n-linux", pane_id: "p1" });
    f.notice("pane-this-machine", { pane_id: "p1" }); // no node: this machine, not n-eff
    f.notice("pane-mine", pane);
    return "acted";
  });
  assert.equal(out, "acted", "during answers what the action answered");
  assert.equal(f.helperAsks.chatOf("pane-mine"), "m2", "kept after the action ended");
  for (const id of ["pane-old", "pane-other-pane", "pane-other-machine", "pane-this-machine"]) assert.equal(f.helperAsks.chatOf(id), undefined, id);
  f.notice("pane-after", pane);
  assert.equal(f.helperAsks.chatOf("pane-after"), undefined, "announced after the action ended");
  await assert.rejects(
    f.helperAsks.during(pane, "m2", async () => {
      throw new Error("pane gone");
    }),
    /pane gone/,
  );
  f.notice("pane-after-failure", pane);
  assert.equal(f.helperAsks.chatOf("pane-after-failure"), undefined, "a failed action claims nothing afterwards");
  // no node and "overlord" both mean this machine
  await f.helperAsks.during({ node: "overlord", pane_id: "p2" }, undefined, async () => f.notice("pane-local-1", { pane_id: "p2" }));
  await f.helperAsks.during({ pane_id: "p3" }, "m2", async () => f.notice("pane-local-2", { node: "overlord", pane_id: "p3" }));
  assert.equal(f.helperAsks.chatOf("pane-local-1"), api.OVERLORD_CHAT);
  assert.equal(f.helperAsks.chatOf("pane-local-2"), "m2");
  f.helperAsks.stop();
});

test("R194b: 'stop' in the Overlord chat closes the helper's own Overlord approval, not the mission run's", async () => {
  const f = helperFixture();
  await f.helperAsk("pane-overlord", { node: "n-eff", pane_id: "p-1" }, undefined);
  f.notice("pane-run", { node: "n-eff", pane_id: "p-3" });
  const run = f.missionRun();
  await withChat({ approvals: f.chat, missionOfApproval: f.missionOfApproval }, async (c) => {
    await c.post("/mission/api/assist", { screen: "operate", text: "stop" });
    assert.deepEqual(f.open(), ["pane-run", run].sort());
  });
  f.helperAsks.stop();
});

test("R194b: the chat helper tells paneAct which chat asked: no mission_id in the Overlord chat, the mission's id in a mission chat", async () => {
  for (const mission_id of [undefined, "m1"]) {
    const replies = [JSON.stringify({ say: "Clicking Layers.", patch: null, pane_act: { node: "n-eff", pane_id: "p1", kind: "click", ref: "e3" } })];
    const calls: Array<{ kind: string; from: { mission_id?: string } | undefined }> = [];
    const a = createAssist({
      runTurn: async () => replies.shift() ?? JSON.stringify({ say: "Done.", patch: null }),
      paneAct: async (op: PaneOp, from?: { mission_id?: string }) => (calls.push({ kind: op.kind, from }), "ok"),
    } as never);
    await a.ask({ screen: "operate", text: "click Layers", by: "human:cheng", ...(mission_id ? { mission_id } : {}) });
    assert.ok(calls.some((c) => c.kind === "click"), JSON.stringify(calls));
    for (const c of calls) {
      assert.ok(c.from, `paneAct (${c.kind}) was not told which chat asked`);
      assert.equal(c.from.mission_id, mission_id, c.kind);
    }
  }
});

// ---- 3. Talk to -> a machine, in a mission's chat -------------------------------------------------------------------------------------

test("R194b: in a mission's chat, 'skip' / 'try again' sent to a machine reach that machine's agent, not the mission's waiting step", async () => {
  const acts: string[] = [];
  const told: Array<[string, string]> = [];
  const a = createAssist({
    runTurn: async () => JSON.stringify({ say: "ok", patch: null }),
    machines: () => [{ node: "n-eff", name: "effibit01", online: true }],
    machineTurn: async (node: string, text: string) => (told.push([node, text]), "Done here."),
    missionAct: async (_mid: string, words: string) => (acts.push(words), "Retrying step 2 on effibit01."),
    missionName: () => "Changi",
  } as never);
  const ask = (text: string, to?: string) => a.ask({ screen: "operate", mission_id: "m-A", text, by: "human:cheng", ...(to ? { to } : {}) });
  for (const text of ["skip", "try again"]) await ask(text, "machine:n-eff");
  assert.deepEqual(acts, [], "words said to a machine never answer the mission's waiting step");
  assert.deepEqual(told, [["n-eff", "skip"], ["n-eff", "try again"]]);
  // with no `to` the words still answer the waiting step (R194 D14)
  await ask("skip");
  assert.deepEqual(acts, ["skip"]);
  assert.equal(told.length, 2);
});
