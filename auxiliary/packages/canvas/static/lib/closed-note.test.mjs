import assert from "node:assert/strict";
import { test } from "node:test";
import { CLOSED_TEXT, closedMessage, isClosedAnswer, isClosedItem, mountClosedNote } from "./closed-note.mjs";

test("D66: a 404 with E_PANE_CLOSED and a pane_closed overlay item both mean the app was closed", () => {
  assert.equal(isClosedAnswer(404, { error: { code: "E_PANE_CLOSED" } }), true);
  assert.equal(isClosedAnswer(404, { error: { code: "E_NOT_FOUND" } }), false);
  assert.equal(isClosedAnswer(200, { error: { code: "E_PANE_CLOSED" } }), false);
  assert.equal(isClosedAnswer(404, null), false);
  assert.equal(isClosedItem({ item: "pane_closed" }), true);
  assert.equal(isClosedItem({ item: "nav" }), false);
  assert.equal(isClosedItem(undefined), false);
});

test("D66: the closed note says 'This app was closed' in plain words and can be shown and hidden", () => {
  const make = (tag) => {
    const n = { tag, children: [], hidden: false, className: "", textContent: "", attrs: {} };
    n.setAttribute = (k, v) => { n.attrs[k] = v; };
    n.appendChild = (c) => n.children.push(c);
    return n;
  };
  const doc = { createElement: make };
  const host = make("div");
  const note = mountClosedNote(doc, host);
  assert.equal(CLOSED_TEXT, "This app was closed");
  assert.equal(host.children[0].children[0].textContent, "This app was closed");
  assert.equal(note.visible(), false);
  note.show();
  assert.equal(note.visible(), true);
  note.hide();
  assert.equal(note.visible(), false);
  assert.deepEqual(closedMessage("n1", "x-1"), { type: "trellis-canvas-closed", node_id: "n1", pane_id: "x-1" });
});
