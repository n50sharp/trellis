// B2 + R25 (card t_855551ba) in the extension: one ref spelling, stale-ref self-heal, click by text,
// pointer-only elements, x/y clicks, sensitive-field refusal for every click form.
import test from "node:test";
import assert from "node:assert/strict";
import { DebuggerTabDriver } from "../src/index.ts";
import { normalizeRef } from "../src/snapshot.ts";

type Ax = Record<string, unknown>;
const ax = (id: number, role: string, name: string, backend: number, properties: unknown[] = []): Ax => ({ nodeId: String(id), role: { value: role }, name: { value: name }, backendDOMNodeId: backend, properties });
const heading = (name: string): Ax => ({ nodeId: `h-${name}`, role: { value: "heading" }, name: { value: name } });
const quad = (x: number, y: number, w: number, h: number) => [x, y, x + w, y, x + w, y + h, x, y + h];

function setup(initial: { ax: Ax[]; boxes: Record<number, number[]>; tags?: Record<number, { nodeName: string; attributes: string[] }>; domSnapshot?: unknown; nodeAt?: (x: number, y: number) => number | undefined }) {
  const state = { ...initial };
  const commands: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const attached = new Set<number>();
  const debuggerApi = {
    async attach(t: { tabId: number }) {
      attached.add(t.tabId);
    },
    async detach(t: { tabId: number }) {
      attached.delete(t.tabId);
    },
    async sendCommand(t: { tabId: number }, method: string, params?: Record<string, unknown>) {
      commands.push({ method, params });
      switch (method) {
        case "Accessibility.getFullAXTree":
          return { nodes: state.ax };
        case "Runtime.evaluate":
          return { result: { value: { url: "https://app.example/", title: "God's Eye View", text: "map", headings: [], viewport: { w: 1280, h: 720 } } } };
        case "DOM.getBoxModel": {
          const q = state.boxes[Number(params?.backendNodeId)];
          if (!q) throw new Error("Could not find node with given id");
          return { model: { content: q } };
        }
        case "DOM.describeNode":
          return { node: state.tags?.[Number(params?.backendNodeId)] ?? { nodeName: "BUTTON", attributes: [] } };
        case "DOM.getNodeForLocation": {
          const id = state.nodeAt?.(Number(params?.x), Number(params?.y));
          if (id === undefined) throw new Error("No node found at given location");
          return { backendNodeId: id };
        }
        case "DOMSnapshot.captureSnapshot":
          return (state.domSnapshot ?? {}) as Record<string, unknown>;
        default:
          return {};
      }
    },
  };
  const chrome = { debugger: debuggerApi, tabs: { async get(id: number) { return { id, title: "God's Eye View", url: "https://app.example/" }; } } };
  const driver = new DebuggerTabDriver({ chrome: chrome as never });
  const presses = () => commands.filter((c) => c.method === "Input.dispatchMouseEvent" && c.params?.type === "mousePressed");
  return { driver, state, commands, presses };
}

test("normalizeRef maps e29, @e29, [e29] and [@e29] to e29", () => {
  for (const raw of ["e29", "@e29", "[e29]", "[@e29]", " @E29 "]) assert.equal(normalizeRef(raw), "e29", raw);
});

