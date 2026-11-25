// Owner-approved terminal requests: awaiting_approval, approve or deny, run through the fleet, result back
// (spec 015 design decision 7, tasks.md 'HTTP shapes' /mission/api/terminal). T200.
// The ONLY approval gate of sprint 15 is this one: the owner approves every command; the ledger keeps the three
// events (requested, decided, and the result the core of the machine appends). Rows live in memory (last 50).
import { ulid } from "../store/api.ts";

export type TerminalState = "awaiting_approval" | "running" | "done" | "denied" | "expired" | "refused" | "failed";

export interface TerminalRow {
  request_id: string;
  node: string;
  command: string;
  by: string;
  state: TerminalState;
  exit_code?: number;
  output?: string;
  truncated?: boolean;
  bytes?: number;
  duration_ms?: number;
  decision?: string;
  expires_at?: string;
  at: string;
}

export interface TerminalOut {
  request_id: string;
  exit_code?: number;
  output?: string;
  truncated?: boolean;
  decision?: string;
  error?: string;
  duration_ms?: number;
  bytes?: number;
}

export interface TerminalRunMsg {
  request_id: string;
  command: string;
  approved_by: string;
  timeout_s: number;
}

export interface TerminalDeps {
  append: (events: Array<{ kind: any; payload: Record<string, unknown>; sensitivity: any; [k: string]: unknown }>) => Promise<unknown>;
  /** terminal.run to a machine over the fleet port */
  sendRun: (node: string, msg: TerminalRunMsg) => Promise<unknown>;
  /** term.run on the overlord's own core; its terminal.out comes back through onOut */
  localRun?: (msg: TerminalRunMsg) => Promise<unknown>;
  /** the overlord's own node id (localRun is used for it) */
  selfNode?: string;
  /** fleet status: is this a known active machine; absent = every node accepted */
  isKnownNode?: (node: string) => Promise<boolean> | boolean;
  /** pushes {request_id, state} on the SSE event "terminal" */
  emit?: (ev: { request_id: string; state: TerminalState }) => void;
  now?: () => Date;
  ttlMs?: number;
  timeoutS?: number;
}

export interface TerminalService {
  request(input: { node: string; command: string; by: string }): Promise<{ request_id: string; node: string; command: string; state: "awaiting_approval"; expires_at: string }>;
  decide(input: { request_id: string; decision: "approve" | "deny"; by: string }): Promise<{ request_id: string; state: "running" | "denied" }>;
  onOut(msg: TerminalOut): void;
  list(after?: string): TerminalRow[];
  /** expire every awaiting row past its time (also done lazily by decide and list) */
  sweep(): Promise<void>;
}

const MAX_ROWS = 50;
const MAX_OUT = 32 * 1024;

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

