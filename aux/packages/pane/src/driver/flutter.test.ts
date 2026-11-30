// D40 (v0.11.0): Flutter web pages paint their own buttons; Trellis turns on the semantics tree itself.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  ensureFlutterSemantics,
  FLUTTER_CLICK_EXPRESSION,
  FLUTTER_FOCUS_EXPRESSION,
  FLUTTER_PROBE_EXPRESSION,
  FLUTTER_RESTORE_EXPRESSION,
  FLUTTER_SURFACE_EXPRESSION,
  parseFlutterProbe,
} from "./flutter.ts";
import { captureSnapshot, RefStore, type CdpAxNode, type RefScope } from "./snapshot.ts";

type Accepts = "click" | "pointer" | "keyboard" | "never";

/** A Flutter-like page: hidden placeholder at (-1,-1) 1x1, a canvas, and semantics nodes only after activation. */
function flutterPage(accepts: Accepts, opts: { flutter?: boolean; semanticsAlready?: boolean } = {}) {
  const state = {
    enabled: opts.semanticsAlready === true,
    surfaced: false,
    focused: false,
    calls: [] as string[],
    mouse: [] as Array<{ type: string; x: number; y: number }>,
  };
  const isFlutter = opts.flutter !== false;
  const placeholderBox = () => (state.surfaced ? { x: 0, y: 0, w: 24, h: 24 } : { x: -1, y: -1, w: 1, h: 1 });
  const send = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
    state.calls.push(method);
    if (method === "Runtime.evaluate") {
      const e = params.expression;
      const val = (value: unknown) => ({ result: { value } });
      if (e === FLUTTER_PROBE_EXPRESSION) {
        if (!isFlutter) return val({ flutter: false });
        return val({ flutter: true, placeholder: !state.enabled, semantics: state.enabled ? 4 : 0, ...(state.enabled ? {} : { box: placeholderBox() }) });
      }
      if (e === FLUTTER_CLICK_EXPRESSION) {
        if (accepts === "click") state.enabled = true;
        return val(true);
      }
      if (e === FLUTTER_SURFACE_EXPRESSION) {
        state.surfaced = true;
        return val(placeholderBox());
      }
      if (e === FLUTTER_RESTORE_EXPRESSION) {
        state.surfaced = false;
        return val(true);
      }
      if (e === FLUTTER_FOCUS_EXPRESSION) {
        state.focused = true;
        return val(true);
      }
      return val(undefined);
    }
    if (method === "Input.dispatchMouseEvent") {
      const m = { type: String(params.type), x: Number(params.x), y: Number(params.y) };
      state.mouse.push(m);
      const b = placeholderBox();
      const hit = m.x >= b.x && m.x <= b.x + b.w && m.y >= b.y && m.y <= b.y + b.h;
      if (accepts === "pointer" && m.type === "mouseReleased" && hit && state.surfaced) state.enabled = true;
      return {};
    }
    if (method === "Input.dispatchKeyEvent") {
      if (accepts === "keyboard" && params.key === "Enter" && state.focused) state.enabled = true;
      return {};
    }
    return {};
  };
  return { send, state };
}

const fast = { waitMs: 0, pollMs: 1, sleep: async () => {} };

