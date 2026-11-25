// Checkpoint management (checkpoints.*) on aux.v1.
// Specification references:
// - docs/spec/01-prd.md E04-S05 (checkpoints), E17-S06 (CLI verbs)
// - specs/005-m1-agent-works-unattended/plan.md Design Decision 8
// - schema/v1/aux-api.json (checkpoints.*)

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

function optPosInt(p: Record<string, unknown>, key: string, method: string): number | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
    throw bad(`${method}: ${key} must be a positive integer`);
  }
  return v;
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

const CHECKPOINTS_LIST_KEYS = new Set(["agent_id", "limit"]);
const CHECKPOINTS_ROLL_KEYS = new Set(["agent_id", "checkpoint_id"]);

/** The agent's home dir, same resolution as PassthroughService (env override, then the agent.created ledger event, then the default). */
export async function resolveAgentHome(core: CoreClient, agentId: string, homesDir?: string): Promise<string> {
  const explicit = homesDir?.trim() || process.env.TRELLIS_AGENT_HOMES?.trim();
  if (explicit) return defaultAgentDirs(agentId, explicit).agentHome;
  const fromLedger = await resolveAgentDirsFromLedger(core, agentId);
  return (fromLedger ?? defaultAgentDirs(agentId)).agentHome;
}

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
