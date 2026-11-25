// Welcome step state (spec 015, tasks.md 'HTTP shapes' GET/PUT /mission/api/welcome).
// STUB(T196): the store is filled by T196.
import type { ProviderPreset } from "./providers.ts";

export interface WelcomeState {
  name: string;
  provider: string;
  model: string;
  base_url: string;
  api: string;
  done: boolean;
  providers: ProviderPreset[];
}

export interface WelcomeDeps {
  stateDir?: string;
  /** models.toml directory used to pre-fill when nothing was saved */
  configDir?: string;
}

export interface Welcome {
  get(): Promise<WelcomeState>;
  put(input: { name: string; provider: string; model: string }): Promise<WelcomeState>;
}

export function createWelcome(_deps: WelcomeDeps): Welcome {
  const notBuilt = (): never => {
    throw new Error("welcome not built");
  };
  return { get: notBuilt, put: notBuilt };
}
