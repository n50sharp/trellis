// D49 (v0.11.1): pane lists without duplicates (keep the browser_ext entry).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createCanvasRoutes } from "../../canvas/src/server/index.ts";
import { startMinionPages } from "./minion_pages.ts";

test("D49: an attached tab held by both browserExt and panesHost comes back once, as browser_ext, from both minion routes", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "d49-"));
  const canvas = createCanvasRoutes({ onError: () => {} });

  const extRow = {
    pane_id: "x-128649483-8be294",
    source: "browser_ext" as const,
    opened_by: "owner",
    opened_at: "2026-11-30T10:00:00.000Z",
    title: "God's Eye View",
    url: "https://god.example.com/",
    lease: { state: "agent" as const, holder: "agent" },
  };
  const localDup = {
    pane_id: "x-128649483-8be294",
    title: "God's Eye View",
    url: "https://god.example.com/",
    opened_by: "mission" as const,
    opened_at: "2026-11-30T10:00:00.000Z",
    lease: { state: "agent" as const, holder: "agent" },
  };
  const localOther = {
    pane_id: "p-local-1",
    title: "Orders console",
    url: "http://127.0.0.1:51763/",
    opened_by: "mission" as const,
    opened_at: "2026-11-30T09:00:00.000Z",
    lease: { state: "agent" as const, holder: "agent" },
  };

  const srv = await startMinionPages({
    core: { call: async () => ({}) } as never,
    stateDir,
    port: 0,
    nodeId: async () => "n-eff",
    canvas,
    panesHost: {
      list: () => [localDup, localOther],
      open: async () => { throw new Error("unused"); },
      close: async () => {},
      lease: async () => ({ ok: true }),
      input: async () => ({ ok: true, events: 0 }),
    },
    browserExt: {
      handle: async () => false,
      list: () => [extRow as never],
      canAttach: () => false,
      attachUpgrade: () => false,
      status: () => ({ paired: true, attached: 1 }),
    } as never,
    onError: () => {},
  });
  if (!srv) throw new Error("minion pages failed to start");

  try {
    const base = `http://127.0.0.1:${srv.port}`;
    const minionList = await (await fetch(`${base}/mission/api/minion/panes`)).json() as { panes: Array<Record<string, unknown>> };
    assert.equal(minionList.panes.length, 2);
    const extInMinion = minionList.panes.filter((p) => p.pane_id === "x-128649483-8be294");
    assert.equal(extInMinion.length, 1);
    assert.equal(extInMinion[0]!.source, "browser_ext");

    const canvasList = await (await fetch(`${base}/canvas/api/panes`)).json() as { panes: Array<Record<string, unknown>> };
    assert.equal(canvasList.panes.length, 2);
    const extInCanvas = canvasList.panes.filter((p) => p.pane_id === "x-128649483-8be294");
    assert.equal(extInCanvas.length, 1);
    assert.equal(extInCanvas[0]!.source, "browser_ext");
  } finally {
    await srv.close();
  }
});
