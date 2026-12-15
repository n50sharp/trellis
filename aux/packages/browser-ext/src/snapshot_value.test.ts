// K29: filled form fields show their text (one line, clipped, redacted) in the page view; password and sensitive fields never do.
import assert from "node:assert/strict";
import { test } from "node:test";

import { DebuggerTabDriver } from "./debugger_driver.ts";
import { redactSensitiveText } from "./sensitive.ts";
import {
  RefStore,
  SNAPSHOT_BUDGETS,
  renderSnapshot,
  type BoundRef,
  type SnapshotElementInput,
} from "./snapshot.ts";

const VALUE_SHOW_MAX = 60;

const elementLines = (text: string): string[] => text.split("\n").filter((l) => /^\[e\d+\]/.test(l));

test("snapshot_value: a filled field shows its text clipped to one line in the page view; sensitive fields never do", () => {
  // Direct BoundRef with ref e166
  const directRef = {
    ref: "e166",
    role: "combobox",
    name: "Search places",
    sensitive: false,
    tabId: 1,
    documentGeneration: 1,
    expanded: true,
    focused: true,
    hasValue: true,
    value: "Japan",
  } as unknown as BoundRef;

  const directSnap = renderSnapshot({
    url: "https://maps.example/",
    title: "Maps",
    refs: [directRef],
    documentGeneration: 1,
  });
  assert.deepEqual(elementLines(directSnap.text), [
    '[e166] combobox "Search places" (expanded, focused, value "Japan")',
  ]);

  // RefStore.bind + renderSnapshot including empty, whitespace-only, password, and sensitive fields
  const inputs = [
    { role: "combobox", name: "Search places", expanded: true, focused: true, hasValue: true, value: "Japan" },
    { role: "textbox", name: "Empty", value: "" },
    { role: "textbox", name: "Blank", hasValue: true, value: "   \n\t  " },
    { role: "textbox", name: "Account", autocomplete: "current-password", hasValue: true, value: "hunter2secret" },
    { role: "textbox", name: "Pin", inputType: "password", hasValue: true, value: "998877" },
    { role: "textbox", name: "Password", hasValue: true, value: "letmein123" },
    { role: "textbox", name: "Secret note", sensitive: true, hasValue: true, value: "top-secret-val" },
    { role: "textbox", name: "Verification", autocomplete: "one-time-code", hasValue: true, value: "654321" },
    { role: "textbox", name: "Card number", hasValue: true, value: "4111222233334444" },
  ] as unknown as SnapshotElementInput[];

  const { generation, refs } = new RefStore().bind(1, inputs);
  const snap = renderSnapshot({ url: "https://example.com/", title: "Form", refs, documentGeneration: generation });
  assert.deepEqual(elementLines(snap.text), [
    '[e1] combobox "Search places" (expanded, focused, value "Japan")',
    '[e2] textbox "Empty"',
    '[e3] textbox "Blank"',
    '[e4] textbox "Sensitive field"',
    '[e5] textbox "Sensitive field"',
    '[e6] textbox "Sensitive field"',
    '[e7] textbox "Sensitive field"',
    '[e8] textbox "Sensitive field"',
    '[e9] textbox "Sensitive field"',
  ]);
  for (const secret of ["hunter2secret", "998877", "letmein123", "top-secret-val", "654321", "4111222233334444", "has value"]) {
    assert.ok(!snap.text.includes(secret), `snapshot leaked ${secret}`);
  }
});

