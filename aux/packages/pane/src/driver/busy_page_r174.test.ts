// R174 (Changi run 3, 8 Dec): on God's Eye View with 11.6K aircraft drawn, every page read took 30 to 60 s. The page had 43 controls; the read
// asked the browser two questions per control, one after the other (DOM.getBoxModel then DOM.describeNode), and each answer waited for the
// busy page's next frame. These tests give every DOM answer a delay, like that page, and check the read stays bounded.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { PaneDriver } from "./actions.ts";
import { RefStore, captureSnapshot, type CdpAxNode, type RefScope } from "./snapshot.ts";

const scope: RefScope = { paneId: "p-R174", leaseId: "lease-1", frameId: "main", documentGeneration: 1 };
const root: CdpAxNode = { nodeId: "0", role: { type: "role", value: "RootWebArea" }, name: { type: "computedString", value: "God's Eye View" } };
const button = (i: number): CdpAxNode => ({ nodeId: String(i), role: { type: "role", value: "button" }, name: { type: "computedString", value: `Layer ${i}: OFF` }, backendDOMNodeId: 1000 + i });
const quad = (x: number, y: number, w: number, h: number): number[] => [x, y, x + w, y, x + w, y + h, x, y + h];

/** A page whose DOM answers each take `delayMs` (the busy page's frame); counts every call. */
function busyPage(o: { controls: number; delayMs: number; axDelayMs?: number; domSnapshot?: unknown; boxes?: Record<number, number[]> }) {
  const ax = [root, ...Array.from({ length: o.controls }, (_, i) => button(i + 1))];
  const calls: string[] = [];
  const later = <T>(ms: number, v: T): Promise<T> => new Promise((res) => setTimeout(() => res(v), ms));
  const cdp = {
    async send<T>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<T> {
      calls.push(method);
      const id = Number(params?.backendNodeId) - 1000;
      const answer = (): unknown => {
        switch (method) {
          case "Accessibility.getFullAXTree":
            return { nodes: ax };
          case "Page.getLayoutMetrics":
            return { cssLayoutViewport: { clientWidth: 1280, clientHeight: 720 } };
          case "Page.getFrameTree":
            return { frameTree: { frame: { id: "main", url: "http://127.0.0.1:42003/" } } };
          case "DOM.getBoxModel":
            return { model: { border: o.boxes?.[Number(params?.backendNodeId)] ?? quad(10, 10 + id * 12, 200, 10) } };
          case "DOM.describeNode":
            return { node: { nodeName: "BUTTON", attributes: [] } };
          case "DOMSnapshot.captureSnapshot":
            return o.domSnapshot ?? {};
          default:
            return {};
        }
      };
      const ms = method.startsWith("DOM.") ? o.delayMs : method === "Accessibility.getFullAXTree" ? (o.axDelayMs ?? 0) : 0;
      // a call that runs out of its own time fails like the real client does (CdpError timeout)
      if (opts?.timeoutMs !== undefined && ms > opts.timeoutMs) {
        await later(opts.timeoutMs, undefined);
        throw Object.assign(new Error(`CDP call ${method} timed out after ${opts.timeoutMs}ms`), { name: "CdpError", code: "timeout" });
      }
      return later(ms, answer() as T);
    },
  };
  return { cdp, calls };
}

