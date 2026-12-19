// A terminal command the core answers `ask` waits for the owner: Approve runs it, Deny refuses it.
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

// sf2: a browser-tab act asks on the same wire with its own target; a terminal ask stays exactly as it was.
function recorder() {
  const params: Array<[string, Record<string, unknown>]> = [];
  const notes: OwnerAskNotice[] = [];
  const b = broker("denied");
  return {
    params,
    notes,
    deps: {
      call: async <R>(m: string, p: Record<string, unknown>): Promise<R> => (params.push([m, p]), b.call<R>(m, p)),
      notice: (n: OwnerAskNotice) => notes.push(n),
    },
  };
}

test("askOwnerToRun: a terminal ask is unchanged (target defaults stay terminal)", async () => {
  const r = recorder();
  const out = await askOwnerToRun(r.deps, { command: "rm -rf build", agentId: "missioner", workspace: "/ws" });
  assert.deepEqual(out, { approved: false, message: "the owner denied this command; it was not run. Do not ask again for the same thing." });
  const esc = r.params[0]![1];
  const args = esc.args as Record<string, unknown>;
  assert.deepEqual({ ...args, step: 0, digest: "" }, { pane_id: "terminal", step: 0, digest: "", class: "none", label: "rm -rf build", origin: "terminal", confirm: true });
  assert.equal(esc.justification, "missioner wants to run: rm -rf build");
  assert.deepEqual(Object.keys(esc), ["op", "args", "justification", "ttl_s", "wait_ms"]);
  assert.deepEqual(r.notes.map((n) => ({ ...n, step: 0, deadline: 0 })), ["pending", "denied"].map((state) => ({ request_id: "r1", state, pane_id: "terminal", step: 0, kind: "terminal", label: "rm -rf build", summary: "Run in the terminal: rm -rf build", wait_ms: 120_000, deadline: 0 })));
});

test("askOwnerToRun: a browser-tab ask carries its pane, kind, class, origin and summary", async () => {
  const r = recorder();
  const out = await askOwnerToRun(r.deps, {
    command: 'button "Delete"',
    agentId: "supervisor",
    workspace: "browser",
    pane_id: "x-7-abc",
    kind: "click",
    class: "delete",
    origin: "https://mail.example",
    summary: 'Click button "Delete" on mail.example',
  });
  assert.equal(out.approved, false);
  assert.doesNotMatch(out.message ?? "", /command/);
  const esc = r.params[0]![1];
  const args = esc.args as Record<string, unknown>;
  assert.deepEqual({ pane_id: args.pane_id, class: args.class, origin: args.origin, label: args.label, confirm: args.confirm }, { pane_id: "x-7-abc", class: "delete", origin: "https://mail.example", label: 'button "Delete"', confirm: true });
  assert.equal(esc.justification, 'supervisor wants to: Click button "Delete" on mail.example');
  assert.deepEqual(r.notes.map((n) => [n.state, n.pane_id, n.kind, n.summary]), [
    ["pending", "x-7-abc", "click", 'Click button "Delete" on mail.example'],
    ["denied", "x-7-abc", "click", 'Click button "Delete" on mail.example'],
  ]);
});

// k62i: the core broker refuses every app.act escalation whose ttl_s is not 900 (core/internal/broker/service.go ~L222, appActTTL);
// owner_ask.ts sent the local wait (120 s) as ttl_s, so every owner ask failed with "could not ask the owner". The wait the
// owner sees (wait_ms in the notice) is a separate thing and stays as it is.
const BROKER_APP_ACT_TTL_S = 900;

test("askOwnerToRun: the app.act escalate carries ttl_s 900 for a terminal ask and a browser-tab ask, the notice keeps its own wait", async () => {
  const term = recorder();
  await askOwnerToRun(term.deps, { command: "hostname", agentId: "missioner", workspace: "/ws" });
  const tab = recorder();
  await askOwnerToRun(tab.deps, { command: 'textbox "Start"', agentId: "supervisor", workspace: "browser", pane_id: "x-7-abc", kind: "type", class: "send", origin: "https://maps.example", summary: 'Type "Marina Bay Sands" and submit on maps.example' });
  for (const r of [term, tab]) {
    assert.equal(r.params[0]![0], "escalate");
    assert.equal(r.params[0]![1].op, "app.act");
    assert.equal(r.params[0]![1].ttl_s, BROKER_APP_ACT_TTL_S);
    assert.deepEqual([...new Set(r.notes.map((n) => n.wait_ms))], [120_000]);
  }
  // a shorter wait on this node shortens only what the owner sees, never the ticket's life
  const short = recorder();
  await askOwnerToRun({ ...short.deps, waitMs: 5_000 }, { command: "ls", agentId: "a", workspace: "/ws" });
  assert.equal(short.params[0]![1].ttl_s, BROKER_APP_ACT_TTL_S);
  assert.deepEqual([...new Set(short.notes.map((n) => n.wait_ms))], [5_000]);
});

test("askOwnerToRun: a broker that refuses ttl_s other than 900 (as core does) still gets an ask it accepts", async () => {
  const b = broker("approved");
  const calls: Array<Record<string, unknown>> = [];
  const call = async <R>(m: string, p: Record<string, unknown>): Promise<R> => {
    if (m === "escalate") {
      calls.push(p);
      if (p.ttl_s !== BROKER_APP_ACT_TTL_S) throw new Error("broker: app.act ttl_s is fixed at 15m0s");
    }
    return b.call<R>(m, p);
  };
  assert.deepEqual(await askOwnerToRun({ call }, { command: "hostname", agentId: "missioner", workspace: "/ws" }), { approved: true });
  assert.equal(calls.length, 1);
});
