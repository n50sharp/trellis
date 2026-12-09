// v1.1.0 K1a probe (docs/80-hermes-v10-reuse-for-kheira.md row 13 & section 4 K1; loop guard E04-S04, docs/spec/01-prd.md).
// Screen-driving calls (pane_act) go through Registry.runTool and LoopGuard; since K1b they are never refused when snapshots change.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { GuardNotice } from "./guard.ts";
import { paneTools, type PaneToolHost } from "./pane.ts";
import { Registry } from "./registry.ts";
import { makeCtx, rmrf, tempDir } from "./testutil.ts";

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

// K1b (t_de631f11): the K1a probe confirmed the refusal at call 3 (E_CAP_REACHED); the guard is now result-aware and
// screen drivers are never refused, so the former todo test is a normal test.
test("K1b: 5 identical pane_act scroll calls with changing snapshots are never refused", async () => {
  const s = setupChangingScrollPane();
  try {
    let refusedAt: number | null = null;
    for (let i = 1; i <= 5; i++) {
      const r = await s.callScroll(i);
      if (refusedAt === null && r.isError) refusedAt = i;
      assert.equal(r.isError ?? false, false, `call ${i} should not be refused`);
    }
    console.log(`K1A a1=no refused_at=${refusedAt ?? "none"}`);
    assert.equal(s.getActSeq(), 5);
    assert.equal(s.notices.length, 0);
  } finally {
    s.done();
  }
});
