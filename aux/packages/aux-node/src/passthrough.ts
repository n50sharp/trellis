// Admin passthrough handlers (approvals.*, audit.*, budget.*) and checkpoint management (checkpoints.*) on aux.v1.
// Specification references:
// - docs/spec/01-prd.md E17-S06 (CLI verbs), E04-S05 (checkpoints), E05-S07 (approvals), E20-S05 (budget), E22-S02 (audit)
// - specs/005-m1-agent-works-unattended/plan.md Design Decisions 1, 3, 6, 8, 9
// - schema/v1/aux-api.json (approvals.*, audit.*, budget.*, checkpoints.*)
// - schema/v1/core-api.json (approvals.list|show|decide, ledger.query, audit.export, budget.status|set)

import path from "node:path";

import { CoreError } from "@trellis/aux-sdk";
import type { CallOptions, CoreClient, LedgerEvent } from "@trellis/aux-sdk";

import {
  CheckpointError,
  listCheckpoints,
  rollbackCheckpoint,
  type CheckpointSummary,
  type RollbackResult,
} from "../../checkpoints/src/index.ts";
import type { AgentManager } from "./agents.ts";
import { validateAgentName } from "./config.ts";

const RFC3339_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;
const LEDGER_PAGE_LIMIT = 500;

interface CoreInvoker {
  invoke<R>(method: string, params: Record<string, unknown>, callOpts: CallOptions): Promise<R>;
}

export interface AgentDirs {
  agentHome: string;
  workspace: string;
}

export interface PassthroughOptions {
  core: CoreClient;
  agents: AgentManager;
  agentHomesDir?: string;
  agentWorkspacesDir?: string;
  resolveAgentDirs?: (agentId: string) => Promise<AgentDirs> | AgentDirs;
}

function bad(message: string): CoreError {
  return new CoreError({ code: "E_BAD_REQUEST", message });
}

function asObj(params: unknown, method: string): Record<string, unknown> {
  if (params === undefined || params === null) return {};
  if (typeof params !== "object" || Array.isArray(params)) {
    throw bad(`${method}: params must be a JSON object`);
  }
  return params as Record<string, unknown>;
}

function rejectUnknownKeys(p: Record<string, unknown>, allowed: ReadonlySet<string>, method: string): void {
  for (const k of Object.keys(p)) {
    if (!allowed.has(k)) {
      throw bad(`${method}: unknown parameter ${JSON.stringify(k)}`);
    }
  }
}

function reqNonEmptyStr(p: Record<string, unknown>, key: string, method: string): string {
  const v = p[key];
  if (typeof v !== "string" || v.trim().length === 0) {
    throw bad(`${method}: ${key} must be a non-empty string`);
  }
  return v;
}

function optStr(p: Record<string, unknown>, key: string, method: string): string | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") {
    throw bad(`${method}: ${key} must be a string`);
  }
  return v;
}

function optStrArray(p: Record<string, unknown>, key: string, method: string): string[] | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
    throw bad(`${method}: ${key} must be an array of strings`);
  }
  return v as string[];
}

function optNonNegInt(p: Record<string, unknown>, key: string, method: string): number | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) {
    throw bad(`${method}: ${key} must be a non-negative integer`);
  }
  return v;
}

function optPosInt(p: Record<string, unknown>, key: string, method: string): number | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
    throw bad(`${method}: ${key} must be a positive integer`);
  }
  return v;
}

function parseRfc3339(value: string | undefined, key: string, method: string): number | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  if (!RFC3339_RE.test(trimmed)) {
    throw bad(`${method}: invalid ${key} timestamp ${JSON.stringify(value)} (expected RFC 3339)`);
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) {
    throw bad(`${method}: invalid ${key} timestamp ${JSON.stringify(value)} (expected RFC 3339)`);
  }
  return ms;
}

function invokeCore<R>(core: CoreClient, method: string, params: Record<string, unknown>): Promise<R> {
  return (core as unknown as CoreInvoker).invoke<R>(method, params, {});
}

