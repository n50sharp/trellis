// R24 batch C part 2: execute_code tool (Hermes tools/code_execution_tool.py pattern).
// Runs a short Python or JavaScript program in the agent's workspace sandbox with time and output limits.
// The script may call the agent's other tools over a per-run local HTTP JSON-RPC bridge, so multi-step
// tool chains do not cost one model turn per step. Runs under the same terminal-style owner OK (D14:
// policy action exec.run) unless the owner switched that off.

import { randomBytes } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { obj, str, int, opt, oneOf } from "@earendil-works/pi-schema";
import { execPolicy } from "./policy.ts";
import { killTree, OutputBuffer } from "./proc.ts";
import { ToolError, fmtSeconds, type RunContext, type ToolSpec } from "./registry.ts";

export const CODE_EXEC_TOOLSET = "code_exec";
export const CODE_EXEC_DEFAULT_MS = 60_000;
export const CODE_EXEC_MAX_MS = 300_000;
export const CODE_EXEC_MAX_TOOL_CALLS = 50;
const CAPTURE_CAP = 64 * 1024;
const KILL_GRACE_MS = 3_000;

export type CodeLanguage = "python" | "javascript";

export interface CodeExecToolResult {
  text: string;
  isError?: boolean;
}

export interface CodeExecDeps {
  /** Calls another tool in the same agent session (through Registry.runTool: policy, guard, caps). */
  callTool?: (name: string, args: Record<string, unknown>, ctx: RunContext, signal: AbortSignal) => Promise<CodeExecToolResult>;
  /** Lists tool names available in this session (excluding execute_code itself). */
  listTools?: (ctx: RunContext) => string[] | Promise<string[]>;
  /** Override python executable (for tests or custom environments). */
  pythonBin?: string;
}

export interface ExecuteCodeArgs {
  code: string;
  language?: CodeLanguage;
  timeout_ms?: number;
}

const PYTHON_HELPER = `import json, os, urllib.request, urllib.error

_RPC_URL = os.environ.get("TRELLIS_RPC_URL", "")
_RPC_TOKEN = os.environ.get("TRELLIS_RPC_TOKEN", "")

def call_tool(name, args=None):
    if not _RPC_URL:
        raise RuntimeError("tool bridge not configured")
    payload = json.dumps({"name": name, "args": args or {}}).encode("utf-8")
    req = urllib.request.Request(
        _RPC_URL,
        data=payload,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {_RPC_TOKEN}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"tool {name} failed ({e.code}): {body}")
    if not data.get("ok"):
        raise RuntimeError(data.get("error") or f"tool {name} failed")
    return data.get("text", "")

class _ToolProxy:
    def call(self, name, args=None):
        return call_tool(name, args)
    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        def _fn(**kwargs):
            return call_tool(name, kwargs)
        return _fn

tools = _ToolProxy()
`;

const JS_HELPER = `const _RPC_URL = process.env.TRELLIS_RPC_URL || "";
const _RPC_TOKEN = process.env.TRELLIS_RPC_TOKEN || "";

export async function callTool(name, args = {}) {
  if (!_RPC_URL) throw new Error("tool bridge not configured");
  const res = await fetch(_RPC_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + _RPC_TOKEN,
    },
    body: JSON.stringify({ name, args }),
  });
  const data = await res.json();
  if (!data.ok) {
    throw new Error(data.error || ("tool " + name + " failed"));
  }
  return data.text ?? "";
}

export const tools = new Proxy(
  { call: callTool },
  {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop !== "string" || prop.startsWith("_")) return undefined;
      return (args = {}) => callTool(prop, args);
    },
  },
);
`;

