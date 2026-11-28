import assert from "node:assert/strict";
import test from "node:test";
import { createDelegateTaskTool, DELEGATE_TOOLSET } from "./delegate.ts";
import { readFile } from "./files.ts";
import { Registry, crossToolsetMentions } from "./registry.ts";
import { makeCtx, rmrf, tempDir, text } from "./testutil.ts";

test("delegate_task: runs up to 3 parallel tasks and returns summaries", async () => {
  const ws = tempDir();
  try {
    const r = new Registry().register(
      createDelegateTaskTool({
        depthOf: () => 0,
        runChildren: async (tasks) =>
          tasks.map((t, i) => ({
            index: i,
            goal: t.goal,
            status: "ok",
            summary: `summary-${i + 1}: ${t.goal}`,
          })),
      }),
    );

    const res = await r.runTool(
      "delegate_task",
      {
        tasks: [{ goal: "find a" }, { goal: "find b" }],
      },
      makeCtx(ws),
    );
    assert.ok(!res.isError);
    assert.match(text(res), /summary-1: find a/);
    assert.match(text(res), /summary-2: find b/);

    const tooMany = await r.runTool(
      "delegate_task",
      {
        tasks: [{ goal: "1" }, { goal: "2" }, { goal: "3" }, { goal: "4" }],
      },
      makeCtx(ws),
    );
    assert.equal(tooMany.isError, true);
    assert.match(text(tooMany), /^E_BAD_REQUEST/);
  } finally {
    rmrf(ws);
  }
});

test("delegate_task: enforces depth limit (depth 1)", async () => {
  const ws = tempDir();
  try {
    let depth = 1;
    const r = new Registry().register(
      createDelegateTaskTool({
        depthOf: () => depth,
        runChildren: async () => [],
      }),
    );

    const avail = await r.availability(makeCtx(ws));
    assert.equal(avail.available.length, 0);
    assert.equal(avail.hidden[0]?.name, "delegate_task");

    const res = await r.runTool("delegate_task", { goal: "nested" }, makeCtx(ws));
    assert.equal(res.isError, true);
    assert.match(text(res), /E_POLICY_FORBID.*depth limit/i);
  } finally {
    rmrf(ws);
  }
});

test("delegate_task: description never names tools of other toolsets", () => {
  const r = new Registry().register(readFile).register(createDelegateTaskTool());
  assert.equal(DELEGATE_TOOLSET, "delegate");
  assert.deepEqual(crossToolsetMentions(r.list()), []);
});