function defaultAgentDirs(agentId: string, homesDir?: string, workspacesDir?: string): AgentDirs {
  const envHomes = homesDir?.trim() || process.env.TRELLIS_AGENT_HOMES?.trim();
  const envWorkspaces = workspacesDir?.trim() || process.env.TRELLIS_AGENT_WORKSPACES?.trim();

  if (process.platform === "win32") {
    const programData = process.env.ProgramData?.trim() || "C:\\ProgramData";
    return {
      agentHome: path.join(envHomes || path.join(programData, "Trellis", "agents"), agentId),
      workspace: path.join(envWorkspaces || path.join(programData, "Trellis", "ws"), agentId),
    };
  }
  return {
    agentHome: path.join(envHomes || "/var/lib/trellis/agents", agentId),
    workspace: path.join(envWorkspaces || "/srv/trellis/ws", agentId),
  };
}

function parsePayloadObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string" && raw.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

async function resolveAgentDirsFromLedger(
  core: CoreClient,
  agentId: string,
): Promise<AgentDirs | null> {
  let fromSeq = 1;
  let latest: AgentDirs | null = null;

  for (;;) {
    let page: LedgerEvent[];
    try {
      const res = await core.ledgerRead({
        from_seq: fromSeq,
        limit: LEDGER_PAGE_LIMIT,
        filter: { kinds: ["agent.created", "agent.removed"], agent_id: agentId },
      });
      page = Array.isArray(res?.events) ? res.events : [];
    } catch (err: unknown) {
      if (err instanceof CoreError && err.code === "E_NOT_FOUND") {
        return null;
      }
      throw err;
    }

    for (const ev of page) {
      if (ev.agent_id !== agentId) continue;
      if (ev.kind === "agent.created") {
        const p = parsePayloadObject(ev.payload);
        if (typeof p.home === "string" && p.home && typeof p.workspace === "string" && p.workspace) {
          latest = { agentHome: p.home, workspace: p.workspace };
        }
      } else if (ev.kind === "agent.removed") {
        latest = null;
      }
    }

    if (page.length < LEDGER_PAGE_LIMIT) break;
    const lastSeq = page[page.length - 1]?.seq;
    if (typeof lastSeq !== "number" || lastSeq < fromSeq) break;
    fromSeq = lastSeq + 1;
  }

  return latest;
}

function mapCheckpointError(err: unknown): never {
  if (err instanceof CheckpointError) {
    throw new CoreError({
      code: err.code,
      message: err.message,
      cause: err,
    });
  }
  throw err;
}

const APPROVALS_LIST_KEYS = new Set(["state"]);
const APPROVALS_SHOW_KEYS = new Set(["id"]);
const APPROVALS_DECIDE_KEYS = new Set(["id", "decision", "reason"]);
const AUDIT_QUERY_KEYS = new Set([
  "actor",
  "types",
  "agent_id",
  "session_id",
  "since",
  "until",
  "after_seq",
  "limit",
  "event_ids",
]);
const AUDIT_EXPORT_KEYS = new Set([
  "format",
  "actor",
  "types",
  "agent_id",
  "session_id",
  "since",
  "until",
  "after_seq",
  "limit",
]);
const BUDGET_STATUS_KEYS = new Set(["agent_id"]);
const BUDGET_SET_KEYS = new Set(["agent_id", "period", "limit_usd"]);
const CHECKPOINTS_LIST_KEYS = new Set(["agent_id", "limit"]);
const CHECKPOINTS_ROLL_KEYS = new Set(["agent_id", "checkpoint_id"]);

export class PassthroughService {
  readonly #core: CoreClient;
  readonly #agents: AgentManager;
  readonly #agentHomesDir?: string;
  readonly #agentWorkspacesDir?: string;
  readonly #resolveAgentDirs?: (agentId: string) => Promise<AgentDirs> | AgentDirs;

  constructor(opts: PassthroughOptions) {
    this.#core = opts.core;
    this.#agents = opts.agents;
    this.#agentHomesDir = opts.agentHomesDir;
    this.#agentWorkspacesDir = opts.agentWorkspacesDir;
    this.#resolveAgentDirs = opts.resolveAgentDirs;
  }

