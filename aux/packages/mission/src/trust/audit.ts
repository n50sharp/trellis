// GET /mission/api/<id>/audit (spec 012 HTTP shapes, Audit categories). STUB(T162): the body comes with that card.
import type http from "node:http";

export interface AuditDeps {
  query: (params: Record<string, unknown>) => Promise<unknown>;
  verify: () => Promise<unknown>;
  missions: unknown;
  tasks: unknown;
}

function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T162)`), { code: "E_UNAVAILABLE" });
}

export async function handleAudit(_deps: AuditDeps, _req: http.IncomingMessage, _res: http.ServerResponse): Promise<void> {
  return unavailable("handleAudit");
}
