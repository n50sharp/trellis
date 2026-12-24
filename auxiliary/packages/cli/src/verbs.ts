// CLI verb planners and formatters for approvals, audit, cron, checkpoints, and budget.
// Specification references:
// - docs/spec/01-prd.md stories E17-S06 (CLI verbs), E05-S07 (approvals), E22-S02 (audit),
//   E06-S02 (cron), E04-S05 (checkpoints), E20-S05 (budget)
// - specs/005-m1-agent-works-unattended/plan.md Design Decisions 1, 3, 5, 6, 8, 9
// - schema/v1/core-api.json (admin endpoint: approvals.*, ledger.query, audit.export, blob.get, budget.*)
// - schema/v1/aux-api.json (aux endpoint: cron.*, checkpoints.*)

import fs from "node:fs";
import readline from "node:readline";
import type { Readable } from "node:stream";

import type { JsonRpcPeer } from "@trellis/aux-sdk";

import { EXIT_ERROR, EXIT_OK, formatError } from "./chat.ts";
import type { CliIO, Out } from "./chat.ts";

export const EXIT_USAGE = 2;

export class UsageError extends Error {}

export interface ParsedFlags {
  json?: boolean;
  session?: string;
  resume?: string;
  model?: string;
  limit?: string;
  state?: string;
  note?: string;
  yes?: boolean;
  agent?: string;
  actor?: string;
  kind?: string[];
  since?: string;
  until?: string;
  cursor?: string;
  format?: string;
  out?: string;
  every?: string;
  cron?: string;
  at?: string;
  prompt?: string;
  tz?: string;
  node?: boolean;
  day?: string;
  month?: string;
  help?: boolean;
}

export interface VerbRuntime {
  stdout: Out & { isTTY?: boolean };
  stderr: Out;
  stdin: Readable & { isTTY?: boolean };
}

export type Action = (peer: JsonRpcPeer) => Promise<number>;

export function allowOnly(values: ParsedFlags, allowed: string[], cmd: string): void {
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined || k === "json" || k === "help") continue;
    if (!allowed.includes(k)) throw new UsageError(`${cmd} does not take --${k}`);
  }
}

export function need(positionals: string[], count: number, what: string): void {
  if (positionals.length < count) throw new UsageError(`missing ${what}`);
}

export function noExtra(positionals: string[], count: number): void {
  if (positionals.length > count) {
    throw new UsageError(`unexpected argument ${JSON.stringify(positionals[count])}`);
  }
}

export function pad(rows: string[][]): string {
  const widths: number[] = [];
  for (const r of rows) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, c.length)));
  return (
    rows
      .map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]!))).join("  ").trimEnd())
      .join("\n") + "\n"
  );
}

export function s(v: unknown): string {
  return v === undefined || v === null ? "" : String(v);
}

