// Tool-call feed of the Terminal panel (R38, v0.10.5): every tool call the agents of this machine make, live and in
// order, built from the ledger events the runtime already records (agent-runtime loop.ts: tool_call, tool_result) plus
// the approval events (approval_requested / approval_decided / approval_expired). One row per call: time, agent, tool,
// a short redacted argument summary, the status (running / ok / failed / waiting for your OK / denied) and a result
// excerpt with the full (capped) result. A call that waits for the owner's OK carries the approval id, and
// decide() resolves THAT approval through the same function Agent Chat uses (deps.decide), never a second path.
// Prototype rule: open by default, everything recorded; secrets never leave this module unredacted.

export type CallState = "running" | "ok" | "failed" | "waiting" | "denied";

export interface ToolCallRow {
  call_id: string;
  node: string;
  agent: string;
  session_id: string;
  turn_id: string;
  seq: number;
  tool: string;
  args_summary: string;
  state: CallState;
  /** Short, redacted excerpt of the result. */
  excerpt: string;
  /** Full redacted result, capped at 32 KiB. */
  result: string;
  truncated: boolean;
  duration_ms?: number;
  approval_id?: string;
  at: string;
}

export interface LedgerLike {
  seq?: number;
  kind: string;
  agent_id?: string | null;
  session_id?: string | null;
  turn_id?: string | null;
  ts?: string;
  node_id?: string;
  payload?: Record<string, unknown> | null;
}

export interface ToolFeedDeps {
  /** ledger.read (from_seq, limit, filter.kinds) -> events; absent: the feed is fed only by ingest(). */
  read?: (p: { from_seq: number; limit: number; filter: { kinds: string[] } }) => Promise<{ events?: LedgerLike[] } | LedgerLike[] | undefined>;
  /** Resolves an approval exactly like Agent Chat (ChatApprovals.decide). */
  decide?: (approvalId: string, decision: "approve" | "deny") => Promise<unknown>;
  /** This machine's node id. */
  node?: () => string;
  /** Mission a session works on, when the node knows it (mission task turns carry a generated session id). */
  missionOf?: (sessionId: string) => string | undefined;
  /** Pushed when a row is new or changed (the SSE "terminal" event). */
  emit?: (ev: { request_id: string; state: string }) => void;
  max?: number;
}

export interface ToolFeed {
  ingest(ev: LedgerLike): void;
  /** Reads new ledger events; resolves true when anything changed. */
  refresh(): Promise<boolean>;
  list(q?: { mission?: string; node?: string; after?: string; lite?: boolean }): ToolCallRow[];
  /** R82-C3: fetches one tool call by id with its full result. */
  get(callId: string): ToolCallRow | undefined;
  decide(callId: string, decision: "approve" | "deny"): Promise<{ call_id: string; state: CallState }>;
  /** Polls the ledger every ms (unref'd); returns the stop function. */
  start(ms?: number): () => void;
}

export const FEED_KINDS = ["tool_call", "tool_result", "approval_requested", "approval_decided", "approval_expired"];
const MAX_RESULT = 32 * 1024;
const EXCERPT = 160;
const ARGS = 140;
const REDACTED = "[redacted]";

const SECRET_KEY = /(pass(word|wd)?|secret|token|api[_-]?key|apikey|authorization|auth|credential|private[_-]?key|cookie|bearer)/i;
const SECRET_TEXT: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, REDACTED],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  [/\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, REDACTED],
  [/\bgh[pousr]_[A-Za-z0-9]{16,}/g, REDACTED],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, REDACTED],
  // key=value / key: value / --key value / "key":"value" with a secret-looking key
  [/((?<![\w.-])["']?[\w.-]*(?:pass(?:word|wd)?|secret|token|api[_-]?key|apikey|authorization|credential|private[_-]?key)[\w.-]*["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;&"']+)/gi, `$1${REDACTED}`],
  [/(--?(?:pass(?:word|wd)?|secret|token|api[_-]?key|apikey)\s+)(\S+)/gi, `$1${REDACTED}`],
  // user:password@host in URLs
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)([^\s@/]+)(@)/gi, `$1${REDACTED}$3`],
];

