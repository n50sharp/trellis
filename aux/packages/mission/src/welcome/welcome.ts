// Welcome step state (spec 015 design decisions 1-3, tasks.md 'HTTP shapes' GET/PUT /mission/api/welcome).
// Writes [model.<id>] into models.toml, sets the model of every agent on the main model (cu17a: the one place that does), keeps {name,...} in <state>/welcome.json.
// The key is NOT handled here (it goes to the core). Nothing secret is ever returned.
// V13J: `reasoning_effort` in a model's section is the owner's effort for that model; no line = Default (nothing sent).
// V1.3.1: the model in use also gets the choice when it is not in the catalogue (`reasoning_unknown`); no effort is written for it.
// v1.3.2 mr1 (harness docs/v1.3.2/v132-design.md "mr1", mr0-model-reload.md symptom 3): the model shown is the one the agent
// files hold (first of `agents` with a model, the one bus.hello hands out), its provider from models.toml; a hand edit shows.
// welcome.json's provider/model are only the fallback for a node whose agent files hold no model.
import fs from "node:fs";
import path from "node:path";
import { atomicWriteFileSync, CoreError } from "@trellis/aux-sdk";
import { lookupModelCapabilities, lookupModelLimits } from "../../../agent-runtime/src/model_table.ts";
import { ensureOverlordAgentProfiles, mainModelProfiles } from "../../../aux-node/src/agent_profiles.ts";
import { loadAgentProfile, parseTomlSubset, rewriteAgentModel } from "../../../aux-node/src/config.ts";
import { PROVIDER_PRESETS, type ProviderPreset } from "./providers.ts";

export interface WelcomeState {
  name: string;
  provider: string;
  model: string;
  base_url: string;
  api: string;
  done: boolean;
  /** Finish was pressed; reset clears it. */
  setup_complete: boolean;
  role: "overlord" | "minion";
  providers: ProviderPreset[];
  /** Every model that can reason, and the model in use when that is unknown, with its effort ("" = Default). */
  reasoning_efforts: Record<string, string>;
  /** The model in use when it is neither in the catalogue nor flagged as reasoning (we cannot tell if it reasons); else "". */
  reasoning_unknown: string;
  /** Models whose models.toml section carries the "computer_use" capability (v1.4.0 cu5). */
  computer_use_models: string[];
}

export interface WelcomeDeps {
  stateDir?: string;
  /** aux config dir holding models.toml and agents/ */
  configDir?: string;
  now?: () => Date;
  /** The agents whose model is set on save. Left out (every real page): the registry's set, mainModelProfiles. */
  agents?: string[];
  presets?: ProviderPreset[];
  /** What the live model list reported for a model, when known; never guessed. */
  modelInfo?: (provider: string, model: string) => { context_window?: number; max_output?: number; reasoning?: true; input?: string[]; input_modalities?: string[] } | undefined;
  /** which node this record belongs to (default overlord) */
  role?: "overlord" | "minion";
}

export interface SaveInput {
  name: string;
  provider: string;
  model: string;
  /** "" = Default, low, medium or high; absent keeps the model's current effort. */
  reasoning_effort?: string;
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
  /** When a live/cached provider list loads, upgrade smaller limits. The selected model is never changed (cu17a). */
  reconcileLiveModels?(
    provider: string,
    catalog: { source?: string; models?: Array<{ id: string; label?: string; context_window?: number; max_output?: number }> },
  ): Promise<void>;
}

interface Saved {
  name: string;
  /** What was last saved; shown only when no agent file holds a model (mr1). */
  provider: string;
  model: string;
  by: string;
  at: string;
  /** Files written before this field existed read as not complete */
  setup_complete?: boolean;
  completed_at?: string;
  role?: "overlord" | "minion";
}

const EFFORTS: readonly unknown[] = ["low", "medium", "high"];

function modelHasCap(section: Record<string, unknown> | undefined, cap: string): boolean {
  const caps = section?.capabilities;
  return Array.isArray(caps) && caps.includes(cap);
}

