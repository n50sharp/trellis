// R154: PaneDriver.backendNodeOf gives the page node a ref is bound to (the hit test finds the click target by node, never by its text).
import assert from "node:assert/strict";
import { test } from "node:test";

import { PaneDriver } from "./actions.ts";
import { type CdpAxNode, RefStore } from "./snapshot.ts";

function quad(x: number, y: number, w: number, h: number): number[] {
  return [x, y, x + w, y, x + w, y + h, x, y + h];
}

const ax = (id: number, role: string, name: string, backend: number, props: CdpAxNode["properties"] = []): CdpAxNode => ({
  nodeId: String(id),
  role: { type: "role", value: role },
  name: { type: "computedString", value: name },
  backendDOMNodeId: backend,
  properties: props,
});
const root: CdpAxNode = { nodeId: "0", role: { type: "role", value: "RootWebArea" }, name: { type: "computedString", value: "God's Eye View" } };
const heading = (name: string): CdpAxNode => ({ nodeId: `h-${name}`, role: { type: "role", value: "heading" }, name: { type: "computedString", value: name }, properties: [{ name: "level", value: { type: "integer", value: 2 } }] });

function mock(state: { ax: CdpAxNode[]; boxes: Record<number, number[]>; tags?: Record<number, { nodeName: string; attributes: string[] }>; domSnapshot?: unknown }) {
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const cdp = {
    async send<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      calls.push({ method, params });
      switch (method) {
        case "Accessibility.getFullAXTree":
          return { nodes: [root, ...state.ax] } as T;
        case "Page.getLayoutMetrics":
          return { cssLayoutViewport: { clientWidth: 1280, clientHeight: 720 } } as T;
        case "Page.getFrameTree":
          return { frameTree: { frame: { id: "main", url: "https://app.example/" } } } as T;
        case "DOM.getBoxModel": {
          const q = state.boxes[Number(params?.backendNodeId)];
          if (!q) throw new Error("Could not find node with given id");
          return { model: { border: q } } as T;
        }
        case "DOM.describeNode":
          return { node: state.tags?.[Number(params?.backendNodeId)] ?? { nodeName: "BUTTON", attributes: [] } } as T;
        case "DOM.getNodeForLocation":
          return {} as T;
        case "DOMSnapshot.captureSnapshot":
          return (state.domSnapshot ?? {}) as T;
        case "Page.captureScreenshot":
          return { data: Buffer.from("jpg").toString("base64") } as T;
        default:
          return {} as T;
      }
    },
  };
  const mouse = () => calls.filter((c) => c.method === "Input.dispatchMouseEvent");
  return { cdp, calls, mouse };
}

function driverFor(m: ReturnType<typeof mock>, extra: { approvals?: string[] } = {}) {
  return new PaneDriver({
    cdp: m.cdp as never,
    refs: new RefStore(),
    paneId: "p-01TEST",
    leaseId: "lease-1",
    currentUrl: "https://app.example/",
    onApproval: async (req) => {
      extra.approvals?.push(req.ref);
      return { approved: true };
    },
  });
}

test("R154: backendNodeOf gives the node a snapshot ref is bound to; an unknown ref and a malformed one give none", async () => {
  const m = mock({ ax: [ax(1, "button", "Layers", 201), ax(2, "textbox", "Search flights", 202)], boxes: { 201: quad(10, 10, 100, 20), 202: quad(10, 50, 100, 20) } });
  const driver = driverFor(m);
  const snap = await driver.snapshot();
  const layers = snap.refs.find((r) => r.name === "Layers")!.ref;
  const search = snap.refs.find((r) => r.name === "Search flights")!.ref;
  assert.equal(driver.backendNodeOf(layers), 201);
  assert.equal(driver.backendNodeOf(`@${search}`), 202);
  assert.equal(driver.backendNodeOf("e9999"), undefined);
  assert.equal(driver.backendNodeOf("layers"), undefined);
});
