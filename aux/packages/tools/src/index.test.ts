import { test } from "node:test";
import assert from "node:assert/strict";
import { PACKAGE, builtinTools, createDefaultRegistry } from "./index.ts";
import { harness, text } from "./testutil.ts";

test("package exports every built-in with its toolset", () => {
  assert.equal(PACKAGE, "@trellis/tools");
  assert.deepEqual(
    builtinTools().map((t) => `${t.toolset}/${t.name}`),
    [
      "files/read_file", "files/write_file", "files/edit_file", "files/list_dir", "files/search_files",
      "terminal/shell", "terminal/process", "web/web_fetch", "planning/todo", "interaction/clarify",
    ],
  );
  const r = createDefaultRegistry();
  assert.deepEqual(r.forAgent(["planning", "interaction"]).map((t) => t.name), ["todo", "clarify"]);
});

test("one turn: write, read, edit, search through pi-agent-core tool objects; parallel-safe tools marked", async () => {
  const h = harness();
  try {
    const tools = await h.reg.toAgentTools(h.ctx, ["files", "terminal"]);
    const by = Object.fromEntries(tools.map((t) => [t.name, t]));
    assert.deepEqual(Object.keys(by).sort(), ["edit_file", "list_dir", "process", "read_file", "search_files", "shell", "write_file"]);
    assert.equal(by.read_file!.executionMode, "parallel");
    assert.equal(by.write_file!.executionMode, "sequential");
    await by.write_file!.execute("1", { path: "notes/plan.md", content: "step one\nstep two\n" });
    assert.match(text(await by.read_file!.execute("2", { path: "notes/plan.md" })), /step two/);
    await by.edit_file!.execute("3", { path: "notes/plan.md", old_string: "step two", new_string: "step 2" });
    assert.equal(text(await by.search_files!.execute("4", { pattern: "step 2" })), "notes/plan.md:2:step 2");
  } finally {
    await h.done();
  }
});

test("R75-3: appLearnTools is exported from the package (the agent runtime registers it with a core-backed host); not part of the built-ins", async () => {
  const mod = await import("./index.ts");
  assert.equal(typeof mod.appLearnTools, "function");
  assert.deepEqual(mod.appLearnTools(() => undefined).map((t) => t.name), ["app_learn"]);
  assert.ok(!builtinTools().some((t) => t.name === "app_learn"), "only a node with a learn service offers it");
});
