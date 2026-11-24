// T1 gate runner (spec 011 T135 stub; real body lands in T138).
/** Stub until T138: throws E_UNAVAILABLE. */
function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T138)`), { code: "E_UNAVAILABLE" });
}

export async function runT1Gate(_input: { core: unknown; candidate: unknown }): Promise<unknown> {
  return unavailable("runT1Gate");
}

export function candidateHash(_files: { path: string; content: string }[]): string {
  return unavailable("candidateHash");
}
