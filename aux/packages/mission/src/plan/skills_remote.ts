// R112d review fix (CHANGELOG R112): how the overlord asks a minion for its learned skills of an app (the planner's app card). It uses the
// fleet channel the pane actions and the clean-up question already ride (kind terminal.run carrying `skills_op`, answered by kind
// terminal.out carrying `skills_result`): read-only, no new fleet kind. wire_ui_overlord.ts owns the overlord end, wire_ui_minion.ts the
// minion end. This file has no sockets: the wires hand it a `send`. Nothing here names an app.
//
// R134 SHARE-2 (docs/design/2026-12-06-r134-use-source-code.md 1.2): skills_op also carries `op` list / get / install /
// remove (SharePort), which skills_sync.ts uses to copy learned skills between machines. No new fleet kind. A package is
// at most 256 KB (share_pack.ts SHARE_MAX_BYTES) and one fleet message may be 1 MiB (NATS default; the core sets no
// other limit), so a package travels in one message: no chunks.

import type { SharePackage } from "../learn/share_pack.ts";
import type { AbilitySkill, AskSkills } from "./abilities.ts";

const COMMAND = "skills_op"; // only a marker for the core's terminal.run schema: the minion handles skills_op before any terminal handler sees it
const DEFAULT_TIMEOUT_MS = 3500; // under the planner's own wait (ABILITY_ASK_TIMEOUT_MS): the reason a machine is left out is then ours
const DEFAULT_OP_TIMEOUT_MS = 30_000; // an install runs the change check and writes files
export const NOT_SHARING = "does not share yet";

export interface SkillsCard {
  skills: AbilitySkill[];
  features?: string[];
}
// ---- sharing (R134) -----------------------------------------------------------------------------------------------

/** "here": hidden on the machine that deleted it. "all": remove from every machine. */
export type ShareScope = "here" | "all";

/** One skill a machine has (or holds until its app is opened there). */
export interface ShareEntry {
  uid: string;
  skill: string;
  kind: "learned" | "app-driver";
  app_key: string;
  /** The share_pack content hash; a copy that arrived and was not changed reports the hash it arrived with. */
  content_sha: string;
  saved_at: string;
  state: "present" | "waiting";
  /** This machine's own test result. */
  status?: string;
  reason?: string;
  made_on?: string;
  made_by?: string;
}

export interface ShareDeleted {
  uid: string;
  scope: ShareScope;
  /** Every version this machine had seen of it. */
  shas: string[];
  deleted_at: string;
}

export interface ShareList {
  /** Sharing is switched off on that machine. */
  off?: boolean;
  skills: ShareEntry[];
  deleted: ShareDeleted[];
  /** Skills that cannot travel, with the reason. */
  unshared?: Array<{ skill: string; reason: string }>;
}

export interface ShareAnswer {
  state: "installed" | "same" | "kept" | "waiting" | "hidden" | "removed" | "absent" | "refused";
  skill?: string;
  reason?: string;
}

/** What the realm sync asks of a machine: this machine directly, another over the channel. */
export interface SharePort {
  list(): Promise<ShareList>;
  get(uid: string): Promise<SharePackage>;
  /** `history`: every version the realm already holds, so replacing one of those loses nothing. */
  install(pkg: SharePackage, history: string[]): Promise<ShareAnswer>;
  remove(uid: string, o: { deleted_at: string; history: string[] }): Promise<ShareAnswer>;
}

