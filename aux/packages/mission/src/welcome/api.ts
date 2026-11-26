// Routes GET /mission/api/flow, POST /mission/api/flow/finish, POST /mission/api/flow/reset, GET and PUT /mission/api/welcome
// (spec 015, tasks.md 'HTTP shapes'; finish and reset: card T216).
import type http from "node:http";
import type { Welcome } from "./welcome.ts";
import { finishBlocker, type FlowState } from "./flow.ts";

export interface WelcomeApiDeps {
  welcome: Welcome;
  flow: { get(login: string): Promise<FlowState> };
  owner: (req: http.IncomingMessage) => string | null;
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
  if (p !== "/mission/api/welcome" && p !== "/mission/api/flow" && p !== "/mission/api/flow/finish" && p !== "/mission/api/flow/reset") return false;
  try {
    const login = deps.owner(req);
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
      json(res, 200, await deps.welcome.get());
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
