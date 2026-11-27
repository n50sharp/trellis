// R27 (v0.10.1): the live model list of a provider for the model picker (Welcome / Settings).
// GET <base>/models through the core egress (/egress/<provider>/v1/models): the core injects the owner's stored key, so
// this process never holds it and nothing here can log it or send it to the browser. The list is cached (1 hour, memory
// + <stateDir>/models_catalog.json). When the call fails the cached list is served, else the built-in preset list, each
// with a plain message. Approach follows Hermes Agent (hermes_cli/models.py fetch_api_models: GET {base}/models, read
// data[].id, TTL cache that is served stale on failure). context_window / max_output are kept only when the API sends them.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import { PROVIDER_PRESETS, type ProviderPreset } from "../../mission/src/welcome/providers.ts";

export interface CatalogModel {
  id: string;
  label: string;
  context_window?: number;
  max_output?: number;
}

export interface CatalogResult {
  provider: string;
  models: CatalogModel[];
  /** live: just fetched; cache: served from the cache; builtin: the preset list. */
  source: "live" | "cache" | "builtin";
  /** When the served list was fetched; null for the built-in list. */
  fetched_at: string | null;
  /** Empty when all is well, else one plain sentence for the page. */
  message: string;
}

export interface ModelsGet {
  (provider: string): Promise<{ status: number; body: string }>;
}

export interface CatalogDeps {
  get: ModelsGet;
  stateDir?: string;
  ttlMs?: number;
  now?: () => Date;
  presets?: ProviderPreset[];
}

export interface ModelsCatalog {
  list(provider: string, opts?: { refresh?: boolean }): Promise<CatalogResult>;
  /** Limits of a model from the cached live list, or undefined (no network). */
  info(provider: string, model: string): { context_window?: number; max_output?: number } | undefined;
}

/** Providers whose API serves an OpenAI-compatible GET /v1/models (the egress profile base has no /v1). */
export const LISTABLE_PROVIDERS = new Set(["nous", "openrouter", "openai"]);
export const MODELS_CACHE_TTL_MS = 60 * 60 * 1000;

function positive(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;
}

/** OpenAI-style {data:[{id,...}]}; also reads the limit fields Nous / OpenRouter use when present. Never invents a limit. */
export function parseModelsResponse(raw: unknown): CatalogModel[] {
  const data = raw && typeof raw === "object" ? (raw as { data?: unknown }).data : undefined;
  if (!Array.isArray(data)) return [];
  const out: CatalogModel[] = [];
  const seen = new Set<string>();
  for (const row of data) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const top = r.top_provider && typeof r.top_provider === "object" ? (r.top_provider as Record<string, unknown>) : {};
    const ctx = positive(r.context_window) ?? positive(r.context_length) ?? positive(top.context_length);
    const max = positive(r.max_output) ?? positive(r.max_output_tokens) ?? positive(r.max_completion_tokens) ?? positive(top.max_completion_tokens);
    const label = typeof r.name === "string" && r.name.trim() ? r.name.trim() : id;
    out.push({ id, label, ...(ctx ? { context_window: ctx } : {}), ...(max ? { max_output: max } : {}) });
  }
  return out;
}

/** GET /egress/<provider>/v1/models on the core socket; no credential header (the core adds it). */
export function egressModelsGet(socketPath: string, timeoutMs = 10_000): ModelsGet {
  return (provider) =>
    new Promise((resolve, reject) => {
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(provider)) return reject(new TypeError("bad provider"));
      const req = http.request(
        { socketPath, method: "GET", path: `/egress/${provider}/v1/models`, headers: { host: "trellis", accept: "application/json", "x-trellis-purpose": "model" }, timeout: timeoutMs },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > 4 << 20) req.destroy(new Error("model list too large"));
            else chunks.push(c);
          });
          res.on("end", () => resolve({ status: res.statusCode ?? 502, body: Buffer.concat(chunks).toString("utf8") }));
          res.on("error", reject);
        },
      );
      req.on("timeout", () => req.destroy(new Error("timed out")));
      req.on("error", reject);
      req.end();
    });
}

