// Update rollout, node by node (spec 013). Filled by T176.
export interface UpdateRollout {
  rollout(version: string, nodes?: string[]): Promise<{ ok: boolean; offer_ids: string[] }>;
}

/** STUB(T176) */
export function createRollout(_opts: {
  call: (method: string, params?: unknown) => Promise<unknown>;
  append: (kind: string, payload: unknown) => Promise<unknown>;
  releasesDir: string;
  now: () => Date;
}): UpdateRollout {
  throw Object.assign(new Error("E_UNAVAILABLE: createRollout (T176)"), { code: "E_UNAVAILABLE" });
}
