// One ref spelling, stale-ref self-heal, click by text, pointer-only elements, x/y clicks.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { PaneDriver } from "./actions.ts";
import { type CdpAxNode, RefStore, normalizeRef } from "./snapshot.ts";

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

describe("B2: one ref spelling", () => {
  test("normalizeRef maps e29, @e29, [e29] and [@e29] to e29", () => {
    for (const raw of ["e29", "@e29", "[e29]", "[@e29]", " @E29 ", "[ e29 ]"]) assert.equal(normalizeRef(raw), "e29", raw);
    assert.notEqual(normalizeRef("29"), "e29");
  });

  test("e29, @e29 and [e29] all resolve and click the same element", async () => {
    const m = mock({ ax: [ax(1, "button", "Layers", 201)], boxes: { 201: quad(10, 10, 100, 20) } });
    const driver = driverFor(m);
    const snap = await driver.snapshot();
    const ref = snap.refs[0]!.ref;
    assert.match(ref, /^e\d+$/, "the snapshot shows the plain e<N> spelling");
    for (const spelling of [ref, `@${ref}`, `[${ref}]`, `[@${ref}]`]) {
      const r = await driver.act({ kind: "click", ref: spelling }, { skipSnapshot: true });
      assert.equal(r.ok, true, spelling);
      if (r.ok && r.kind !== "batch") assert.equal(r.target_ref, ref);
    }
  });

  test("a malformed ref is still invalid_ref", async () => {
    const m = mock({ ax: [ax(1, "button", "Layers", 201)], boxes: { 201: quad(10, 10, 100, 20) } });
    const driver = driverFor(m);
    await driver.snapshot();
    const r = await driver.act({ kind: "click", ref: "layers" }, { skipSnapshot: true });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.error.code, "invalid_ref");
  });
});

describe("R25: stale ref heals by role and name", () => {
  test("a re-rendered page (new nodes, same menu) heals the old ref and clicks the new element", async () => {
    const state = { ax: [heading("Map"), ax(1, "button", "Layers", 201), ax(2, "button", "Search", 202)], boxes: { 201: quad(10, 10, 100, 20), 202: quad(10, 50, 100, 20) } as Record<number, number[]> };
    const m = mock(state);
    const driver = driverFor(m);
    const first = await driver.snapshot();
    const old = first.refs.find((r) => r.name === "Layers")!.ref;
    // The app re-renders: the old DOM nodes are gone, new ones appear at a different place.
    state.ax = [heading("Map"), ax(1, "button", "Layers", 301), ax(2, "button", "Search", 302)];
    state.boxes = { 301: quad(400, 100, 80, 40), 302: quad(400, 200, 80, 40) };
    m.calls.length = 0;
    const r = await driver.act({ kind: "click", ref: old }, { skipSnapshot: true });
    assert.equal(r.ok, true);
    if (!r.ok || r.kind === "batch") return;
    assert.equal(r.healed?.from, old);
    assert.notEqual(r.healed?.to, old);
    assert.deepEqual(r.point, { x: 440, y: 120 });
    assert.ok(m.mouse().some((c) => c.params?.type === "mousePressed" && c.params.x === 440 && c.params.y === 120));
    assert.match(r.summary, /was stale/);
  });

  test("a stale ref after navigation heals when exactly one element has the same role and name", async () => {
    const state = { ax: [ax(1, "button", "Layers", 201)], boxes: { 201: quad(10, 10, 100, 20) } as Record<number, number[]> };
    const m = mock(state);
    const driver = driverFor(m);
    const first = await driver.snapshot();
    const old = first.refs[0]!.ref;
    driver.notifyNavigation("https://app.example/two");
    state.ax = [ax(1, "button", "Layers", 401)];
    state.boxes = { 401: quad(30, 30, 100, 20) };
    const r = await driver.act({ kind: "click", ref: old }, { skipSnapshot: true });
    assert.equal(r.ok, true);
    if (r.ok && r.kind !== "batch") assert.deepEqual(r.point, { x: 80, y: 40 });
  });

  test("two matches with the same heading are not guessed: stale_ref plus the fresh snapshot", async () => {
    const state = { ax: [heading("Map"), ax(1, "button", "Layers", 201)], boxes: { 201: quad(10, 10, 100, 20) } as Record<number, number[]> };
    const m = mock(state);
    const driver = driverFor(m);
    const old = (await driver.snapshot()).refs.find((r) => r.name === "Layers")!.ref;
    state.ax = [heading("Map"), ax(1, "button", "Layers", 301), ax(2, "button", "Layers", 302)];
    state.boxes = { 301: quad(400, 100, 80, 40), 302: quad(400, 200, 80, 40) };
    m.calls.length = 0;
    const r = await driver.act({ kind: "click", ref: old }, { skipSnapshot: true });
    assert.equal(r.ok, false);
    if (r.ok) return;
    assert.equal(r.error.code, "stale_ref");
    assert.match(r.error.message, /2 elements have that role and name/);
    assert.match(r.error.message, /\[e\d+\]/, "carries an excerpt of the fresh snapshot");
    assert.equal(m.mouse().length, 0, "nothing was clicked");
  });

  test("the heading breaks a tie between two same-named buttons", async () => {
    const state = { ax: [heading("Toolbar"), ax(1, "button", "More", 201), heading("Footer"), ax(2, "button", "More", 202)], boxes: { 201: quad(10, 10, 50, 20), 202: quad(10, 500, 50, 20) } as Record<number, number[]> };
    const m = mock(state);
    const driver = driverFor(m);
    const refs = (await driver.snapshot()).refs.filter((r) => r.name === "More");
    const footerOld = refs[1]!.ref;
    state.ax = [heading("Toolbar"), ax(1, "button", "More", 301), heading("Footer"), ax(2, "button", "More", 302)];
    state.boxes = { 301: quad(70, 10, 50, 20), 302: quad(70, 500, 50, 20) };
    const r = await driver.act({ kind: "click", ref: footerOld }, { skipSnapshot: true });
    assert.equal(r.ok, true);
    if (r.ok && r.kind !== "batch") assert.deepEqual(r.point, { x: 95, y: 510 });
  });

  test("a stale sensitive field is never re-found: type is refused, not redirected", async () => {
    const state = {
      ax: [ax(1, "textbox", "Account Password", 201, [{ name: "editable", value: { type: "boolean", value: true } }])],
      boxes: { 201: quad(10, 10, 100, 20) } as Record<number, number[]>,
      tags: { 201: { nodeName: "INPUT", attributes: ["type", "password"] }, 301: { nodeName: "INPUT", attributes: ["type", "password"] } } as Record<number, { nodeName: string; attributes: string[] }>,
    };
    const m = mock(state);
    const driver = driverFor(m);
    const old = (await driver.snapshot()).refs[0]!.ref;
    state.ax = [ax(1, "textbox", "Account Password", 301, [{ name: "editable", value: { type: "boolean", value: true } }])];
    state.boxes = { 301: quad(10, 10, 100, 20) };
    m.calls.length = 0;
    const r = await driver.act({ kind: "type", ref: old, text: "hunter2" }, { skipSnapshot: true });
    assert.equal(r.ok, false);
    assert.equal(m.calls.some((c) => c.method === "Input.insertText"), false);
  });
});

