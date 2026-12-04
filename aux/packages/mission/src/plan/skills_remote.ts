// R112d review fix (CHANGELOG R112): how the overlord asks a minion for its learned skills of an app (the planner's app card). It uses the
// fleet channel the pane actions and the clean-up question already ride (kind terminal.run carrying `skills_op`, answered by kind
// terminal.out carrying `skills_result`): read-only, no new fleet kind. wire_ui_overlord.ts owns the overlord end, wire_ui_minion.ts the
// minion end. This file has no sockets: the wires hand it a `send`. Nothing here names an app.

import type { AbilitySkill, AskSkills } from "./abilities.ts";

const COMMAND = "skills_op"; // only a marker for the core's terminal.run schema: the minion handles skills_op before any terminal handler sees it
const DEFAULT_TIMEOUT_MS = 3500; // under the planner's own wait (ABILITY_ASK_TIMEOUT_MS): the reason a machine is left out is then ours

export interface SkillsCard {
  skills: AbilitySkill[];
  features?: string[];
}
type SkillsResult = SkillsCard | { error: { code: string; message: string } } | { error: { code: string; message: string } };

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
  newId?: () => string;
}

export interface SkillsRemote {
  /** The AskSkills port of collectAppAbilities. Rejects when the machine does not answer in time or says it cannot. */
  ask: AskSkills;
  /** Feeds a terminal.out delivery; true only when it answers one of our questions (the caller then stops there). */
  onOut(payload: unknown, from?: string): boolean;
  dispose(): void;
}

export function createSkillsRemote(d: SkillsRemoteDeps): SkillsRemote {
  const pending = new Map<string, { node: string; resolve: (r: SkillsResult) => void }>();
  let n = 0;
  const newId = d.newId ?? ((): string => `skills_${Date.now().toString(36)}_${(n++).toString(36)}`);
  const ms = d.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    ask: (node, app) =>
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
            if ("error" in r) reject(new Error(r.error.message));
            else resolve(r);
          },
        });
        const payload = { request_id: id, command: COMMAND, approved_by: "human:owner", skills_op: { app } };
        Promise.resolve(d.send(node, payload)).catch((err: unknown) => {
          clearTimeout(timer);
          pending.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        });
      }),
    onOut(payload, from) {
      const p = obj(payload);
      const id = typeof p?.request_id === "string" ? p.request_id : "";
      const w = id ? pending.get(id) : undefined;
      if (!p || !w || p.skills_result === undefined) return false;
      if (from && from !== w.node) return false;
      pending.delete(id);
      const r = obj(p.skills_result);
      w.resolve(r && Array.isArray(r.skills) ? (r as unknown as SkillsCard) : { error: { code: "E_BAD_REQUEST", message: String(obj(r?.error)?.message ?? "the machine answered something else") } });
      return true;
    },
    dispose() {
      for (const w of pending.values()) w.resolve({ error: { code: "E_UNAVAILABLE", message: "the overlord is shutting down" } });
      pending.clear();
    },
  };
}
