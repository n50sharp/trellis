// R111 (Kheira v1.0.4), rework: the overlord asks each minion about its own leftovers over the fleet channel it already uses for
// pane actions (kind terminal.run with command "cleanup_op"; the minion answers terminal.out with `cleanup_result`). No new fleet
// kind, no new port. This file has no sockets: the node hands it a `send`.
//
//   overlord  createCleanupRemote  -> { list | clean | panes } + the ids of the missions that are NOT finished -> minion
//   minion    createCleanupMinion  -> runs its own LocalLeftovers and answers
//
// The minion cannot tell whether a mission ended, so the overlord tells it with every request (`unfinished`): a mission that is not
// in that list is finished (done, failed, archived or deleted). Before the first word from the overlord the minion calls no mission
// finished. Ids the overlord hands out carry the machine's label (its Team name); the minion swaps its own host name for it.

import type { CleanReport, CleanRequest, Leftover, LocalLeftovers, MachineLeftovers } from "./types.ts";

export const CLEANUP_COMMAND = "cleanup_op";
const DEFAULT_TIMEOUT_MS = 15_000;

export type CleanupOp =
  | { op: "list"; label: string; unfinished?: string[] }
  | { op: "clean"; label: string; req: CleanRequest; unfinished?: string[] }
  /** The ids of the windows that exist on that machine right now (the overlord judges its kanban cards against them). */
  | { op: "panes" };

export type CleanupResult =
  | { items: Leftover[] }
  | { report: CleanReport }
  | { panes: string[] }
  | { error: { code: string; message: string } };

/** The fleet carrier of one op; the core validates terminal.run payloads (request_id, command, approved_by). */
export function cleanupCarrier(requestId: string, op: CleanupOp, by = "owner"): Record<string, unknown> {
  return { request_id: requestId, command: CLEANUP_COMMAND, approved_by: `human:${by}`, cleanup_op: op };
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const strs = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined);

/** `<machine>:<kind>:<ref>` with another machine in front. */
function relabel(id: string, label: string): string {
  const i = id.indexOf(":");
  return i < 0 ? id : `${label}:${id.slice(i + 1)}`;
}

/** True for a terminal.run payload that is a clean-up op (the minion's terminal must never run it as a command). */
export function isCleanupOp(payload: unknown): boolean {
  return obj(obj(payload)?.cleanup_op) !== null;
}

export interface CleanupMinionDeps {
  local: LocalLeftovers;
  /** Ids of the windows that exist on this machine. */
  panes: () => string[];
  /** The overlord's word on which missions are not finished (null: it has not said yet). */
  setUnfinished: (ids: string[] | null) => void;
  send: (kind: string, payload: Record<string, unknown>) => Promise<unknown>;
  onError: (err: unknown) => void;
}

/** Minion side: handles terminal.run payloads carrying cleanup_op and answers terminal.out with cleanup_result. */
export function createCleanupMinion(d: CleanupMinionDeps): { handles(payload: unknown): boolean; handle(payload: unknown): Promise<void> } {
  const seen = new Set<string>();
  return {
    handles: isCleanupOp,
    async handle(payload) {
      const p = obj(payload);
      const op = obj(p?.cleanup_op);
      if (!p || !op || typeof p.request_id !== "string" || !p.request_id || seen.has(p.request_id)) return; // a redelivered request acts once
      seen.add(p.request_id);
      const reply = (cleanup_result: CleanupResult): Promise<unknown> => {
        const err = "error" in cleanup_result ? cleanup_result.error : undefined;
        return d.send("terminal.out", { request_id: p.request_id, exit_code: err ? 1 : 0, output: "", truncated: false, decision: err ? "stopped" : "permit", ...(err?.message ? { error: err.message } : {}), cleanup_result }).catch(d.onError);
      };
      try {
        const label = typeof op.label === "string" && op.label ? op.label : d.local.machine;
        if (op.op !== "panes") d.setUnfinished(strs(op.unfinished) ?? null);
        if (op.op === "panes") return void (await reply({ panes: d.panes() }));
        if (op.op === "list") {
          const items = await d.local.list();
          return void (await reply({ items: items.map((i) => ({ ...i, machine: label, id: relabel(i.id, label) })) }));
        }
        if (op.op === "clean") {
          const req = obj(op.req);
          const ids = strs(req?.ids);
          if (!req || !ids) return void (await reply({ error: { code: "E_BAD_REQUEST", message: "clean needs ids" } }));
          const back = new Map<string, string>(); // this machine's id -> the id the overlord sent
          const mine = (id: string): string => {
            const m = relabel(id, d.local.machine);
            back.set(m, id);
            return m;
          };
          const named = strs(req.named);
          const report = await d.local.clean({
            ids: ids.map(mine),
            by: typeof req.by === "string" && req.by ? req.by : "agent",
            ...(req.approved === true ? { approved: true } : {}),
            ...(named ? { named: named.map(mine) } : {}),
          });
          return void (await reply({
            report: {
              cleared: report.cleared.map((c) => ({ ...c, machine: label, id: back.get(c.id) ?? relabel(c.id, label) })),
              skipped: report.skipped.map((s) => ({ ...s, id: back.get(s.id) ?? s.id })),
            },
          }));
        }
        await reply({ error: { code: "E_BAD_REQUEST", message: `unknown clean-up op ${String(op.op)}` } });
      } catch (err) {
        await reply({ error: { code: "E_INTERNAL", message: err instanceof Error ? err.message : String(err) } });
      }
    },
  };
}

