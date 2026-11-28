// Routes GET /mission/api/flow, POST /mission/api/flow/finish, POST /mission/api/flow/reset, GET and PUT /mission/api/welcome
// plus GET /mission/api/welcome/models?provider=<id>[&refresh=1] (R27: the full live model list, cached; Refresh list)
// (spec 015, tasks.md 'HTTP shapes'; finish and reset: card T216).
import type http from "node:http";
import type { Welcome } from "./welcome.ts";
import type { IsolationController } from "./isolation.ts";
import { finishBlocker, type FlowState } from "./flow.ts";

export interface WelcomeApiDeps {
  welcome: Welcome;
  flow: { get(login: string): Promise<FlowState> };
  owner: (req: http.IncomingMessage) => string | null;
  /** R27: the live model list of a provider (aux-node models_catalog.ts); absent -> the route answers 404. */
  models?: { list(provider: string, opts?: { refresh?: boolean }): Promise<unknown> };
  /** R33 card 5: node isolation status & switch persistence. */
  isolation?: IsolationController;
}

const STATUS: Record<string, number> = { E_BAD_REQUEST: 400, E_UNAUTHENTICATED: 401, E_NOT_FOUND: 404, E_CONFLICT: 409 };

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.from(c));
  const text = Buffer.concat(chunks).toString("utf8");
  return text.trim() === "" ? {} : (JSON.parse(text) as Record<string, unknown>);
}

/** Accepts (req, res, deps) or (deps, req, res). Returns true when it handled the request. */
export async function handleWelcome(...args: unknown[]): Promise<boolean> {
  const deps = args.find((a) => a && typeof a === "object" && "welcome" in (a as object)) as WelcomeApiDeps;
  const [req, res] = args.filter((a) => a !== deps) as [http.IncomingMessage, http.ServerResponse];
  const url = new URL(req.url ?? "/", "http://x");
  const p = url.pathname;
  const m = req.method ?? "GET";
  if (p !== "/mission/api/welcome" && p !== "/mission/api/welcome/isolation" && p !== "/mission/api/welcome/models" && p !== "/mission/api/flow" && p !== "/mission/api/flow/finish" && p !== "/mission/api/flow/reset") return false;
  try {
    const login = deps.owner(req);
    if (p === "/mission/api/welcome/models" && m === "GET") {
      if (!deps.models) {
        json(res, 404, { error: { code: "E_NOT_FOUND", message: "no model list on this node" } });
        return true;
      }
      const refresh = url.searchParams.get("refresh") === "1";
      // a refresh makes the node call the provider with the owner's key: owner only
      if (refresh && !login) {
        json(res, 401, { error: { code: "E_UNAUTHENTICATED", message: "no owner login" } });
        return true;
      }
      const provider = url.searchParams.get("provider") ?? "";
      const catalog = await deps.models.list(provider, { refresh });
      if (deps.welcome.reconcileLiveModels && catalog && typeof catalog === "object") {
        try {
          await deps.welcome.reconcileLiveModels(
            provider,
            catalog as { source?: string; models?: Array<{ id: string; label?: string; context_window?: number; max_output?: number }> },
          );
        } catch {
          /* reconciliation is best effort; serving the list stays primary */
        }
      }
      json(res, 200, catalog);
      return true;
    }
    if (p === "/mission/api/flow" && m === "GET") {
      json(res, 200, await deps.flow.get(login ?? ""));
      return true;
    }
    if ((p === "/mission/api/flow/finish" || p === "/mission/api/flow/reset") && m === "POST") {
      if (!login) {
        json(res, 401, { error: { code: "E_UNAUTHENTICATED", message: "no owner login" } });
        return true;
      }
      let body: Record<string, unknown>;
      try {
        body = await readJson(req);
      } catch {
        json(res, 400, { error: { code: "E_BAD_REQUEST", message: "bad json" } });
        return true;
      }
      if (p === "/mission/api/flow/reset") {
        if (body.confirm !== "reset") {
          json(res, 400, { error: { code: "E_BAD_REQUEST", message: 'send {"confirm":"reset"} to start again' } });
          return true;
        }
        await deps.welcome.reset();
        json(res, 200, await deps.flow.get(login));
        return true;
      }
      const before = await deps.flow.get(login);
      if (!before.setup_complete) {
        const why = finishBlocker(before);
        if (why) {
          json(res, 409, { error: { code: "E_CONFLICT", message: why } });
          return true;
        }
        await deps.welcome.complete();
      }
      json(res, 200, await deps.flow.get(login));
      return true;
    }
    if (p === "/mission/api/welcome" && m === "GET") {
      const w = await deps.welcome.get();
      const isolation = deps.isolation ? await deps.isolation.get().catch(() => undefined) : undefined;
      json(res, 200, isolation ? { ...w, isolation } : w);
      return true;
    }
    if (p === "/mission/api/welcome/isolation" && m === "PUT") {
      if (!login) {
        json(res, 401, { error: { code: "E_UNAUTHENTICATED", message: "no owner login" } });
        return true;
      }
      if (!deps.isolation) {
        json(res, 404, { error: { code: "E_NOT_FOUND", message: "isolation setting is not available on this node" } });
        return true;
      }
      let body: Record<string, unknown>;
      try {
        body = await readJson(req);
      } catch {
        json(res, 400, { error: { code: "E_BAD_REQUEST", message: "bad json" } });
        return true;
      }
      json(res, 200, await deps.isolation.set(String(body.mode ?? ""), `human:${login}`));
      return true;
    }
    if (p === "/mission/api/welcome" && m === "PUT") {
      if (!login) {
        json(res, 401, { error: { code: "E_UNAUTHENTICATED", message: "no owner login" } });
        return true;
      }
      let body: Record<string, unknown>;
      try {
        body = await readJson(req);
      } catch {
        json(res, 400, { error: { code: "E_BAD_REQUEST", message: "bad json" } });
        return true;
      }
      const out = await deps.welcome.save({
        name: String(body.name ?? ""),
        provider: String(body.provider ?? ""),
        model: String(body.model ?? ""),
        by: `human:${login}`,
      });
      json(res, 200, out);
      return true;
    }
    return false;
  } catch (err) {
    const code = (err as { code?: string }).code ?? "E_INTERNAL";
    json(res, STATUS[code] ?? 500, { error: { code, message: (err as Error).message } });
    return true;
  }
}
