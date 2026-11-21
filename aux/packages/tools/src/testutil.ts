// Test helpers: temp workspaces and contexts. Not a test file itself.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { createDefaultRegistry } from "./index.ts";
import type { Registry, ToolContext, ToolResultDetails } from "./registry.ts";

export function tempDir(prefix = "trellis-tools-"): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

export function rmrf(p: string): void {
  fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

let n = 0;
export function makeCtx(workspace: string, extra: Partial<ToolContext> = {}): ToolContext & { toolCallId: string } {
  return { agentId: "agent-test", sessionId: `s-${process.pid}-${++n}`, workspace, home: path.join(workspace, "..", "home-not-ws"), toolCallId: "tc-1", ...extra };
}

export function text(r: AgentToolResult<ToolResultDetails>): string {
  return r.content.map((c) => (c.type === "text" ? c.text : "")).join("");
}

export interface Harness {
  ws: string;
  reg: Registry;
  ctx: ToolContext & { toolCallId: string };
  call(name: string, args: unknown): Promise<AgentToolResult<ToolResultDetails>>;
  done(): Promise<void>;
}

export function harness(extra: Partial<ToolContext> = {}): Harness {
  const ws = tempDir();
  const reg = createDefaultRegistry();
  const ctx = makeCtx(ws, extra);
  let i = 0;
  return {
    ws,
    reg,
    ctx,
    // distinct toolCallIds; the loop guard only looks at tool + args
    call: (name, args) => reg.runTool(name, args, { ...ctx, toolCallId: `tc-${++i}` }),
    done: async () => {
      await reg.endSession(ctx.sessionId);
      rmrf(ws);
    },
  };
}
