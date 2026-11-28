// Welcome step state (spec 015 design decisions 1-3, tasks.md 'HTTP shapes' GET/PUT /mission/api/welcome).
// Writes [model.<id>] into models.toml, sets the overlord agent models, keeps {name,...} in <state>/welcome.json.
// The key is NOT handled here (it goes to the core). Nothing secret is ever returned.
import fs from "node:fs";
import path from "node:path";
import { CoreError } from "@trellis/aux-sdk";
import { matchStaleModel } from "../../../agent-runtime/src/model_table.ts";
import { ensureOverlordAgentProfiles } from "../../../aux-node/src/agent_profiles.ts";
import { loadAgentProfile, parseTomlSubset, rewriteAgentModel } from "../../../aux-node/src/config.ts";
import { PROVIDER_PRESETS, type ProviderPreset } from "./providers.ts";

export interface WelcomeState {
  name: string;
  provider: string;
  model: string;
  base_url: string;
  api: string;
  done: boolean;
  /** Finish was pressed (card T216); reset clears it. */
  setup_complete: boolean;
  role: "overlord" | "minion";
  providers: ProviderPreset[];
}

export interface WelcomeDeps {
  stateDir?: string;
  /** aux config dir holding models.toml and agents/ */
  configDir?: string;
  now?: () => Date;
  /** overlord agent profiles whose model is set on save (missing files are skipped) */
  agents?: string[];
  presets?: ProviderPreset[];
  /** R27: limits the live model list reported for a model (context_window / max_output), when known; never guessed. */
  modelInfo?: (provider: string, model: string) => { context_window?: number; max_output?: number } | undefined;
  /** which node this record belongs to (default overlord) */
  role?: "overlord" | "minion";
}

export interface SaveInput {
  name: string;
  provider: string;
  model: string;
  by?: string;
}

export interface Welcome {
  get(): Promise<WelcomeState>;
  save(input: SaveInput): Promise<WelcomeState>;
  put(input: SaveInput): Promise<WelcomeState>;
  /** Marks setup_complete=true; E_CONFLICT when no welcome record exists. Idempotent. */
  complete(): Promise<WelcomeState>;
  /** Forgets the welcome record and setup_complete so the next visit starts at Welcome. Models, missions, keys stay. */
  reset(): Promise<WelcomeState>;
  setupComplete(): Promise<boolean>;
  /** D7: when a live/cached provider list loads, map stale agent profile models and upgrade smaller limits. */
  reconcileLiveModels?(
    provider: string,
    catalog: { source?: string; models?: Array<{ id: string; label?: string; context_window?: number; max_output?: number }> },
  ): Promise<void>;
}

interface Saved {
  name: string;
  provider: string;
  model: string;
  by: string;
  at: string;
  /** added by T216; files written before it read as not complete */
  setup_complete?: boolean;
  completed_at?: string;
  role?: "overlord" | "minion";
}

function bad(message: string): CoreError {
  return new CoreError({ code: "E_BAD_REQUEST", message });
}

function atomicWrite(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/** Replace (or append) the [model.<id>] section, keeping every other line. */
function upsertModelSection(raw: string, id: string, section: string): string {
  const header = `[model.${JSON.stringify(id)}]`;
  const bare = `[model.${id}]`;
  const lines = raw.split("\n");
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith("[")) skipping = t === header || t === bare;
    if (!skipping) out.push(line);
  }
  let text = out.join("\n").replace(/\n+$/, "");
  if (text.length > 0) text += "\n\n";
  return text + section;
}

