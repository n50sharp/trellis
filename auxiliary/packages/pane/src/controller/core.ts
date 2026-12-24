// A10 controller: the core API surface it uses (ledger.append, blob.put, escalate, escalation.status,
// escalation.consume, proc.launch, proc.signal, pane.cdp), plus small helpers shared by pane.ts, lease.ts and act.ts.
// Spec: specs/008-app-control-slice/spec.md design decisions 1, 2, 8, 9; docs/spec/05-design.md section 3 rows
// pane_action, pane_opened, pane_closed, lease_change. @trellis/pane has no dependency on aux-sdk, so the client is
// injected (aux-node passes its core client; tests pass a fake core).

import { randomBytes } from "node:crypto";
import type { CdpStream } from "../driver/cdp.ts";

/** The part of the core client A10 uses. `call` rejects with an error carrying `code` (E_CONFLICT, ...). */
export interface CoreApi {
  call<T = unknown>(method: string, params?: unknown, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<T>;
  /** Opens an upgraded raw stream (pane.cdp, design decision 1). */
  openStream(method: string, params: unknown): Promise<CdpStream>;
}

/** An error for the agent: a core E_* code or a pane error code, with a model-actionable message. */
export class PaneControlError extends Error {
  readonly code: string;
  /** Set when the failure left a pane open (an unreachable address): the caller may keep showing it. */
  paneId?: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "PaneControlError";
    this.code = code;
  }
}

export function errCode(err: unknown): string {
  const c = (err as { code?: unknown } | null)?.code;
  return typeof c === "string" ? c : "";
}

export interface EventCtx {
  agentId: string;
  sessionId?: string;
  /** Fields added to every pane_action of this pane (spec 009 decision 9: mission_id and task_id of a mission canvas). */
  stamp?: Record<string, string>;
}

const STAMPED_KINDS = new Set(["pane_action", "pane_opened", "lease_change", "pane_observed"]);

/** Appends one event and returns its event_id (ledger.append returns one receipt per event). */
export async function appendEvent(api: CoreApi, ctx: EventCtx, kind: string, payload: Record<string, unknown>): Promise<string> {
  const receipts = await api.call<Array<{ event_id: string }>>("ledger.append", {
    events: [
      {
        agent_id: ctx.agentId,
        ...(ctx.sessionId ? { session_id: ctx.sessionId } : {}),
        kind,
        sensitivity: "internal",
        payload: dropUndefined(STAMPED_KINDS.has(kind) && ctx.stamp ? { ...payload, ...ctx.stamp } : payload),
      },
    ],
  });
  const id = Array.isArray(receipts) ? receipts[0]?.event_id : undefined;
  if (!id) throw new PaneControlError("E_INTERNAL", `ledger.append returned no receipt for ${kind}`);
  return id;
}

function dropUndefined(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out;
}

/** Stores bytes with blob.put and returns the blob hash ("sha256:<hex>" as the core reports it). */
export async function putBlob(api: CoreApi, bytes: Uint8Array, contentType: string): Promise<string> {
  const r = await api.call<{ sha256?: string }>("blob.put", {
    content_type: contentType,
    encoding: "base64",
    data: Buffer.from(bytes).toString("base64"),
  });
  if (!r?.sha256) throw new PaneControlError("E_INTERNAL", "blob.put returned no hash");
  return r.sha256.startsWith("sha256:") ? r.sha256 : `sha256:${r.sha256}`;
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A ULID (design 10: lease_id is a ULID per lease). */
export function ulid(now = Date.now()): string {
  let t = now;
  let time = "";
  for (let i = 0; i < 10; i += 1) {
    time = CROCKFORD[t % 32]! + time;
    t = Math.floor(t / 32);
  }
  const rnd = randomBytes(16);
  let r = "";
  for (let i = 0; i < 16; i += 1) r += CROCKFORD[rnd[i]! % 32];
  return time + r;
}

/** Bounded untrusted text: one line, at most `max` chars. */
export function clip(s: string, max: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}