export function createTerminal(d: TerminalDeps): TerminalService {
  const now = d.now ?? (() => new Date());
  const ttlMs = d.ttlMs ?? 120000;
  const rows: TerminalRow[] = [];
  const by = new Map<string, TerminalRow>();
  const ev = (state: TerminalState, r: TerminalRow): void => d.emit?.({ request_id: r.request_id, state });

  const find = (id: string): TerminalRow => {
    const r = by.get(id);
    if (!r) throw fail("E_NOT_FOUND", "no such terminal request");
    return r;
  };

  async function expireOne(r: TerminalRow): Promise<void> {
    if (r.state !== "awaiting_approval" || !r.expires_at || now().getTime() < Date.parse(r.expires_at)) return;
    r.state = "expired"; // set first: a concurrent decide sees it ended
    try {
      await d.append([{ kind: "terminal_decided", payload: { request_id: r.request_id, decision: "expire", by: "overlord" }, sensitivity: "internal" }]);
    } catch {
      /* the row is ended either way; nothing was sent */
    }
    ev("expired", r);
  }

  const sweep = async (): Promise<void> => {
    for (const r of [...rows]) await expireOne(r);
  };

  return {
    async request({ node, command, by: login }) {
      if (!node || typeof node !== "string") throw fail("E_BAD_REQUEST", "node is required");
      if (!command || typeof command !== "string" || !command.trim()) throw fail("E_BAD_REQUEST", "command is required");
      if (!login) throw fail("E_UNAUTHENTICATED", "no owner login");
      const own = d.selfNode !== undefined && node === d.selfNode;
      if (!own && d.isKnownNode && !(await d.isKnownNode(node))) throw fail("E_NOT_FOUND", "unknown or inactive machine");
      const request_id = `t-${ulid(now().getTime())}`;
      const at = now().toISOString();
      const expires_at = new Date(now().getTime() + ttlMs).toISOString();
      const r: TerminalRow = { request_id, node, command, by: login, state: "awaiting_approval", expires_at, at };
      rows.push(r);
      by.set(request_id, r);
      while (rows.length > MAX_ROWS) by.delete(rows.shift()!.request_id);
      try {
        await d.append([{ kind: "terminal_requested", payload: { request_id, node, command, by: login }, sensitivity: "internal" }]);
      } catch (err) {
        r.command = ""; // the command text must not outlive a failed append
        r.state = "failed";
        ev("failed", r);
        throw err;
      }
      ev("awaiting_approval", r);
      const t = setTimeout(() => void expireOne(r), ttlMs + 5);
      t.unref?.();
      return { request_id, node, command, state: "awaiting_approval", expires_at };
    },

    async decide({ request_id, decision, by: login }) {
      if (decision !== "approve" && decision !== "deny") throw fail("E_BAD_REQUEST", "decision must be approve or deny");
      const r = find(request_id);
      await expireOne(r);
      if (r.state !== "awaiting_approval") throw fail("E_CONFLICT", `request already ${r.state}`);
      if (r.by !== login) throw fail("E_CONFLICT", "another login asked");
      const next: TerminalState = decision === "approve" ? "running" : "denied";
      r.state = next; // decided once: set before the awaits
      r.decision = decision;
      try {
        await d.append([{ kind: "terminal_decided", payload: { request_id, decision, by: login }, sensitivity: "internal" }]);
      } catch (err) {
        r.state = "failed";
        ev("failed", r);
        throw err;
      }
      ev(next, r);
      if (decision === "deny") return { request_id, state: "denied" };
      const msg: TerminalRunMsg = { request_id, command: r.command, approved_by: `human:${login}`, timeout_s: d.timeoutS ?? 60 };
      try {
        if (d.selfNode !== undefined && r.node === d.selfNode && d.localRun) await d.localRun(msg);
        else await d.sendRun(r.node, msg);
      } catch (err) {
        r.state = "failed";
        ev("failed", r);
        throw err;
      }
      return { request_id, state: "running" };
    },

    onOut(m) {
      const r = by.get(m.request_id);
      if (!r || r.state !== "running") return;
      const out = m.output ?? "";
      const buf = Buffer.from(out, "utf8");
      const cut = buf.length > MAX_OUT;
      r.output = cut ? buf.subarray(0, MAX_OUT).toString("utf8") : out;
      r.truncated = Boolean(m.truncated) || cut;
      if (m.exit_code !== undefined) r.exit_code = m.exit_code;
      if (m.duration_ms !== undefined) r.duration_ms = m.duration_ms;
      r.bytes = m.bytes ?? buf.length;
      r.decision = m.decision ?? r.decision;
      r.state = m.error ? "failed" : m.decision === "forbid" || m.decision === "stopped" ? "refused" : "done";
      ev(r.state, r);
    },

    list(after) {
      void sweep();
      let out = rows;
      if (after) {
        const i = rows.findIndex((r) => r.request_id === after);
        if (i >= 0) out = rows.slice(i + 1);
      }
      return out.map((r) => ({ ...r }));
    },

    sweep,
  };
}

export const createTerminalService = createTerminal;