function flaggedReasoning(section: Record<string, unknown> | undefined): boolean {
  return modelHasCap(section, "reasoning") || modelHasCap(section, "thinking");
}

function bad(message: string): CoreError {
  return new CoreError({ code: "E_BAD_REQUEST", message });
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
  /** Read on each use: an agent file can appear while the page is open. */
  const agents = (): string[] => deps.agents ?? (deps.configDir ? mainModelProfiles(deps.configDir) : []);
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

  const modelSections = (): Record<string, Record<string, unknown>> => {
    if (!modelsFile) return {};
    try {
      return (parseTomlSubset(fs.readFileSync(modelsFile, "utf8")).model ?? {}) as Record<string, Record<string, unknown>>;
    } catch {
      return {};
    }
  };

  const reasoningEfforts = (provider: string, current: string): Pick<WelcomeState, "reasoning_efforts" | "reasoning_unknown"> => {
    const sections = modelSections();
    const out: Record<string, string> = {};
    const add = (id: string) => {
      const e = sections[id]?.reasoning_effort;
      out[id] = EFFORTS.includes(e) ? (e as string) : "";
    };
    for (const p of presets) for (const m of p.models) if (m.reasoning) add(m.id);
    for (const [id, section] of Object.entries(sections)) if (flaggedReasoning(section)) add(id);
    if (current && deps.modelInfo?.(provider, current)?.reasoning) add(current);
    const unknown = current !== "" && !Object.hasOwn(out, current) && !presets.some((p) => p.models.some((m) => m.id === current));
    if (unknown) add(current);
    return { reasoning_efforts: out, reasoning_unknown: unknown ? current : "" };
  };

  /** The model the agent files hold: the first of `agents` whose file has one (overlord first), or "". */
  const fileModel = (): string => {
    if (!deps.configDir) return "";
    for (const a of agents()) {
      try {
        const model = loadAgentProfile(deps.configDir, a)?.model;
        if (model) return model;
      } catch {
        /* an unreadable file counts as none */
      }
    }
    return "";
  };

  /** The provider of a model: its models.toml section (egress_profile, else provider), else the preset listing it, else "". */
  const providerOf = (model: string): string => {
    const section = modelSections()[model];
    const p = section?.egress_profile ?? section?.provider;
    if (typeof p === "string" && p) return p;
    return presets.find((x) => x.models.some((m) => m.id === model))?.id ?? "";
  };

  /** The model and provider shown: the agent files' model (mr1), else the saved one, else the default preset's first model. */
  const current = (s: Saved | null): { provider: string; model: string } => {
    const def = presets.find((p) => p.default) ?? presets[0];
    const model = fileModel();
    if (model) return { model, provider: providerOf(model) || (s?.model === model ? s.provider : "") || (def?.id ?? "") };
    if (s) return { provider: s.provider, model: s.model };
    return { provider: def?.id ?? "", model: def?.models[0]?.id ?? "" };
  };

  const computerUseModels = (): string[] =>
    Object.entries(modelSections())
      .filter(([, section]) => modelHasCap(section, "computer_use"))
      .map(([id]) => id);

  const view = (s: Saved | null): WelcomeState => {
    const { provider, model } = current(s);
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
      ...reasoningEfforts(provider, model),
      computer_use_models: computerUseModels(),
    };
  };

  const save = async (input: SaveInput): Promise<WelcomeState> => {
    const name = typeof input?.name === "string" ? input.name.trim() : "";
    if (!name) throw bad("name is required");
    const preset = presets.find((p) => p.id === input.provider);
    if (!preset) throw bad(`unknown provider ${String(input.provider)}`);
    const model = typeof input.model === "string" ? input.model.trim() : "";
    if (!model) throw bad("model is required");
    const asked = input.reasoning_effort;
    if (asked !== undefined && asked !== "" && !EFFORTS.includes(asked)) throw bad("Reasoning effort must be Default, Low, Medium or High.");
    const known = preset.models.find((m) => m.id === model);
    const live = deps.modelInfo?.(preset.id, model);
    const table = lookupModelLimits(model);
    const canReason = known?.reasoning === true || live?.reasoning === true;
    if (deps.configDir && modelsFile) {
      let raw = "";
      try {
        raw = fs.readFileSync(modelsFile, "utf8");
      } catch {
        /* new file */
      }
      const before = modelSections()[model];
      // no preset holds a price for this model: the price this provider's section already has stays, so a paid model never turns free
      const priced = (key: string): number => {
        const v = before?.provider === preset.id ? before[key] : 0;
        return typeof v === "number" ? v : 0;
      };
      const cost = known?.cost ?? { input: priced("cost_input"), output: priced("cost_output"), cache_read: priced("cost_cache_read"), cache_write: priced("cost_cache_write") };
      const flagged = flaggedReasoning(before);
      const chosen = asked ?? before?.reasoning_effort;
      const effort = (canReason || flagged) && EFFORTS.includes(chosen) ? (chosen as string) : "";
      // a model known to reason is flagged only while it has an effort, so Default sends what it always sent
      const reasons = effort !== "" || (flagged && !canReason);
      const tableCaps = lookupModelCapabilities(model);
      const liveImage =
        (Array.isArray(live?.input) && live.input.includes("image")) ||
        (Array.isArray(live?.input_modalities) && live.input_modalities.includes("image"));
      const enableCu = tableCaps.computer_use || liveImage;
      const caps = ["text", "tools"];
      if (reasons || enableCu) caps.push("reasoning");
      // cu16: every model takes pictures (the table says so for every id); the flag is written, read by nothing as a gate
      if (tableCaps.image) caps.push("image");
      if (enableCu || modelHasCap(before, "computer_use")) caps.push("computer_use");
      const section =
        `[model.${JSON.stringify(model)}]\n` +
        `provider = ${JSON.stringify(preset.id)}\n` +
        `api = ${JSON.stringify(preset.api)}\n` +
        `egress_profile = ${JSON.stringify(preset.id)}\n` +
        `context_window = ${live?.context_window ?? known?.context_window ?? table?.window ?? 128000}\n` +
        `max_output = ${live?.max_output ?? known?.max_output ?? table?.max_output ?? 8192}\n` +
        `cost_input = ${cost.input}\n` +
        `cost_output = ${cost.output}\n` +
        `cost_cache_read = ${cost.cache_read}\n` +
        `cost_cache_write = ${cost.cache_write}\n` +
        `capabilities = [${caps.map((c) => JSON.stringify(c)).join(", ")}]\n` +
        (effort ? `reasoning_effort = ${JSON.stringify(effort)}\n` : "");
      atomicWriteFileSync(modelsFile, upsertModelSection(raw, model, section));
      for (const a of agents()) {
        try {
          rewriteAgentModel(deps.configDir, a, model);
        } catch (err) {
          if ((err as { code?: string }).code !== "E_NOT_FOUND") throw err;
        }
      }
    }
    const prev = readSaved();
    const saved: Saved = { name, provider: preset.id, model, by: input.by ?? "", at: now().toISOString(), setup_complete: prev?.setup_complete === true, completed_at: prev?.completed_at ?? "", role };
    if (stateFile) atomicWriteFileSync(stateFile, JSON.stringify(saved) + "\n");
    return view(saved);
  };

  const complete = async (): Promise<WelcomeState> => {
    const s = readSaved();
    if (!s) throw new CoreError({ code: "E_CONFLICT", message: "welcome is not saved yet" });
    if (s.setup_complete === true) return view(s);
    const next: Saved = { ...s, setup_complete: true, completed_at: now().toISOString(), role };
    if (stateFile) atomicWriteFileSync(stateFile, JSON.stringify(next) + "\n");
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
  };

  return { get: async () => view(readSaved()), save, put: save, complete, reset, setupComplete: async () => readSaved()?.setup_complete === true, reconcileLiveModels };
}
