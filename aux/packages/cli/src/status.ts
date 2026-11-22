// `trellis status` (card T078 step 4; specs/007-m2-join-and-trust/spec.md scenario 11 and design decisions 11, 12;
// story E26-S03 degraded view). Calls core fleet.status, policy.status and stop.status on the core admin endpoint
// (schema/v1/core-api.json), so it works with only the core running (aux down). Text output starts with one line
// per degraded entry, `DEGRADED: <what> since <ts> (<detail>)`, plus `policy: none` when the policy source is none.
// --json prints the raw results. Each call stands alone: one failing call is shown as an error line, not a crash.

import { CoreError, type JsonRpcPeer } from "@trellis/aux-sdk";

import { EXIT_ERROR, EXIT_OK } from "./chat.ts";
import type { CliIO } from "./chat.ts";
import { allowOnly, noExtra, s, type Action, type ParsedFlags } from "./verbs.ts";

export const STATUS_METHODS = ["fleet.status", "policy.status", "stop.status"] as const;
type Method = (typeof STATUS_METHODS)[number];
const KEY: Record<Method, "fleet" | "policy" | "stop"> = { "fleet.status": "fleet", "policy.status": "policy", "stop.status": "stop" };

type Answer = Record<string, unknown> | { error: { code: string; message: string } };

export interface StatusReport {
  fleet: Answer;
  policy: Answer;
  stop: Answer;
}

function failed(a: Answer): { code: string; message: string } | undefined {
  return (a as { error?: { code: string; message: string } }).error;
}

/** The banner lines: DEGRADED entries first, then `policy: none`. */
export function bannerLines(r: StatusReport): string[] {
  const out: string[] = [];
  const degraded = failed(r.fleet) ? [] : (r.fleet as { degraded?: unknown }).degraded;
  if (Array.isArray(degraded)) {
    for (const d of degraded) {
      if (!d || typeof d !== "object") continue;
      const e = d as Record<string, unknown>;
      const detail = s(e.detail);
      out.push(`DEGRADED: ${s(e.what) || "unknown"} since ${s(e.since) || "unknown"}${detail ? ` (${detail})` : ""}`);
    }
  }
  if (!failed(r.policy) && (r.policy as { source?: unknown }).source === "none") {
    // fleet.status carries no degraded list on a node without [fleet]; the policy source still marks the condition,
    // the same way `trellisd ctl status` does (spec 007 scenario 11: the first line is DEGRADED, works with aux down).
    if (!out.some((l) => l.startsWith("DEGRADED: policy "))) out.unshift("DEGRADED: policy since start (source none)");
    out.push("policy: none");
  }
  return out;
}

export function formatStatus(r: StatusReport): string {
  const lines = bannerLines(r);
  const f = r.fleet as Record<string, unknown>;
  const fe = failed(r.fleet);
  if (fe) lines.push(`fleet: error ${fe.code}: ${fe.message}`);
  else {
    lines.push(`node: ${s(f.node_id) || "-"}  role ${s(f.role) || "-"}  state ${s(f.state) || "-"}${f.orphan === true ? "  ORPHAN" : ""}`);
    if (f.realm_id) lines.push(`realm: ${s(f.realm_id)}  overlord ${s(f.overlord) || "-"}`);
    if (f.lease_expires) lines.push(`lease expires: ${s(f.lease_expires)}`);
    if (typeof f.outbox_depth === "number") lines.push(`outbox: ${f.outbox_depth}`);
  }
  const p = r.policy as Record<string, unknown>;
  const pe = failed(r.policy);
  if (pe) lines.push(`policy: error ${pe.code}: ${pe.message}`);
  else if (p.source !== "none") lines.push(`policy: bundle ${s(p.bundle_version) || "-"} (${s(p.source) || "-"})`);
  const st = r.stop as Record<string, unknown>;
  const se = failed(r.stop);
  if (se) lines.push(`stop: error ${se.code}: ${se.message}`);
  else if (st.local === true || st.fleet === true) {
    const scope = [st.local === true ? "local" : "", st.fleet === true ? "fleet" : ""].filter(Boolean).join("+");
    lines.push(`stop: ACTIVE (${scope})${st.since ? ` since ${s(st.since)}` : ""}${st.by ? ` by ${s(st.by)}` : ""}`);
  } else lines.push("stop: clear");
  return lines.join("\n") + "\n";
}

async function ask(peer: JsonRpcPeer, method: Method): Promise<Answer> {
  try {
    const r = await peer.call<Record<string, unknown>>(method, {});
    return r && typeof r === "object" ? r : {};
  } catch (err) {
    if (err instanceof CoreError) return { error: { code: err.code, message: err.message } };
    return { error: { code: "E_INTERNAL", message: err instanceof Error ? err.message : String(err) } };
  }
}

export function planStatus(positionals: string[], values: ParsedFlags, io: CliIO): Action {
  allowOnly(values, [], "status");
  noExtra(positionals, 1);
  return async (peer) => {
    const report = {} as StatusReport;
    for (const m of STATUS_METHODS) report[KEY[m]] = await ask(peer, m);
    io.stdout.write(io.json ? JSON.stringify(report) + "\n" : formatStatus(report));
    return STATUS_METHODS.every((m) => failed(report[KEY[m]])) ? EXIT_ERROR : EXIT_OK;
  };
}
