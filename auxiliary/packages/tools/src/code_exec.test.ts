import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createExecuteCodeTool, CODE_EXEC_TOOLSET } from "./code_exec.ts";
import { readFile, fileTools } from "./files.ts";
import { Registry, crossToolsetMentions, type ToolCore } from "./registry.ts";
import { makeCtx, rmrf, tempDir, text } from "./testutil.ts";

const permitCore: ToolCore = {
  policyDecide: async () => ({ decision: "permit" }),
};

test("execute_code: runs JavaScript and Python in workspace and returns output", async () => {
  const ws = tempDir();
  try {
    fs.writeFileSync(path.join(ws, "data.txt"), "hello-trellis", "utf8");
    const r = new Registry().register(createExecuteCodeTool());

    const jsRes = await r.runTool(
      "execute_code",
      {
        language: "javascript",
        code: `import fs from "node:fs";\nconsole.log("js:" + fs.readFileSync("data.txt", "utf8"));`,
      },
      makeCtx(ws, { core: permitCore }),
    );
    assert.ok(!jsRes.isError);
    assert.equal(text(jsRes), "js:hello-trellis");

    const pyRes = await r.runTool(
      "execute_code",
      {
        language: "python",
        code: `print("py:" + open("data.txt").read())`,
      },
      makeCtx(ws, { core: permitCore }),
    );
    assert.ok(!pyRes.isError);
    assert.equal(text(pyRes), "py:hello-trellis");
  } finally {
    rmrf(ws);
  }
});

test("execute_code: calls other tools inside the sandbox", async () => {
  const ws = tempDir();
  try {
    fs.writeFileSync(path.join(ws, "a.txt"), "alpha\nbeta\n", "utf8");
    const r = new Registry();
    for (const t of fileTools) r.register(t);
    r.register(
      createExecuteCodeTool({
        callTool: async (name, args, ctx, signal) => {
          const res = await r.runTool(name, args, { ...ctx, toolCallId: `${ctx.toolCallId}:inner` }, signal);
          const txt = res.content.map((b) => ("text" in b ? b.text : "")).join("\n");
          return { text: txt, isError: res.isError === true };
        },
      }),
    );

    const jsRes = await r.runTool(
      "execute_code",
      {
        language: "javascript",
        code: `const out = await callTool("read_file", { path: "a.txt" });\nconsole.log(out.includes("alpha") ? "found-alpha" : "missing");`,
      },
      makeCtx(ws, { core: permitCore }),
    );
    assert.ok(!jsRes.isError);
    assert.equal(text(jsRes), "found-alpha");

    const pyRes = await r.runTool(
      "execute_code",
      {
        language: "python",
        code: `out = tools.read_file(path="a.txt")\nprint("py-found" if "beta" in out else "missing")`,
      },
      makeCtx(ws, { core: permitCore }),
    );
    assert.ok(!pyRes.isError);
    assert.equal(text(pyRes), "py-found");
  } finally {
    rmrf(ws);
  }
});

test("execute_code: times out and kills process", async () => {
  const ws = tempDir();
  try {
    const r = new Registry().register(createExecuteCodeTool());
    const res = await r.runTool(
      "execute_code",
      {
        language: "javascript",
        code: `setTimeout(() => console.log("never"), 5000);`,
        timeout_ms: 150,
      },
      makeCtx(ws, { core: permitCore }),
    );
    assert.equal(res.isError, true);
    assert.match(text(res), /^E_TIMEOUT/);
  } finally {
    rmrf(ws);
  }
});

test("execute_code: honours the owner OK (D14)", async () => {
  const ws = tempDir();
  try {
    const r = new Registry().register(createExecuteCodeTool());
    const asked: string[] = [];

    // 1. Core answers `ask` and owner denies -> code does NOT run.
    const denyCore: ToolCore = {
      policyDecide: async (req) => {
        assert.equal(req.action, "exec.run");
        return { decision: "ask" };
      },
      approveExec: async (req) => {
        asked.push(req.tool);
        return { approved: false, message: "owner said no" };
      },
    };
    const denied = await r.runTool(
      "execute_code",
      { language: "javascript", code: `import fs from "node:fs"; fs.writeFileSync("ran.txt", "1");` },
      makeCtx(ws, { core: denyCore }),
    );
    assert.equal(denied.isError, true);
    assert.match(text(denied), /E_POLICY_FORBID/);
    assert.equal(fs.existsSync(path.join(ws, "ran.txt")), false);
    assert.deepEqual(asked, ["execute_code"]);

    // 2. Core answers `ask` and owner approves -> code runs.
    const approveCore: ToolCore = {
      policyDecide: async () => ({ decision: "ask" }),
      approveExec: async () => ({ approved: true }),
    };
    const approved = await r.runTool(
      "execute_code",
      { language: "javascript", code: `console.log("ok-ran");` },
      makeCtx(ws, { core: approveCore }),
    );
    assert.ok(!approved.isError);
    assert.equal(text(approved), "ok-ran");
  } finally {
    rmrf(ws);
  }
});

test("execute_code: description never names tools of other toolsets", () => {
  const r = new Registry().register(readFile).register(createExecuteCodeTool());
  assert.equal(CODE_EXEC_TOOLSET, "code_exec");
  assert.deepEqual(crossToolsetMentions(r.list()), []);
});