function n(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export function printResult(io: CliIO, result: unknown, text: () => string): void {
  io.stdout.write(io.json ? JSON.stringify(result) + "\n" : text());
}

export function parsePositiveInt(raw: string, flag: string): number {
  const v = Number(raw);
  if (!Number.isInteger(v) || v <= 0) {
    throw new UsageError(`${flag} must be a positive integer`);
  }
  return v;
}

function parseNonNegInt(raw: string, flag: string): number {
  const v = Number(raw);
  if (!Number.isInteger(v) || v < 0) {
    throw new UsageError(`${flag} must be a non-negative integer`);
  }
  return v;
}

function parseNonNegNum(raw: string, flag: string): number {
  if (raw.trim() === "") throw new UsageError(`${flag} must be a non-negative number`);
  const v = Number(raw);
  if (!Number.isFinite(v) || v < 0) {
    throw new UsageError(`${flag} must be a non-negative number`);
  }
  return v;
}

function reqFlag(val: string | undefined, flag: string): string {
  if (val === undefined || val.trim() === "") {
    throw new UsageError(`missing ${flag}`);
  }
  return val;
}

function markUntrusted(view: Record<string, unknown>): string {
  if (typeof view.justification_marked === "string" && view.justification_marked.length > 0) {
    return view.justification_marked;
  }
  if (typeof view.justification === "string" && view.justification.length > 0) {
    return `<<untrusted ${JSON.stringify(view.justification)}>>`;
  }
  return "";
}

function formatApprovalPreview(v: Record<string, unknown>): string {
  const lines = [
    `approval:      ${s(v.id)}`,
    `state:         ${s(v.state)}`,
    `op:            ${s(v.op)}`,
    `risk:          ${s(v.risk)}`,
    `agent:         ${s(v.agent)}`,
    `digest:        ${s(v.digest)}`,
  ];
  if (v.binary) lines.push(`binary:        ${s(v.binary)}`);
  if (v.binary_sha256) lines.push(`binary_sha256: ${s(v.binary_sha256)}`);
  if (v.cwd) lines.push(`cwd:           ${s(v.cwd)}`);
  lines.push(`args:          ${JSON.stringify(v.args ?? null)}`);
  const just = markUntrusted(v);
  if (just) lines.push(`justification: ${just}`);
  if (Array.isArray(v.provenance) && v.provenance.length > 0) {
    lines.push(`provenance:    ${JSON.stringify(v.provenance)}`);
  }
  return lines.join("\n") + "\n";
}

async function askConfirm(stdin: Readable, stdout: Out, promptText: string): Promise<boolean> {
  stdout.write(promptText);
  const rl = readline.createInterface({
    input: stdin,
    terminal: false,
  });
  try {
    const answer = await new Promise<string>((resolve) => {
      let resolved = false;
      const done = (ans: string): void => {
        if (!resolved) {
          resolved = true;
          resolve(ans);
        }
      };
      rl.once("line", done);
      rl.once("close", () => done(""));
    });
    const norm = answer.trim().toLowerCase();
    return norm === "y" || norm === "yes";
  } finally {
    rl.close();
  }
}

export function planApprovals(positionals: string[], values: ParsedFlags, io: CliIO, rt: VerbRuntime): Action {
  const sub = positionals[1];
  if (sub === "list") {
    allowOnly(values, ["state"], "approvals list");
    noExtra(positionals, 2);
    const params: Record<string, unknown> = {};
    if (values.state === undefined || values.state === "pending") {
      params.state = "pending";
    } else if (values.state === "all") {
      // Omit state so core lists all states.
    } else {
      throw new UsageError('--state must be "pending" or "all"');
    }
    return async (peer) => {
      const res = await peer.call<{ approvals?: Array<Record<string, unknown>> }>("approvals.list", params);
      printResult(io, res, () => {
        const list = res?.approvals ?? [];
        if (list.length === 0) return "no approvals\n";
        return pad([
          ["ID", "STATE", "RISK", "OP", "AGENT", "DIGEST", "EXPIRES", "JUSTIFICATION"],
          ...list.map((a) => [
            s(a.id),
            s(a.state),
            s(a.risk),
            s(a.op),
            s(a.agent),
            s(a.digest),
            s(a.expires),
            markUntrusted(a),
          ]),
        ]);
      });
      return EXIT_OK;
    };
  }

  if (sub === "show") {
    allowOnly(values, [], "approvals show");
    need(positionals, 3, "<id>");
    noExtra(positionals, 3);
    const id = positionals[2]!;
    return async (peer) => {
      const v = await peer.call<Record<string, unknown>>("approvals.show", { id });
      printResult(io, v, () => {
        let out = formatApprovalPreview(v);
        if (v.principal) out += `principal:     ${s(v.principal)}\n`;
        if (v.session) out += `session:       ${s(v.session)}\n`;
        if (v.created) out += `created:       ${s(v.created)}\n`;
        if (v.expires) out += `expires:       ${s(v.expires)}\n`;
        if (v.approver) out += `approver:      ${s(v.approver)}\n`;
        if (v.decided_at) out += `decided_at:    ${s(v.decided_at)}\n`;
        if (v.reason) out += `reason:        ${s(v.reason)}\n`;
        if (v.grant_id) out += `grant_id:      ${s(v.grant_id)}\n`;
        if (v.result) out += `result:        ${JSON.stringify(v.result)}\n`;
        return out;
      });
      return EXIT_OK;
    };
  }

  if (sub === "approve") {
    allowOnly(values, ["note", "yes"], "approvals approve");
    need(positionals, 3, "<id>");
    noExtra(positionals, 3);
    const id = positionals[2]!;
    const decideParams: Record<string, unknown> = { id, decision: "approve" };
    if (values.note !== undefined) decideParams.reason = values.note;

    return async (peer) => {
      const view = await peer.call<Record<string, unknown>>("approvals.show", { id });
      if (!io.json) {
        io.stdout.write(formatApprovalPreview(view));
      }
      if (!values.yes) {
        if (rt.stdin.isTTY === true && !io.json) {
          const ok = await askConfirm(rt.stdin, io.stdout, `Approve ${id}? [y/N] `);
          if (!ok) {
            io.stdout.write("aborted\n");
            return EXIT_USAGE;
          }
        } else {
          if (io.json) {
            io.stdout.write(JSON.stringify(view) + "\n");
            rt.stderr.write(`re-run with --yes to approve ${id}\n`);
          } else {
            io.stdout.write(`re-run with --yes to approve ${id}\n`);
          }
          return EXIT_USAGE;
        }
      }
      const res = await peer.call<Record<string, unknown>>("approvals.decide", decideParams);
      printResult(io, res, () => {
        const gid = res?.grant_id ? ` (grant ${s(res.grant_id)})` : "";
        const rsn = res?.reason ? ` — ${s(res.reason)}` : "";
        return `${s(res?.request_id) || id}: ${s(res?.state) || "approved"}${gid}${rsn}\n`;
      });
      return EXIT_OK;
    };
  }

  if (sub === "deny") {
    allowOnly(values, ["note"], "approvals deny");
    need(positionals, 3, "<id>");
    noExtra(positionals, 3);
    const id = positionals[2]!;
    const params: Record<string, unknown> = { id, decision: "deny" };
    if (values.note !== undefined) params.reason = values.note;
    return async (peer) => {
      const res = await peer.call<Record<string, unknown>>("approvals.decide", params);
      printResult(io, res, () => {
        const rsn = res?.reason ? ` — ${s(res.reason)}` : "";
        return `${s(res?.request_id) || id}: ${s(res?.state) || "denied"}${rsn}\n`;
      });
      return EXIT_OK;
    };
  }

  throw new UsageError(sub ? `unknown approvals command ${JSON.stringify(sub)}` : "missing approvals command");
}

function buildAuditFilters(values: ParsedFlags): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  if (values.agent !== undefined) params.agent_id = values.agent;
  if (values.actor !== undefined) params.actor = values.actor;
  if (values.kind !== undefined) {
    const types = values.kind
      .flatMap((k) => k.split(","))
      .map((k) => k.trim())
      .filter((k) => k.length > 0);
    if (types.length === 0) throw new UsageError("--kind must not be empty");
    params.types = types;
  }
  if (values.since !== undefined) params.since = values.since;
  if (values.until !== undefined) params.until = values.until;
  if (values.limit !== undefined) params.limit = parsePositiveInt(values.limit, "--limit");
  if (values.cursor !== undefined) params.after_seq = parseNonNegInt(values.cursor, "--cursor");
  return params;
}

