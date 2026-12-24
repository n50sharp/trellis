// K29: extPaneRefs parses quoted value "..." flags containing ')', ', ', and escaped quotes without dropping elements or misreading flags.
import assert from "node:assert/strict";
import { test } from "node:test";
import { extPaneRefs } from "./learn_tool_access.ts";

test("extPaneRefs parses quoted value flags containing ')', ', ', and '\"' without breaking refs or flags", () => {
  const refs = extPaneRefs(
    [
      "Page: Search",
      "Interactive elements:",
      '[e1] combobox "Search places" (checked, value "foo) bar")',
      '[e2] switch "Filter" (value "alpha, checked, beta")',
      '[e3] textbox "Note" (mixed, value "say \\"hi)\\"")',
      '[e4] textbox "Sensitive field"',
      '[e5] textbox "Search" (focused, value "password reset")',
      "Text:",
      '[e9] button "ignored"',
    ].join("\n"),
  );
  assert.deepEqual(
    refs.map((r) => [r.ref, r.role, r.name, r.checked ?? null, r.sensitive ?? false]),
    [
      ["e1", "combobox", "Search places", true, false],
      ["e2", "switch", "Filter", null, false],
      ["e3", "textbox", "Note", "mixed", false],
      ["e4", "textbox", "Sensitive field", null, true],
      ["e5", "textbox", "Search", null, false],
    ],
  );
});
