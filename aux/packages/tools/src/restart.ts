// R34 (v0.10.5): agent tool `trellis_restart {target: aux|all, node?}`.
// Asks the owner's OK like a terminal command (it stops running work), then invokes core node.restart.

import { obj, opt, oneOf, str } from "@earendil-works/pi-schema";
import type { RunContext, ToolContext, ToolCore, ToolSpec } from "./registry.ts";

export interface RestartToolCore extends ToolCore {
  restart?(req: {
    target: "aux" | "all";
    node?: string;
    signal?: AbortSignal;
  }): Promise<{ ok: boolean; target: string; node?: string; message?: string }>;
}

export interface TrellisRestartArgs {
  target: "aux" | "all";
  node?: string;
}

export const trellisRestart: ToolSpec<TrellisRestartArgs> = {
  name: "trellis_restart",
  description:
    "Restart Trellis (target 'aux' restarts agents, chat, and panes; target 'all' restarts core + aux). Always asks the owner for OK first because it stops running work.",
  schema: obj({
    target: oneOf(["aux", "all"], {
      description: "What to restart: 'aux' (agents, chat, panes) or 'all' (core + aux).",
    }),
    node: opt(str({ minLength: 1, description: "Optional minion node_id to restart instead of the local node." })),
  }),
  toolset: "restart",
  available: () => true,
  timeoutMs: 130_000,
  maxResultBytes: 8_000,
  parallelSafe: false,
  replay: "unsafe",
  async run(args: TrellisRestartArgs, ctx: RunContext, signal: AbortSignal) {
    const core = ctx.core as RestartToolCore | undefined;
    if (!core?.approveExec) {
      return {
        text: "E_UNAVAILABLE owner approval is required before restarting Trellis; restart was not run.",
        isError: true,
      };
    }

    const where = args.node ? ` on ${args.node}` : "";
    const label =
      args.target === "all"
        ? `Restart Trellis (core + aux)${where} — stops running work`
        : `Restart agents (aux)${where} — stops running work`;

    let approval: { approved: boolean; message?: string };
    try {
      approval = await core.approveExec({
        command: label,
        workspace: ctx.workspace,
        tool: "trellis_restart",
        signal,
      });
    } catch (err) {
      return {
        text: `E_UNAVAILABLE could not ask the owner (${err instanceof Error ? err.message : String(err)}); restart was not run.`,
        isError: true,
      };
    }

    if (!approval.approved) {
      return {
        text: approval.message || "The owner denied the restart; Trellis was not restarted.",
        isError: true,
      };
    }

    if (typeof core.restart !== "function") {
      return {
        text: "E_UNAVAILABLE restart bridge is not configured on this node; restart was not run.",
        isError: true,
      };
    }

    try {
      const res = await core.restart({
        target: args.target,
        ...(args.node ? { node: args.node } : {}),
        signal,
      });
      if (!res.ok) {
        return {
          text: res.message || `Restart (${args.target}) was refused.`,
          isError: true,
        };
      }
      return {
        text: res.message || `Restarting ${args.target}${where}.`,
        details: res,
      };
    } catch (err) {
      return {
        text: err instanceof Error ? err.message : String(err),
        isError: true,
      };
    }
  },
};

export const restartTools: ToolSpec[] = [trellisRestart];

export function hasRestartCore(ctx: ToolContext): boolean {
  const core = ctx.core as RestartToolCore | undefined;
  return Boolean(core?.approveExec && core?.restart);
}