async function startRpcBridge(
  deps: CodeExecDeps | undefined,
  ctx: RunContext,
  signal: AbortSignal,
): Promise<{ url: string; token: string; callCount: () => number; close: () => Promise<void> }> {
  const token = randomBytes(16).toString("hex");
  let calls = 0;

  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/call") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "not found" }));
      return;
    }
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let body: { name?: unknown; args?: unknown };
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "E_BAD_REQUEST invalid JSON" }));
      return;
    }
    const name = typeof body.name === "string" ? body.name : "";
    const args =
      body.args && typeof body.args === "object" && !Array.isArray(body.args)
        ? (body.args as Record<string, unknown>)
        : {};

    if (!name) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "E_BAD_REQUEST missing tool name" }));
      return;
    }
    if (name === "execute_code" || name === "delegate_task") {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: `E_POLICY_FORBID ${name} cannot be called from inside execute_code` }));
      return;
    }
    if (!deps?.callTool) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "E_UNAVAILABLE tool bridge not configured" }));
      return;
    }
    if (calls >= CODE_EXEC_MAX_TOOL_CALLS) {
      res.writeHead(429, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: `E_CAP_REACHED max ${CODE_EXEC_MAX_TOOL_CALLS} inner tool calls reached` }));
      return;
    }
    calls++;
    try {
      const r = await deps.callTool(name, args, ctx, signal);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: !r.isError, text: r.text, ...(r.isError ? { error: r.text } : {}) }));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    server.close();
    throw new ToolError("E_INTERNAL", "failed to bind code_exec RPC bridge");
  }
  return {
    url: `http://127.0.0.1:${addr.port}/call`,
    token,
    callCount: () => calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function closedOrGrace(child: ChildProcess, closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }>) {
  let t: NodeJS.Timeout | undefined;
  const grace = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    t = setTimeout(() => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve({ code: null, signal: "SIGKILL" });
    }, KILL_GRACE_MS);
  });
  return Promise.race([closed, grace]).finally(() => clearTimeout(t));
}

function spawnSandboxed(
  bin: string,
  argv: string[],
  cwd: string,
  env: Record<string, string | undefined>,
): { child: ChildProcess; closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }> } {
  const child = spawn(bin, argv, {
    cwd,
    env,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("close", (code, signal) => resolve({ code, signal }));
    child.once("error", () => resolve({ code: null, signal: null }));
  });
  return { child, closed };
}

function resolvePython(deps?: CodeExecDeps): string {
  if (deps?.pythonBin) return deps.pythonBin;
  return process.platform === "win32" ? "python" : "python3";
}