describe("ensureFlutterSemantics", () => {
  test("a page that is not Flutter costs one probe and nothing else", async () => {
    const page = flutterPage("click", { flutter: false });
    const r = await ensureFlutterSemantics(page.send, {}, fast);
    assert.deepEqual(r, { flutter: false, enabled: false, semantics: 0 });
    assert.deepEqual(page.state.calls, ["Runtime.evaluate"]);
  });

  test("an app whose semantics tree is already on is left alone", async () => {
    const page = flutterPage("click", { semanticsAlready: true });
    const r = await ensureFlutterSemantics(page.send, {}, fast);
    assert.equal(r.via, "already");
    assert.equal(page.state.mouse.length, 0);
  });

  test("synthetic click on the placeholder enables it", async () => {
    const page = flutterPage("click");
    const r = await ensureFlutterSemantics(page.send, {}, fast);
    assert.equal(r.enabled, true);
    assert.equal(r.via, "click");
    assert.equal(page.state.mouse.length, 0, "no pointer events needed");
  });

  test("when the synthetic click is ignored, a real pointer click at the placeholder's own box enables it", async () => {
    const page = flutterPage("pointer");
    const r = await ensureFlutterSemantics(page.send, {}, fast);
    assert.equal(r.enabled, true);
    assert.equal(r.via, "pointer");
    assert.deepEqual(page.state.mouse.map((m) => m.type), ["mouseMoved", "mousePressed", "mouseReleased"]);
    assert.equal(page.state.surfaced, false, "placeholder style restored after the click");
  });

  test("falls back to focus + Enter", async () => {
    const page = flutterPage("keyboard");
    const r = await ensureFlutterSemantics(page.send, {}, fast);
    assert.equal(r.via, "keyboard");
    assert.equal(r.enabled, true);
  });

  test("an app that never enables is reported, and not retried forever", async () => {
    const page = flutterPage("never");
    const key = {};
    const a = await ensureFlutterSemantics(page.send, key, fast);
    assert.equal(a.enabled, false);
    assert.equal(a.flutter, true);
    await ensureFlutterSemantics(page.send, key, fast);
    const callsAfterTwo = page.state.calls.length;
    await ensureFlutterSemantics(page.send, key, fast);
    // third round only probes
    assert.equal(page.state.calls.length, callsAfterTwo + 1);
  });

  test("a send that throws never breaks the snapshot, but a detached tab does propagate", async () => {
    const r = await ensureFlutterSemantics(async () => {
      throw new Error("boom");
    }, {}, fast);
    assert.equal(r.flutter, false);
    await assert.rejects(
      ensureFlutterSemantics(async () => {
        throw Object.assign(new Error("gone"), { code: "detached" });
      }, {}, fast),
    );
  });

  test("parseFlutterProbe tolerates junk", () => {
    assert.equal(parseFlutterProbe(undefined).flutter, false);
    assert.equal(parseFlutterProbe({ result: { value: { url: "x" } } }).flutter, false);
  });
});

describe("captureSnapshot on a Flutter-like page", () => {
  const scope: RefScope = { paneId: "p-flt", leaseId: "l1", frameId: "main", documentGeneration: 1 };

  test("before enabling the snapshot shows only links; after, the app's semantics buttons are listed with names", async () => {
    const page = flutterPage("pointer"); // synthetic click ignored: must go through the real pointer path
    const baseAx: CdpAxNode[] = [
      { nodeId: "1", role: { type: "role", value: "RootWebArea" }, name: { type: "computedString", value: "Google Earth" } },
      { nodeId: "2", role: { type: "role", value: "link" }, name: { type: "computedString", value: "Terms" }, backendDOMNodeId: 11 },
    ];
    const flutterAx: CdpAxNode[] = [
      { nodeId: "3", role: { type: "role", value: "button" }, name: { type: "computedString", value: "3D" }, backendDOMNodeId: 21 },
      { nodeId: "4", role: { type: "role", value: "button" }, name: { type: "computedString", value: "Zoom in" }, backendDOMNodeId: 22 },
    ];
    const boxes: Record<number, number[]> = {
      11: [10, 700, 60, 700, 60, 716, 10, 716],
      21: [1200, 300, 1240, 300, 1240, 330, 1200, 330],
      22: [1200, 400, 1240, 400, 1240, 430, 1200, 430],
    };
    const cdp = {
      async send(method: string, params?: Record<string, unknown>) {
        if (method === "Accessibility.getFullAXTree") return { nodes: page.state.enabled ? [...baseAx, ...flutterAx] : baseAx };
        if (method === "Page.getLayoutMetrics") return { cssLayoutViewport: { clientWidth: 1280, clientHeight: 800 } };
        if (method === "DOM.getBoxModel") {
          const q = boxes[Number(params?.backendNodeId)];
          if (!q) throw new Error("no box");
          return { model: { border: q } };
        }
        if (method === "DOM.describeNode") return { node: { nodeName: "FLT-SEMANTICS", attributes: [] } };
        return page.send(method, params ?? {});
      },
    };
    const snap = await captureSnapshot({ cdp: cdp as never, refs: new RefStore(), scope });
    assert.ok(snap.text.includes('button "3D"'), snap.text);
    assert.ok(snap.text.includes('button "Zoom in"'), snap.text);
    assert.equal(page.state.enabled, true);
  });
});