export interface RemoteMachine {
  node: string;
  /** What the owner and the agent call the machine (its Team name); used as the machine part of every id. No colon. */
  label: string;
}

export interface CleanupRemoteDeps {
  /** Sends one terminal.run payload to the node (fleet.send, kind terminal.run). Rejects when the core refuses. */
  send: (node: string, payload: Record<string, unknown>) => Promise<unknown>;
  /** The minions that are online right now (never this machine). */
  machines: () => Promise<RemoteMachine[]>;
  /** The ids of the missions that are not finished (planned, running, blocked, judging). */
  unfinished: () => string[];
  timeoutMs?: number;
  newId?: () => string;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (t: unknown) => void;
}

export interface CleanupRemote {
  /** One MachineLeftovers per online minion; each answers for itself (a minion that does not answer is reported as such). */
  remotes(): Promise<MachineLeftovers[]>;
  /** The windows that exist on that machine now, or null when it did not answer (a card is then never judged). */
  livePanes(node: string): Promise<Set<string> | null>;
  /** Feeds a terminal.out delivery; true when it was a clean-up answer (the caller stops there). */
  onOut(payload: unknown, from?: string): boolean;
  dispose(): void;
}

export function createCleanupRemote(d: CleanupRemoteDeps): CleanupRemote {
  const pending = new Map<string, { node: string; resolve: (r: CleanupResult) => void }>();
  let n = 0;
  const newId = d.newId ?? ((): string => `cleanup_${Date.now().toString(36)}_${(n++).toString(36)}`);
  const setT = d.setTimeout ?? ((fn: () => void, ms: number): unknown => { const t = setTimeout(fn, ms); t.unref?.(); return t; });
  const clearT = d.clearTimeout ?? ((t: unknown): void => clearTimeout(t as NodeJS.Timeout));

  const ask = (node: string, op: CleanupOp): Promise<CleanupResult> =>
    new Promise<CleanupResult>((resolve, reject) => {
      const id = newId();
      const timer = setT(() => {
        pending.delete(id);
        reject(new Error(`${node} did not answer in ${Math.round((d.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)} s`));
      }, d.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      pending.set(id, { node, resolve: (r) => { clearT(timer); resolve(r); } });
      Promise.resolve(d.send(node, cleanupCarrier(id, op))).catch((err: unknown) => {
        clearT(timer);
        pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  const unwrap = <K extends "items" | "report" | "panes">(r: CleanupResult, key: K): Extract<CleanupResult, Record<K, unknown>>[K] => {
    if ("error" in r) throw new Error(r.error.message);
    if (!(key in r)) throw new Error("the machine answered something else");
    return (r as Record<string, unknown>)[key] as never;
  };

  return {
    async remotes() {
      const list = await d.machines();
      return list.map((m): MachineLeftovers => ({
        machine: m.label,
        list: async () => unwrap(await ask(m.node, { op: "list", label: m.label, unfinished: d.unfinished() }), "items"),
        clean: async (req) => unwrap(await ask(m.node, { op: "clean", label: m.label, req, unfinished: d.unfinished() }), "report"),
      }));
    },
    async livePanes(node) {
      try {
        return new Set(unwrap(await ask(node, { op: "panes" }), "panes"));
      } catch {
        return null;
      }
    },
    onOut(payload, from) {
      const p = obj(payload);
      if (!p || p.cleanup_result === undefined) return false;
      const w = typeof p.request_id === "string" ? pending.get(p.request_id) : undefined;
      if (w && (!from || from === w.node)) {
        pending.delete(p.request_id as string);
        w.resolve(p.cleanup_result as CleanupResult);
      }
      return true;
    },
    dispose() {
      for (const w of pending.values()) w.resolve({ error: { code: "E_UNAVAILABLE", message: "the overlord is shutting down" } });
      pending.clear();
    },
  };
}
