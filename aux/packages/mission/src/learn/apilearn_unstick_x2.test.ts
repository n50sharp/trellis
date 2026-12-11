// X2 pin: a capture that fails to open after the owner's yes says why, leaves nothing running, and the next start works.
// Stub ports taken from src/learn/apilearn.test.ts (rig).
import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiLearnService, LearnError, type ApiCaptureHandle, type ApiLearnPorts } from "./index.ts";

function rig(o: { probe?: boolean; approved?: boolean; openFailsOnce?: boolean } = {}) {
  const st = { approvals: 0, opened: 0, stopped: 0, audit: [] as string[] };
  const handle: ApiCaptureHandle = {
    async stop() {
      st.stopped++;
      return { origin: "https://app.test", started_at: 1000, stopped_at: 2000, seen: 0, dropped: {}, calls: [] };
    },
    counts: () => ({ seen: 0, kept: 0, dropped: {}, writes: 0 }),
  };
  const ports: ApiLearnPorts = {
    mode: () => "advisor",
    app: () => ({ name: "Orders console", origin: "https://app.test" }),
    approve: async () => {
      st.approvals++;
      return { approved: o.approved ?? true };
    },
    ...(o.probe ? { probe: async () => {} } : {}),
    openCapture: async () => {
      st.opened++;
      if (o.openFailsOnce && st.opened === 1) throw new Error("the browser did not answer in 30 s");
      return handle;
    },
    saveCapture: async () => ({ ref: `sha256:${"a".repeat(64)}`, sha256: "a".repeat(64), bytes: 100, expires_at: "2026-12-07T00:00:00.000Z" }),
    audit: (kind) => void st.audit.push(kind),
  };
  const svc = new ApiLearnService({ ports, timer: () => () => {} });
  return { svc, st };
}

test("x2: a capture that times out after the yes says why, leaves nothing running, and the next start works", async () => {
  const { svc, st } = rig({ probe: true, openFailsOnce: true });
  await assert.rejects(svc.start({ pane_id: "p1" }), (e: LearnError) => {
    assert.equal(e.code, "E_NOT_FOUND");
    assert.equal(e.message, "cannot look at the app's network: the browser did not answer in 30 s. Nothing was recorded: reload the app (or attach its tab again in the Kheira add-on), then try again");
    return true;
  });
  assert.equal(st.approvals, 1);
  assert.equal(svc.status().learning, false);
  assert.equal(svc.status().sessions.length, 0);
  assert.deepEqual(st.audit, []);

  const s = await svc.start({ pane_id: "p1" });
  assert.equal(s.state, "learning");
  assert.equal(st.opened, 2);
});

test("x2: without a probe, a capture opened before the card is stopped when the owner says no", async () => {
  const { svc, st } = rig({ approved: false });
  await assert.rejects(svc.start({ pane_id: "p1" }), (e: LearnError) => e.code === "E_DENIED");
  assert.equal(st.opened, 1);
  assert.equal(st.stopped, 1);
  assert.equal(svc.status().learning, false);
});