test("snapshot_value: DebuggerTabDriver.snapshot reads AX node.value, drops blank values, and hides sensitive values", async () => {
  const chrome = {
    debugger: {
      async attach() {},
      async detach() {},
      async sendCommand(_t: { tabId: number }, method: string) {
        if (method === "Accessibility.getFullAXTree") {
          return {
            nodes: [
              {
                nodeId: "1",
                role: { type: "role", value: "combobox" },
                name: { type: "computedString", value: "Search places" },
                value: { type: "string", value: "Japan" },
                backendDOMNodeId: 11,
                properties: [
                  { name: "expanded", value: { type: "boolean", value: true } },
                  { name: "focused", value: { type: "boolean", value: true } },
                ],
              },
              {
                nodeId: "2",
                role: { type: "role", value: "textbox" },
                name: { type: "computedString", value: "Blank" },
                value: { type: "string", value: "  \n\t " },
                backendDOMNodeId: 12,
                properties: [{ name: "editable", value: { type: "boolean", value: true } }],
              },
              {
                nodeId: "3",
                role: { type: "role", value: "textbox" },
                name: { type: "computedString", value: "Password" },
                value: { type: "string", value: "supersecret99" },
                backendDOMNodeId: 13,
                properties: [{ name: "autocomplete", value: { type: "string", value: "current-password" } }],
              },
              {
                nodeId: "4",
                role: { type: "role", value: "textbox" },
                name: { type: "computedString", value: "OTP" },
                value: { type: "string", value: "432198" },
                backendDOMNodeId: 14,
                properties: [{ name: "autocomplete", value: { type: "string", value: "one-time-code" } }],
              },
            ],
          };
        }
        if (method === "Runtime.evaluate") {
          return { result: { value: { url: "https://example.com/", title: "T", text: "", viewport: { w: 800, h: 600 }, headings: [] } } };
        }
        return {};
      },
      onDetach: { addListener() {} },
      onEvent: { addListener() {} },
    },
    tabs: {
      async get(id: number) {
        return { id, title: "T", url: "https://example.com/" };
      },
      onRemoved: { addListener() {} },
      onUpdated: { addListener() {} },
    },
  };
  const driver = new DebuggerTabDriver({
    chrome: chrome as never,
    recompress: async (b: string) => b,
    setTimer: () => 0,
    clearTimer: () => {},
  } as never);
  await driver.attachTab(5);
  const snap = await driver.snapshot(5);
  assert.deepEqual(elementLines(snap.text), [
    '[e1] combobox "Search places" (expanded, focused, value "Japan")',
    '[e2] textbox "Blank"',
    '[e3] textbox "Sensitive field"',
    '[e4] textbox "Sensitive field"',
  ]);
  assert.ok(!snap.text.includes("supersecret99"));
  assert.ok(!snap.text.includes("432198"));
});

test("snapshot_value: clips long and multiline values to 60 chars, escapes quotes, and redacts secrets", () => {
  const longVal = "a".repeat(200);
  const multilineVal = `  first   line\nsecond\t\tline  ${"b".repeat(80)}`;
  const collapsed = multilineVal.replace(/\s+/g, " ").trim();
  const clippedMultiline = `${collapsed.slice(0, VALUE_SHOW_MAX - 1)}…`;
  assert.equal(clippedMultiline.length, VALUE_SHOW_MAX);

  const inputs = [
    { role: "textbox", name: "Long", hasValue: true, value: longVal },
    { role: "textbox", name: "Multi", hasValue: true, value: multilineVal },
    { role: "textbox", name: "Quoted", hasValue: true, value: 'a "quoted" val' },
    { role: "textbox", name: "Search query", hasValue: true, value: "api_key=sk-proj-secretvalue123456" },
  ] as unknown as SnapshotElementInput[];

  const { generation, refs } = new RefStore().bind(1, inputs);
  const snap = renderSnapshot({ url: "https://example.com/", title: "T", refs, documentGeneration: generation });
  const lines = elementLines(snap.text);
  assert.equal(lines[0], `[e1] textbox "Long" (value "${"a".repeat(VALUE_SHOW_MAX - 1)}…")`);
  assert.equal(lines[1], `[e2] textbox "Multi" (value "${clippedMultiline}")`);
  assert.equal(lines[2], '[e3] textbox "Quoted" (value "a \\"quoted\\" val")');
  assert.equal(lines[3], `[e4] textbox "Search query" (value "${redactSensitiveText("api_key=sk-proj-secretvalue123456")}")`);
  assert.ok(!snap.text.includes("sk-proj-secretvalue123456"));
  assert.ok(snap.text.includes("[REDACTED]"));
});

test("snapshot_value: 40 filled fields with 200-char values stay within turn, postAction, and snapshot budgets", () => {
  const inputs = Array.from({ length: 40 }, (_, i) => ({
    role: "textbox",
    name: `Field ${i + 1}`,
    hasValue: true,
    value: `val${i + 1}-` + "x".repeat(194),
  })) as unknown as SnapshotElementInput[];

  const { generation, refs } = new RefStore().bind(1, inputs);
  for (const budget of ["turn", "postAction", "snapshot"] as const) {
    const snap = renderSnapshot({
      url: "https://example.com/form",
      title: "Big Form",
      refs,
      budget,
      documentGeneration: generation,
    });
    assert.ok(snap.text.length <= SNAPSHOT_BUDGETS[budget], `${budget} exceeded: ${snap.text.length}`);
    assert.ok(snap.text.includes('value "'), `${budget} must render clipped field values`);
  }
});
