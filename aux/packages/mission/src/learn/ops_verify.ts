// Learn API, step 3 (R75-3, proposal 3.3 step 5): replay each candidate op ONCE to see that it works. It happens inside the
// same Apprentice approval that started the learn session (no second card), and it only ever runs in the app's OWN open pane.
// The replay is R75-4's own `callOp` (pane/src/driver/op_call.ts): the request is a fetch() made by the page itself over the
// pane's existing CDP session (Runtime.evaluate), so the page's own cookies and its egress tunnel are used and Trellis never
// reads or sends a cookie value (proposal 3.5). One code path for the check and for the agent's later calls: what verified
// is what will run. No browser of its own, no cookie import, no registry.
//
// Pacing is R75-4's OpPacer (about 1 s +-30% per host; the idea is from API-Anything's pacing, MIT, commit 5787947, see
// THIRD_PARTY_NOTICES.md). A 429 stops the rest ("the app asked us to slow down"); a challenge page is never solved.

import { callOp, OpPacer, type OpCallResult, type OpFetch, type OpLike, type OpSend } from "../../../pane/src/driver/op_call.ts";
import type { AppOp } from "../../../skills/src/driver.ts";

export type VerifyState = "works" | "failed" | "unchecked";

export interface VerifyOutcome {
  state: VerifyState;
  /** Plain words for the owner: why it works, why it failed, why it was not checked. */
  detail: string;
  status?: number;
  ms?: number;
  /** Names of the answer fields found (for the card). */
  fields?: string[];
}

/** CDP of the app's own pane: the same `send` the capture used. */
export type PageSession = { send: OpSend };

/** The example arguments an op was learned with (what the one check replay uses). */
export function exampleArgs(op: Pick<AppOp, "params">): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, p] of Object.entries(op.params ?? {})) {
    if (p.example !== undefined) out[k] = p.example;
    else if (p.default !== undefined) out[k] = p.default;
  }
  return out;
}

const SLOW_DOWN = "the app asked us to slow down, so this was not checked";

/** An op call's answer -> what the card says. Never leaks an address, a code or an answer body. */
export function outcomeOf(r: OpCallResult): VerifyOutcome {
  if (r.ok) {
    const fields = r.data !== null && typeof r.data === "object" && !Array.isArray(r.data) ? Object.keys(r.data as object).slice(0, 4) : [];
    return { state: "works", detail: fields.length ? `answered with ${fields.join(", ")}` : "answered as recorded", status: r.status, ms: r.ms, ...(fields.length ? { fields } : {}) };
  }
  const base = { ...(r.status !== undefined ? { status: r.status } : {}), ms: r.ms };
  switch (r.code) {
    case "rate_limited":
      return { state: "unchecked", detail: SLOW_DOWN, ...base };
    case "login_expired":
      return { state: "unchecked", detail: "the app asked to sign in again, so this was not checked", ...base };
    case "op_no_pane":
    case "op_wrong_page":
    case "aborted":
      return { state: "unchecked", detail: "the app's page was not ready, so this was not checked", ...base };
    case "op_unsupported":
    case "op_no_egress":
      return { state: "unchecked", detail: "this one cannot be tried from here", ...base };
    case "op_http_error":
      return { state: "failed", detail: `the app answered ${r.status ?? "with an error"}`, ...base };
    case "op_check_failed":
    case "op_extract_missing":
      return { state: "failed", detail: "the answer has a different shape than when it was recorded", ...base };
    case "op_not_json":
      return { state: "failed", detail: "the answer is not data any more", ...base };
    case "op_too_large":
      return { state: "failed", detail: "the answer is too big to read this way", ...base };
    default:
      return { state: "failed", detail: "the app's page could not make the call", ...base };
  }
}

export interface VerifyAllOptions {
  /** Waits (default: a real timer). Tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
  /** 0..1 (default Math.random) so tests can pin the jitter. */
  random?: () => number;
  paceMs?: number;
  now?: () => number;
  signal?: AbortSignal;
  /** R117: egress fetch for public (auth: "none") ops. */
  egressFetch?: OpFetch;
}

/**
 * Checks the ops one after another with pacing per host. `page` is the app's own pane (null: it is closed, nothing can be
 * tried). A "slow down" answer leaves the rest unchecked. Never throws.
 */
export async function verifyAll(ops: { id: string; op: AppOp }[], origin: string, page: PageSession | null, o: VerifyAllOptions = {}): Promise<Map<string, VerifyOutcome>> {
  const out = new Map<string, VerifyOutcome>();
  const pacer = new OpPacer({ ...(o.sleep ? { sleep: o.sleep } : {}), ...(o.random ? { random: o.random } : {}), ...(o.now ? { now: o.now } : {}), ...(o.paceMs !== undefined ? { baseMs: o.paceMs } : {}) });
  let coolDown = false;
  for (const { id, op } of ops) {
    if (!page) {
      out.set(id, { state: "unchecked", detail: "the app is not open any more, so this was not checked" });
      continue;
    }
    if (o.signal?.aborted) {
      out.set(id, { state: "unchecked", detail: "stopped before this was checked" });
      continue;
    }
    if (coolDown) {
      out.set(id, { state: "unchecked", detail: SLOW_DOWN });
      continue;
    }
    if (op.kind !== "http") {
      out.set(id, { state: "unchecked", detail: "only data calls to a web app can be checked here" });
      continue;
    }
    let r: OpCallResult;
    try {
      r = await callOp({ send: page.send, paneUrl: `${new URL(origin).origin}/`, ...(o.egressFetch ? { egressFetch: o.egressFetch } : {}), pacer, ...(o.signal ? { signal: o.signal } : {}) }, op as unknown as OpLike, exampleArgs(op));
    } catch (e) {
      out.set(id, { state: "failed", detail: `could not ask the app (${(e as Error).message})` });
      continue;
    }
    const v = outcomeOf(r);
    out.set(id, v);
    if (v.detail === SLOW_DOWN) coolDown = true;
  }
  return out;
}
