// GET and POST /mission/api/<id>/mode and GET /mission/api/sops (spec 012 HTTP shapes). STUB(T156).
import type http from "node:http";
import type { Modes } from "./modes.ts";

export interface ModeApiDeps {
  modes: Modes;
  [k: string]: unknown;
}

function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T156)`), { code: "E_UNAVAILABLE" });
}

export async function handleMode(_deps: ModeApiDeps, _req: http.IncomingMessage, _res: http.ServerResponse): Promise<void> {
  return unavailable("handleMode");
}
