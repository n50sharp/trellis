// D97 (D96 review): Watch/Learn Stop saves the steps and runs the skill's one test run (up to 30 s) while the Learn API data-call capture
// may still be on. The test run's own calls must not be kept as the app's data calls: the capture is held for the test run (add-on path).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createLearnWiring } from "./wire_learn.ts";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));
const URL0 = "https://mail.example/inbox";
const mkCall = (n: number, p: string) => ({ n, t: Date.now(), method: "GET", url: `https://mail.example${p}`, host: "mail.example", path: p, write: false, status: 200, request: {}, response: { sha256: String(n).padEnd(64, "0"), bytes: 10 } });

test("D97: on an add-on tab, calls the app makes during the skill's test run are not kept in the data-call capture", async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d97-hold-"));
  const approvals = createRunApprovals();
  const calls: ReturnType<typeof mkCall>[] = [];
  let onCall: ((c: unknown) => void) | undefined;
  let onEvent: ((ev: Record<string, unknown>) => void) | undefined;
  let handler: { startRec(p: string, n: string, a?: string): Promise<unknown>; stopRec(p: string, s?: boolean): Promise<unknown>; startApi(p: string, a?: string): Promise<unknown>; stopApi(p: string): Promise<Record<string, unknown>> } | undefined;
  const emit = (c: ReturnType<typeof mkCall>): void => {
    calls.push(c);
    onCall?.(c);
  };
  const fakeExt = {
    isExtId: (id: string) => id.startsWith("x-"),
    list: () => [{ pane_id: "x-11", title: "Inbox", app: "Inbox", url: URL0 }],
    setLearnHandler: (h: typeof handler) => void (handler = h),
    startWatchMe: async (_p: string, cb: (ev: Record<string, unknown>) => void) => void (onEvent = cb),
    stopWatchMe: async () => {},
    startNetCapture: async (_p: string, _o: string, cb: (c: unknown) => void) => void (onCall = cb),
    stopNetCapture: async () => ({ seen: calls.length, dropped: {}, calls }),
    snapshot: async () => ({ text: ["Page: Inbox", `URL: ${URL0}`, "Viewport: 1280x800 CSS px", "", "Interactive elements:", '[e1] button "Compose"'].join("\n"), url: URL0, title: "Inbox" }),
    act: async () => {
      emit(mkCall(2, "/api/made-by-the-test-run")); // the app answers the replayed click with a call of its own
      return { ok: true, result: "ok", summary: "done" };
    },
  };
  const w = createLearnWiring({ controller: null, browserExt: fakeExt as never, stateDir: state, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "ryzen" })!;
  try {
    const rec = handler!.startRec("x-11", "Open compose", "Inbox");
    const api = handler!.startApi("x-11", "Inbox");
    for (let i = 0; i < 100 && approvals.pending().length < 1; i++) await tick();
    assert.ok(approvals.decide(approvals.pending()[0]!.id, "approve", "owner"));
    await rec;
    await api;
    onEvent!({ type: "down", x: 40, y: 20, button: "left", clicks: 1, vw: 1280, vh: 800, url: URL0, target: { role: "button", name: "Compose" } });
    emit(mkCall(1, "/api/inbox")); // the owner's own click made this one
    await tick(20);
    // Stop, as the panel does: the steps first (this runs the test run), then the data calls
    const res = (await handler!.stopRec("x-11", true)) as { skill?: { test?: { status: string } } };
    assert.equal(res.skill?.test?.status, "working");
    await tick(5);
    emit(mkCall(3, "/api/after-stop-of-steps"));
    const done = await handler!.stopApi("x-11");
    const ref = (done["capture"] as { ref: string } | null)?.ref ?? "";
    const doc = JSON.parse(fs.readFileSync(path.join(state, ref.replace(/^file:/, "")), "utf8")) as { calls: Array<{ path: string }> };
    assert.deepEqual(doc.calls.map((c) => c.path), ["/api/inbox", "/api/after-stop-of-steps"], "the test run's own call is not a data call of the app");
  } finally {
    w.close();
  }
});