/** Removes secrets from free text. */
export function redactText(text: string): string {
  let out = String(text ?? "");
  for (const [re, rep] of SECRET_TEXT) out = out.replace(re, rep);
  return out;
}

/** Deep copy of a value with the value of every secret-looking key replaced and every string redacted. */
export function redactValue(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return redactText(v);
  if (v === null || typeof v !== "object") return v;
  if (depth > 6) return "…";
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => redactValue(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = SECRET_KEY.test(k) && x !== null && x !== undefined && x !== "" ? REDACTED : redactValue(x, depth + 1);
  return out;
}

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

/** One short line for a call's arguments: the command / path / url when there is one, else compact redacted JSON. */
export function summarizeArgs(args: unknown): string {
  const red = redactValue(args);
  if (red === null || red === undefined || red === "") return "";
  if (typeof red === "string") return clip(red, ARGS);
  if (typeof red === "object" && !Array.isArray(red)) {
    const o = red as Record<string, unknown>;
    for (const k of ["command", "cmd", "path", "file", "url", "query", "name"]) {
      if (typeof o[k] === "string" && o[k]) return clip(String(o[k]), ARGS);
    }
  }
  try {
    return clip(JSON.stringify(red), ARGS);
  } catch {
    return "";
  }
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => (typeof c === "string" ? c : c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string" ? (c as { text: string }).text : ""))
      .filter(Boolean)
      .join("\n");
  }
  if (content && typeof content === "object") {
    try {
      return JSON.stringify(content);
    } catch {
      return "";
    }
  }
  return "";
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export function createToolFeed(deps: ToolFeedDeps = {}): ToolFeed {
  const max = deps.max ?? 200;
  const rows: ToolCallRow[] = [];
  const byId = new Map<string, ToolCallRow>();
  const byApproval = new Map<string, ToolCallRow>();
  // session -> mission, learned from any fed event that names both (payload.mission_id / payload.mission.mission_id)
  const missionBySession = new Map<string, string>();
  let cursor = 0;
  let busy: Promise<boolean> | null = null;
  const node = (): string => deps.node?.() || "";

  const touch = (r: ToolCallRow): void => deps.emit?.({ request_id: r.call_id, state: r.state });

  function openCallOfTurn(turn: string, session: string): ToolCallRow | undefined {
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i]!;
      if ((r.state === "running") && !r.approval_id && ((turn && r.turn_id === turn) || (!turn && session && r.session_id === session))) return r;
    }
    return undefined;
  }

  function ingest(ev: LedgerLike): void {
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    if (typeof ev.seq === "number" && ev.seq > cursor) cursor = ev.seq;
    {
      const m = str(p.mission_id) || str((p.mission as { mission_id?: unknown } | undefined)?.mission_id);
      if (m && ev.session_id) missionBySession.set(ev.session_id, m);
    }
    switch (ev.kind) {
      case "tool_call": {
        const id = str(p.tool_call_id);
        if (!id || byId.has(id)) return;
        const r: ToolCallRow = {
          call_id: id,
          node: ev.node_id || node(),
          agent: str(ev.agent_id) || "agent",
          session_id: str(ev.session_id),
          turn_id: str(ev.turn_id),
          seq: ev.seq ?? 0,
          tool: str(p.tool) || "tool",
          args_summary: summarizeArgs(p.args),
          state: "running",
          excerpt: "",
          result: "",
          truncated: false,
          at: ev.ts ?? new Date().toISOString(),
        };
        rows.push(r);
        byId.set(id, r);
        while (rows.length > max) {
          const old = rows.shift()!;
          byId.delete(old.call_id);
          if (old.approval_id) byApproval.delete(old.approval_id);
        }
        touch(r);
        return;
      }
      case "tool_result": {
        const r = byId.get(str(p.tool_call_id));
        if (!r) return;
        const text = redactText(contentText(p.content));
        const buf = Buffer.from(text, "utf8");
        const cut = buf.length > MAX_RESULT;
        r.result = cut ? buf.subarray(0, MAX_RESULT).toString("utf8") : text;
        r.truncated = Boolean(p.truncated) || cut;
        r.excerpt = clip(r.result, EXCERPT);
        if (typeof p.duration_ms === "number") r.duration_ms = p.duration_ms;
        r.state = p.ok === false ? (r.state === "denied" ? "denied" : "failed") : "ok";
        touch(r);
        return;
      }
      case "approval_requested": {
        const aid = str(p.request_id);
        if (!aid) return;
        const r = byId.get(str(p.tool_call_id)) ?? openCallOfTurn(str(ev.turn_id), str(ev.session_id));
        if (!r || r.state === "ok" || r.state === "failed") return;
        r.approval_id = aid;
        r.state = "waiting";
        byApproval.set(aid, r);
        touch(r);
        return;
      }
      case "approval_decided":
      case "approval_expired": {
        const r = byApproval.get(str(p.request_id));
        if (!r || r.state !== "waiting") return;
        const d = str(p.decision) || str(p.outcome);
        r.state = ev.kind === "approval_expired" || /deny|denied|reject|expire/i.test(d) ? "denied" : "running";
        touch(r);
        return;
      }
    }
  }

  async function pull(): Promise<boolean> {
    if (!deps.read) return false;
    let changed = false;
    for (let page = 0; page < 20; page++) {
      const before = cursor;
      const res = await deps.read({ from_seq: cursor + 1, limit: 500, filter: { kinds: FEED_KINDS } });
      const events = Array.isArray(res) ? res : (res?.events ?? []);
      for (const e of events) {
        if (!FEED_KINDS.includes(e.kind)) continue;
        ingest(e);
        changed = true;
      }
      if (events.length < 500 || cursor === before) break;
    }
    return changed;
  }

  const refresh = (): Promise<boolean> => {
    busy ??= pull().finally(() => { busy = null; });
    return busy;
  };

  return {
    ingest,
    refresh,
    list(q = {}) {
      let out = rows;
      if (q.after) {
        const i = rows.findIndex((r) => r.call_id === q.after);
        if (i >= 0) out = rows.slice(i + 1);
      }
      return out
        .filter((r) => (!q.mission || r.session_id.includes(q.mission) || (missionBySession.get(r.session_id) ?? deps.missionOf?.(r.session_id)) === q.mission) && (!q.node || r.node === q.node))
        .map((r) => {
          if (!q.lite) return { ...r };
          const { result: _result, ...rest } = r;
          return rest as ToolCallRow;
        });
    },
    get(callId) {
      const r = byId.get(callId);
      return r ? { ...r } : undefined;
    },
    async decide(callId, decision) {
      if (decision !== "approve" && decision !== "deny") throw Object.assign(new Error("decision must be approve or deny"), { code: "E_BAD_REQUEST" });
      const r = byId.get(callId);
      if (!r) throw Object.assign(new Error("no such tool call"), { code: "E_NOT_FOUND" });
      if (r.state !== "waiting" || !r.approval_id) throw Object.assign(new Error(`this call is not waiting for your OK (${r.state})`), { code: "E_CONFLICT" });
      if (!deps.decide) throw Object.assign(new Error("approvals are not available on this node"), { code: "E_UNAVAILABLE" });
      await deps.decide(r.approval_id, decision);
      if (r.state === "waiting") r.state = decision === "approve" ? "running" : "denied";
      touch(r);
      return { call_id: callId, state: r.state };
    },
    start(ms = 2000) {
      const t = setInterval(() => void refresh().catch(() => {}), ms);
      t.unref?.();
      return () => clearInterval(t);
    },
  };
}