describe("R25: click by visible text", () => {
  const base = () => ({
    ax: [ax(1, "button", "Layers", 201), ax(2, "menuitem", "Satellite view", 202), ax(3, "button", "Save", 203), ax(4, "link", "Save draft", 204)],
    boxes: { 201: quad(10, 10, 100, 20), 202: quad(10, 50, 100, 20), 203: quad(10, 90, 100, 20), 204: quad(10, 130, 100, 20) } as Record<number, number[]>,
  });

  test("an exact text match clicks that element", async () => {
    const m = mock(base());
    const r = await driverFor(m).act({ kind: "click", text: "Layers" }, { skipSnapshot: true });
    assert.equal(r.ok, true);
    if (r.ok && r.kind !== "batch") assert.deepEqual(r.point, { x: 60, y: 20 });
  });

  test("exact beats contains: Save is the button, not Save draft", async () => {
    const m = mock(base());
    const r = await driverFor(m).act({ kind: "click", text: "Save" }, { skipSnapshot: true });
    assert.equal(r.ok, true);
    if (r.ok && r.kind !== "batch") assert.deepEqual(r.point, { x: 60, y: 100 });
  });

  test("case-insensitive contains finds 'Satellite view' from 'satellite'", async () => {
    const m = mock(base());
    const r = await driverFor(m).act({ kind: "click", text: "satellite" }, { skipSnapshot: true });
    assert.equal(r.ok, true);
    if (r.ok && r.kind !== "batch") assert.deepEqual(r.point, { x: 60, y: 60 });
  });

  test("an ambiguous text is an error that lists the candidates and clicks nothing", async () => {
    const m = mock(base());
    const r = await driverFor(m).act({ kind: "click", text: "sav" }, { skipSnapshot: true });
    assert.equal(r.ok, false);
    if (r.ok) return;
    assert.equal(r.error.code, "ambiguous_target");
    assert.match(r.error.message, /Save/);
    assert.match(r.error.message, /Save draft/);
    assert.equal(m.mouse().length, 0);
  });

  test("an unknown text is target_not_found", async () => {
    const m = mock(base());
    const r = await driverFor(m).act({ kind: "click", text: "Teleport" }, { skipSnapshot: true });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.error.code, "target_not_found");
  });

  test("a sensitive field is never matched by its text", async () => {
    const m = mock({
      ax: [ax(1, "textbox", "Account Password", 201, [{ name: "editable", value: { type: "boolean", value: true } }])],
      boxes: { 201: quad(10, 10, 100, 20) },
      tags: { 201: { nodeName: "INPUT", attributes: ["type", "password"] } },
    });
    const r = await driverFor(m).act({ kind: "click", text: "Password" }, { skipSnapshot: true });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.error.code, "target_not_found");
    assert.equal(m.mouse().length, 0);
  });

  test("a delete button clicked by text still waits for the owner's approval", async () => {
    const m = mock({ ax: [ax(1, "button", "Delete order", 201)], boxes: { 201: quad(10, 10, 100, 20) } });
    const approvals: string[] = [];
    const r = await driverFor(m, { approvals }).act({ kind: "click", text: "Delete order" }, { skipSnapshot: true });
    assert.equal(r.ok, true);
    assert.equal(approvals.length, 1, "the approval gate saw the click");
  });
});

