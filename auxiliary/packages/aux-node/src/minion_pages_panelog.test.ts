import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createLogger, type LogRecord } from "../../aux-sdk/src/log.ts";
import { startMinionPages, type MinionPaneRow } from "./minion_pages.ts";

test("open-app + close-app for a kheira pane writes exactly one pane opened and one pane closed line with origin only", async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "minionpages-panelog-"));
  const records: LogRecord[] = [];
  const logger = createLogger({ sinks: [(r) => records.push(r)] });

  const panes = new Map<string, MinionPaneRow>();
  let seq = 0;

  const h = await startMinionPages({
    stateDir,
    port: 0,
    join: async () => ({ state: "joined" }),
    login: () => "sam",
    nodeId: async () => "ryzen",
    log: logger as never,
    panesHost: {
      list: () => [...panes.values()],
      open: async (input) => {
        const paneId = `p-local-${++seq}`;
        const url = String(input.url ?? "");
        const title = input.title ?? "Kheira";
        panes.set(paneId, {
          pane_id: paneId,
          kind: "browser",
          title,
          url,
          opened_at: new Date().toISOString(),
          lease: { state: "human", holder: "owner" },
        });
        return { pane_id: paneId, url, title };
      },
      close: async (paneId) => {
        panes.delete(paneId);
      },
      lease: async () => ({ ok: true }),
      input: async () => ({ ok: true, events: 0 }),
    },
    canvas: { cache: { listPanes: () => [] }, handle: async () => false } as never,
  });

  t.after(async () => {
    await h.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${h.port}`;

  const openRes = await fetch(`${base}/mission/api/minion/open-app`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://example.com/private/page?secret=xyz", real_browser: false }),
  });
  assert.equal(openRes.status, 200);
  const openJson = (await openRes.json()) as { pane_id: string };

  assert.equal(records.length, 1);
  assert.equal(records[0]!.level, "info");
  assert.equal(records[0]!.msg, "pane opened");
  assert.equal(records[0]!.source, "kheira");
  assert.equal(records[0]!.opened_by, "owner");
  assert.equal(records[0]!.pane_id, openJson.pane_id);
  assert.equal(records[0]!.origin, "https://example.com");

  const closeRes = await fetch(`${base}/mission/api/minion/close-app`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pane_id: openJson.pane_id }),
  });
  assert.equal(closeRes.status, 200);

  assert.equal(records.length, 2);
  assert.equal(records[1]!.level, "info");
  assert.equal(records[1]!.msg, "pane closed");
  assert.equal(records[1]!.source, "kheira");
  assert.equal(records[1]!.closed_by, "api");
  assert.equal(records[1]!.pane_id, openJson.pane_id);
  assert.equal(records[1]!.origin, "https://example.com");

  const serialized = JSON.stringify(records);
  assert.equal(serialized.includes("/private/page"), false);
  assert.equal(serialized.includes("secret=xyz"), false);
});