function summarizeAuditPayload(ev: Record<string, unknown>): string {
  const p = ev.payload && typeof ev.payload === "object" && !Array.isArray(ev.payload)
    ? (ev.payload as Record<string, unknown>)
    : null;
  if (!p) return "";
  const parts: string[] = [];
  for (const k of ["op", "state", "decision", "action", "job_id", "outcome", "checkpoint_id", "reason", "from", "to"]) {
    if (p[k] !== undefined && p[k] !== "") parts.push(`${k}=${s(p[k])}`);
  }
  if (parts.length > 0) return parts.join(" ");
  const raw = JSON.stringify(p);
  return raw.length > 60 ? raw.slice(0, 59) + "…" : raw;
}

function decodeBlobBytes(raw: unknown): Buffer | null {
  if (typeof raw === "string") return Buffer.from(raw, "utf8");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.text === "string") return Buffer.from(o.text, "utf8");
  if (typeof o.content === "string") return Buffer.from(o.content, "utf8");
  if (typeof o.data === "string") {
    return o.encoding === "utf8" ? Buffer.from(o.data, "utf8") : Buffer.from(o.data, "base64");
  }
  return null;
}

export function planAudit(positionals: string[], values: ParsedFlags, io: CliIO): Action {
  const sub = positionals[1];
  if (sub === "export") {
    allowOnly(
      values,
      ["format", "out", "agent", "actor", "kind", "since", "until", "limit", "cursor"],
      "audit export",
    );
    noExtra(positionals, 2);
    const fmtRaw = reqFlag(values.format, "--format").trim().toLowerCase();
    if (fmtRaw !== "csv" && fmtRaw !== "json") {
      throw new UsageError('--format must be "csv" or "json"');
    }
    const params = { format: fmtRaw, ...buildAuditFilters(values) };
    const outFile = values.out;
    return async (peer) => {
      const res = await peer.call<{ format?: string; count?: number; data?: string; blob_ref?: string }>(
        "audit.export",
        params,
      );
      let bytes: Buffer | null = null;
      if (typeof res?.data === "string" && res.data.length > 0) {
        bytes = Buffer.from(res.data, "utf8");
      } else if (typeof res?.blob_ref === "string" && res.blob_ref.length > 0) {
        const blobRes = await peer.call<unknown>("blob.get", { ref: res.blob_ref });
        bytes = decodeBlobBytes(blobRes);
        if (!bytes || bytes.length === 0) {
          io.stderr.write(formatError("E_INTERNAL", `blob.get returned empty data for ${res.blob_ref}`));
          return EXIT_ERROR;
        }
      } else {
        io.stderr.write(formatError("E_INTERNAL", "audit.export returned neither data nor blob_ref"));
        return EXIT_ERROR;
      }

      if (outFile !== undefined) {
        fs.writeFileSync(outFile, bytes);
        printResult(io, res, () => `exported ${n(res?.count)} events (${s(res?.format) || fmtRaw}) to ${outFile}\n`);
      } else {
        printResult(io, res, () => {
          const text = bytes.toString("utf8");
          return text.endsWith("\n") ? text : text + "\n";
        });
      }
      return EXIT_OK;
    };
  }

  if (sub !== undefined) {
    throw new UsageError(`unknown audit command ${JSON.stringify(sub)}`);
  }

  allowOnly(values, ["agent", "actor", "kind", "since", "until", "limit", "cursor"], "audit");
  noExtra(positionals, 1);
  const params = buildAuditFilters(values);
  return async (peer) => {
    const res = await peer.call<{
      events?: Array<Record<string, unknown>>;
      next_after_seq?: number;
      has_more?: boolean;
    }>("ledger.query", params);
    printResult(io, res, () => {
      const events = res?.events ?? [];
      if (events.length === 0) return "no audit events\n";
      let out = pad([
        ["SEQ", "TS", "KIND", "AGENT", "PRINCIPAL", "SUMMARY"],
        ...events.map((e) => [
          s(e.seq),
          s(e.ts),
          s(e.kind),
          s(e.agent_id),
          s(e.principal),
          summarizeAuditPayload(e),
        ]),
      ]);
      if (res?.has_more && res.next_after_seq !== undefined) {
        out += `next cursor: ${res.next_after_seq}\n`;
      }
      return out;
    });
    return EXIT_OK;
  };
}

