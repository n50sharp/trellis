// /mission/api/traces, /mission/api/traces/otlp and /mission/api/metrics routes (spec 013 HTTP shapes).
import type http from "node:http";
import { metrics } from "./metrics.ts";
import { toOtlpJson } from "./otlp.ts";
import type { Spans } from "./spans.ts";

export interface TracesDeps {
  /** core call port (fleet-wide, injected by the wire file) */
  call?: (method: string, params?: unknown) => Promise<unknown>;
  spans?: Spans;
  fleetStatus?: () => Promise<unknown>;
  versionsOf?: (node: string) => { core: string; aux: string };
  [port: string]: unknown;
}

function sendJSON(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

function optParam(url: URL, name: string): string | undefined {
  const v = url.searchParams.get(name);
  return v !== null && v.trim() !== "" ? v.trim() : undefined;
}

/** Answers its routes and returns true, false for any other path. */
export async function handleTraces(deps: TracesDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://mission.local");
  const path = url.pathname;
  if (
    path !== "/mission/api/traces" &&
    path !== "/mission/api/traces/otlp" &&
    path !== "/mission/api/metrics"
  ) {
    return false;
  }

  if (req.method !== "GET") {
    sendJSON(res, 400, { error: "E_BAD_REQUEST", message: "method not allowed" });
    return true;
  }

  if (path === "/mission/api/traces") {
    if (!deps.spans) {
      sendJSON(res, 200, { spans: [], dropped: 0 });
      return true;
    }
    const limitRaw = optParam(url, "limit");
    const limit = limitRaw !== undefined ? Number(limitRaw) : undefined;
    const result = deps.spans.query({
      node: optParam(url, "node"),
      since: optParam(url, "since"),
      until: optParam(url, "until"),
      limit: limit !== undefined && Number.isFinite(limit) && limit > 0 ? limit : undefined,
    });
    sendJSON(res, 200, result);
    return true;
  }

  if (path === "/mission/api/traces/otlp") {
    const spans = deps.spans
      ? deps.spans.query({
          node: optParam(url, "node"),
          since: optParam(url, "since"),
        }).spans
      : [];
    sendJSON(res, 200, toOtlpJson(spans));
    return true;
  }

  // GET /mission/api/metrics
  let fleetStatus: unknown;
  try {
    if (deps.fleetStatus) {
      fleetStatus = await deps.fleetStatus();
    } else if (deps.call) {
      fleetStatus = await deps.call("fleet.status", {});
    }
  } catch {
    fleetStatus = undefined;
  }
  sendJSON(res, 200, metrics({
    spans: deps.spans,
    fleetStatus,
    versionsOf: deps.versionsOf,
  }));
  return true;
}
