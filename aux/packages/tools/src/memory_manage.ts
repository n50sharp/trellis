// v1.1.0 C9 (docs/78-v110-design.md 6.5 "Agent tools", 6.1 M1 row): memory_manage, the chat agent's way to change what it
// remembers when the owner asks ("forget item 3f2a", "change item 3f2a to ...", "restore skill x", "undo background change 7").
// Toolset `memory`. One bus request (memory.manage) to this node's aux-node memory service (aux-node/src/memory.ts manage):
//   list            the refs and texts (items, notes, skills)
//   lessons         M10 (v1.1.2, research/v1.1-memory-skills/06-v1.1.2-design.md decision 2): learned lessons with
//                   used / helped / hurt counts for the last {days} days (default 7 for "what did you learn this week?")
//   history         D1 (v1.1.1 M8, research/v1.1-memory-skills/05-v1.1.1-design.md D1): the values of one fact over time,
//                   {subject, kind?} such as owner timezone, each with the dates it was true
//   forget / edit   an item: one supersede write in the turn; a note entry: one notes op, found by its fingerprint
//   conflicts       D2 (v1.1.1 M7, research/v1.1-memory-skills/05-v1.1.1-design.md D2): the pairs the background save check
//                   flagged as disagreeing (both still used), with what to say to settle one
//   keep            D2: keep <item ref> settles its conflicts: the other side is closed (the ledger keeps it), never deleted
//   restore / undo  an item comes back as a new item; a skill restore or retire, and the undo of a background change, are
//                   queued for the background agent and done when the skill is not in use (the answer says so)
// Refs only from `list` or the Memory page: no free-text match, so a guess cannot change the wrong thing.
// Source: the Hermes Agent v1.0 (MIT) agent/learning_mutations.py edit_node / delete_node node-id dispatch, as a tool.

import { int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { ToolError, type ToolContext, type ToolSpec } from "./registry.ts";

export const MEMORY_MANAGE_ACTIONS = ["list", "lessons", "history", "conflicts", "keep", "forget", "edit", "restore", "undo"] as const;
export type MemoryManageAction = (typeof MEMORY_MANAGE_ACTIONS)[number];

export interface MemoryManageArgs {
  action: MemoryManageAction;
  ref?: string;
  text?: string;
  query?: string;
  subject?: string;
  kind?: string;
  days?: number;
}

const REF_RE = /^(item|note|skill|change):\S+$/;

/** The bus caller of a tool context (ToolCore.busRequest), or a ToolError the model can act on. */
export function busOf(ctx: ToolContext, tool: string): (method: string, params: Record<string, unknown>) => Promise<unknown> {
  const req = ctx.core?.busRequest;
  if (!req) throw new ToolError("E_UNAVAILABLE", `${tool} needs this machine's memory service, which this agent cannot reach`);
  return (method, params) => req.call(ctx.core, method, params);
}

/** A bus error as a short ToolError (code kept, message as aux-node wrote it). */
export function busError(e: unknown, method: string): ToolError {
  const any = e as { code?: unknown; data?: { code?: unknown }; message?: unknown } | undefined;
  const code = typeof any?.code === "string" ? any.code : typeof any?.data?.code === "string" ? any.data.code : "";
  const msg = typeof any?.message === "string" ? any.message : String(e);
  return new ToolError(/^E_[A-Z_]+$/.test(code) ? code : "E_UNAVAILABLE", msg || `${method} failed`);
}

export const memoryManage: ToolSpec<MemoryManageArgs> = {
  name: "memory_manage",
  description:
    "Change what you remember when the owner asks. action list shows every memory item, note and skill with its ref (item:..., note:..., skill:...). " +
    "lessons (with optional days, default 7 for 'what did you learn this week?') lists learned lessons with their ref and helped/hurt/used counts; forget with that item:... ref forgets a lesson. " +
    "history (with subject, and kind if known, e.g. owner and timezone) shows how one fact changed over time, with the dates each value was true. " +
    "conflicts lists memories that disagree (both are still used); when the owner says which one is right, keep with that item ref closes the other. " +
    "forget or edit (with text) takes a ref from list or from the Memory page the owner reads; restore brings a forgotten item or an archived skill back; " +
    "undo takes a change:... ref from the page's Changes made in the background. Never guess a ref: list first. " +
    "A skill restore or retire waits until the skill is not in use; tell the owner what the answer says.",
  schema: obj({
    action: oneOf(MEMORY_MANAGE_ACTIONS, { description: "list, lessons, history, conflicts, keep, forget, edit, restore or undo" }),
    ref: opt(str({ description: "item:<id>, note:<agent>:<file>:<index>:<fp>, skill:<name> or change:<id>, exactly as listed; keep: the item:<id> to keep" })),
    text: opt(str({ description: "edit only: the new text, self-contained" })),
    query: opt(str({ description: "list only: words to look for" })),
    subject: opt(str({ description: "history only: who or what the fact is about, e.g. owner" })),
    kind: opt(str({ description: "history only: which fact about the subject, e.g. timezone; leave out for all of them" })),
    days: opt(int({ minimum: 1, maximum: 365, description: "lessons only: how many days back to list (default 7)" })),
  }),
  toolset: "memory",
  // offered like `cleanup` (R111): without the node's bus (ToolCore.busRequest) a call answers E_UNAVAILABLE in plain words
  available: () => true,
  timeoutMs: 20_000,
  maxResultBytes: 24_000,
  parallelSafe: false,
  replay: "unsafe",
  async run(a, ctx) {
    if (a.action === "history") {
      if (!a.subject?.trim()) throw new ToolError("E_BAD_REQUEST", "history needs a subject, for example owner (and a kind such as timezone)");
    } else if (a.action === "lessons") {
      if (a.days !== undefined && (!Number.isInteger(a.days) || a.days < 1 || a.days > 365)) {
        throw new ToolError("E_BAD_REQUEST", "lessons days must be a whole number between 1 and 365");
      }
    } else if (a.action === "keep") {
      if (!a.ref || !/^item:\S+$/.test(a.ref.trim())) throw new ToolError("E_BAD_REQUEST", "keep needs the item ref to keep (item:...); run action conflicts first");
    } else if (a.action !== "list" && a.action !== "conflicts") {
      if (!a.ref || !REF_RE.test(a.ref.trim())) throw new ToolError("E_BAD_REQUEST", `${a.action} needs a ref from the list (item:..., note:..., skill:..., change:...); run action list first`);
      if (a.action === "edit" && !a.text?.trim()) throw new ToolError("E_BAD_REQUEST", "edit needs text: the new wording");
    }
    const bus = busOf(ctx, "memory_manage");
    const params: Record<string, unknown> = { action: a.action, session_id: ctx.sessionId };
    if (a.ref !== undefined) params.ref = a.ref.trim();
    if (a.text !== undefined) params.text = a.text;
    if (a.query !== undefined) params.query = a.query;
    if (a.action === "lessons" && a.days !== undefined) params.days = a.days;
    if (a.action === "history") {
      params.subject = a.subject!.trim();
      if (a.kind?.trim()) params.kind = a.kind.trim();
    }
    let r: { text?: string } & Record<string, unknown>;
    try {
      r = ((await bus("memory.manage", params)) ?? {}) as typeof r;
    } catch (e) {
      throw busError(e, "memory.manage");
    }
    return { text: typeof r.text === "string" && r.text ? r.text : "done", details: r };
  },
};

export const memoryManageTools: ToolSpec[] = [memoryManage];