export function planCron(positionals: string[], values: ParsedFlags, io: CliIO): Action {
  const sub = positionals[1];
  if (sub === "list") {
    allowOnly(values, ["agent"], "cron list");
    noExtra(positionals, 2);
    const params: Record<string, unknown> = {};
    if (values.agent !== undefined) params.agent_id = values.agent;
    return async (peer) => {
      const res = await peer.call<{ jobs?: Array<Record<string, unknown>> }>("cron.list", params);
      printResult(io, res, () => {
        const jobs = res?.jobs ?? [];
        if (jobs.length === 0) return "no cron jobs\n";
        return pad([
          ["JOB", "AGENT", "SPEC", "TZ", "ENABLED", "NEXT RUN", "LAST OUTCOME"],
          ...jobs.map((j) => [
            s(j.job_id ?? j.name),
            s(j.agent_id),
            s(j.spec),
            s(j.tz),
            s(j.enabled),
            s(j.next_run_at),
            s(j.last_outcome),
          ]),
        ]);
      });
      return EXIT_OK;
    };
  }

  if (sub === "show") {
    allowOnly(values, [], "cron show");
    need(positionals, 3, "<id>");
    noExtra(positionals, 3);
    const job_id = positionals[2]!;
    return async (peer) => {
      const res = await peer.call<{ job?: Record<string, unknown> }>("cron.get", { job_id });
      printResult(io, res, () => {
        const j = res?.job ?? {};
        const lines = [
          `job_id:       ${s(j.job_id)}`,
          `agent_id:     ${s(j.agent_id)}`,
          `spec:         ${s(j.spec)}`,
          `tz:           ${s(j.tz)}`,
          `enabled:      ${s(j.enabled)}`,
          `one_shot:     ${s(j.one_shot)}`,
          `next_run_at:  ${s(j.next_run_at)}`,
          `grace_s:      ${s(j.grace_s)}`,
          `catch_up:     ${s(j.catch_up)}`,
          `overlap:      ${s(j.overlap)}`,
        ];
        if (j.model) lines.push(`model:        ${s(j.model)}`);
        if (Array.isArray(j.skills) && j.skills.length > 0) lines.push(`skills:       ${j.skills.join(", ")}`);
        if (j.last_run_id) lines.push(`last_run_id:  ${s(j.last_run_id)}`);
        if (j.last_outcome) lines.push(`last_outcome: ${s(j.last_outcome)}`);
        lines.push(`prompt:       ${s(j.prompt)}`);
        return lines.join("\n") + "\n";
      });
      return EXIT_OK;
    };
  }

  if (sub === "add") {
    allowOnly(values, ["every", "cron", "at", "agent", "prompt", "model", "tz"], "cron add");
    need(positionals, 3, "<name>");
    noExtra(positionals, 3);
    const name = positionals[2]!;
    const schedFlags = [values.every, values.cron, values.at].filter((x) => x !== undefined);
    if (schedFlags.length !== 1) {
      throw new UsageError("cron add requires exactly one of --every, --cron, or --at");
    }
    let spec: string;
    if (values.every !== undefined) {
      const raw = reqFlag(values.every, "--every").trim();
      spec = /^every\s+/i.test(raw) ? raw : `every ${raw}`;
    } else if (values.cron !== undefined) {
      spec = reqFlag(values.cron, "--cron").trim();
    } else {
      spec = reqFlag(values.at, "--at").trim();
    }
    const agent_id = reqFlag(values.agent, "--agent");
    const prompt = reqFlag(values.prompt, "--prompt");
    const params: Record<string, unknown> = { name, spec, agent_id, prompt };
    if (values.model !== undefined) params.model = values.model;
    if (values.tz !== undefined) params.tz = values.tz;
    return async (peer) => {
      const res = await peer.call<{ job?: Record<string, unknown> }>("cron.create", params);
      printResult(io, res, () => {
        const j = res?.job ?? {};
        return `created cron job ${s(j.job_id) || name} (${s(j.spec)}, next ${s(j.next_run_at) || "none"})\n`;
      });
      return EXIT_OK;
    };
  }

  if (sub === "pause" || sub === "resume") {
    allowOnly(values, [], `cron ${sub}`);
    need(positionals, 3, "<id>");
    noExtra(positionals, 3);
    const job_id = positionals[2]!;
    const method = sub === "pause" ? "cron.pause" : "cron.resume";
    return async (peer) => {
      const res = await peer.call<{ job?: Record<string, unknown> }>(method, { job_id });
      printResult(io, res, () => {
        const j = res?.job ?? {};
        return sub === "pause"
          ? `${s(j.job_id) || job_id}: paused\n`
          : `${s(j.job_id) || job_id}: resumed (next ${s(j.next_run_at) || "none"})\n`;
      });
      return EXIT_OK;
    };
  }

  if (sub === "delete") {
    allowOnly(values, [], "cron delete");
    need(positionals, 3, "<id>");
    noExtra(positionals, 3);
    const job_id = positionals[2]!;
    return async (peer) => {
      const res = await peer.call<{ ok?: boolean; job_id?: string }>("cron.delete", { job_id });
      printResult(io, res, () => `${s(res?.job_id) || job_id}: deleted\n`);
      return EXIT_OK;
    };
  }

  if (sub === "run") {
    allowOnly(values, [], "cron run");
    need(positionals, 3, "<id>");
    noExtra(positionals, 3);
    const job_id = positionals[2]!;
    return async (peer) => {
      const res = await peer.call<{ run?: Record<string, unknown> }>("cron.run_now", { job_id });
      printResult(io, res, () => {
        const r = res?.run ?? {};
        const errPart = r.error ? ` (${s(r.error)})` : "";
        return `run ${s(r.run_id)} for ${job_id}: ${s(r.outcome)}${errPart}\n`;
      });
      return EXIT_OK;
    };
  }

  if (sub === "runs") {
    allowOnly(values, ["limit"], "cron runs");
    need(positionals, 3, "<id>");
    noExtra(positionals, 3);
    const job_id = positionals[2]!;
    const params: Record<string, unknown> = { job_id };
    if (values.limit !== undefined) params.limit = parsePositiveInt(values.limit, "--limit");
    return async (peer) => {
      const res = await peer.call<{ runs?: Array<Record<string, unknown>> }>("cron.runs", params);
      printResult(io, res, () => {
        const runs = res?.runs ?? [];
        if (runs.length === 0) return `no runs for ${job_id}\n`;
        return pad([
          ["RUN", "TRIGGER", "OUTCOME", "STARTED", "FINISHED", "MODEL", "ERROR"],
          ...runs.map((r) => [
            s(r.run_id),
            s(r.trigger),
            s(r.outcome),
            s(r.started_at),
            s(r.finished_at),
            s(r.model),
            s(r.error),
          ]),
        ]);
      });
      return EXIT_OK;
    };
  }

  if (sub === "output") {
    allowOnly(values, [], "cron output");
    need(positionals, 3, "<run>");
    noExtra(positionals, 3);
    const run_id = positionals[2]!;
    return async (peer) => {
      const res = await peer.call<{ run_id?: string; output?: string | null }>("cron.run_output", { run_id });
      printResult(io, res, () => {
        const out = res?.output;
        if (typeof out !== "string" || out.length === 0) return "(no output)\n";
        return out.endsWith("\n") ? out : out + "\n";
      });
      return EXIT_OK;
    };
  }

  throw new UsageError(sub ? `unknown cron command ${JSON.stringify(sub)}` : "missing cron command");
}

