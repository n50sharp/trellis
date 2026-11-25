// Rule drafts on disk (spec 013). Filled by T171.
import type { Draft } from "./model.ts";

export interface Drafts {
  get(): Draft | null;
  put(d: Omit<Draft, "updated_at">): Draft;
  clear(): void;
}

/** STUB(T171) */
export function createDrafts(_opts: { dir: string; now: () => Date }): Drafts {
  throw Object.assign(new Error("E_UNAVAILABLE: createDrafts (T171)"), { code: "E_UNAVAILABLE" });
}
