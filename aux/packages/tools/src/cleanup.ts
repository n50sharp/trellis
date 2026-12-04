// R111 (Kheira v1.0.4): agent tool `cleanup {action: list|clean, ids?, named?}`. The owner asks in chat ("clean up",
// "close everything the missions left open"); the agent lists what is left, says it in plain words, then cleans the ids.
// Dead references (they point at nothing) need no approval. A live app a mission left open needs the owner's yes through the
// normal approval (core.approveExec). An app the owner opened or a tab he attached is closed only when he names it.
// The service behind it is the mission package's GET /mission/api/leftovers and POST /mission/api/leftovers/clean; the node
// binds it to `core.cleanupList` / `core.cleanupClean` (overlord: every machine; minion: its own).

import { arr, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { RunContext, ToolCore, ToolSpec } from "./registry.ts";

export const CLEANUP_TOOLSET = "cleanup";

export interface LeftoverView {
  id: string;
  kind: string;
  machine: string;
  /** true: points at nothing. false: a live app. */
  dead: boolean;
  /** "mission" | "owner" | "attached" */
  opened_by: string;
  text: string;
  ref: string;
}

export interface LeftoversReportView {
  machines: Array<{ machine: string; ok: boolean; error?: string; items: LeftoverView[] }>;
}

export interface CleanReportView {
  cleared: Array<{ id: string; machine: string; kind: string; text: string }>;
  skipped: Array<{ id: string; reason: string }>;
}

export interface CleanupToolCore extends ToolCore {
  cleanupList?(req?: { signal?: AbortSignal }): Promise<LeftoversReportView>;
  cleanupClean?(req: { ids: string[]; approved?: boolean; named?: string[]; signal?: AbortSignal }): Promise<CleanReportView>;
}

export interface CleanupArgs {
  action: "list" | "clean";
  ids?: string[];
  named?: string[];
}

function how(i: LeftoverView): string {
  if (i.dead) return "clears by itself, no question needed";
  return i.opened_by === "mission" ? "needs the owner's yes before it closes" : "only if the owner names it (and says yes)";
}

function listText(rep: LeftoversReportView): string {
  const total = rep.machines.reduce((n, m) => n + m.items.length, 0);
  const lines: string[] = [total === 0 ? "Nothing is left over." : `${total} leftover${total === 1 ? "" : "s"}:`];
  for (const m of rep.machines) {
    if (!m.ok) {
      lines.push(`${m.machine}: could not be checked (${m.error ?? "no answer"}).`);
      continue;
    }
    if (m.items.length === 0) continue;
    lines.push(`${m.machine}:`);
    for (const i of m.items) lines.push(`- ${i.text} [${how(i)}] id: ${i.id}`);
  }
  return lines.join("\n");
}

function approvalLabel(items: LeftoverView[]): string {
  const mine = items.filter((i) => i.opened_by === "mission");
  const yours = items.filter((i) => i.opened_by !== "mission");
  const parts: string[] = [];
  if (mine.length) parts.push(`Close ${mine.length} app${mine.length === 1 ? "" : "s"} a finished mission left open: ${mine.map((i) => `${i.text.replace(/\.$/, "")} (${i.machine})`).join("; ")}`);
  if (yours.length) parts.push(`Close ${yours.length} you opened or attached, as you asked by name: ${yours.map((i) => `${i.text.replace(/\.$/, "")} (${i.machine})`).join("; ")}`);
  return parts.join(". ");
}

export const cleanupTool: ToolSpec<CleanupArgs> = {
  name: "cleanup",
  toolset: CLEANUP_TOOLSET,
  description:
    "Clean up what missions left behind, when the owner asks. action 'list' shows the leftovers per machine in plain words (change nothing). action 'clean' with ids from the list clears them: dead references need no question; a live app a mission left open asks the owner's yes first; an app the owner opened or a tab he attached is closed only when the owner named it, and then you pass its id in `named` as well. Never put an id in `named` unless the owner named that app.",
  schema: obj({
    action: oneOf(["list", "clean"], { description: "'list' to see what is left, 'clean' to clear the given ids." }),
    ids: opt(arr(str({ minLength: 1 }), { maxItems: 200, description: "Leftover ids from the list (clean only)." })),
    named: opt(arr(str({ minLength: 1 }), { maxItems: 200, description: "Ids of apps or tabs the owner opened and has named himself to close." })),
  }),
  // Always offered (like trellis_restart); on a node without the service it answers E_UNAVAILABLE and changes nothing.
  available: () => true,
  timeoutMs: 130_000,
  maxResultBytes: 12_000,
  parallelSafe: false,
  replay: "unsafe",
  async run(args: CleanupArgs, ctx: RunContext, signal: AbortSignal) {
    const core = ctx.core as CleanupToolCore | undefined;
    if (!core?.cleanupList || !core.cleanupClean) {
      return { text: "E_UNAVAILABLE this node has no clean-up service; nothing was changed.", isError: true };
    }
    let report: LeftoversReportView;
    try {
      report = await core.cleanupList({ signal });
    } catch (err) {
      return { text: `E_UNAVAILABLE could not look for leftovers (${err instanceof Error ? err.message : String(err)}).`, isError: true };
    }
    if (args.action === "list") return { text: listText(report), details: report };

    const ids = [...new Set(args.ids ?? [])];
    if (ids.length === 0) return { text: "E_BAD_REQUEST give the ids to clean (from action 'list').", isError: true };
    const byId = new Map(report.machines.flatMap((m) => m.items).map((i) => [i.id, i] as const));
    const named = new Set(args.named ?? []);
    const go: string[] = [];
    const ask: LeftoverView[] = [];
    const notes: string[] = [];
    for (const id of ids) {
      const item = byId.get(id);
      if (!item) {
        notes.push(`Skipped ${id}: not a leftover any more (already cleared, or still in use).`);
      } else if (item.dead) {
        go.push(id);
      } else if (item.opened_by !== "mission" && !named.has(id)) {
        notes.push(`Left open: ${item.text} The owner opened or attached it and you did not name it; it closes only if the owner names it.`);
      } else {
        ask.push(item);
      }
    }

    let approved = false;
    if (ask.length > 0) {
      try {
        if (!core.approveExec) throw new Error("no way to ask the owner");
        approved = (await core.approveExec({ command: approvalLabel(ask), workspace: ctx.workspace, tool: "cleanup", signal })).approved;
      } catch (err) {
        notes.push(`Could not ask the owner (${err instanceof Error ? err.message : String(err)}).`);
      }
      if (approved) go.push(...ask.map((i) => i.id));
      else for (const i of ask) notes.push(`Left open: ${i.text} The owner did not say yes.`);
    }

    if (go.length === 0) return { text: ["Cleared 0.", ...notes].join("\n"), details: { cleared: [], skipped: [] } };
    let res: CleanReportView;
    try {
      res = await core.cleanupClean({ ids: go, approved, ...(args.named ? { named: args.named.filter((n) => go.includes(n)) } : {}), signal });
    } catch (err) {
      return { text: `${notes.join("\n")}\nThe clean-up failed (${err instanceof Error ? err.message : String(err)}).`.trim(), isError: true };
    }
    const lines = [`Cleared ${res.cleared.length}.`];
    for (const c of res.cleared) lines.push(`- ${c.text} (${c.machine})`);
    for (const s of res.skipped) lines.push(`Skipped ${s.id}: ${s.reason}.`);
    lines.push(...notes);
    return { text: lines.join("\n"), details: res };
  },
};

export const cleanupTools: ToolSpec[] = [cleanupTool as ToolSpec];
