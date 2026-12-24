// K23: an aria-pressed toggle's state must reach the snapshot text, or exploring never sees it flip.
// Real Chrome sends AX tristate values (pressed, checked) as the STRINGS "true" / "false" / "mixed".
import assert from "node:assert/strict";
import { test } from "node:test";

import { DebuggerTabDriver } from "./debugger_driver.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "./snapshot.ts";

const elementLines = (text: string): string[] => text.split("\n").filter((l) => /^\[e\d+\]/.test(l));

function render(inputs: SnapshotElementInput[]): string[] {
  const { generation, refs } = new RefStore().bind(1, inputs);
  return elementLines(renderSnapshot({ url: "https://example.com/", title: "T", refs, documentGeneration: generation }).text);
}

test("K23 renderer: pressed true, false and mixed each write their own flag", () => {
  assert.deepEqual(
    render([
      { role: "button", name: "On", pressed: true },
      { role: "button", name: "Off", pressed: false },
      { role: "button", name: "Half", pressed: "mixed" },
    ]),
    ['[e1] button "On" (pressed)', '[e2] button "Off" (not pressed)', '[e3] button "Half" (mixed)'],
  );
});

test("K23 renderer: the pressed flag comes after disabled and before expanded and focused", () => {
  assert.deepEqual(
    render([
      { role: "button", name: "A", pressed: true, focused: true },
      { role: "button", name: "B", disabled: true, pressed: false, expanded: true, focused: true },
    ]),
    ['[e1] button "A" (pressed, focused)', '[e2] button "B" (disabled, not pressed, expanded, focused)'],
  );
});

test("K23 renderer pin: elements without a toggle state render as before", () => {
  assert.deepEqual(
    render([
      { role: "button", name: "Plain" },
      { role: "checkbox", name: "Unchecked", checked: false },
      { role: "checkbox", name: "Checked", checked: true },
      { role: "button", name: "Menu", expanded: false, selected: true, focused: true, hasValue: true },
    ]),
    ['[e1] button "Plain"', '[e2] checkbox "Unchecked"', '[e3] checkbox "Checked" (checked)', '[e4] button "Menu" (collapsed, selected, focused, has value)'],
  );
});

/** The driver's snapshot of a page whose accessibility tree holds one element with these AX properties. */
async function driverLine(role: string, properties: Array<{ name: string; value: { type: string; value: unknown } }>): Promise<string[]> {
  const chrome = {
    debugger: {
      async attach() {},
      async detach() {},
      async sendCommand(_t: { tabId: number }, method: string) {
        if (method === "Accessibility.getFullAXTree") {
          return { nodes: [{ nodeId: "1", role: { type: "role", value: role }, name: { type: "computedString", value: "X" }, backendDOMNodeId: 11, properties }] };
        }
        if (method === "Runtime.evaluate") return { result: { value: { url: "https://example.com/", title: "T", text: "", viewport: { w: 800, h: 600 }, headings: [] } } };
        return {};
      },
      onDetach: { addListener() {} },
      onEvent: { addListener() {} },
    },
    tabs: { async get(id: number) { return { id, title: "T", url: "https://example.com/" }; }, onRemoved: { addListener() {} }, onUpdated: { addListener() {} } },
  };
  const driver = new DebuggerTabDriver({ chrome: chrome as never, recompress: async (b: string) => b, setTimer: () => 0, clearTimer: () => {} } as never);
  await driver.attachTab(5);
  return elementLines((await driver.snapshot(5)).text);
}

const tri = (name: string, value: unknown) => [{ name, value: { type: "tristate", value } }];

for (const [label, value, flag] of [
  ['string "true"', "true", " (pressed)"],
  ['string "false"', "false", " (not pressed)"],
  ['string "mixed"', "mixed", " (mixed)"],
  ["boolean true", true, " (pressed)"],
  ["boolean false", false, " (not pressed)"],
] as const) {
  test(`K23 driver: AX pressed as ${label}`, async () => {
    assert.deepEqual(await driverLine("button", tri("pressed", value)), [`[e1] button "X"${flag}`]);
  });
}

for (const [label, value, flag] of [
  ['string "true"', "true", " (checked)"],
  ['string "false"', "false", ""],
  ['string "mixed"', "mixed", " (mixed)"],
  ["boolean true", true, " (checked)"],
] as const) {
  test(`K23 driver: AX checked as ${label}`, async () => {
    assert.deepEqual(await driverLine("checkbox", tri("checked", value)), [`[e1] checkbox "X"${flag}`]);
  });
}