function formatCheckpointFileList(cp: Record<string, unknown>): string {
  const files = Array.isArray(cp.files) ? (cp.files as Array<Record<string, unknown>>) : [];
  let out = `checkpoint: ${s(cp.id)} (turn ${s(cp.turn_id)}, created ${s(cp.created)})\n`;
  if (files.length === 0) {
    out += "no files in checkpoint\n";
  } else {
    out += pad([
      ["ACTION", "SIZE", "PATH"],
      ...files.map((f) => {
        const action = f.skipped_large ? "skip(large)" : f.existed === false ? "delete" : "restore";
        return [action, s(f.size ?? 0), s(f.path)];
      }),
    ]);
  }
  return out;
}

export function planCheckpoints(positionals: string[], values: ParsedFlags, io: CliIO, rt: VerbRuntime): Action {
  const sub = positionals[1];
  if (sub === "list") {
    allowOnly(values, ["limit"], "checkpoints list");
    need(positionals, 3, "<agent>");
    noExtra(positionals, 3);
    const agent_id = positionals[2]!;
    const params: Record<string, unknown> = { agent_id };
    if (values.limit !== undefined) params.limit = parsePositiveInt(values.limit, "--limit");
    return async (peer) => {
      const res = await peer.call<{ checkpoints?: Array<Record<string, unknown>> }>("checkpoints.list", params);
      printResult(io, res, () => {
        const items = res?.checkpoints ?? [];
        if (items.length === 0) return `no checkpoints for ${agent_id}\n`;
        return pad([
          ["ID", "CREATED", "TURN", "FILES", "BYTES"],
          ...items.map((c) => [s(c.id), s(c.created), s(c.turn_id), s(c.fileCount), s(c.bytes)]),
        ]);
      });
      return EXIT_OK;
    };
  }

  if (sub === "roll") {
    allowOnly(values, ["yes"], "checkpoints roll");
    need(positionals, 4, "<agent> <id>");
    noExtra(positionals, 4);
    const agent_id = positionals[2]!;
    const checkpoint_id = positionals[3]!;
    return async (peer) => {
      if (!values.yes) {
        const listRes = await peer.call<{ checkpoints?: Array<Record<string, unknown>> }>("checkpoints.list", {
          agent_id,
        });
        const cp = (listRes?.checkpoints ?? []).find((c) => c.id === checkpoint_id);
        if (!cp) {
          rt.stderr.write(formatError("E_NOT_FOUND", `checkpoint "${checkpoint_id}" not found for ${agent_id}`));
          return EXIT_ERROR;
        }
        if (io.json) {
          io.stdout.write(JSON.stringify(cp) + "\n");
          rt.stderr.write(`re-run with --yes to roll back ${checkpoint_id}\n`);
        } else {
          io.stdout.write(formatCheckpointFileList(cp));
          io.stdout.write(`re-run with --yes to roll back ${checkpoint_id}\n`);
        }
        return EXIT_USAGE;
      }

      const res = await peer.call<{
        checkpointId?: string;
        restored?: string[];
        deleted?: string[];
        skipped?: string[];
        bytes?: number;
      }>("checkpoints.roll", { agent_id, checkpoint_id });
      printResult(io, res, () => {
        const r = res?.restored?.length ?? 0;
        const d = res?.deleted?.length ?? 0;
        const sk = res?.skipped?.length ?? 0;
        return `rolled back ${s(res?.checkpointId) || checkpoint_id}: ${r} restored, ${d} deleted, ${sk} skipped (${n(res?.bytes)} bytes)\n`;
      });
      return EXIT_OK;
    };
  }

  throw new UsageError(sub ? `unknown checkpoints command ${JSON.stringify(sub)}` : "missing checkpoints command");
}