export function createExecuteCodeTool(deps?: CodeExecDeps): ToolSpec<ExecuteCodeArgs> {
  return {
    name: "execute_code",
    policy: (args, ctx) =>
      execPolicy(`execute_code (${args.language ?? "python"}): ${args.code.replace(/\s+/g, " ").trim().slice(0, 100)}`, ctx),
    description:
      "Run a short Python or JavaScript program in the workspace with a time and output limit. " +
      "Multi-step work can call your other tools from inside the script without extra model turns: " +
      'in Python use `call_tool(name, args)` or `tools.<tool_name>(**kwargs)`; in JavaScript use `await callTool(name, args)` or `await tools.<tool_name>(args)`. ' +
      "Print the final result to stdout.",
    schema: obj({
      code: str({ minLength: 1, description: "Python or JavaScript code to run." }),
      language: opt(oneOf(["python", "javascript"], { description: 'Language: "python" (default) or "javascript".' })),
      timeout_ms: opt(
        int({ minimum: 100, maximum: CODE_EXEC_MAX_MS, description: `Timeout in ms (default ${CODE_EXEC_DEFAULT_MS}).` }),
      ),
    }),
    toolset: CODE_EXEC_TOOLSET,
    available: () => true,
    timeoutMs: CODE_EXEC_MAX_MS + 10_000,
    maxResultBytes: 32_000,
    parallelSafe: false,
    replay: "unsafe",
    async run(args, ctx, signal) {
      const lang: CodeLanguage = args.language ?? "python";
      const timeoutMs = args.timeout_ms ?? CODE_EXEC_DEFAULT_MS;
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-exec-"));
      const bridge = await startRpcBridge(deps, ctx, signal);

      try {
        let bin: string;
        let argv: string[];
        const baseEnv: Record<string, string | undefined> = { ...(ctx.env ?? process.env) };
        baseEnv.TRELLIS_RPC_URL = bridge.url;
        baseEnv.TRELLIS_RPC_TOKEN = bridge.token;

        if (lang === "python") {
          const helperPath = path.join(tmpDir, "trellis_tools.py");
          const runnerPath = path.join(tmpDir, "runner.py");
          const scriptPath = path.join(tmpDir, "script.py");
          fs.writeFileSync(helperPath, PYTHON_HELPER, "utf8");
          fs.writeFileSync(scriptPath, args.code, "utf8");
          fs.writeFileSync(
            runnerPath,
            [
              "import sys",
              `sys.path.insert(0, ${JSON.stringify(tmpDir)})`,
              "import trellis_tools",
              "from trellis_tools import call_tool, tools",
              `with open(${JSON.stringify(scriptPath)}, "r", encoding="utf-8") as _f:`,
              "    _src = _f.read()",
              'ns = {"__name__": "__main__", "call_tool": call_tool, "tools": tools, "trellis_tools": trellis_tools}',
              `exec(compile(_src, "<execute_code>", "exec"), ns)`,
            ].join("\n"),
            "utf8",
          );
          bin = resolvePython(deps);
          argv = ["-u", runnerPath];
        } else {
          const helperPath = path.join(tmpDir, "trellis_tools.mjs");
          const scriptPath = path.join(tmpDir, "script.mjs");
          const runnerPath = path.join(tmpDir, "runner.mjs");
          fs.writeFileSync(helperPath, JS_HELPER, "utf8");
          fs.writeFileSync(scriptPath, args.code, "utf8");
          fs.writeFileSync(
            runnerPath,
            [
              `import { pathToFileURL } from "node:url";`,
              `import { callTool, tools } from ${JSON.stringify("./trellis_tools.mjs")};`,
              `globalThis.callTool = callTool;`,
              `globalThis.tools = tools;`,
              `await import(pathToFileURL(${JSON.stringify(scriptPath)}).href);`,
            ].join("\n"),
            "utf8",
          );
          bin = process.execPath;
          argv = [runnerPath];
        }

        const out = new OutputBuffer(CAPTURE_CAP);
        const { child, closed } = spawnSandboxed(bin, argv, ctx.workspace, baseEnv);
        let spawnError: Error | undefined;
        child.once("error", (e) => (spawnError = e));
        child.stdout?.on("data", (d: Buffer) => out.push(d));
        child.stderr?.on("data", (d: Buffer) => out.push(d));

        let why: "timeout" | "abort" | undefined;
        let notifyKilled!: () => void;
        const killed = new Promise<void>((r) => (notifyKilled = r));
        const kill = (reason: "timeout" | "abort") => {
          if (why) return;
          why = reason;
          void killTree(child);
          notifyKilled();
        };
        const timer = setTimeout(() => kill("timeout"), timeoutMs);
        const onAbort = () => kill("abort");
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });

        let res: { code: number | null; signal: NodeJS.Signals | null };
        try {
          res = await Promise.race([closed, killed.then(() => closedOrGrace(child, closed))]);
        } finally {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
        }

        if (spawnError) {
          throw new ToolError("E_INTERNAL", `could not start ${lang}: ${spawnError.message}`);
        }
        const text = out.text().trimEnd();
        if (why === "timeout") {
          return {
            text: `E_TIMEOUT timed out after ${fmtSeconds(timeoutMs)}; process killed${text ? `\n${text}` : ""}`,
            isError: true,
            details: { timedOut: true, language: lang, toolCalls: bridge.callCount() },
          };
        }
        if (why === "abort") {
          return {
            text: `E_STOPPED aborted; process killed${text ? `\n${text}` : ""}`,
            isError: true,
            details: { aborted: true, language: lang, toolCalls: bridge.callCount() },
          };
        }
        if (res.code !== 0) {
          const head = res.code === null ? `killed by ${res.signal ?? "signal"}` : `exit code ${res.code}`;
          return {
            text: `${head}${text ? `\n${text}` : ""}`,
            isError: true,
            details: { exitCode: res.code, signal: res.signal, language: lang, toolCalls: bridge.callCount() },
          };
        }
        return {
          text: text || "(no output)",
          isError: false,
          details: { exitCode: 0, language: lang, toolCalls: bridge.callCount() },
        };
      } finally {
        await bridge.close();
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          // best-effort temp cleanup
        }
      }
    },
  };
}

export const executeCode = createExecuteCodeTool();
export const codeExecTools: ToolSpec[] = [executeCode];
