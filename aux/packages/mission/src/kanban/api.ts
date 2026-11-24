// T109 kanban HTTP API and SSE (E36-S04).
// Specification references:
// - specs/009-missions/tasks.md sprint 10 wave 0: GET /mission/api/<id>/kanban, GET /mission/api/kanban?minion=<id>,
//   SSE /mission/api/stream (events kanban and chat carrying the mission id)
// - specs/009-missions/spec.md design decision 5 (event to screen at most 2 s), decision 7 (served by the overlord aux
//   canvas server under /mission/api/*, proxied by the :4443 front door)
//
// createKanbanHandler() answers only its own three paths and returns false for everything else, so it sits in front of
// the T105 mission handler (mountKanbanRoutes does that on an http.Server, the same way mountMissionRoutes does).

import type http from "node:http";

import { COLUMNS, type Columns, type KanbanBoard, type KanbanProjection } from "./project.ts";

export interface KanbanHandlerOptions {
  projection: KanbanProjection;
  /** How often open streams re-check boards for time-driven changes (degraded); default 1000 ms. */
  tickMs?: number;
}

export interface KanbanHandler {
  handle(req: http.IncomingMessage, res: http.ServerResponse): boolean;
  /** Close every open stream and stop timers. */
  close(): void;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(data);
}

function sendError(res: http.ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { error: { code, message, retryable: false } });
}

function decode(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/** Board payload sent over HTTP and SSE: card columns plus minions. */
export function boardBody(b: KanbanBoard): KanbanBoard {
  const columns = {} as Columns;
  for (const c of COLUMNS) columns[c] = b.columns[c];
  return { ...b, columns };
}

export function createKanbanHandler(opts: KanbanHandlerOptions): KanbanHandler {
  const { projection } = opts;
  const tickMs = opts.tickMs ?? 1000;
  const streams = new Set<{ res: http.ServerResponse; last: Map<string, string> }>();

  const push = (missionId: string) => {
    if (streams.size === 0) return;
    const body = boardBody(projection.board(missionId));
    const sig = JSON.stringify(body.columns);
    for (const st of streams) {
      if (st.last.get(missionId) === sig) continue;
      st.last.set(missionId, sig);
      st.res.write(`event: kanban\ndata: ${JSON.stringify(body)}\n\n`);
    }
  };
  const off = projection.onChange(push);
  // Degraded flips with time, not events: re-check every mission on a tick while anyone listens.
  const timer = setInterval(() => {
    if (streams.size > 0) for (const m of projection.missions()) push(m);
  }, tickMs);
  timer.unref?.();

  function handle(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const url = new URL(req.url || "/", "http://mission.local");
    const path = url.pathname;
    const method = req.method ?? "GET";
    const one = /^\/mission\/api\/([^/]+)\/kanban$/.exec(path);
    if (path !== "/mission/api/kanban" && path !== "/mission/api/stream" && !one) return false;
    if (method !== "GET" && method !== "HEAD") {
      sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
      return true;
    }
    if (one) {
      const id = decode(one[1]);
      if (!id) {
        sendError(res, 400, "E_BAD_REQUEST", "bad mission id");
        return true;
      }
      sendJson(res, 200, boardBody(projection.board(id)));
      return true;
    }
    if (path === "/mission/api/kanban") {
      const minion = url.searchParams.get("minion");
      if (!minion) {
        sendError(res, 400, "E_BAD_REQUEST", "minion is required");
        return true;
      }
      sendJson(res, 200, boardBody(projection.minionBoard(minion)));
      return true;
    }
    // SSE stream: the client gets a kanban event each time a mission's column set changes.
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
    });
    res.write(": kanban stream\n\n");
    const st = { res, last: new Map<string, string>() };
    for (const m of projection.missions()) st.last.set(m, JSON.stringify(boardBody(projection.board(m)).columns));
    streams.add(st);
    const drop = () => streams.delete(st);
    req.on("close", drop);
    res.on("close", drop);
    return true;
  }

  return {
    handle,
    close() {
      off();
      clearInterval(timer);
      for (const st of streams) st.res.end();
      streams.clear();
    },
  };
}

/** Put the kanban routes in front of the server's existing request listeners (call after mountMissionRoutes). */
export function mountKanbanRoutes(server: http.Server, opts: KanbanHandlerOptions): KanbanHandler {
  const h = createKanbanHandler(opts);
  const existing = server.listeners("request").slice() as Array<(req: http.IncomingMessage, res: http.ServerResponse) => void>;
  server.removeAllListeners("request");
  server.on("request", (req, res) => {
    if (h.handle(req, res)) return;
    for (const fn of existing) fn.call(server, req, res);
  });
  server.on("close", () => h.close());
  return h;
}