interface CacheRow {
  at: string;
  models: CatalogModel[];
}

export function createModelsCatalog(deps: CatalogDeps): ModelsCatalog {
  const ttl = deps.ttlMs ?? MODELS_CACHE_TTL_MS;
  const now = deps.now ?? (() => new Date());
  const presets = deps.presets ?? PROVIDER_PRESETS;
  const file = deps.stateDir ? path.join(deps.stateDir, "models_catalog.json") : null;
  const mem = new Map<string, CacheRow>();
  let loaded = false;

  const load = (): void => {
    if (loaded) return;
    loaded = true;
    if (!file) return;
    try {
      const j = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, CacheRow>;
      for (const [k, v] of Object.entries(j)) {
        if (!v || typeof v.at !== "string" || !Array.isArray(v.models)) continue;
        const models: CatalogModel[] = [];
        for (const m of v.models) {
          if (!m || typeof m.id !== "string" || !m.id) continue;
          models.push({ id: m.id, label: typeof m.label === "string" && m.label ? m.label : m.id, ...pickLimits(m) });
        }
        if (models.length > 0) mem.set(k, { at: v.at, models });
      }
    } catch {
      /* no cache yet */
    }
  };
  const pickLimits = (m: CatalogModel | undefined): Pick<CatalogModel, "context_window" | "max_output"> => ({
    ...(positive(m?.context_window) ? { context_window: positive(m?.context_window)! } : {}),
    ...(positive(m?.max_output) ? { max_output: positive(m?.max_output)! } : {}),
  });
  const persist = (): void => {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(mem)) + "\n");
      fs.renameSync(tmp, file);
    } catch {
      /* a cache that cannot be written is only a missed optimisation */
    }
  };

  const list = async (provider: string, opts: { refresh?: boolean } = {}): Promise<CatalogResult> => {
    const preset = presets.find((p) => p.id === provider);
    if (!preset) throw Object.assign(new Error(`unknown provider ${provider}`), { code: "E_BAD_REQUEST" });
    const builtin = (message: string): CatalogResult => ({
      provider,
      models: preset.models.map((m) => ({ id: m.id, label: m.label, ...(m.context_window ? { context_window: m.context_window } : {}), ...(m.max_output ? { max_output: m.max_output } : {}) })),
      source: "builtin",
      fetched_at: null,
      message,
    });
    if (!LISTABLE_PROVIDERS.has(provider)) return builtin("");
    load();
    const cached = mem.get(provider);
    const fromCache = (message: string): CatalogResult => ({ provider, models: cached!.models, source: "cache", fetched_at: cached!.at, message });
    if (cached && !opts.refresh && now().getTime() - Date.parse(cached.at) < ttl) return fromCache("");

    let why = "";
    try {
      const res = await deps.get(provider);
      if (res.status === 401 || res.status === 403) why = `No working ${preset.label} key is stored yet (HTTP ${res.status})`;
      else if (res.status < 200 || res.status >= 300) why = `${preset.label} answered HTTP ${res.status}`;
      else {
        let models: CatalogModel[] = [];
        try {
          models = parseModelsResponse(JSON.parse(res.body));
        } catch {
          /* handled below */
        }
        if (models.length === 0) why = `${preset.label} returned no model list`;
        else {
          const row = { at: now().toISOString(), models };
          mem.set(provider, row);
          persist();
          return { provider, models, source: "live", fetched_at: row.at, message: "" };
        }
      }
    } catch (err) {
      why = `Could not reach ${preset.label} (${(err as Error).message})`;
    }
    if (cached) return fromCache(`Could not refresh the list: ${why}. Showing the list saved ${cached.at}.`);
    return builtin(`${why}. Showing the built-in list.`);
  };
  const info = (provider: string, model: string): { context_window?: number; max_output?: number } | undefined => {
    load();
    const m = mem.get(provider)?.models.find((x) => x.id === model);
    return m ? pickLimits(m) : undefined;
  };
  return { list, info };
}
