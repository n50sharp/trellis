// X6 (Edge gone): when the add-on is paired but not connected (Edge is closed), open, attachApp, and explore.start
// fail plainly with E_UNAVAILABLE and edgeNotRunningText(...); never-paired still falls back with "not set up".
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createBrowserExt, edgeNotRunningText } from "./browser_ext.ts";
import { createLearnWiring, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";

function makeDisconnectedExt(paired: boolean) {
  const ext = createBrowserExt({
    nodeId: () => "effibit01",
    core: { call: async () => [] as never },
    publisher: { publish: async () => ({}) } as never,
    desktop: () => null,
    openTabWaitMs: 40,
    agentOpenWaitMs: 40,
    requestTimeoutMs: 40,
  });
  if (paired) {
    const { ticket } = ext.service.issueTicket();
    ext.service.pair(ticket);
  }
  return ext;
}

test("x6: edgeNotRunningText formats with and without app", () => {
  assert.equal(
    edgeNotRunningText("effibit01", "God's Eye View"),
    "Edge is not running on effibit01: open Edge and the God's Eye View tab, then ask again",
  );
  assert.equal(
    edgeNotRunningText("effibit01"),
    "Edge is not running on effibit01: open Edge and the app tab, then ask again",
  );
});

test("x6: paired add-on with no CDP base and no add-on connected -> panes.open rejects with E_UNAVAILABLE Edge-not-running text", async () => {
  const ext = makeDisconnectedExt(true);
  try {
    const panes = ext.panes<{ open(p: Record<string, unknown>): Promise<unknown> }>(null);
    await assert.rejects(
      panes.open({ agentId: "ag", url: "https://example.com/" }),
      (e: Error & { code?: string }) =>
        e.code === "E_UNAVAILABLE" &&
        /^Edge is not running on .+: open Edge and the app tab, then ask again$/.test(e.message),
    );
  } finally {
    ext.service.close();
  }
});

test("x6: paired add-on with no add-on connected -> attachApp rejects with E_UNAVAILABLE Edge-not-running text", async () => {
  const ext = makeDisconnectedExt(true);
  try {
    await assert.rejects(
      ext.attachApp({ since: Date.now(), waitMs: 60 }),
      (e: Error & { code?: string }) =>
        e.code === "E_UNAVAILABLE" &&
        /^Edge is not running on .+: open Edge and the app tab, then ask again$/.test(e.message),
    );
  } finally {
    ext.service.close();
  }
});

test("x6: never-paired add-on with a CDP base -> panes.open(real_browser: true) still falls back with not set up", async () => {
  const ext = makeDisconnectedExt(false);
  try {
    const base = {
      open: async (p: Record<string, unknown>) => ({
        pane: { pane_id: "p-1", app: "example.com", url: String(p["url"]) },
        snapshot: "ok",
      }),
      list: () => [],
    };
    const panes = ext.panes(base);
    const res = (await panes.open({ agentId: "ag", url: "https://example.com/", real_browser: true })) as { snapshot?: string };
    assert.match(res.snapshot ?? "", /^The Kheira browser add-on is not set up on /);
  } finally {
    ext.service.close();
  }
});

test("x6: createLearnWiring + nodeExploreSession().start with paired browserExt and no add-on connected -> rejects with E_UNAVAILABLE Edge-not-running text", async () => {
  const ext = makeDisconnectedExt(true);
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "x6-edgegone-"));
  const ctl: LearnPaneController = {
    list: () => [],
    get: () => undefined,
  };
  const approvals = createRunApprovals();
  approvals.setMissionMode("m1", "advisor");
  const wiring = createLearnWiring({
    controller: ctl,
    browserExt: ext.service,
    stateDir,
    approvals,
    mode: () => "advisor",
    append: async () => {},
    settleMs: 0,
  })!;
  try {
    assert.ok(wiring);
    const explore = nodeExploreSession();
    assert.ok(explore);
    await assert.rejects(
      explore.start({ pane_id: "x-1-1", agent: "ag" }),
      (e: Error & { code?: string }) =>
        e.code === "E_UNAVAILABLE" &&
        /^Edge is not running on .+: open Edge and the .+ tab, then ask again$/.test(e.message),
    );
  } finally {
    wiring.close();
    ext.service.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
