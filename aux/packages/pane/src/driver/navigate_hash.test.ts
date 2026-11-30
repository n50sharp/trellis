// D48 (v0.11.1): a hash-only (same-document) navigation never fires Page.loadEventFired, so the navigate action must not wait
// for it (it timed out after 15 s on the 30 Nov test run). A full navigation still waits.
import assert from "node:assert/strict";
import { test } from "node:test";

import { CdpError } from "./cdp.ts";
import { PaneDriver } from "./actions.ts";

/** A CDP stand-in: Page.navigate answers with or without a loaderId; the load event is fired only when `fireLoad` says so. */
function fakeCdp(o: { sameDocument: boolean; fireLoad: boolean }) {
  const calls: string[] = [];
  let waiters: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];
  return {
    calls,
    cdp: {
      async send(method: string): Promise<unknown> {
        calls.push(method);
        if (method === "Page.navigate") {
          if (o.fireLoad) setTimeout(() => waiters.forEach((w) => w.resolve()), 30);
          return o.sameDocument ? { frameId: "main" } : { frameId: "main", loaderId: "L1" };
        }
        return {};
      },
      waitForEvent(method: string, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<unknown> {
        calls.push(`wait:${method}`);
        return new Promise((resolve, reject) => {
          waiters.push({ resolve: () => resolve({}), reject });
          const t = setTimeout(() => reject(new CdpError("timeout", `${method} timed out`)), opts.timeoutMs ?? 15_000);
          opts.signal?.addEventListener("abort", () => (clearTimeout(t), reject(new CdpError("aborted", "aborted"))), { once: true });
        });
      },
      on: () => () => undefined,
    },
  };
}

function driverFor(cdp: unknown): PaneDriver {
  return new PaneDriver({ cdp: cdp as never, paneId: "p-01TEST", leaseId: "lease-1", currentUrl: "https://shop.example/orders", defaultTimeoutMs: 2_000 });
}

test("a hash-only navigate answers at once and does not wait for the load event", async () => {
  const f = fakeCdp({ sameDocument: true, fireLoad: false });
  const t0 = Date.now();
  const r = await driverFor(f.cdp).act({ kind: "navigate", url: "https://shop.example/orders#details" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.navigated, true);
  assert.ok(Date.now() - t0 < 1_000, `took ${Date.now() - t0} ms`);
});

test("a full navigate still waits for the load event", async () => {
  const f = fakeCdp({ sameDocument: false, fireLoad: true });
  const t0 = Date.now();
  const r = await driverFor(f.cdp).act({ kind: "navigate", url: "https://shop.example/cart" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(f.calls.includes("wait:Page.loadEventFired"));
  assert.ok(Date.now() - t0 >= 25, "it waited for the load event");
});