test("B2: the snapshot shows one spelling, e<N>, and e29, @e29 and [e29] all click the same element", async () => {
  const t = setup({ ax: [ax(1, "button", "Layers", 201)], boxes: { 201: quad(100, 200, 100, 40) } });
  await t.driver.attachTab(7);
  const snap = await t.driver.snapshot(7);
  const ref = snap.refs[0]!.ref;
  assert.match(ref, /^e\d+$/);
  assert.match(snap.text, new RegExp(`\\[${ref}\\] button "Layers"`));
  assert.doesNotMatch(snap.text, /\[@e/);
  for (const spelling of [ref, `@${ref}`, `[${ref}]`]) {
    const r = await t.driver.act(7, { kind: "click", ref: spelling });
    assert.equal(r.ok, true, spelling);
    assert.equal(r.ref, ref);
  }
  assert.equal(t.presses().length, 3);
});

test("a malformed ref and an unknown ref are stale_ref", async () => {
  const t = setup({ ax: [ax(1, "button", "Layers", 201)], boxes: { 201: quad(100, 200, 100, 40) } });
  await t.driver.attachTab(7);
  await t.driver.snapshot(7);
  for (const ref of ["layers", "e999", undefined]) {
    await assert.rejects(() => t.driver.act(7, { kind: "click", ref }), (e: Error & { code?: string }) => e.code === "stale_ref");
  }
});

test("R25: a re-rendered page heals a stale ref by role and name and clicks the new element", async () => {
  const t = setup({ ax: [heading("Map"), ax(1, "button", "Layers", 201), ax(2, "button", "Search", 202)], boxes: { 201: quad(10, 10, 100, 20), 202: quad(10, 50, 100, 20) } });
  await t.driver.attachTab(7);
  const old = (await t.driver.snapshot(7)).refs.find((r) => r.name === "Layers")!.ref;
  t.state.ax = [heading("Map"), ax(1, "button", "Layers", 301), ax(2, "button", "Search", 302)];
  t.state.boxes = { 301: quad(400, 100, 80, 40), 302: quad(400, 200, 80, 40) };
  const r = await t.driver.act(7, { kind: "click", ref: old });
  assert.equal(r.ok, true);
  assert.deepEqual(r.point, { x: 440, y: 120 });
  assert.equal((r.healed as { from: string }).from, old);
  assert.notEqual((r.healed as { to: string }).to, old);
  assert.match(String(r.summary), /was stale/);
  assert.equal(t.presses().length, 1);
});

test("R25: two same-named elements are not guessed; stale_ref carries the fresh snapshot, nothing is clicked", async () => {
  const t = setup({ ax: [heading("Map"), ax(1, "button", "Layers", 201)], boxes: { 201: quad(10, 10, 100, 20) } });
  await t.driver.attachTab(7);
  const old = (await t.driver.snapshot(7)).refs[0]!.ref;
  t.state.ax = [heading("Map"), ax(1, "button", "Layers", 301), ax(2, "button", "Layers", 302)];
  t.state.boxes = { 301: quad(400, 100, 80, 40), 302: quad(400, 200, 80, 40) };
  await assert.rejects(
    () => t.driver.act(7, { kind: "click", ref: old }),
    (e: Error & { code?: string }) => e.code === "stale_ref" && /2 elements have that role and name/.test(e.message) && /Interactive elements/.test(e.message),
  );
  assert.equal(t.presses().length, 0);
});

test("R25: the nearest heading breaks a tie", async () => {
  const t = setup({ ax: [heading("Toolbar"), ax(1, "button", "More", 201), heading("Footer"), ax(2, "button", "More", 202)], boxes: { 201: quad(10, 10, 50, 20), 202: quad(10, 500, 50, 20) } });
  await t.driver.attachTab(7);
  const footer = (await t.driver.snapshot(7)).refs.filter((r) => r.name === "More")[1]!.ref;
  t.state.ax = [heading("Toolbar"), ax(1, "button", "More", 301), heading("Footer"), ax(2, "button", "More", 302)];
  t.state.boxes = { 301: quad(70, 10, 50, 20), 302: quad(70, 500, 50, 20) };
  const r = await t.driver.act(7, { kind: "click", ref: footer });
  assert.deepEqual(r.point, { x: 95, y: 510 });
});

test("R25: a ref from an older snapshot never silently names another element", async () => {
  const t = setup({ ax: [ax(1, "button", "A", 201), ax(2, "button", "B", 202)], boxes: { 201: quad(0, 0, 10, 10), 202: quad(50, 50, 10, 10) } });
  await t.driver.attachTab(7);
  const first = await t.driver.snapshot(7);
  const refA = first.refs.find((r) => r.name === "A")!.ref;
  t.state.ax = [ax(2, "button", "B", 202)];
  const second = await t.driver.snapshot(7);
  assert.equal(second.refs.length, 1);
  assert.notEqual(second.refs[0]!.ref, refA, "numbers are not reused");
  await assert.rejects(() => t.driver.act(7, { kind: "click", ref: refA }), (e: Error & { code?: string }) => e.code === "stale_ref");
  assert.equal(t.presses().length, 0);
});

test("R25: click by text: exact, then case-insensitive contains; ambiguous and unknown texts are errors", async () => {
  const t = setup({
    ax: [ax(1, "button", "Layers", 201), ax(2, "menuitem", "Satellite view", 202), ax(3, "button", "Save", 203), ax(4, "link", "Save draft", 204)],
    boxes: { 201: quad(10, 10, 100, 20), 202: quad(10, 50, 100, 20), 203: quad(10, 90, 100, 20), 204: quad(10, 130, 100, 20) },
  });
  await t.driver.attachTab(7);
  assert.deepEqual((await t.driver.act(7, { kind: "click", text: "Layers" })).point, { x: 60, y: 20 });
  assert.deepEqual((await t.driver.act(7, { kind: "click", text: "Save" })).point, { x: 60, y: 100 }, "exact beats contains");
  assert.deepEqual((await t.driver.act(7, { kind: "click", text: "satellite" })).point, { x: 60, y: 60 });
  const before = t.presses().length;
  await assert.rejects(
    () => t.driver.act(7, { kind: "click", text: "sav" }),
    (e: Error & { code?: string }) => e.code === "ambiguous_target" && /Save/.test(e.message) && /Save draft/.test(e.message),
  );
  await assert.rejects(() => t.driver.act(7, { kind: "click", text: "Teleport" }), (e: Error & { code?: string }) => e.code === "target_not_found");
  assert.equal(t.presses().length, before, "nothing clicked on error");
});

test("R25: a sensitive field is never matched by its text, and a stale one is never re-found", async () => {
  const pwd = ax(1, "textbox", "Account Password", 201, [{ name: "editable", value: { value: true } }]);
  const t = setup({ ax: [pwd], boxes: { 201: quad(10, 10, 100, 20) }, tags: { 201: { nodeName: "INPUT", attributes: ["type", "password"] }, 301: { nodeName: "INPUT", attributes: ["type", "password"] } } });
  await t.driver.attachTab(7);
  const old = (await t.driver.snapshot(7)).refs[0]!.ref;
  await assert.rejects(() => t.driver.act(7, { kind: "click", text: "Password" }), (e: Error & { code?: string }) => e.code === "target_not_found");
  t.state.ax = [ax(1, "textbox", "Account Password", 301, [{ name: "editable", value: { value: true } }])];
  t.state.boxes = { 301: quad(10, 10, 100, 20) };
  await assert.rejects(() => t.driver.act(7, { kind: "type", ref: old, text: "hunter2" }), (e: Error & { code?: string }) => e.code === "approval_denied" || e.code === "stale_ref");
  assert.equal(t.commands.some((c) => c.method === "Input.insertText"), false);
});

test("R25: a pointer-only div gets a clickable ref; native controls and wrappers do not", async () => {
  // html(0) > body(1) > div(2, cursor:pointer, onclick) > span(3) > "Layers"(4); button(5); div(6, pointer) wrapping a real button(7).
  const strings = ["HTML", "BODY", "DIV", "SPAN", "#text", "BUTTON", "pointer", "auto", "onclick", "go()", "Layers"];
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
  const t = setup({ ax: [ax(1, "button", "Go", 15), ax(2, "button", "Inner", 17)], boxes: { 12: quad(100, 100, 80, 30), 15: quad(10, 10, 50, 20), 17: quad(10, 300, 90, 30) }, domSnapshot });
  await t.driver.attachTab(7);
  const snap = await t.driver.snapshot(7);
  const clickable = snap.refs.filter((r) => r.role === "clickable");
  assert.equal(clickable.length, 1, JSON.stringify(snap.refs));
  assert.equal(clickable[0]!.name, "Layers");
  assert.equal(snap.refs.filter((r) => r.name === "Go").length, 1);
  assert.deepEqual((await t.driver.act(7, { kind: "click", ref: clickable[0]!.ref })).point, { x: 140, y: 115 });
  assert.deepEqual((await t.driver.act(7, { kind: "click", text: "Layers" })).point, { x: 140, y: 115 });
});

test("R25: click at x,y dispatches the mouse events at that point; the snapshot states the page's CSS size", async () => {
  const t = setup({ ax: [], boxes: {} });
  await t.driver.attachTab(7);
  const snap = await t.driver.snapshot(7);
  assert.deepEqual(snap.viewport, { w: 1280, h: 720 });
  assert.match(snap.text, /Viewport: 1280x720 CSS px/);
  const r = await t.driver.act(7, { kind: "click", x: 612, y: 345 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.point, { x: 612, y: 345 });
  const pressed = t.presses()[0]!;
  assert.equal(pressed.params?.x, 612);
  assert.equal(pressed.params?.y, 345);
  await assert.rejects(() => t.driver.act(7, { kind: "click", x: -5, y: 10 }), (e: Error & { code?: string }) => e.code === "E_BAD_REQUEST");
});

test("R25: a click at x,y on a sensitive field is refused", async () => {
  const t = setup({
    ax: [],
    boxes: {},
    tags: { 501: { nodeName: "INPUT", attributes: ["type", "password"] } },
    nodeAt: (x, y) => (x === 50 && y === 60 ? 501 : undefined),
  });
  await t.driver.attachTab(7);
  await assert.rejects(() => t.driver.act(7, { kind: "click", x: 50, y: 60 }), (e: Error & { code?: string }) => e.code === "approval_denied");
  assert.equal(t.presses().length, 0);
  assert.equal((await t.driver.act(7, { kind: "click", x: 400, y: 400 })).ok, true, "a canvas point with no node is fine");
});
