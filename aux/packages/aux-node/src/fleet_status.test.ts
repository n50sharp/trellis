import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { FleetDelivery } from "./fleet.ts";
import type { MissionsCorePort } from "./missions.ts";
import { announceMinionPageUrl, createFleetStatusTracker, wrapMissionsCoreWithPageUrls } from "./fleet_status.ts";

test("announceMinionPageUrl sends terminal.out with page_url via fleet.send", async () => {
  const sent: Array<{ method: string; params: unknown }> = [];
  const handle = await announceMinionPageUrl({
    url: "https://minion-1.tail0abc12.ts.net:4480/mission/",
    call: async (method, params) => {
      sent.push({ method, params });
      return { outbox_seq: 1 };
    },
  });
  handle.close();

  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.method, "fleet.send");
  const p = sent[0]!.params as { kind: string; payload: Record<string, unknown> };
  assert.equal(p.kind, "terminal.out");
  assert.equal(p.payload.page_url, "https://minion-1.tail0abc12.ts.net:4480/mission/");
  assert.equal(p.payload.decision, "permit");
  assert.equal(p.payload.exit_code, 0);
  assert.equal(p.payload.truncated, false);
  assert.equal(typeof p.payload.request_id, "string");
});

test("createFleetStatusTracker records page_url per node, persists to stateDir, and enriches fleet.status", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-status-"));
  try {
    const tracker = createFleetStatusTracker({
      stateDir,
      overlordPageUrl: async () => "https://ov.tail0abc12.ts.net/mission/",
    });

    assert.equal(tracker.record("n1", "terminal.out", { page_url: "https://m1.tail0abc12.ts.net:4480/mission/" }), true);
    assert.equal(tracker.record("n2", "hello", { page_url: "https://m2.tail0abc12.ts.net:4480/mission/" }), true);
    assert.equal(tracker.record("n3", "terminal.out", { page_url: "javascript:alert(1)" }), false);

    const enriched = (await tracker.enrich({
      role: "overlord",
      nodes: [{ node_id: "n1", state: "active" }, { node_id: "n2", state: "active" }, { node_id: "n3", state: "active" }],
    })) as { overlord_page_url?: string; nodes: Array<{ node_id: string; page_url?: string }> };

    assert.equal(enriched.overlord_page_url, "https://ov.tail0abc12.ts.net/mission/");
    assert.equal(enriched.nodes[0]!.page_url, "https://m1.tail0abc12.ts.net:4480/mission/");
    assert.equal(enriched.nodes[1]!.page_url, "https://m2.tail0abc12.ts.net:4480/mission/");
    assert.equal(enriched.nodes[2]!.page_url, undefined);

    // Reload from stateDir
    const reloaded = createFleetStatusTracker({ stateDir });
    const after = (await reloaded.enrich({ nodes: [{ node_id: "n1", state: "active" }] })) as {
      nodes: Array<{ node_id: string; page_url?: string }>;
    };
    assert.equal(after.nodes[0]!.page_url, "https://m1.tail0abc12.ts.net:4480/mission/");
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("wrapMissionsCoreWithPageUrls subscribes to hello + terminal.out and enriches fleet.status", async () => {
  const subs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  let unsubbed = false;
  const base: MissionsCorePort = {
    hello: async () => ({ role: "overlord", node_id: "ov-1" }),
    call: async <T>(method: string): Promise<T> => {
      if (method === "fleet.status") {
        return { role: "overlord", nodes: [{ node_id: "m1", state: "active" }] } as T;
      }
      return {} as T;
    },
    subscribe: (kinds, cb) => {
      subs.push({ kinds, cb });
      return () => {
        unsubbed = true;
      };
    },
    ledgerAppend: async () => [],
    reply: async () => {},
    ledgerRead: async () => [],
  };

  const wrapped = wrapMissionsCoreWithPageUrls(base);
  assert.equal(subs.length, 1);
  assert.deepEqual(subs[0]!.kinds, ["hello", "terminal.out"]);

  subs[0]!.cb({
    from: "m1",
    envelope: {
      kind: "terminal.out",
      payload: { request_id: "page_url:1", exit_code: 0, output: "", truncated: false, decision: "permit", page_url: "https://m1.ts.net:4480/mission/" },
    },
  });

  const st = (await wrapped.call("fleet.status", {})) as { nodes: Array<{ node_id: string; page_url?: string }> };
  assert.equal(st.nodes[0]!.page_url, "https://m1.ts.net:4480/mission/");
  wrapped.close();
  assert.equal(unsubbed, true);
});

test("announceMinionPageUrl re-announces on the refresh timer so an overlord restart recovers the URL (D30)", async () => {
  let n = 0;
  const handle = await announceMinionPageUrl({
    url: "https://m.tail0abc12.ts.net:4480/mission/",
    refreshMs: 10,
    call: async () => {
      n++;
      return {};
    },
  });
  // wait for the 3rd announce (up to 3 s): a fixed 80 ms window flaked under machine load (load avg 20-30)
  const deadline = Date.now() + 3000;
  while (n < 3 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
  handle.close();
  assert.ok(n >= 3, `expected repeated announces, got ${n}`);
});

test("cu43: wrapMissionsCoreWithPageUrls passes kinds through on ledgerRead and ledgerReadImported", async () => {
  const seen: unknown[][] = [];
  const base = {
    hello: async () => ({ role: "overlord" }),
    call: async () => ({}),
    subscribe: () => () => {},
    ledgerAppend: async () => [],
    reply: async () => {},
    ledgerRead: async (...args: unknown[]) => (seen.push(["own", ...args]), []),
    ledgerReadImported: async (...args: unknown[]) => (seen.push(["imported", ...args]), []),
  } as unknown as MissionsCorePort;
  type Read = (from_seq: number, limit: number, kinds: string[]) => Promise<unknown>;
  const wrapped = wrapMissionsCoreWithPageUrls(base) as unknown as { ledgerRead: Read; ledgerReadImported: Read; close(): void };
  await wrapped.ledgerRead(3, 10, ["mission_recommendation"]);
  await wrapped.ledgerReadImported(4, 20, ["mission_recommendation"]);
  wrapped.close();
  assert.deepEqual(seen, [
    ["own", 3, 10, ["mission_recommendation"]],
    ["imported", 4, 20, ["mission_recommendation"]],
  ]);
});
