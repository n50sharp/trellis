// Overlord fleet memory store (spec 011 T135 stub; real body lands in T140).
/** Stub until T140: throws E_UNAVAILABLE. */
function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T140)`), { code: "E_UNAVAILABLE" });
}

export class FleetMemoryStore {
  constructor(..._args: unknown[]) {
    unavailable("FleetMemoryStore");
  }
}

export async function intakeMemoryProposal(_deps: unknown, _payload: unknown): Promise<unknown> {
  return unavailable("intakeMemoryProposal");
}

export async function serveMemoryPull(_deps: unknown, _payload: unknown): Promise<unknown> {
  return unavailable("serveMemoryPull");
}

export async function pushToNodes(_deps: unknown, _items: unknown): Promise<unknown> {
  return unavailable("pushToNodes");
}
