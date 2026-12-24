// Overlord notifier wiring point (spec 011). A no-op for now.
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
