// Overlord change intake and decision wiring point (spec 011 T135; behaviour lands in T146). A no-op until then.
export type Disposer = () => void | Promise<void>;

export interface ChangesOverlordDeps {
  port: unknown;
  append: unknown;
  onError?: (err: unknown) => void;
}

export function wireChangesOverlord(_deps: ChangesOverlordDeps): Disposer {
  return () => {};
}