type SkillsResult = SkillsCard | { share: unknown } | { error: { code: string; message: string } };

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** True for a terminal.run payload that asks for the learned skills of an app (the minion's terminal must never run it as a command). */
export function isSkillsOp(payload: unknown): boolean {
  return obj(obj(payload)?.skills_op) !== null;
}

export interface SkillsMinionDeps {
  /** This machine's learned skills (with test status) and feature list for the app. */
  card: (app: string) => Promise<SkillsCard>;
  send: (kind: string, payload: Record<string, unknown>) => Promise<unknown>;
  onError: (err: unknown) => void;
  /** This machine's side of sharing (skills_sync.ts createSkillShare). Absent: it says it does not share. */
  share?: SharePort;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** One sharing op on this machine. Everything in `op` came over the channel: the share port checks the package itself. */
async function runOp(port: SharePort, op: Record<string, unknown>): Promise<unknown> {
  const uid = typeof op.uid === "string" ? op.uid : "";
  if (op.op === "list") return port.list();
  if (op.op === "get" && uid) return { package: await port.get(uid) };
  if (op.op === "install" && obj(op.package)) return port.install(op.package as unknown as SharePackage, strings(op.history));
  if (op.op === "remove" && uid) return port.remove(uid, { deleted_at: typeof op.deleted_at === "string" ? op.deleted_at : "", history: strings(op.history) });
  throw new Error("this machine does not know that sharing request");
}

/** Minion side: handles terminal.run payloads asking for skills and answers terminal.out with skills_result. */
export function createSkillsMinion(d: SkillsMinionDeps): { handles(payload: unknown): boolean; handle(payload: unknown): Promise<void> } {
  const seen = new Set<string>();
  return {
    handles: isSkillsOp,
    async handle(payload) {
      const p = obj(payload);
      const op = obj(p?.skills_op);
      if (!p || !op || typeof p.request_id !== "string" || !p.request_id || seen.has(p.request_id)) return; // a redelivered request acts once
      seen.add(p.request_id);
      const reply = (skills_result: SkillsResult): Promise<unknown> => {
        const err = "error" in skills_result ? skills_result.error : undefined;
        return d.send("terminal.out", { request_id: p.request_id, exit_code: err ? 1 : 0, output: "", truncated: false, decision: err ? "stopped" : "permit", ...(err?.message ? { error: err.message } : {}), skills_result }).catch(d.onError);
      };
      try {
        if (typeof op.op === "string") {
          if (!d.share) return void (await reply({ error: { code: "E_UNAVAILABLE", message: `this machine ${NOT_SHARING}` } }));
          return void (await reply({ share: await runOp(d.share, op) }));
        }
        const app = typeof op.app === "string" ? op.app : "";
        const card = await d.card(app);
        await reply({ skills: card.skills, ...(card.features ? { features: card.features } : {}) });
      } catch (err) {
        await reply({ error: { code: "E_INTERNAL", message: err instanceof Error ? err.message : String(err) } });
      }
    },
  };
}

export interface SkillsRemoteDeps {
  /** Sends one terminal.run payload to the node (fleet.send, kind terminal.run). Rejects when the core refuses. */
  send: (node: string, payload: Record<string, unknown>) => Promise<unknown>;
  timeoutMs?: number;
  /** The wait for a sharing op (default 30 s). */
  opTimeoutMs?: number;
  newId?: () => string;
}

export interface SkillsRemote {
  /** The AskSkills port of collectAppAbilities. Rejects when the machine does not answer in time or says it cannot. */
  ask: AskSkills;
  /** Another machine's side of sharing, over the channel. */
  port(node: string): SharePort;
  /** Feeds a terminal.out delivery; true only when it answers one of our questions (the caller then stops there). */
  onOut(payload: unknown, from?: string): boolean;
  dispose(): void;
}

export function createSkillsRemote(d: SkillsRemoteDeps): SkillsRemote {
  const pending = new Map<string, { node: string; resolve: (r: Record<string, unknown>) => void }>();
  let n = 0;
  const newId = d.newId ?? ((): string => `skills_${Date.now().toString(36)}_${(n++).toString(36)}`);
  const failed = (message: string, code = "E_UNAVAILABLE"): Record<string, unknown> => ({ error: { code, message } });

  /** One question to one machine; resolves with its skills_result, rejects on silence or an error answer. */
  const exchange = (node: string, skills_op: Record<string, unknown>, ms: number): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const id = newId();
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${node} did not answer in time`));
      }, ms);
      timer.unref?.();
      pending.set(id, {
        node,
        resolve: (r) => {
          clearTimeout(timer);
          const err = obj(r.error);
          if (err) reject(new Error(String(err.message ?? "the machine answered an error")));
          else resolve(r);
        },
      });
      const payload = { request_id: id, command: COMMAND, approved_by: "human:owner", skills_op };
      Promise.resolve(d.send(node, payload)).catch((err: unknown) => {
        clearTimeout(timer);
        pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });

  /** An older Kheira answers an op as the card question (skills, no share). */
  const op = async (node: string, request: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await exchange(node, request, d.opTimeoutMs ?? DEFAULT_OP_TIMEOUT_MS);
    const share = obj(r.share);
    if (!share) throw new Error(`${node} ${NOT_SHARING}`);
    return share;
  };

  return {
    ask: async (node, app) => {
      const r = await exchange(node, { app }, d.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      if (!Array.isArray(r.skills)) throw new Error("the machine answered something else");
      return r as unknown as SkillsCard;
    },
    port: (node) => ({
      list: async () => {
        const r = await op(node, { op: "list" });
        if (!Array.isArray(r.skills) || !Array.isArray(r.deleted)) throw new Error(`${node} answered something else`);
        return r as unknown as ShareList;
      },
      get: async (uid) => (await op(node, { op: "get", uid })).package as SharePackage,
      install: async (pkg, history) => (await op(node, { op: "install", package: pkg, history })) as unknown as ShareAnswer,
      remove: async (uid, o) => (await op(node, { op: "remove", uid, ...o })) as unknown as ShareAnswer,
    }),
    onOut(payload, from) {
      const p = obj(payload);
      const id = typeof p?.request_id === "string" ? p.request_id : "";
      const w = id ? pending.get(id) : undefined;
      if (!p || !w || p.skills_result === undefined) return false;
      if (from && from !== w.node) return false;
      pending.delete(id);
      w.resolve(obj(p.skills_result) ?? failed("the machine answered something else", "E_BAD_REQUEST"));
      return true;
    },
    dispose() {
      for (const w of pending.values()) w.resolve(failed("the overlord is shutting down"));
      pending.clear();
    },
  };
}
