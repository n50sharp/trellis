// Overlord notifier wiring point (spec 011 T135; behaviour lands in T151). A no-op until then.
import type { NotifyConfig } from "./config.ts";

export type Disposer = () => void | Promise<void>;

export interface NotifyDeps {
  port: unknown;
  config: NotifyConfig;
  onError?: (err: unknown) => void;
}

export function wireNotify(_deps: NotifyDeps): Disposer {
  return () => {};
}
