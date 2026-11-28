import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DEFAULT_RULES_TEXT } from "../../agent-runtime/src/default_rules.ts";
import { prepareRulesHome } from "./rules_home.ts";

test("rules.md is created on first start with the default text and then left alone", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "rules-home-"));
  const f = prepareRulesHome(d);
  assert.equal(f, path.join(d, "rules.md"));
  assert.equal(fs.readFileSync(f, "utf8"), DEFAULT_RULES_TEXT);
  fs.writeFileSync(f, "mine {{name}}");
  prepareRulesHome(d);
  assert.equal(fs.readFileSync(f, "utf8"), "mine {{name}}");
  fs.writeFileSync(f, "");
  prepareRulesHome(d);
  assert.equal(fs.readFileSync(f, "utf8"), "");
});

test("minion page chat reply starts with the Welcome name, once", async () => {
  const { createMinionChat } = await import("./wire_ui_minion.ts");
  const mk = (text: string) =>
    createMinionChat({ agent: async () => "w", turns: async () => ({ turn: async () => ({ stop_reason: "end", text }) }), agentName: () => "Ada" });
  assert.equal(await mk("All done.").ask("hi"), "Ada: All done.");
  assert.equal(await mk("Ada: All done.").ask("hi"), "Ada: All done.");
});
