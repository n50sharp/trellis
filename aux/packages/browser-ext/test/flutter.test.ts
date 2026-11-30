// D40 (v0.11.0): a Flutter web tab paints its own buttons; the extension turns on the app's semantics tree itself
// so the snapshot lists them with names (and the "3D" control can be clicked by ref).
import test from "node:test";
import assert from "node:assert/strict";
import { DebuggerTabDriver } from "../src/index.ts";
import {
  ensureFlutterSemantics,
  FLUTTER_CLICK_EXPRESSION,
  FLUTTER_FOCUS_EXPRESSION,
  FLUTTER_PROBE_EXPRESSION,
  FLUTTER_RESTORE_EXPRESSION,
  FLUTTER_SURFACE_EXPRESSION,
} from "../src/snapshot.ts";

type Accepts = "click" | "pointer" | "keyboard" | "never";
const quad = (x: number, y: number, w: number, h: number) => [x, y, x + w, y, x + w, y + h, x, y + h];
const axNode = (id: number, role: string, name: string, backend?: number) => ({
  nodeId: String(id),
  role: { value: role },
  name: { value: name },
  ...(backend ? { backendDOMNodeId: backend } : {}),
  properties: [],
});

function flutterTab(accepts: Accepts) {
  const st = { enabled: false, surfaced: false, focused: false, mouse: [] as string[], evals: 0 };
  const box = () => (st.surfaced ? { x: 0, y: 0, w: 24, h: 24 } : { x: -1, y: -1, w: 1, h: 1 });
  const pageAx = () => [
    axNode(1, "link", "Terms", 11),
    ...(st.enabled ? [axNode(2, "button", "Tilt the view to 3D", 21), axNode(3, "button", "Zoom in", 22)] : [axNode(9, "button", "Enable accessibility", 12)]),
  ];
  const boxes: Record<number, number[]> = { 11: quad(10, 700, 50, 16), 12: quad(-1, -1, 1, 1), 21: quad(1208, 671, 40, 40), 22: quad(1344, 671, 40, 40) };
  const val = (value: unknown) => ({ result: { value } });
  const debuggerApi = {
    async attach() {},
    async detach() {},
    async sendCommand(_t: { tabId: number }, method: string, params?: Record<string, unknown>) {
      switch (method) {
        case "Runtime.evaluate": {
          const e = params?.expression;
          if (e === FLUTTER_PROBE_EXPRESSION) return val({ flutter: true, placeholder: !st.enabled, semantics: st.enabled ? 5 : 0, ...(st.enabled ? {} : { box: box() }) });
          if (e === FLUTTER_CLICK_EXPRESSION) {
            if (accepts === "click") st.enabled = true;
            return val(true);
          }
          if (e === FLUTTER_SURFACE_EXPRESSION) {
            st.surfaced = true;
            return val(box());
          }
          if (e === FLUTTER_RESTORE_EXPRESSION) {
            st.surfaced = false;
            return val(true);
          }
          if (e === FLUTTER_FOCUS_EXPRESSION) {
            st.focused = true;
            return val(true);
          }
          return val({ url: "https://earth.example/web/", title: "Google Earth", text: "", headings: [], viewport: { w: 1400, h: 900 } });
        }
        case "Input.dispatchMouseEvent": {
          st.mouse.push(String(params?.type));
          if (accepts === "pointer" && params?.type === "mouseReleased" && st.surfaced && Number(params.x) >= 0 && Number(params.x) <= 24) st.enabled = true;
          return {};
        }
        case "Input.dispatchKeyEvent":
          if (accepts === "keyboard" && params?.key === "Enter" && st.focused) st.enabled = true;
          return {};
        case "Accessibility.getFullAXTree":
          return { nodes: pageAx() };
        case "DOM.getBoxModel": {
          const q = boxes[Number(params?.backendNodeId)];
          if (!q) throw new Error("Could not find node with given id");
          return { model: { content: q } };
        }
        case "DOM.describeNode":
          return { node: { nodeName: "FLT-SEMANTICS", attributes: [] } };
        default:
          return {};
      }
    },
  };
  const chrome = { debugger: debuggerApi, tabs: { async get(id: number) { return { id, title: "Google Earth", url: "https://earth.example/web/" }; } } };
  return { driver: new DebuggerTabDriver({ chrome: chrome as never }), st };
}

for (const accepts of ["click", "pointer", "keyboard"] as const) {
  test(`D40: the snapshot of a Flutter tab lists the app's semantics buttons after enabling (placeholder accepts ${accepts})`, async () => {
    const t = flutterTab(accepts);
    await t.driver.attachTab(7);
    const snap = await t.driver.snapshot(7);
    assert.equal(t.st.enabled, true);
    assert.match(snap.text, /button "Tilt the view to 3D"/);
    assert.match(snap.text, /button "Zoom in"/);
    assert.doesNotMatch(snap.text, /Enable accessibility/);
    if (accepts === "pointer") assert.deepEqual(t.st.mouse, ["mouseMoved", "mousePressed", "mouseReleased"]);
    assert.equal(t.st.surfaced, false, "placeholder style restored");
  });
}

test("D40: a click on the enabled 3D button by ref lands on that button", async () => {
  const t = flutterTab("click");
  await t.driver.attachTab(7);
  const snap = await t.driver.snapshot(7);
  const ref = snap.refs.find((r) => r.name === "Tilt the view to 3D")!.ref;
  const r = await t.driver.act(7, { kind: "click", ref });
  assert.equal(r.ok, true);
  assert.deepEqual(r.point, { x: 1228, y: 691 });
});

test("D40: a non-Flutter tab costs one probe", async () => {
  const calls: string[] = [];
  const r = await ensureFlutterSemantics(async (m, p) => {
    calls.push(m);
    return { result: { value: { flutter: false } } };
  }, {});
  assert.equal(r.flutter, false);
  assert.deepEqual(calls, ["Runtime.evaluate"]);
});
