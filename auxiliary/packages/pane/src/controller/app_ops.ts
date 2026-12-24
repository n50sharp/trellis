// The node side of a learned op call. The A10 PaneController builds one OpRunner per pane (PaneActor)
// and one pane-less runner for the public (`auth: none`) ops of an agent that has no pane on the app. This file holds what they
// share: the node's source of ops (the app-driver skills' read_ops), the stale marks, the egress fetch, and the ledger event
// writers. Design: docs/research/api-anything-proposal.md section 3; engine: ../driver/op_call.ts.

import { createHash } from "node:crypto";
import type { DesktopStep } from "../desktop/driver.ts";
import { type OpFetch, type OpLike, type OpPacer, type OpStaleStore, type OpStep } from "../driver/op_call.ts";
import { type CoreApi, type EventCtx, appendEvent, errCode } from "./core.ts";

/** What the node gives the controller: the learned ops of an app, the egress path for public ops, the stale marks. */
export interface LearnedOpsNode {
  /** The learned ops of an app (its origin), from the app-driver skills' `read_ops`. Sync: `refresh` fills it. */
  ops(app: string): readonly OpLike[];
  /** Called before every op call, so a skill saved a moment ago is seen (the node reads its skills folder, cached for a few seconds). */
  refresh?(): Promise<void>;
  /** One request through core egress, the web tool's path (`auth: none` ops). */
  egressFetch?: OpFetch;
  /** Stale marks; one store for the whole node so every pane agrees (default: the controller's own, in memory). */
  stale?: OpStaleStore;
  pacer?: OpPacer;
}

let nodeOps: LearnedOpsNode | null = null;
/** The node's learned ops (aux-node panes.ts sets it, like setSkillRunner); null clears it. A controller's own `learnedOps` option wins. */
export function setNodeLearnedOps(n: LearnedOpsNode | null): void {
  nodeOps = n;
}
export function nodeLearnedOps(): LearnedOpsNode | null {
  return nodeOps;
}

/** The origin of an app as pane_list shows it (an address); the text itself when it is no address. */
export function appOrigin(app: string): string {
  try {
    return new URL(app).origin;
  } catch {
    return app.trim();
  }
}

