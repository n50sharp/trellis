// v1.1.1 D2 (research/v1.1-memory-skills/05-v1.1.1-design.md D2, decision 2): the Memory page's items route shows, per item,
// the items it is in an open conflict with (conflict_with, refs). Read-only: there is still no way to settle a conflict on
// the page (any write answers 405 with the words to say in chat). Real http server.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { handleMemoryHttp, type MemoryReadView, type MemoryRow } from "./memory_http.ts";

async function serve(t: { after(fn: () => unknown): void }, view: MemoryReadView): Promise<string> {
  const srv = http.createServer((req, res) => {
    void handleMemoryHttp(view, req, res).then((done) => {
      if (!done) res.writeHead(418).end();
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => {
    srv.closeAllConnections();
    srv.close();
  });
  return `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
}

test("D2 GET /mission/api/memory/items: an item in an open conflict carries conflict_with; settling it on the page is refused", async (t) => {
  const rows: MemoryRow[] = [
    { ref: "item:a", text: "The owner is vegetarian.", source: "overlord · you said", state: "open", conflict_with: ["item:b"] },
    { ref: "item:b", text: "The owner eats steak every week.", source: "overlord · you said", state: "open", conflict_with: ["item:a"] },
    { ref: "item:c", text: "The build server runs on port 9090.", source: "overlord · you said", state: "open" },
  ];
  const view: MemoryReadView = { items: async () => rows, notes: async () => [], skills: async () => [], changes: async () => [], lessons: async () => [], workflows: async () => [] };
  const base = await serve(t, view);
  const r = await fetch(`${base}/mission/api/memory/items?agent=overlord`);
  assert.equal(r.status, 200);
  const items = ((await r.json()) as { items: MemoryRow[] }).items;
  assert.deepEqual(
    items.map((i) => [i.ref, i.conflict_with ?? null]),
    [
      ["item:a", ["item:b"]],
      ["item:b", ["item:a"]],
      ["item:c", null],
    ],
  );
  for (const method of ["POST", "PUT", "DELETE"]) {
    const w = await fetch(`${base}/mission/api/memory/items`, { method, ...(method === "DELETE" ? {} : { body: JSON.stringify({ keep: "item:a" }), headers: { "Content-Type": "application/json" } }) });
    assert.equal(w.status, 405, method);
    await w.text();
  }
});