function formatBudgetStatus(res: Record<string, unknown>): string {
  const node = (res.node && typeof res.node === "object" ? res.node : {}) as Record<string, unknown>;
  const agents = Array.isArray(res.agents) ? (res.agents as Array<Record<string, unknown>>) : [];
  let out = `node (month, tz ${s(res.timezone) || "UTC"}): $${n(node.spent_usd).toFixed(4)} / $${n(node.limit_usd).toFixed(4)} (${s(node.state)})\n`;
  if (agents.length === 0) {
    out += "no agents\n";
    return out;
  }
  out += pad([
    ["AGENT", "DAY SPENT", "DAY LIMIT", "DAY STATE", "MONTH SPENT"],
    ...agents.map((a) => {
      const day = (a.day && typeof a.day === "object" ? a.day : {}) as Record<string, unknown>;
      return [
        s(a.agent_id),
        `$${n(day.spent_usd).toFixed(4)}`,
        `$${n(day.limit_usd).toFixed(4)}`,
        s(day.state),
        `$${n(a.month_spent_usd).toFixed(4)}`,
      ];
    }),
  ]);
  return out;
}

export function planBudget(positionals: string[], values: ParsedFlags, io: CliIO): Action {
  const sub = positionals[1];
  if (sub === "status") {
    allowOnly(values, ["agent"], "budget status");
    noExtra(positionals, 2);
    const params: Record<string, unknown> = {};
    if (values.agent !== undefined) params.agent_id = values.agent;
    return async (peer) => {
      const res = await peer.call<Record<string, unknown>>("budget.status", params);
      printResult(io, res, () => formatBudgetStatus(res ?? {}));
      return EXIT_OK;
    };
  }

  if (sub === "set") {
    allowOnly(values, ["agent", "node", "day", "month"], "budget set");
    noExtra(positionals, 2);
    const hasAgent = values.agent !== undefined;
    const hasNode = values.node === true;
    if (hasAgent && hasNode) {
      throw new UsageError("--agent and --node are mutually exclusive");
    }
    if (!hasAgent && !hasNode) {
      throw new UsageError("budget set requires --agent <name> or --node");
    }
    if (hasAgent && values.agent!.trim() === "") {
      throw new UsageError("--agent must not be empty");
    }
    if (values.day === undefined && values.month === undefined) {
      throw new UsageError("budget set requires --day <usd> and/or --month <usd>");
    }
    if (hasAgent && values.month !== undefined) {
      throw new UsageError("--month applies only to --node");
    }
    const dayUsd = values.day !== undefined ? parseNonNegNum(values.day, "--day") : undefined;
    const monthUsd = values.month !== undefined ? parseNonNegNum(values.month, "--month") : undefined;

    return async (peer) => {
      let res: Record<string, unknown> = {};
      if (hasAgent) {
        res = await peer.call<Record<string, unknown>>("budget.set", {
          agent_id: values.agent,
          period: "day",
          limit_usd: dayUsd!,
        });
      } else {
        if (dayUsd !== undefined) {
          res = await peer.call<Record<string, unknown>>("budget.set", {
            period: "day",
            limit_usd: dayUsd,
          });
        }
        if (monthUsd !== undefined) {
          res = await peer.call<Record<string, unknown>>("budget.set", {
            period: "month",
            limit_usd: monthUsd,
          });
        }
      }
      printResult(io, res, () => formatBudgetStatus(res ?? {}));
      return EXIT_OK;
    };
  }

  throw new UsageError(sub ? `unknown budget command ${JSON.stringify(sub)}` : "missing budget command");
}
