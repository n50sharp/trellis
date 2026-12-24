// Assist operate context: canvas pane formatting ("the app on screen is ...") and context merging.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createOperateContext, formatCanvasContext, normalizeCanvasContext } from "./context.ts";

test("formatCanvasContext describes main and second canvas panes with 'the app on screen is'", () => {
  const text = formatCanvasContext({
    main_canvas: {
      node_id: "ryzen",
      pane_id: "p-123",
      url: "http://localhost:3000/agents",
      title: "Mission Control",
    },
    second_canvas: {
      node_id: "minion-1",
      pane_id: "p-456",
      url: "https://shop.example/orders",
      title: "Shop",
    },
  });
  assert.match(text, /The app on screen in the main canvas is Mission Control \(http:\/\/localhost:3000\/agents\) on ryzen, pane p-123/);
  assert.match(text, /second canvas shows Shop \(https:\/\/shop\.example\/orders\) on minion-1, pane p-456/);
});

test("formatCanvasContext handles empty or second-only canvas", () => {
  assert.equal(formatCanvasContext(null), "No app is shown on the canvas.");
  const secondOnly = formatCanvasContext({
    main_canvas: null,
    second_canvas: { node_id: "n2", pane_id: "p-2", url: "https://logs.example", title: "Logs" },
  });
  assert.match(secondOnly, /The second canvas shows Logs \(https:\/\/logs\.example\) on n2, pane p-2/);
});

test("normalizeCanvasContext validates shape and drops invalid entries", () => {
  assert.deepEqual(
    normalizeCanvasContext({
      main_canvas: { node_id: "n1", pane_id: "p1", url: "http://a.test", title: "A" },
      second_canvas: { node_id: "n2" },
    }),
    {
      main_canvas: { node_id: "n1", pane_id: "p1", url: "http://a.test", title: "A" },
      second_canvas: null,
    },
  );
});

test("createOperateContext merges base snapshot with canvas context and on_screen text", async () => {
  const ctxFn = createOperateContext({
    base: async (id) => ({ mission: id, steps: [{ n: 1, state: "done" }] }),
    canvas: async () => ({
      main_canvas: { node_id: "ryzen", pane_id: "p-9", url: "http://app.test", title: "App" },
      second_canvas: null,
    }),
  });
  const snap = await ctxFn("m-1");
  assert.equal(snap.mission, "m-1");
  assert.deepEqual(snap.main_canvas, { node_id: "ryzen", pane_id: "p-9", url: "http://app.test", title: "App" });
  assert.equal(snap.second_canvas, null);
  assert.match(String(snap.on_screen), /The app on screen in the main canvas is App \(http:\/\/app\.test\) on ryzen, pane p-9/);
});