export function createWelcome(deps: WelcomeDeps): Welcome {
  const presets = deps.presets ?? PROVIDER_PRESETS;
  const now = deps.now ?? (() => new Date());
  const agents = deps.agents ?? ["overlord", "assistant"];
  const role = deps.role ?? "overlord";
  const stateFile = deps.stateDir ? path.join(deps.stateDir, "welcome.json") : null;
  const modelsFile = deps.configDir ? path.join(deps.configDir, "models.toml") : null;

  const readSaved = (): Saved | null => {
    if (!stateFile) return null;
    try {
      return JSON.parse(fs.readFileSync(stateFile, "utf8")) as Saved;
    } catch {
      return null;
    }
  };

  const prefill = (): { provider: string; model: string } => {
    const def = presets.find((p) => p.default) ?? presets[0];
    let model = "";
    if (deps.configDir) {
      for (const a of agents) {
        try {
          const prof = loadAgentProfile(deps.configDir, a);
          if (prof?.model) {
            model = prof.model;
            break;
          }
        } catch {
          /* ignore */
        }
      }
    }
    let provider = "";
    if (model && modelsFile) {
      try {
        const models = (parseTomlSubset(fs.readFileSync(modelsFile, "utf8")).model ?? {}) as Record<string, Record<string, unknown>>;
        const p = models[model]?.egress_profile ?? models[model]?.provider;
        if (typeof p === "string") provider = p;
      } catch {
        /* ignore */
      }
    }
    if (!provider) {
      provider = def?.id ?? "";
      if (!model) model = def?.models[0]?.id ?? "";
    }
    return { provider, model };
  };

  const view = (s: Saved | null): WelcomeState => {
    const { provider, model } = s ? { provider: s.provider, model: s.model } : prefill();
    const preset = presets.find((p) => p.id === provider);
    return {
      name: s?.name ?? "",
      provider,
      model,
      base_url: preset?.base_url ?? "",
      api: preset?.api ?? "",
      done: s !== null,
      setup_complete: s?.setup_complete === true,
      role,
      providers: presets,
    };
  };

  const save = async (input: SaveInput): Promise<WelcomeState> => {
    const name = typeof input?.name === "string" ? input.name.trim() : "";
    if (!name) throw bad("name is required");
    const preset = presets.find((p) => p.id === input.provider);
    if (!preset) throw bad(`unknown provider ${String(input.provider)}`);
    const model = typeof input.model === "string" ? input.model.trim() : "";
    if (!model) throw bad("model is required");
    const known = preset.models.find((m) => m.id === model);
    const live = deps.modelInfo?.(preset.id, model);
    const cost = known?.cost ?? { input: 0, output: 0, cache_read: 0, cache_write: 0 };
    if (deps.configDir && modelsFile) {
      let raw = "";
      try {
        raw = fs.readFileSync(modelsFile, "utf8");
      } catch {
        /* new file */
      }
      const section =
        `[model.${JSON.stringify(model)}]\n` +
        `provider = ${JSON.stringify(preset.id)}\n` +
        `api = ${JSON.stringify(preset.api)}\n` +
        `egress_profile = ${JSON.stringify(preset.id)}\n` +
        `context_window = ${live?.context_window ?? known?.context_window ?? 128000}\n` +
        `max_output = ${live?.max_output ?? known?.max_output ?? 8192}\n` +
        `cost_input = ${cost.input}\n` +
        `cost_output = ${cost.output}\n` +
        `cost_cache_read = ${cost.cache_read}\n` +
        `cost_cache_write = ${cost.cache_write}\n` +
        `capabilities = ["text", "tools"]\n`;
      atomicWrite(modelsFile, upsertModelSection(raw, model, section));
      for (const a of agents) {
        try {
          rewriteAgentModel(deps.configDir, a, model);
        } catch (err) {
          if ((err as { code?: string }).code !== "E_NOT_FOUND") throw err;
        }
      }
    }
    const prev = readSaved();
    const saved: Saved = { name, provider: preset.id, model, by: input.by ?? "", at: now().toISOString(), setup_complete: prev?.setup_complete === true, completed_at: prev?.completed_at ?? "", role };
    if (stateFile) atomicWrite(stateFile, JSON.stringify(saved) + "\n");
    return view(saved);
  };

  const complete = async (): Promise<WelcomeState> => {
    const s = readSaved();
    if (!s) throw new CoreError({ code: "E_CONFLICT", message: "welcome is not saved yet" });
    if (s.setup_complete === true) return view(s);
    const next: Saved = { ...s, setup_complete: true, completed_at: now().toISOString(), role };
    if (stateFile) atomicWrite(stateFile, JSON.stringify(next) + "\n");
    return view(next);
  };

  const reset = async (): Promise<WelcomeState> => {
    if (stateFile) fs.rmSync(stateFile, { force: true });
    return view(null);
  };

  const reconcileLiveModels = async (
    provider: string,
    catalog: { source?: string; models?: Array<{ id: string; label?: string; context_window?: number; max_output?: number }> },
  ): Promise<void> => {
    if (catalog.source !== "live" && catalog.source !== "cache") return;
    const models = Array.isArray(catalog.models) ? catalog.models : [];
    if (models.length === 0) return;
    if (deps.configDir) {
      ensureOverlordAgentProfiles(deps.configDir, {
        ...(deps.stateDir ? { stateDir: deps.stateDir } : {}),
        liveModels: { [provider]: models.map((m) => ({ id: m.id, label: m.label ?? m.id, context_window: m.context_window, max_output: m.max_output })) },
      });
    }
    const saved = readSaved();
    if (saved && saved.provider === provider && saved.model && !models.some((m) => m.id === saved.model)) {
      const hit = matchStaleModel(saved.model, models);
      if (hit && stateFile) {
        atomicWrite(stateFile, JSON.stringify({ ...saved, model: hit.id }) + "\n");
      }
    }
  };

  return { get: async () => view(readSaved()), save, put: save, complete, reset, setupComplete: async () => readSaved()?.setup_complete === true, reconcileLiveModels };
}
