// Recommended-action cards (spec 012 scenario 2, T160): a mission_recommendation becomes one chat message of type
// recommendation; the owner marks it done (the agent's running task is steered "The owner did: ...") or dismisses it.
// Order grouping lives in orders.ts.
import type http from "node:http";
import type { ChatContext, ChatEvent, ChatMessage, ProjectOptions } from "../chat/project.ts";

export interface RecommendationsDeps {
  append: (events: Array<{ kind: string; payload: Record<string, unknown> }>) => Promise<unknown>;
  steer: (task_id: string, text: string) => Promise<unknown> | unknown;
  now: () => Date;
}
export interface Recommendations {
  /** The chat TrustProjector part: one recommendation message per rec_id, closed by mission_recommendation_done. */
  project(ev: ChatEvent, out: ChatMessage[], ctx: ChatContext, opts: ProjectOptions): void;
  decide(rec_id: string, d: { outcome: "done" | "dismissed"; note?: string; by: string }): Promise<{ ok: true }>;
  done(rec_id: string, by: string, note?: string): Promise<unknown>;
  dismiss(rec_id: string, by: string, note?: string): Promise<unknown>;
}

type P = Record<string, unknown>;
const str = (p: P, k: string): string | undefined => (typeof p[k] === "string" && p[k] !== "" ? (p[k] as string) : undefined);

interface Rec {
  rec_id: string;
  mission_id: string;
  task_id?: string;
  text: string;
  source?: string;
  closed?: string;
}

// Shared across service instances so a route handler built from {append, steer, now} alone finds projected recommendations.
const shared = new Map<string, Rec>();

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

export function createRecommendations(deps: RecommendationsDeps): Recommendations {
  const recs = new Map<string, Rec>();
  const messages = new WeakMap<ChatMessage[], Map<string, ChatMessage>>();

  function project(ev: ChatEvent, out: ChatMessage[], _ctx: ChatContext, opts: ProjectOptions): void {
    if (ev.kind !== "mission_recommendation" && ev.kind !== "mission_recommendation_done") return;
    const p = (ev.payload ?? {}) as P;
    const rec_id = str(p, "rec_id");
    const mission_id = str(p, "mission_id");
    if (!rec_id || !mission_id) return;
    if (ev.kind === "mission_recommendation") {
      const text = str(p, "text") ?? "";
      const task_id = str(p, "task_id");
      if (!recs.has(rec_id)) {
        const rec: Rec = { rec_id, mission_id, ...(task_id ? { task_id } : {}), text, ...(str(p, "source") ? { source: str(p, "source")! } : {}) };
        recs.set(rec_id, rec);
        shared.set(rec_id, rec);
      }
      if (mission_id !== opts.mission_id) return;
      let seen = messages.get(out);
      if (!seen) messages.set(out, (seen = new Map()));
      if (seen.has(rec_id)) return; // projected once
      const minion = str(p, "minion") ?? ev.node_id ?? "overlord";
      const pane_id = str(p, "pane_id");
      const origin = str(p, "origin");
      const m = {
        msg_id: `rec:${rec_id}`,
        mission_id,
        from: minion === "overlord" || minion.startsWith("minion:") ? minion : `minion:${minion}`,
        type: "recommendation",
        refs: { ...(task_id ? { task_id } : {}), rec_id, minion, ...(pane_id ? { pane_id } : {}), ...(origin ? { origin } : {}) },
        text,
        actions: [
          ...(pane_id ? [{ action: "take_over", label: "Take over" }] : []),
          { action: "done", label: "Mark done" },
          { action: "dismiss", label: "Dismiss" },
        ],
        seq: ev.seq,
        ...(ev.ts ? { at: ev.ts } : {}),
      } as unknown as ChatMessage;
      seen.set(rec_id, m);
      out.push(m);
    } else {
      const r = recs.get(rec_id);
      const outcome = str(p, "outcome") ?? "done";
      if (r) r.closed = outcome;
      const m = messages.get(out)?.get(rec_id);
      if (m) {
        const label = `${outcome === "dismissed" ? "Dismissed" : "Done"}${str(p, "by") ? ` by ${str(p, "by")}` : ""}`;
        m.actions = m.actions.map((a) => ({ ...a, done: label }));
      }
    }
  }

  async function decide(rec_id: string, d: { outcome: "done" | "dismissed"; note?: string; by: string }): Promise<{ ok: true }> {
    const r = recs.get(rec_id) ?? shared.get(rec_id);
    if (!r) throw fail("E_NOT_FOUND", `no recommendation ${rec_id}`);
    if (r.closed) return { ok: true };
    r.closed = d.outcome;
    await deps.append([
      {
        kind: "mission_recommendation_done",
        payload: { rec_id, mission_id: r.mission_id, outcome: d.outcome, by: d.by, ...(d.note ? { note: d.note } : {}) },
      },
    ]);
    if (d.outcome === "done" && r.source === "pane" && r.task_id) await deps.steer(r.task_id, `The owner did: ${r.text}`);
    return { ok: true };
  }

  return {
    project,
    decide,
    done: (rec_id, by, note) => decide(rec_id, { outcome: "done", by, ...(note ? { note } : {}) }),
    dismiss: (rec_id, by, note) => decide(rec_id, { outcome: "dismissed", by, ...(note ? { note } : {}) }),
  };
}

const ROUTE = /^\/mission\/api\/([^/]+)\/recommendations\/([^/]+)\/(done|dismiss)$/;
const STATUS: Record<string, number> = { E_BAD_REQUEST: 400, E_UNAUTHENTICATED: 401, E_NOT_FOUND: 404, E_CONFLICT: 409 };

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

/** POST /mission/api/<id>/recommendations/<rec_id>/<done|dismiss> {note?} -> {ok: true}. Actor from Trellis-Login. */
export async function handleRecommendation(
  deps: RecommendationsDeps & { recommendations?: Recommendations },
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  try {
    const m = ROUTE.exec(new URL(req.url || "/", "http://mission.local").pathname);
    if (!m || req.method !== "POST") throw fail("E_NOT_FOUND", "no such route");
    const login = req.headers["trellis-login"];
    if (typeof login !== "string" || login.trim() === "") throw fail("E_UNAUTHENTICATED", "no owner login");
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const raw = Buffer.concat(chunks).toString("utf8").trim();
    let b: P = {};
    if (raw) {
      try {
        b = JSON.parse(raw) as P;
      } catch {
        throw fail("E_BAD_REQUEST", "invalid JSON body");
      }
    }
    const svc = deps.recommendations ?? createRecommendations(deps);
    const note = typeof b.note === "string" && b.note !== "" ? b.note : undefined;
    await svc.decide(decodeURIComponent(m[2]!), { outcome: m[3] === "done" ? "done" : "dismissed", by: `human:${login.trim()}`, ...(note ? { note } : {}) });
    send(res, 200, { ok: true });
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err && typeof err.code === "string" ? err.code : "E_INTERNAL";
    send(res, STATUS[code] ?? 500, { error: { code, message: err instanceof Error ? err.message : code, retryable: false } });
  }
}