  async approvalsList(rawParams: unknown): Promise<unknown> {
    const m = "approvals.list";
    const p = asObj(rawParams, m);
    rejectUnknownKeys(p, APPROVALS_LIST_KEYS, m);
    const state = optStr(p, "state", m);
    const forward: Record<string, unknown> = {};
    if (state !== undefined) forward.state = state;
    return invokeCore(this.#core, "approvals.list", forward);
  }

  async approvalsShow(rawParams: unknown): Promise<unknown> {
    const m = "approvals.show";
    const p = asObj(rawParams, m);
    rejectUnknownKeys(p, APPROVALS_SHOW_KEYS, m);
    const id = reqNonEmptyStr(p, "id", m);
    return invokeCore(this.#core, "approvals.show", { id });
  }

  async approvalsDecide(rawParams: unknown): Promise<unknown> {
    const m = "approvals.decide";
    const p = asObj(rawParams, m);
    rejectUnknownKeys(p, APPROVALS_DECIDE_KEYS, m);
    const id = reqNonEmptyStr(p, "id", m);
    const decision = reqNonEmptyStr(p, "decision", m);
    if (decision !== "approve" && decision !== "deny") {
      throw bad(`${m}: decision must be "approve" or "deny"`);
    }
    const reason = optStr(p, "reason", m);
    const forward: Record<string, unknown> = { id, decision };
    if (reason !== undefined) forward.reason = reason;
    return invokeCore(this.#core, "approvals.decide", forward);
  }

  #validateAuditFilters(
    p: Record<string, unknown>,
    method: string,
    allowEventIds: boolean,
  ): Record<string, unknown> {
    const forward: Record<string, unknown> = {};
    const actor = optStr(p, "actor", method);
    if (actor !== undefined) forward.actor = actor;
    const types = optStrArray(p, "types", method);
    if (types !== undefined) forward.types = types;
    const agentId = optStr(p, "agent_id", method);
    if (agentId !== undefined) forward.agent_id = agentId;
    const sessionId = optStr(p, "session_id", method);
    if (sessionId !== undefined) forward.session_id = sessionId;
    const since = optStr(p, "since", method);
    const until = optStr(p, "until", method);
    const sinceMs = parseRfc3339(since, "since", method);
    const untilMs = parseRfc3339(until, "until", method);
    if (sinceMs !== undefined && untilMs !== undefined && sinceMs > untilMs) {
      throw bad(`${method}: since must not be after until`);
    }
    if (since !== undefined) forward.since = since;
    if (until !== undefined) forward.until = until;
    const afterSeq = optNonNegInt(p, "after_seq", method);
    if (afterSeq !== undefined) forward.after_seq = afterSeq;
    const limit = optNonNegInt(p, "limit", method);
    if (limit !== undefined) forward.limit = limit;
    if (allowEventIds) {
      const eventIds = optStrArray(p, "event_ids", method);
      if (eventIds !== undefined) forward.event_ids = eventIds;
    }
    return forward;
  }

  async auditQuery(rawParams: unknown): Promise<unknown> {
    const m = "audit.query";
    const p = asObj(rawParams, m);
    rejectUnknownKeys(p, AUDIT_QUERY_KEYS, m);
    const forward = this.#validateAuditFilters(p, m, true);
    return invokeCore(this.#core, "ledger.query", forward);
  }

  async auditExport(rawParams: unknown): Promise<unknown> {
    const m = "audit.export";
    const p = asObj(rawParams, m);
    rejectUnknownKeys(p, AUDIT_EXPORT_KEYS, m);
    const format = optStr(p, "format", m);
    if (format !== undefined) {
      const norm = format.trim().toLowerCase();
      if (norm !== "" && norm !== "csv" && norm !== "json" && norm !== "jsonl") {
        throw bad(`${m}: unsupported audit.export format ${JSON.stringify(format)} (expected csv or json)`);
      }
    }
    const forward = this.#validateAuditFilters(p, m, false);
    if (format !== undefined) forward.format = format;
    return invokeCore(this.#core, "audit.export", forward);
  }

  async budgetStatus(rawParams: unknown): Promise<unknown> {
    const m = "budget.status";
    const p = asObj(rawParams, m);
    rejectUnknownKeys(p, BUDGET_STATUS_KEYS, m);
    const agentId = optStr(p, "agent_id", m);
    const forward: Record<string, unknown> = {};
    if (agentId !== undefined) forward.agent_id = agentId;
    return invokeCore(this.#core, "budget.status", forward);
  }

  async budgetSet(rawParams: unknown): Promise<unknown> {
    const m = "budget.set";
    const p = asObj(rawParams, m);
    rejectUnknownKeys(p, BUDGET_SET_KEYS, m);
    const agentId = optStr(p, "agent_id", m);
    const period = reqNonEmptyStr(p, "period", m);
    if (period !== "day" && period !== "month") {
      throw bad(`${m}: period must be "day" or "month"`);
    }
    if (period === "month" && agentId !== undefined && agentId.trim() !== "") {
      throw bad(`${m}: period "month" applies to the node and cannot take agent_id`);
    }
    const limitUsd = p.limit_usd;
    if (typeof limitUsd !== "number" || !Number.isFinite(limitUsd) || limitUsd < 0) {
      throw bad(`${m}: limit_usd must be a non-negative number`);
    }
    const forward: Record<string, unknown> = { period, limit_usd: limitUsd };
    if (agentId !== undefined) forward.agent_id = agentId;
    return invokeCore(this.#core, "budget.set", forward);
  }

  async #resolveDirs(agentId: string): Promise<AgentDirs> {
    if (this.#resolveAgentDirs) {
      return this.#resolveAgentDirs(agentId);
    }
    const explicitHomes = this.#agentHomesDir?.trim() || process.env.TRELLIS_AGENT_HOMES?.trim();
    const explicitWs = this.#agentWorkspacesDir?.trim() || process.env.TRELLIS_AGENT_WORKSPACES?.trim();
    if (explicitHomes || explicitWs) {
      return defaultAgentDirs(agentId, explicitHomes, explicitWs);
    }
    const fromLedger = await resolveAgentDirsFromLedger(this.#core, agentId);
    if (fromLedger) return fromLedger;
    return defaultAgentDirs(agentId);
  }

  async checkpointsList(rawParams: unknown): Promise<{ checkpoints: CheckpointSummary[] }> {
    const m = "checkpoints.list";
    const p = asObj(rawParams, m);
    rejectUnknownKeys(p, CHECKPOINTS_LIST_KEYS, m);
    const agentId = reqNonEmptyStr(p, "agent_id", m).trim();
    validateAgentName(agentId);
    const limit = optPosInt(p, "limit", m);
    const { agentHome, workspace } = await this.#resolveDirs(agentId);

    try {
      const items = await listCheckpoints({
        agentHome,
        allowedRoots: [workspace],
      });
      return { checkpoints: limit !== undefined ? items.slice(0, limit) : items };
    } catch (err: unknown) {
      mapCheckpointError(err);
    }
  }

  async checkpointsRoll(rawParams: unknown): Promise<RollbackResult> {
    const m = "checkpoints.roll";
    const p = asObj(rawParams, m);
    rejectUnknownKeys(p, CHECKPOINTS_ROLL_KEYS, m);
    const agentId = reqNonEmptyStr(p, "agent_id", m).trim();
    validateAgentName(agentId);
    const checkpointId = reqNonEmptyStr(p, "checkpoint_id", m).trim();

    if (this.#agents.getRunningEntry(agentId)) {
      throw new CoreError({
        code: "E_CONFLICT",
        message: `agent "${agentId}" is running; stop it before rolling back a checkpoint`,
        existing_id: agentId,
      });
    }

    try {
      const procRes = await invokeCore<{ launches?: Array<{ state?: string; owner_agent?: string }> }>(
        this.#core,
        "proc.list",
        { filter: { owner_agent: agentId, kind: "agent", state: "running" } },
      );
      const running = (procRes?.launches ?? []).some(
        (l) => l.state === "running" && (!l.owner_agent || l.owner_agent === agentId),
      );
      if (running) {
        throw new CoreError({
          code: "E_CONFLICT",
          message: `agent "${agentId}" is running; stop it before rolling back a checkpoint`,
          existing_id: agentId,
        });
      }
    } catch (err: unknown) {
      if (err instanceof CoreError && err.code === "E_CONFLICT") throw err;
      if (!(err instanceof CoreError) || err.code !== "E_NOT_FOUND") {
        throw err;
      }
    }

    const { agentHome, workspace } = await this.#resolveDirs(agentId);

    try {
      return await rollbackCheckpoint(checkpointId, {
        agentHome,
        allowedRoots: [workspace],
        append: async (ev) => {
          await this.#core.ledgerAppend([
            {
              kind: ev.kind,
              agent_id: agentId,
              turn_id: ev.turn_id ?? null,
              sensitivity: ev.sensitivity,
              payload: ev.payload,
            },
          ]);
        },
      });
    } catch (err: unknown) {
      mapCheckpointError(err);
    }
  }
}
