// Tool-call policy gate (card T078 step 1; specs/007-m2-join-and-trust/spec.md design decision 14; stories E10-S01,
// E10-S05). Before a tool runs, the registry asks the core's `policy.decide` (docs/spec/05-design.md section 2.2)
// with the action a tool's `policy` function names: file tools as fs.read / fs.write, shell and process as
// exec.run with argv, web_fetch as net.request with the host. permit runs the tool; forbid is E_POLICY_FORBID
// (E_HARDLINE when the core says hardline); ask is E_POLICY_ASK with the hint to escalate. No core client, or a
// failed call, refuses with E_UNAVAILABLE: never a silent allow. The OS sandbox stays the hard boundary.

import os from "node:os";
import path from "node:path";
import type { ToolContext } from "./registry.ts";

/** What a tool asks the core about: one action on one resource at a risk level (1-5). */
export interface ToolPolicy {
  action: string;
  resource: { path?: string; host?: string; attrs?: Record<string, string> };
  risk: number;
}

/** The answer of core `policy.decide` (schema/v1/core-api.json). */
export interface PolicyAnswer {
  decision: "permit" | "forbid" | "ask";
  hardline?: boolean;
  policy_ids?: string[];
  reasons?: string[];
}

export interface PolicyRequest {
  /** Empty: the core uses the caller's own principal. */
  principal: string;
  action: string;
  resource: ToolPolicy["resource"];
  context: { risk: number; workspace_root: string };
}

/** Error codes of a refused tool call; the agent runtime's denial breaker counts these. */
export const POLICY_DENIAL_CODES: ReadonlySet<string> = new Set(["E_POLICY_FORBID", "E_POLICY_ASK", "E_HARDLINE"]);

export const RISK = { read: 1, write: 2, exec: 3, net: 2 } as const;

/** Absolute path of a tool path argument (relative to the workspace, `~` expanded); the workspace when absent. */
export function policyPath(p: unknown, ctx: ToolContext): string {
  if (typeof p !== "string" || p === "") return ctx.workspace;
  const home = ctx.home ?? os.homedir();
  const expanded = p === "~" ? home : p.startsWith("~/") || p.startsWith("~\\") ? path.join(home, p.slice(2)) : p;
  return path.resolve(ctx.workspace, expanded);
}

export function fsPolicy(action: "fs.read" | "fs.write", risk: number) {
  return (args: { path?: string }, ctx: ToolContext): ToolPolicy => ({ action, resource: { path: policyPath(args.path, ctx) }, risk });
}

/** exec.run on the workspace (the cwd) with the command line as argv. */
export function execPolicy(command: string, ctx: ToolContext): ToolPolicy {
  return { action: "exec.run", resource: { path: ctx.workspace, attrs: { argv: command } }, risk: RISK.exec };
}

export function netPolicy(url: string): ToolPolicy {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    host = url;
  }
  return { action: "net.request", resource: { host }, risk: RISK.net };
}

function describe(p: ToolPolicy): string {
  return p.resource.attrs?.argv ?? p.resource.path ?? p.resource.host ?? "";
}

/** Asks the core; returns null when the call may run, otherwise the error text for the model. */
export async function decideToolCall(tool: string, p: ToolPolicy, ctx: ToolContext, signal?: AbortSignal): Promise<string | null> {
  const decide = ctx.core?.policyDecide;
  if (typeof decide !== "function") return `E_UNAVAILABLE policy check unavailable (no core client); ${tool} was not run. Tell the owner the core is not reachable.`;
  let a: PolicyAnswer;
  try {
    a = await decide.call(ctx.core, {
      principal: "",
      action: p.action,
      resource: p.resource,
      context: { risk: p.risk, workspace_root: ctx.workspace },
    });
  } catch (err) {
    return `E_UNAVAILABLE policy check failed (${err instanceof Error ? err.message : String(err)}); ${tool} was not run. Try again later or ask the owner.`;
  }
  const what = `${p.action} ${JSON.stringify(describe(p))}`;
  const ids = a?.policy_ids?.length ? ` (${a.policy_ids.join(", ")})` : "";
  switch (a?.decision) {
    case "permit":
      return null;
    case "forbid":
      return a.hardline === true
        ? `E_HARDLINE ${what} is on the hard line${ids} and can never run. Do not retry it; stop and ask the owner.`
        : `E_POLICY_FORBID ${what} is forbidden by policy${ids}. Do not retry it; choose another approach or ask the owner.`;
    case "ask": {
      // D14: a terminal command waits for the owner's OK (Approve / Deny in the chat); nothing else asks here.
      const approve = ctx.core?.approveExec;
      if (p.action === "exec.run" && typeof approve === "function") {
        let r: { approved: boolean; message?: string };
        try {
          r = await approve.call(ctx.core, { command: p.resource.attrs?.argv ?? "", workspace: ctx.workspace, tool, signal });
        } catch (err) {
          return `E_UNAVAILABLE could not ask the owner (${err instanceof Error ? err.message : String(err)}); ${tool} was not run.`;
        }
        if (r?.approved === true) return null;
        return `E_POLICY_FORBID ${what} was not approved by the owner: ${r?.message ?? "denied"}`;
      }
      return `E_POLICY_ASK ${what} needs approval${ids}. Use the escalate tool to ask the owner for it.`;
    }
    default:
      return `E_UNAVAILABLE policy check gave no decision; ${tool} was not run.`;
  }
}