describe("R25: clickable non-ARIA elements get refs", () => {
  // Document: html(0) > body(1) > div#menu(2, cursor:pointer, onclick) > span(3) > "Layers"(4); button(5); div(6, cursor:pointer) wraps a real button(7).
  const strings = ["HTML", "BODY", "DIV", "SPAN", "#text", "BUTTON", "pointer", "auto", "onclick", "go()", "Layers", "Go"];
  const domSnapshot = {
    strings,
    documents: [
      {
        nodes: {
          parentIndex: [-1, 0, 1, 2, 3, 1, 1, 6],
          nodeType: [1, 1, 1, 1, 3, 1, 1, 1],
          nodeName: [0, 1, 2, 3, 4, 5, 2, 5],
          nodeValue: [-1, -1, -1, -1, 10, -1, -1, -1],
          backendNodeId: [10, 11, 12, 13, 14, 15, 16, 17],
          attributes: [[], [], [8, 9], [], [], [], [], []],
        },
        layout: { nodeIndex: [0, 1, 2, 3, 5, 6, 7], styles: [[7], [7], [6], [6], [7], [6], [6]] },
      },
    ],
  };

  test("a pointer-only div with a name gets a clickable ref; native and wrapper elements do not", async () => {
    const m = mock({
      ax: [ax(1, "button", "Go", 15), ax(2, "button", "Inner", 17)],
      boxes: { 12: quad(100, 100, 80, 30), 15: quad(10, 10, 50, 20), 16: quad(10, 300, 90, 30), 17: quad(10, 300, 90, 30) },
      domSnapshot,
    });
    const driver = driverFor(m);
    const snap = await driver.snapshot();
    const clickable = snap.refs.filter((r) => r.role === "clickable");
    assert.equal(clickable.length, 1, JSON.stringify(snap.refs));
    assert.equal(clickable[0]!.name, "Layers");
    assert.equal(snap.refs.filter((r) => r.name === "Go").length, 1, "the real button is not duplicated");
    const r = await driver.act({ kind: "click", ref: clickable[0]!.ref }, { skipSnapshot: true });
    assert.equal(r.ok, true);
    if (r.ok && r.kind !== "batch") assert.deepEqual(r.point, { x: 140, y: 115 });
    const byText = await driver.act({ kind: "click", text: "Layers" }, { skipSnapshot: true });
    assert.equal(byText.ok, true);
  });

  test("a browser without DOMSnapshot still snapshots", async () => {
    const m = mock({ ax: [ax(1, "button", "Go", 15)], boxes: { 15: quad(10, 10, 50, 20) } });
    const snap = await driverFor(m).snapshot();
    assert.equal(snap.refs.length, 1);
  });
});

describe("R25: x/y click and screenshot size", () => {
  test("click at x,y dispatches the mouse events at that point and is recorded as a raw tier act", async () => {
    const m = mock({ ax: [], boxes: {} });
    const approvals: string[] = [];
    const r = await driverFor(m, { approvals }).act({ kind: "click", x: 612, y: 345 }, { skipSnapshot: true });
    assert.equal(r.ok, true);
    if (!r.ok || r.kind === "batch") return;
    assert.equal(r.tier, "raw");
    assert.deepEqual(r.point, { x: 612, y: 345 });
    const pressed = m.mouse().find((c) => c.params?.type === "mousePressed");
    assert.equal(pressed?.params?.x, 612);
    assert.equal(pressed?.params?.y, 345);
    assert.equal(approvals.length, 1, "a blind coordinate click still goes through the approval gate");
  });

  test("the screenshot result states the page's CSS size", async () => {
    const m = mock({ ax: [], boxes: {} });
    const r = await driverFor(m).act({ kind: "screenshot" });
    assert.equal(r.ok, true);
    if (!r.ok || r.kind === "batch") return;
    assert.deepEqual(r.viewport, { w: 1280, h: 720 });
    assert.match(r.summary, /1280x720 CSS px/);
  });
});

// PaneDriver.backendNodeOf gives the page node a ref is bound to (the hit test finds the click target by node, never by its text).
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
