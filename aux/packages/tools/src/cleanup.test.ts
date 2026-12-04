// R111 (Kheira v1.0.4): the agent tool `cleanup`: list what the missions left, then clean the given ids.
// Dead references need no approval; a live app needs the owner's yes through the normal approval; an app the owner opened
// or a tab he attached is closed only when he names it. The routes behind it are tested in the mission package.

import { test } from "node:test";
import assert from "node:assert/strict";
import { Registry } from "./registry.ts";
import { cleanupTool, cleanupTools, createDefaultRegistry, builtinTools, type CleanupToolCore } from "./index.ts";
import { text } from "./testutil.ts";

const ITEMS = [
  { id: "ryzen:canvas_slot:s1", kind: "canvas_slot", machine: "ryzen", dead: true, opened_by: "mission", text: "A canvas slot still points at a window that is gone (p-x).", ref: "s1" },
  { id: "ryzen:mission_app:p-app", kind: "mission_app", machine: "ryzen", dead: false, opened_by: "mission", text: "God's Eye View is still open from a finished mission.", ref: "p-app" },
  { id: "effibit01:mission_app:x-tab", kind: "mission_app", machine: "effibit01", dead: false, opened_by: "attached", text: "You attached Notes; it closes only if you name it.", ref: "x-tab" },
];

function fakeCore(opts: { approve?: boolean; failApproval?: boolean } = {}) {
  const calls = { approvals: [] as string[], cleans: [] as Array<{ ids: string[]; approved: boolean; named: string[] }> };
  const core: CleanupToolCore = {
    approveExec: async (req) => {
      calls.approvals.push(req.command);
      if (opts.failApproval) throw new Error("no owner online");
      return { approved: opts.approve !== false };
    },
    cleanupList: async () => ({ machines: [{ machine: "ryzen", ok: true, items: ITEMS.slice(0, 2) }, { machine: "effibit01", ok: true, items: ITEMS.slice(2) }, { machine: "laptop", ok: false, error: "offline", items: [] }] }),
    cleanupClean: async (req) => {
      calls.cleans.push({ ids: req.ids, approved: req.approved === true, named: req.named ?? [] });
      return { cleared: req.ids.map((id) => ({ id, machine: id.split(":")[0]!, kind: "x", text: ITEMS.find((i) => i.id === id)!.text })), skipped: [] };
    },
  };
  return { core, calls };
}

let n = 0;
async function run(core: CleanupToolCore | undefined, args: unknown) {
  const reg = new Registry();
  reg.register(cleanupTool);
  return reg.runTool("cleanup", args, { agentId: "overlord", sessionId: `s-cleanup-${++n}`, toolCallId: "tc-1", workspace: "/tmp/ws", ...(core ? { core } : {}) });
}
const failed = (r: { details?: { isError?: boolean } }): boolean => r.details?.isError === true;

test("list: plain words grouped by machine, says what clears by itself, what needs a yes, what needs a name, and which machine did not answer", async () => {
  const { core, calls } = fakeCore();
  const res = await run(core, { action: "list" });
  assert.equal(failed(res), false);
  const t = text(res);
  assert.match(t, /ryzen/);
  assert.match(t, /effibit01/);
  assert.match(t, /ryzen:canvas_slot:s1/);
  assert.match(t, /clears by itself/i);
  assert.match(t, /needs the owner's yes/i);
  assert.match(t, /only if the owner names it/i);
  assert.match(t, /laptop.*offline/is);
  assert.deepEqual(calls.cleans, [], "listing never changes anything");
  assert.deepEqual(calls.approvals, []);
});

test("clean: a dead reference is cleared with no approval", async () => {
  const { core, calls } = fakeCore();
  const res = await run(core, { action: "clean", ids: ["ryzen:canvas_slot:s1"] });
  assert.equal(failed(res), false);
  assert.deepEqual(calls.approvals, []);
  assert.deepEqual(calls.cleans, [{ ids: ["ryzen:canvas_slot:s1"], approved: false, named: [] }]);
  assert.match(text(res), /Cleared 1/);
});

test("clean: a live mission app asks the owner first and closes only after yes; a no leaves it open", async () => {
  const yes = fakeCore({ approve: true });
  const ok = await run(yes.core, { action: "clean", ids: ["ryzen:mission_app:p-app", "ryzen:canvas_slot:s1"] });
  assert.equal(yes.calls.approvals.length, 1);
  assert.match(yes.calls.approvals[0]!, /God's Eye View/);
  assert.deepEqual(yes.calls.cleans.map((c) => [c.ids.sort(), c.approved]), [[["ryzen:canvas_slot:s1", "ryzen:mission_app:p-app"], true]]);
  assert.equal(failed(ok), false);

  const no = fakeCore({ approve: false });
  const denied = await run(no.core, { action: "clean", ids: ["ryzen:mission_app:p-app", "ryzen:canvas_slot:s1"] });
  assert.equal(no.calls.approvals.length, 1);
  assert.deepEqual(no.calls.cleans, [{ ids: ["ryzen:canvas_slot:s1"], approved: false, named: [] }], "only the dead reference went");
  assert.match(text(denied), /left open/i);
});

test("clean: no way to ask the owner means no live app is closed, but dead references still clear", async () => {
  const { core, calls } = fakeCore({ failApproval: true });
  const res = await run(core, { action: "clean", ids: ["ryzen:mission_app:p-app", "ryzen:canvas_slot:s1"] });
  assert.deepEqual(calls.cleans, [{ ids: ["ryzen:canvas_slot:s1"], approved: false, named: [] }]);
  assert.match(text(res), /left open/i);
});

test("clean: an attached tab or an app the owner opened is never closed unless named, and then still asks", async () => {
  const a = fakeCore();
  const unnamed = await run(a.core, { action: "clean", ids: ["effibit01:mission_app:x-tab"] });
  assert.deepEqual(a.calls.approvals, []);
  assert.deepEqual(a.calls.cleans, []);
  assert.match(text(unnamed), /only if the owner names it|you did not name/i);

  const b = fakeCore();
  const named = await run(b.core, { action: "clean", ids: ["effibit01:mission_app:x-tab"], named: ["effibit01:mission_app:x-tab"] });
  assert.equal(b.calls.approvals.length, 1);
  assert.match(b.calls.approvals[0]!, /you opened or attached|you attached/i);
  assert.deepEqual(b.calls.cleans, [{ ids: ["effibit01:mission_app:x-tab"], approved: true, named: ["effibit01:mission_app:x-tab"] }]);
  assert.equal(failed(named), false);
});

test("clean: an id that is not in the list is reported and never passed on; no ids is an error", async () => {
  const { core, calls } = fakeCore();
  const res = await run(core, { action: "clean", ids: ["ryzen:mission_app:p-made-up"] });
  assert.deepEqual(calls.cleans, []);
  assert.match(text(res), /not a leftover/i);
  const none = await run(core, { action: "clean" });
  assert.equal(failed(none), true);
});

test("the tool is offered only on a node that has the clean-up service, and the default registry carries it (not the built-in list)", async () => {
  const bare = await run(undefined, { action: "list" });
  assert.equal(failed(bare), true);
  assert.deepEqual(cleanupTools.map((t) => t.name), ["cleanup"]);
  assert.ok(createDefaultRegistry().forAgent(["cleanup"]).some((t) => t.name === "cleanup"));
  assert.ok(!builtinTools().some((t) => t.name === "cleanup"));
  assert.ok(new Registry());
});