describe("R174: a page read stays bounded on a busy page", () => {
  test("43 controls whose DOM answers each take 60 ms are all read in under 1.5 s (the look-ups go out together, not one by one)", async () => {
    const page = busyPage({ controls: 43, delayMs: 60 });
    const t0 = Date.now();
    const snap = await captureSnapshot({ cdp: page.cdp as never, refs: new RefStore(), scope });
    const took = Date.now() - t0;
    assert.equal(snap.refs.length, 43, snap.text);
    assert.ok(took < 1500, `the read took ${took} ms`);
  });

  test("a page slower than the read's time limit gives what was read in time, every control still listed, and says it is partial", async () => {
    const page = busyPage({ controls: 20, delayMs: 250 });
    const t0 = Date.now();
    const snap = await captureSnapshot({ cdp: page.cdp as never, refs: new RefStore(), scope, deadlineMs: 600 });
    const took = Date.now() - t0;
    assert.ok(took < 1500, `the read took ${took} ms`);
    assert.equal(snap.partial, true);
    for (let i = 1; i <= 20; i += 1) assert.ok(snap.text.includes(`Layer ${i}: OFF`), `control ${i} listed:\n${snap.text}`);
    assert.match(snap.text, /page was busy/i);
  });

  test("a read with no options ends within the step check's 4 s cap on a page that answers each question after 800 ms", async () => {
    const page = busyPage({ controls: 12, delayMs: 800, axDelayMs: 800 });
    const t0 = Date.now();
    const snap = await captureSnapshot({ cdp: page.cdp as never, refs: new RefStore(), scope });
    const took = Date.now() - t0;
    assert.ok(took < 4000, `the read took ${took} ms`);
    assert.equal(snap.refs.length, 12, snap.text);
  });

  test("tag and attributes come from the one DOM snapshot: no describeNode per control", async () => {
    // DOMSnapshot string table: 0 BUTTON, 1 INPUT, 2 placeholder, 3 Search places, 4 BODY
    const ids = Array.from({ length: 5 }, (_, i) => 1001 + i);
    const domSnapshot = {
      strings: ["BUTTON", "INPUT", "placeholder", "Search places", "BODY"],
      documents: [{ nodes: { parentIndex: [-1, 0, 0, 0, 0, 0], nodeType: [1, 1, 1, 1, 1, 1], nodeName: [4, 1, 0, 0, 0, 0], backendNodeId: [900, ...ids], attributes: [[], [2, 3], [], [], [], []] }, layout: { nodeIndex: [], styles: [] } }],
    };
    const page = busyPage({ controls: 5, delayMs: 5, domSnapshot });
    const snap = await captureSnapshot({ cdp: page.cdp as never, refs: new RefStore(), scope });
    assert.equal(page.calls.filter((m) => m === "DOM.describeNode").length, 0, page.calls.join(","));
    assert.equal(page.calls.filter((m) => m === "DOMSnapshot.captureSnapshot").length, 1);
    assert.equal(snap.refs.length, 5);
  });

  test("the drawn map's canvas is skipped: a pointer element inside a <canvas> is not listed", async () => {
    // 0 BODY, 1 CANVAS, 2 DIV inside the canvas (cursor pointer) with text "Drag to rotate", 3 its text node; 4 DIV outside (cursor pointer) "Layers"
    const domSnapshot = {
      strings: ["BODY", "CANVAS", "DIV", "#text", "Drag to rotate", "pointer", "auto", "Layers"],
      documents: [{ nodes: { parentIndex: [-1, 0, 1, 2, 0, 4], nodeType: [1, 1, 1, 3, 1, 3], nodeName: [0, 1, 2, 3, 2, 3], nodeValue: [-1, -1, -1, 4, -1, 7], backendNodeId: [10, 11, 12, 13, 14, 15], attributes: [[], [], [], [], [], []] }, layout: { nodeIndex: [0, 1, 2, 4], styles: [[6], [6], [5], [5]] } }],
    };
    const page = busyPage({ controls: 1, delayMs: 1, domSnapshot, boxes: { 12: quad(300, 300, 100, 30), 14: quad(300, 400, 100, 30) } });
    const snap = await captureSnapshot({ cdp: page.cdp as never, refs: new RefStore(), scope });
    const clickable = snap.refs.filter((r) => r.role === "clickable").map((r) => r.name);
    assert.deepEqual(clickable, ["Layers"], snap.text);
  });

  test("two reads of one pane at the same time share one page read", async () => {
    const page = busyPage({ controls: 3, delayMs: 50 });
    const driver = new PaneDriver({ cdp: page.cdp as never, refs: new RefStore(), paneId: "p-R174", leaseId: "lease-1", currentUrl: "http://127.0.0.1:42003/" });
    const [a, b] = await Promise.all([driver.snapshot({ budget: "postAction" }), driver.snapshot()]);
    assert.equal(page.calls.filter((m) => m === "Accessibility.getFullAXTree").length, 1, page.calls.join(","));
    assert.equal(a.refs.length, 3);
    assert.equal(b.refs.length, 3);
    // a later read is a new read
    await driver.snapshot();
    assert.equal(page.calls.filter((m) => m === "Accessibility.getFullAXTree").length, 2);
  });
});
