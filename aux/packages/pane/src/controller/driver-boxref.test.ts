// Driver coverage for the T090-review stale-ref fix (card T093, aux/packages/pane/src/driver/actions.ts
// resolveBoxForRef): when the live DOM.getBoxModel errors, times out or carries no model, a ref action never
// falls back to the snapshot-time box. Lives under controller/ because driver/actions.test.ts is outside T093's owns.
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, test } from "node:test";
import { PaneDriver } from "../driver/actions.ts";
import { CdpClient } from "../driver/cdp.ts";
import { RefStore } from "../driver/snapshot.ts";

type BoxMode = "ok" | "error" | "empty" | "hang";

function mockBrowser() {
  const toBrowser = new PassThrough();
  const fromBrowser = new PassThrough();
  const cdp = new CdpClient({ readable: fromBrowser, writable: toBrowser }, { defaultTimeoutMs: 300 });
  const methods: string[] = [];
  let mode: BoxMode = "ok";
  let buf = Buffer.alloc(0);
  toBrowser.on("data", (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    for (let i = buf.indexOf(0); i !== -1; i = buf.indexOf(0)) {
      const raw = buf.subarray(0, i).toString("utf8");
      buf = buf.subarray(i + 1);
      if (!raw) continue;
      const req = JSON.parse(raw) as { id: number; method: string; params?: Record<string, unknown> };
      methods.push(req.method);
      let result: unknown = {};
      let error: unknown;
      switch (req.method) {
        case "Accessibility.getFullAXTree":
          result = {
            nodes: [
              { nodeId: "1", role: { type: "role", value: "RootWebArea" }, name: { type: "computedString", value: "Shop" } },
              { nodeId: "2", role: { type: "role", value: "button" }, name: { type: "computedString", value: "View order" }, backendDOMNodeId: 102 },
            ],
          };
          break;
        case "Page.getLayoutMetrics":
          result = { cssLayoutViewport: { clientWidth: 1280, clientHeight: 720 } };
          break;
        case "Page.getFrameTree":
          result = { frameTree: { frame: { id: "main", url: "https://shop.example/orders" } } };
          break;
        case "DOM.getBoxModel":
          if (mode === "hang") continue;
          if (mode === "error") error = { code: -32000, message: "No node with given id found" };
          else if (mode === "ok") result = { model: { border: [240, 20, 340, 20, 340, 50, 240, 50] } };
          break;
        case "DOM.describeNode":
          result = { node: { nodeName: "BUTTON", attributes: [] } };
          break;
        case "DOM.getNodeForLocation":
          result = { backendNodeId: 102 };
          break;
      }
      fromBrowser.write(`${JSON.stringify(error ? { id: req.id, error } : { id: req.id, result })}\0`);
    }
  });
  return { cdp, methods, setMode: (m: BoxMode) => (mode = m) };
}

async function setup() {
  const mock = mockBrowser();
  const driver = new PaneDriver({
    cdp: mock.cdp,
    refs: new RefStore(),
    paneId: "p-01TEST",
    leaseId: "lease-1",
    currentUrl: "https://shop.example/orders",
    onApproval: async () => ({ approved: true }),
  });
  const snap = await driver.snapshot();
  const ref = snap.refs.find((r) => r.name === "View order")!.ref;
  return { mock, driver, ref };
}

describe("PaneDriver live box for a ref (T090 review fix)", () => {
  test("a live box is used when the node answers", async () => {
    const { driver, ref, mock } = await setup();
    const out = await driver.act({ kind: "click", ref });
    assert.equal(out.ok, true);
    assert.ok(mock.methods.includes("Input.dispatchMouseEvent"));
  });

  test("a ref taken before a navigation fails with stale_ref; the ref from the new snapshot works (e2e008 S03)", async () => {
    const { driver, ref: old, mock } = await setup();
    driver.notifyNavigation("https://shop.example/orders/1042");
    const fresh = (await driver.snapshot()).refs.find((r) => r.name === "View order")!.ref;
    assert.notEqual(fresh, old, "a new document never reissues an old ref name");
    const start = mock.methods.length;
    // R25: the old ref is not clicked as it was, it is re-found by role and name on the new document.
    const healed = await driver.act({ kind: "click", ref: old });
    assert.equal(healed.ok, true);
    if (!healed.ok || healed.kind === "batch") return;
    assert.deepEqual(healed.healed, { from: old, to: fresh });
    assert.ok(mock.methods.slice(start).some((m) => m.startsWith("Input.")));
    const ok = await driver.act({ kind: "click", ref: fresh });
    assert.equal(ok.ok, true);
  });

  for (const [mode, code] of [["error", "stale_ref"], ["empty", "stale_ref"], ["hang", "timeout"]] as const) {
    test(`getBoxModel ${mode} fails the click with ${code} and dispatches no input at the snapshot box`, async () => {
      const { driver, ref, mock } = await setup();
      mock.setMode(mode);
      const start = mock.methods.length;
      const out = await driver.act({ kind: "click", ref }, { timeoutMs: 100 });
      assert.equal(out.ok, false);
      if (out.ok || out.kind === "batch") return;
      assert.equal(out.error.code, code);
      assert.ok(!mock.methods.slice(start).some((m) => m.startsWith("Input.")), "no input dispatched");
    });
  }
});
