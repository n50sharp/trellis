// D14: a terminal command the core answers `ask` waits for the owner: Approve runs it, Deny refuses it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { askOwnerToRun, createDefaultRegistry, type OwnerAskNotice, type ToolCore } from "./index.ts";
import { makeCtx, rmrf, tempDir, text } from "./testutil.ts";

type Decision = "approved" | "denied" | "pending";
function broker(decision: Decision, calls: string[] = []) {
  return {
    async call<R>(method: string, params: Record<string, unknown>): Promise<R> {
      calls.push(method);
      if (method === "escalate") return { escalation_id: "e1", request_id: "r1", state: "pending", _p: params } as R;
      if (method === "escalation.status") return { state: decision === "pending" ? (await new Promise((r) => setTimeout(r, 30)), "pending") : decision } as R;
      return {} as R;
    },
  };
}

test("askOwnerToRun: approve consumes the grant, deny and timeout refuse", async () => {
  const calls: string[] = [];
  const notes: string[] = [];
  const base = { notice: (n: OwnerAskNotice) => notes.push(n.state) };
  const req = { command: "touch /tmp/x", agentId: "missioner", workspace: "/ws" };
  assert.deepEqual(await askOwnerToRun({ ...base, call: broker("approved", calls).call }, req), { approved: true });
  assert.deepEqual(calls, ["escalate", "escalation.status", "escalation.consume"]);
  assert.deepEqual(notes, ["pending", "approved"]);
  const denied = await askOwnerToRun({ ...base, call: broker("denied").call }, req);
  assert.equal(denied.approved, false);
  assert.match(denied.message ?? "", /denied/);
  const slow = await askOwnerToRun({ ...base, call: broker("pending").call, waitMs: 80 }, req);
  assert.equal(slow.approved, false);
  assert.match(slow.message ?? "", /no decision/);
});

test("askOwnerToRun: approve decided in the overlord chat still runs when the agent may not consume", async () => {
  const b = broker("approved");
  const call = async <R>(m: string, p: Record<string, unknown>): Promise<R> => {
    if (m === "escalation.consume") throw new Error('principal "agent:missioner" is not allowed to call "escalation.consume"');
    return b.call<R>(m, p);
  };
  assert.deepEqual(await askOwnerToRun({ call }, { command: "ls", agentId: "missioner", workspace: "/ws" }), { approved: true });
  const other = async <R>(m: string, p: Record<string, unknown>): Promise<R> => {
    if (m === "escalation.consume") throw Object.assign(new Error("already used"), { code: "E_CONFLICT" });
    return b.call<R>(m, p);
  };
  assert.equal((await askOwnerToRun({ call: other }, { command: "ls", agentId: "a", workspace: "/ws" })).approved, false);
});

test("askOwnerToRun: a decision made on this node ends the wait", async () => {
  let decide!: (d: "approve" | "deny") => void;
  const watch = () => ({ done: new Promise<"approve" | "deny">((r) => (decide = r)), stop() {} });
  const p = askOwnerToRun({ call: broker("pending").call, watch }, { command: "ls", agentId: "a", workspace: "/ws" });
  setTimeout(() => decide("approve"), 20);
  assert.deepEqual(await p, { approved: true });
});

// the registry end: the shell tool waits for the decision; Deny refuses, Approve runs
for (const kind of ["overlord", "overlord-assist", "worker", "missioner"]) {
  test(`shell for agent ${kind}: ask waits for the owner; Deny refuses and Approve runs`, async () => {
    const ws = tempDir();
    try {
      const reg = createDefaultRegistry();
      const asked: string[] = [];
      const mk = (approved: boolean): ToolCore => ({
        async policyDecide() {
          return { decision: "ask", policy_ids: ["exec-owner-ok"] };
        },
        async approveExec(r) {
          asked.push(`${kind}:${r.command}`);
          return approved ? { approved: true } : { approved: false, message: "the owner denied this command" };
        },
      });
      const no = await reg.runTool("shell", { command: "echo ran" }, { ...makeCtx(ws, { agentId: kind, core: mk(false) }), toolCallId: "t1" });
      assert.equal(no.details?.isError ?? (no as any).isError, true);
      assert.match(text(no), /not approved by the owner/);
      assert.doesNotMatch(text(no), /exit code/);
      const yes = await reg.runTool("shell", { command: "echo ran" }, { ...makeCtx(ws, { agentId: kind, core: mk(true) }), toolCallId: "t2" });
      assert.match(text(yes), /exit code 0/);
      assert.deepEqual(asked, [`${kind}:echo ran`, `${kind}:echo ran`]);
    } finally {
      rmrf(ws);
    }
  });
}

test("shell without an approval hook: ask still refuses (never a silent allow)", async () => {
  const ws = tempDir();
  try {
    const reg = createDefaultRegistry();
    const r = await reg.runTool("shell", { command: "echo ran" }, { ...makeCtx(ws, { core: { async policyDecide() { return { decision: "ask" }; } } }), toolCallId: "t3" });
    assert.match(text(r), /E_POLICY_ASK/);
  } finally {
    rmrf(ws);
  }
});
