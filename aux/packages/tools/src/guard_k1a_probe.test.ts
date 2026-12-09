// v1.1.0 K1a probe (docs/80-hermes-v10-reuse-for-kheira.md row 13 & section 4 K1; loop guard E04-S04, docs/spec/01-prd.md).
// Checks whether screen-driving calls (pane_act) go through Registry.runTool and hit LoopGuard even when snapshots change.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { GuardNotice } from "./guard.ts";
import { paneTools, type PaneToolHost } from "./pane.ts";
import { Registry } from "./registry.ts";
import { makeCtx, rmrf, tempDir, text } from "./testutil.ts";

function setupChangingScrollPane() {
  let actSeq = 0;
  let snapSeq = 0;
  const notices: GuardNotice[] = [];
  const host: PaneToolHost = {
    async open(p) {
      return {
        pane: { pane_id: "p-1", app: "https://shop.example", url: p.url, lease: { state: "agent", holder: "agent" } },
        snapshot: "[e1] row 0",
      };
    },
    async snapshot() {
      snapSeq++;
      return { text: `[e1] row ${snapSeq}`, url: "https://shop.example/list", title: "List" };
    },
    async act(_id, _agent, request) {
      actSeq++;
      return {
        ok: true,
        step: 1,
        kind: String(request.kind),
        summary: `Scrolled ${actSeq}`,
        snapshot: { text: `[e1] row ${actSeq}`, url: "https://shop.example/list", title: "List" },
      };
    },
    async yieldLease() {
      return { state: "paused", holder: "none" };
    },
    async canvasShow(id, _agent, canvas) {
      return { pane_id: id, canvas };
    },
    list(agent) {
      return agent === "agent-test"
        ? [{ pane_id: "p-1", app: "https://shop.example", url: "https://shop.example/list", lease: { state: "agent", holder: "agent" } }]
        : [];
    },
  };

  const reg = new Registry();
  for (const t of paneTools(() => host)) reg.register(t);
  const ws = tempDir();
  const ctx = makeCtx(ws, { onGuardNotice: (n) => notices.push(n) });
  return {
    reg,
    ctx,
    notices,
    getActSeq: () => actSeq,
    callScroll: (i: number) => reg.runTool("pane_act", { pane_id: "p-1", kind: "scroll", direction: "down" }, { ...ctx, toolCallId: `tc-${i}` }),
    done: () => rmrf(ws),
  };
}

test("K1a probe: 5 identical pane_act scroll calls with changing snapshots through registry.runTool", async () => {
  const s = setupChangingScrollPane();
  try {
    let refusedAt: number | null = null;
    let refusalText = "";
    const results = [];
    for (let i = 1; i <= 5; i++) {
      const r = await s.callScroll(i);
      results.push(r);
      if (refusedAt === null && r.isError) {
        refusedAt = i;
        refusalText = text(r);
      }
    }

    console.log(`K1A a1=${refusedAt !== null ? "yes" : "no"} refused_at=${refusedAt ?? "none"} a2=${JSON.stringify(refusalText)}`);

    // Today (before K1b): Registry.runTool checks LoopGuard (args-only, limit 3) before running pane_act,
    // so call 3 (and 4, 5) are refused even though each scroll returns a new snapshot.
    assert.equal(refusedAt, 3);
    assert.equal(s.getActSeq(), 2);
    assert.equal(results[0]!.isError ?? false, false);
    assert.equal(results[1]!.isError ?? false, false);
    for (const i of [2, 3, 4]) {
      assert.equal(results[i]!.isError, true);
      assert.match(text(results[i]!), /^E_CAP_REACHED pane_act called (3|4|5) times in a row with identical arguments; call refused\. Change the arguments or try another approach\.$/);
    }
    assert.equal(refusalText, "E_CAP_REACHED pane_act called 3 times in a row with identical arguments; call refused. Change the arguments or try another approach.");
    assert.equal(s.notices.length, 3);
    assert.deepEqual(s.notices[0], { kind: "loop", detail: "pane_act called 3 times in a row with identical arguments; call refused" });
  } finally {
    s.done();
  }
});

test("K1b wanted: 5 identical pane_act scroll calls with changing snapshots are never refused", { todo: "K1b" }, async () => {
  const s = setupChangingScrollPane();
  try {
    for (let i = 1; i <= 5; i++) {
      const r = await s.callScroll(i);
      assert.equal(r.isError ?? false, false, `call ${i} should not be refused`);
    }
    assert.equal(s.getActSeq(), 5);
    assert.equal(s.notices.length, 0);
  } finally {
    s.done();
  }
});
