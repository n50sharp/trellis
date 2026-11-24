// Specs: specs/010-ops-setup/spec.md design decision 1 (operations pages only); tasks.md T131 (E36-S08a).
// Runs static/sidepanel.test.mjs under the package test glob "src/**/*.test.ts".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import "../../static/sidepanel.test.mjs";
import { PAGE_TABS } from "../../static/tabs-builtin.mjs";
import { PANEL_TABS } from "../../static/sidepanel.mjs";
import { tabsFor } from "../../static/tabs.mjs";

test("T131: operations tabs only - grep check that no registered tab returns LATER", () => {
  const tabsBuiltinSrc = readFileSync(new URL("../../static/tabs-builtin.mjs", import.meta.url), "utf8");
  const sidepanelSrc = readFileSync(new URL("../../static/sidepanel.mjs", import.meta.url), "utf8");

  // No tab in PAGE_TABS calls later()
  const pageTabsMatch = tabsBuiltinSrc.match(/export const PAGE_TABS = \[([\s\S]*?)\];/);
  assert.ok(pageTabsMatch, "PAGE_TABS definition found");
  assert.doesNotMatch(pageTabsMatch[1], /\blater\(/);

  // sidepanel.mjs does not reference renderLater or LATER
  assert.doesNotMatch(sidepanelSrc, /renderLater/);
  assert.doesNotMatch(sidepanelSrc, /\bLATER\b/);
  assert.doesNotMatch(sidepanelSrc, /"steps"/);
  assert.doesNotMatch(sidepanelSrc, /"notes"/);

  // Across all surfaces, no tab returns "Coming in a later sprint"
  assert.deepEqual(
    PAGE_TABS.map((t) => t.id),
    ["mission", "live", "findings", "machines", "approvals"],
  );
  assert.deepEqual(
    PANEL_TABS.map((t) => t.id),
    ["tasks", "my-tasks"],
  );
  assert.deepEqual(
    tabsFor("page").map((t) => t.id),
    ["mission", "live", "findings", "machines", "approvals"],
  );
  assert.deepEqual(
    tabsFor("overlord_panel").map((t) => t.id),
    ["tasks", "live", "findings", "approvals"],
  );
  assert.deepEqual(
    tabsFor("minion_panel").map((t) => t.id),
    ["my-tasks", "live"],
  );
});