/** One site: same host, or one is a subdomain of the other (the engine's own rule). */
export function sameApp(a: string, b: string): boolean {
  const host = (u: string): string => {
    try {
      return new URL(u).hostname.toLowerCase();
    } catch {
      return u.split(":")[0]!.toLowerCase();
    }
  };
  const x = host(a);
  const y = host(b);
  return !!x && !!y && (x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`));
}

/** The request the pane host sends the node (pane.act kind app_op, or the pane.op method). */
export interface AppOpRequest {
  action: "list" | "match" | "call";
  agentId: string;
  sessionId?: string;
  app: string;
  op?: string;
  /** match: the words of what the agent wants to read. */
  text?: string;
  args?: Record<string, unknown>;
  paneId?: string;
  /** The caller's own egress fetch (only an in-process caller has one; the pane host cannot send a function). */
  fetch?: OpFetch;
  signal?: AbortSignal;
}

/** The answer of a call, as @trellis/tools app_op reads it (AppOpCallView). */
export type AppOpAnswer =
  | { ok: true; tagged: { trust: "untrusted"; source: "app-op"; op: string; kind: string; data: unknown }; step: { tier: "API"; via?: string; ms?: number; event_id?: string } }
  | { ok: false; code: string; message: string; step: { tier: "API"; event_id?: string } };

// The proposal names ledger kinds `op_called` and `op_stale`; the core's kind list does not have them yet (core/internal/events), so
// every call is ALSO a pane_action with tier "API" (the timeline). The named events are tried until the core says it does not
// know the kind, then not again.
const unknownKinds = new Set<string>();
export function resetOpEventProbe(): void {
  unknownKinds.clear();
}

async function appendKnown(api: CoreApi, ev: EventCtx, kind: string, payload: Record<string, unknown>): Promise<string | undefined> {
  if (unknownKinds.has(kind)) return undefined;
  try {
    return await appendEvent(api, ev, kind, payload);
  } catch (err) {
    const code = errCode(err);
    if ((code === "E_BAD_REQUEST" || code === "E_INVALID" || code === "E_VALIDATION") && /kind/i.test(String((err as Error)?.message ?? ""))) unknownKinds.add(kind);
    return undefined;
  }
}

/** Counts and hashes only: no body, no argument value, no login value, no typed text. */
export function opCalledPayload(s: OpStep | DesktopStep, pane: { pane_id?: string; app: string }, actionEventId?: string): Record<string, unknown> {
  const o = s as Partial<OpStep & DesktopStep>;
  return {
    ...(pane.pane_id ? { pane_id: pane.pane_id } : {}),
    app: pane.app,
    ...(o.op !== undefined ? { op: o.op } : {}),
    tier: s.tier,
    result: s.result,
    ...(o.code ? { code: o.code } : {}),
    ...(o.via ? { via: o.via } : {}),
    ...(o.host ? { host: o.host } : {}),
    ...(o.status !== undefined ? { status: o.status } : {}),
    ms: s.ms,
    ...(o.bytes !== undefined ? { bytes: o.bytes } : {}),
    ...(o.args_sha256 !== undefined ? { args_sha256: o.args_sha256 } : {}),
    ...(o.result_sha256 ? { result_sha256: o.result_sha256 } : {}),
    ...(o.rule ? { rule: o.rule } : {}),
    ...(o.fallback ? { fallback: o.fallback } : {}),
    ...(o.app_id ? { app_id: o.app_id } : {}),
    ...(o.verb ? { verb: o.verb } : {}),
    ...(o.route ? { route: o.route } : {}),
    ...(o.level !== undefined ? { level: o.level } : {}),
    ...(o.point ? { point: { x: o.point.x, y: o.point.y } } : {}),
    ...(o.ref ? { ref: o.ref } : {}),
    ...(o.target_type ? { target_type: o.target_type } : {}),
    ...(o.target_name_sha256 ? { target_name_sha256: o.target_name_sha256 } : {}),
    ...(o.sensitive_class !== undefined ? { sensitive_class: o.sensitive_class } : {}),
    ...(o.approval_ticket_id ? { approval_ticket_id: o.approval_ticket_id } : {}),
    ...(o.before_shot_sha256 ? { before_shot_sha256: o.before_shot_sha256 } : {}),
    ...(o.after_shot_sha256 ? { after_shot_sha256: o.after_shot_sha256 } : {}),
    ...(o.chars !== undefined ? { chars: o.chars } : {}),
    ...(actionEventId ? { action_event_id: actionEventId } : {}),
  };
}

/** Best effort ledger events `op_called` (every call) and `op_stale` (a call that found the site changed). Never throws. */
export async function recordOpEvents(api: CoreApi, ev: EventCtx, s: OpStep | DesktopStep, pane: { pane_id?: string; app: string }, actionEventId?: string): Promise<void> {
  await appendKnown(api, ev, "op_called", opCalledPayload(s, pane, actionEventId));
  const op = s as OpStep;
  if (op.stale) {
    await appendKnown(api, ev, "op_stale", {
      ...(pane.pane_id ? { pane_id: pane.pane_id } : {}),
      app: pane.app,
      op: op.op,
      ...(op.code ? { code: op.code } : {}),
      ...(op.status !== undefined ? { status: op.status } : {}),
      reason_sha256: createHash("sha256").update(op.summary).digest("hex"),
      ...(actionEventId ? { action_event_id: actionEventId } : {}),
    });
  }
}

/** How much of a page snapshot a failed op's answer carries (rung 2 right away: the agent need not ask for it). */
export const FALLBACK_SNAPSHOT_CHARS = 6000;
