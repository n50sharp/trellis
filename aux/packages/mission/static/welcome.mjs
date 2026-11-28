// Trellis welcome page (/mission/static/welcome.html).
// Implements specs/015-ui-flow/spec.md scenario 1 and specs/015-ui-flow/tasks.md "HTTP shapes" (welcome, flow, POST /ops/setup/provider).
// Plain ES module, no build step. All DOM text updates use textContent only.

import { createPageLoader, setButtonLoading } from "./loading.mjs";

export const OTHER_MODEL_VALUE = "__other__";
export const STORED_KEY_HINT = "A key is stored. Leave empty to keep it.";

// Built-in sample fixture used only when GET /mission/api/welcome is not yet available.
export const SAMPLE_WELCOME = {
  name: "",
  provider: "nous",
  model: "deepseek/deepseek-v4-flash-0731",
  base_url: "https://inference-api.nousresearch.com/v1",
  api: "openai-completions",
  done: false,
  providers: [
    {
      id: "nous",
      label: "Nous Research",
      base_url: "https://inference-api.nousresearch.com/v1",
      api: "openai-completions",
      key_header: "Authorization",
      key_scheme: "Bearer",
      default: true,
      models: [
        { id: "deepseek/deepseek-v4-flash-0731", label: "deepseek/deepseek-v4-flash-0731" },
        { id: "hermes-4-70b", label: "hermes-4-70b" },
      ],
    },
    {
      id: "anthropic",
      label: "Anthropic",
      base_url: "https://api.anthropic.com",
      api: "anthropic-messages",
      key_header: "x-api-key",
      key_scheme: "",
      models: [
        { id: "claude-opus-4-5", label: "claude-opus-4-5" },
        { id: "claude-sonnet-4-5", label: "claude-sonnet-4-5" },
      ],
    },
    {
      id: "openai",
      label: "OpenAI",
      base_url: "https://api.openai.com/v1",
      api: "openai-completions",
      key_header: "Authorization",
      key_scheme: "Bearer",
      models: [
        { id: "gpt-5", label: "gpt-5" },
        { id: "gpt-5-mini", label: "gpt-5-mini" },
      ],
    },
    {
      id: "google",
      label: "Google",
      base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
      api: "openai-completions",
      key_header: "Authorization",
      key_scheme: "Bearer",
      models: [
        { id: "gemini-2.5-pro", label: "gemini-2.5-pro" },
        { id: "gemini-2.5-flash", label: "gemini-2.5-flash" },
      ],
    },
    {
      id: "openrouter",
      label: "OpenRouter",
      base_url: "https://openrouter.ai/api/v1",
      api: "openai-completions",
      key_header: "Authorization",
      key_scheme: "Bearer",
      models: [
        { id: "openrouter/auto", label: "openrouter/auto" },
      ],
    },
  ],
};

const STEP_URLS = {
  welcome: "/mission/static/welcome.html",
  mission: "/mission/static/mission-setup.html",
  team: "/mission/static/team.html",
  operate: "/mission/static/operate.html",
};

export function stepToUrl(step) {
  return STEP_URLS[step] || STEP_URLS.mission;
}

function setFeedback(node, text, tone = "") {
  if (!node) return;
  node.textContent = text;
  node.className = tone ? `feedback-line ${tone}` : "feedback-line";
}

async function readJsonSafe(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function errorMessage(data, fallback) {
  return data?.error?.message || data?.message || fallback;
}

/**
 * Order providers so the default (or "nous") comes first, keeping remaining order intact.
 */
export function orderProviders(providers) {
  const list = Array.isArray(providers) ? providers.slice() : [];
  list.sort((a, b) => {
    const aDef = Boolean(a?.default) || a?.id === "nous" ? 0 : 1;
    const bDef = Boolean(b?.default) || b?.id === "nous" ? 0 : 1;
    return aDef - bDef;
  });
  return list;
}

/** "200k" / "1.5M" for a context window the API reported; "" when unknown (never guessed). */
export function formatTokens(n) {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return "";
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1))}M`;
  return `${Math.round(n / 1000)}k`;
}

export function modelOptionText(m) {
  const base = m.label || m.id;
  const ctx = formatTokens(m.context_window);
  return ctx ? `${base} (${ctx})` : base;
}

function parseModelSig(raw) {
  const s = String(raw || "").trim().toLowerCase();
  const slash = s.lastIndexOf("/");
  const prefix = slash >= 0 ? s.slice(0, slash) : "";
  const bare = (slash >= 0 ? s.slice(slash + 1) : s).replace(/-(?:\d{4}|\d{6}|\d{8})$/, "");
  const words = [];
  const versions = [];
  for (const tok of bare.split(/[\s/_-]+/).filter(Boolean)) {
    if (/^v?\d+(?:\.\d+)*$/.test(tok)) versions.push(tok.replace(/^v/, "").split("."));
    else words.push(tok);
  }
  return { prefix, words, versions };
}

function compareSigs(a, b) {
  if (a.words.length === 0 || a.words.join(" ") !== b.words.join(" ")) return 0;
  if (a.versions.length !== b.versions.length) return 0;
  let tier = 1;
  for (let i = 0; i < a.versions.length; i++) {
    const va = a.versions[i];
    const vb = b.versions[i];
    if (va[0] !== vb[0]) return 0;
    if (va.length > 1 && vb.length > 1) {
      if (va.join(".") !== vb.join(".")) return 0;
    } else if (va.length !== vb.length) {
      tier = 2;
    }
  }
  return tier;
}

export function matchStaleModel(modelId, listed) {
  const trimmed = String(modelId || "").trim();
  if (!trimmed || !Array.isArray(listed) || listed.length === 0) return undefined;
  if (listed.some((m) => m.id === trimmed)) return undefined;
  const needle = parseModelSig(trimmed);
  let bestTier = 99;
  let best = [];
  for (const cand of listed) {
    const tId = compareSigs(needle, parseModelSig(cand.id));
    const tLabel = cand.label ? compareSigs(needle, parseModelSig(cand.label)) : 0;
    const tier = tId && tLabel ? Math.min(tId, tLabel) : (tId || tLabel);
    if (!tier) continue;
    if (tier < bestTier) { bestTier = tier; best = [cand]; }
    else if (tier === bestTier) best.push(cand);
  }
  if (best.length === 1) return best[0];
  if (best.length > 1 && needle.prefix) {
    const samePrefix = best.filter((c) => parseModelSig(c.id).prefix === needle.prefix);
    if (samePrefix.length === 1) return samePrefix[0];
  }
  return undefined;
}

function defaultNavigate(url) {
  if (typeof globalThis.location === "undefined") return;
  if (typeof globalThis.location.assign === "function") {
    globalThis.location.assign(url);
  } else {
    globalThis.location.href = url;
  }
}

/**
 * Mount the interactive welcome controller onto root.
 */
export function mountWelcome(root, opts = {}) {
  const doc = opts.doc ?? root?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const navigate = opts.navigate ?? defaultNavigate;
  const pageLoader = createPageLoader(doc);

  const byId = (id) => root.querySelector(`#${id}`) ?? doc?.getElementById?.(id) ?? null;
  const dom = {
    sampleTag: byId("sample-tag"),
    form: byId("welcome-form"),
    nameInput: byId("name"),
    providerSelect: byId("provider"),
    baseUrlLine: byId("provider-base-url"),
    modelSelect: byId("model"),
    modelOther: byId("model-other"),
    modelRefresh: byId("model-refresh"),
    modelNote: byId("model-note"),
    keyInput: byId("ai-key"),
    keyHint: byId("key-hint"),
    continueBtn: byId("continue-btn"),
    errorLine: byId("welcome-error"),
  };

  const state = {
    providers: [],
    selectedProviderId: "",
    selectedModel: "",
    keySet: false,
    flow: null,
    setupComplete: false,
    submitting: false,
    modelsLoading: false,
  };
  let modelsPending = Promise.resolve();

  function ensureBackToOperateButton() {
    if (!doc || !dom.form) return null;
    let backLink = byId("back-to-operate-btn");
    if (!backLink) {
      backLink = doc.createElement("a");
      backLink.id = "back-to-operate-btn";
      backLink.className = "btn";
      backLink.href = STEP_URLS.operate;
      backLink.textContent = "Back to Operation";
      if (typeof dom.form.insertBefore === "function" && dom.errorLine && dom.errorLine.parentNode === dom.form) {
        dom.form.insertBefore(backLink, dom.errorLine);
      } else {
        dom.form.appendChild(backLink);
      }
    }
    backLink.hidden = !state.setupComplete;
    return backLink;
  }

  function syncSettingsMode() {
    if (dom.continueBtn) {
      dom.continueBtn.textContent = state.setupComplete ? "Save" : "Continue";
    }
    ensureBackToOperateButton();
  }

  function currentProvider() {
    return state.providers.find((p) => p.id === state.selectedProviderId) || state.providers[0] || null;
  }

  function renderProviders() {
    if (!dom.providerSelect || !doc) return;
    const optsEls = state.providers.map((p) => {
      const opt = doc.createElement("option");
      opt.value = p.id;
      opt.textContent = p.label || p.id;
      opt.selected = p.id === state.selectedProviderId;
      return opt;
    });
    dom.providerSelect.replaceChildren(...optsEls);
    dom.providerSelect.value = state.selectedProviderId;
    const active = currentProvider();
    if (dom.baseUrlLine) dom.baseUrlLine.textContent = active?.base_url || "";
  }

  function renderModels(preferredModel) {
    if (!dom.modelSelect || !doc) return;
    const active = currentProvider();
    const models = Array.isArray(active?.models) ? active.models : [];
    const optsEls = models.map((m) => {
      const opt = doc.createElement("option");
      opt.value = m.id;
      opt.textContent = modelOptionText(m);
      return opt;
    });
    const otherOpt = doc.createElement("option");
    otherOpt.value = OTHER_MODEL_VALUE;
    otherOpt.textContent = "Other model id";
    optsEls.push(otherOpt);

    const hasPreset = Boolean(preferredModel) && models.some((m) => m.id === preferredModel);
    let selectValue = models[0]?.id || OTHER_MODEL_VALUE;
    let otherValue = "";
    if (preferredModel) {
      if (hasPreset) {
        selectValue = preferredModel;
      } else {
        selectValue = OTHER_MODEL_VALUE;
        otherValue = preferredModel;
      }
    }

    for (const opt of optsEls) {
      opt.selected = opt.value === selectValue;
    }
    dom.modelSelect.replaceChildren(...optsEls);
    dom.modelSelect.value = selectValue;
    state.selectedModel = selectValue;

    if (dom.modelOther) {
      const showOther = selectValue === OTHER_MODEL_VALUE;
      dom.modelOther.hidden = !showOther;
      if (showOther && otherValue) dom.modelOther.value = otherValue;
      else if (!showOther) dom.modelOther.value = "";
    }
  }

  function renderKeyHint() {
    if (!dom.keyHint) return;
    dom.keyHint.hidden = !state.keySet;
    dom.keyHint.textContent = state.keySet ? STORED_KEY_HINT : "";
  }

  function onProviderChange(nextId) {
    state.selectedProviderId = nextId;
    const active = currentProvider();
    if (dom.baseUrlLine) dom.baseUrlLine.textContent = active?.base_url || "";
    renderModels("");
    setFeedback(dom.errorLine, "");
    loadModels(false);
  }

  function onModelChange(nextVal) {
    state.selectedModel = nextVal;
    if (dom.modelOther) {
      const showOther = nextVal === OTHER_MODEL_VALUE;
      dom.modelOther.hidden = !showOther;
      if (!showOther) dom.modelOther.value = "";
    }
    setFeedback(dom.errorLine, "");
  }

  function setModelNote(text) {
    if (dom.modelNote) dom.modelNote.textContent = text;
  }

  function currentModelChoice() {
    if (state.selectedModel === OTHER_MODEL_VALUE) return String(dom.modelOther?.value || "").trim();
    return state.selectedModel || "";
  }

  /** R27: the full live model list of the provider (cached on the node; refresh=true asks the node to refetch). */
  function loadModels(refresh) {
    const run = (async () => {
      const provider = currentProvider();
      if (!doFetch || !provider) return;
      const id = provider.id;
      setButtonLoading(dom.modelRefresh, true);
      let data = null;
      try {
        const res = await doFetch(`/mission/api/welcome/models?provider=${encodeURIComponent(id)}${refresh ? "&refresh=1" : ""}`, { headers: { Accept: "application/json" } });
        if (res?.ok) data = await readJsonSafe(res);
      } catch {
        data = null;
      }
      setButtonLoading(dom.modelRefresh, false);
      if (state.selectedProviderId !== id) return; // the owner moved on to another provider meanwhile
      if (!data || !Array.isArray(data.models) || data.models.length === 0) {
        setModelNote("Could not load the live model list. Showing the built-in list.");
        return;
      }
      const keep = currentModelChoice();
      const models = data.models.filter((m) => m && typeof m.id === "string" && m.id);
      state.providers = state.providers.map((p) => (p.id === id ? { ...p, models } : p));
      const isLiveList = data.source === "live" || data.source === "cache";
      let selected = keep;
      let staleWarning = "";
      let mappedNote = "";
      if (isLiveList && keep && !models.some((m) => m.id === keep)) {
        const hit = matchStaleModel(keep, models);
        if (hit) {
          selected = hit.id;
          mappedNote = `Model "${keep}" was updated to "${hit.id}".`;
        } else {
          staleWarning = `The model ${keep} is not offered by ${provider.label || id} any more - pick another`;
        }
      }
      renderModels(selected);
      if (staleWarning) setFeedback(dom.errorLine, staleWarning, "err");
      else if (mappedNote) setFeedback(dom.errorLine, "");
      const msg = typeof data.message === "string" ? data.message : "";
      if (mappedNote) setModelNote(mappedNote);
      else if (msg) setModelNote(msg);
      else if (data.source === "builtin") setModelNote("Showing the built-in list.");
      else setModelNote(`${models.length} models from ${provider.label || id}${data.fetched_at ? `, updated ${data.fetched_at}` : ""}.`);
    })();
    modelsPending = run;
    return run;
  }

  function applyWelcomeData(welcomeData, isSample) {
    if (dom.sampleTag) {
      dom.sampleTag.hidden = !isSample;
      dom.sampleTag.textContent = isSample ? "Sample data" : "";
    }

    state.providers = orderProviders(welcomeData?.providers);
    const savedProvider = welcomeData?.provider || "";
    const hasSaved = Boolean(savedProvider) && state.providers.some((p) => p.id === savedProvider);
    state.selectedProviderId = hasSaved ? savedProvider : state.providers[0]?.id || "";

    if (dom.nameInput && welcomeData?.name) {
      dom.nameInput.value = welcomeData.name;
    }
    if (dom.keyInput) {
      dom.keyInput.value = "";
    }

    renderProviders();
    renderModels(welcomeData?.model || "");
    renderKeyHint();
  }

  async function load() {
    if (!doFetch) {
      applyWelcomeData(SAMPLE_WELCOME, true);
      return;
    }
    pageLoader.start();
    try {
      const [welcomeRes, providerRes, flowRes] = await Promise.all([
        doFetch("/mission/api/welcome", { headers: { Accept: "application/json" } }).catch(() => null),
        doFetch("/ops/setup/provider", { headers: { Accept: "application/json" } }).catch(() => null),
        doFetch("/mission/api/flow", { headers: { Accept: "application/json" } }).catch(() => null),
      ]);

      if (!welcomeRes?.ok) {
        applyWelcomeData(SAMPLE_WELCOME, true);
        return;
      }

      const welcomeData = await readJsonSafe(welcomeRes);
      if (!welcomeData || !Array.isArray(welcomeData.providers)) {
        applyWelcomeData(SAMPLE_WELCOME, true);
        return;
      }

      if (providerRes?.ok) {
        const providerData = await readJsonSafe(providerRes);
        state.keySet = Boolean(providerData?.key_set);
      }
      if (flowRes?.ok) {
        state.flow = await readJsonSafe(flowRes);
        state.setupComplete = Boolean(state.flow?.setup_complete);
      }

      applyWelcomeData(welcomeData, false);
      syncSettingsMode();
      loadModels(false);
    } catch {
      applyWelcomeData(SAMPLE_WELCOME, true);
    } finally {
      pageLoader.stop();
    }
  }

  function chosenModelId() {
    const sel = dom.modelSelect?.value || state.selectedModel || "";
    if (sel === OTHER_MODEL_VALUE) {
      return String(dom.modelOther?.value || "").trim();
    }
    return String(sel).trim();
  }

  async function submit() {
    if (!doFetch || state.submitting) return false;
    const name = String(dom.nameInput?.value || "").trim();
    if (!name) {
      setFeedback(dom.errorLine, "Please name your assistant.", "err");
      return false;
    }

    const preset = currentProvider();
    if (!preset) {
      setFeedback(dom.errorLine, "Please select an LLM model provider.", "err");
      return false;
    }

    const model = chosenModelId();
    if (!model) {
      setFeedback(dom.errorLine, "Please select or enter a model id.", "err");
      return false;
    }

    const rawKey = String(dom.keyInput?.value || "").trim();
    const providerPayload = {
      provider: preset.id,
      base_url: preset.base_url,
      api: preset.api,
      model,
      key_header: preset.key_header,
      key_scheme: preset.key_scheme,
    };
    if (rawKey) {
      providerPayload.key = rawKey;
    }

    state.submitting = true;
    setButtonLoading(dom.continueBtn, true);
    pageLoader.start();
    setFeedback(dom.errorLine, "Saving setup…");

    try {
      let providerRes;
      try {
        providerRes = await doFetch("/ops/setup/provider", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(providerPayload),
        });
      } finally {
        if (dom.keyInput) dom.keyInput.value = "";
      }

      const providerData = await readJsonSafe(providerRes);
      if (!providerRes.ok) {
        setFeedback(dom.errorLine, errorMessage(providerData, `Provider setup failed (${providerRes.status})`), "err");
        return false;
      }

      const welcomeRes = await doFetch("/mission/api/welcome", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ name, provider: preset.id, model }),
      });
      const welcomeData = await readJsonSafe(welcomeRes);
      if (!welcomeRes.ok) {
        setFeedback(dom.errorLine, errorMessage(welcomeData, `Welcome save failed (${welcomeRes.status})`), "err");
        return false;
      }

      if (state.setupComplete) {
        if (rawKey) {
          state.keySet = true;
          renderKeyHint();
        }
        setFeedback(dom.errorLine, "Saved.", "ok");
        return true;
      }

      let nextStep = "mission";
      try {
        const flowRes = await doFetch("/mission/api/flow", { headers: { Accept: "application/json" } });
        if (flowRes?.ok) {
          const flowData = await readJsonSafe(flowRes);
          if (flowData?.step) nextStep = flowData.step;
        }
      } catch {
        // Fall back to mission-setup.html if flow lookup fails.
      }

      setFeedback(dom.errorLine, "");
      navigate(stepToUrl(nextStep));
      return true;
    } catch (err) {
      setFeedback(dom.errorLine, `Save failed: ${err?.message ?? err}`, "err");
      return false;
    } finally {
      state.submitting = false;
      pageLoader.stop();
      setButtonLoading(dom.continueBtn, false);
    }
  }

  if (dom.providerSelect) {
    dom.providerSelect.addEventListener("change", () => {
      onProviderChange(dom.providerSelect.value);
    });
  }
  if (dom.modelSelect) {
    dom.modelSelect.addEventListener("change", () => {
      onModelChange(dom.modelSelect.value);
    });
  }
  if (dom.modelRefresh) {
    dom.modelRefresh.addEventListener("click", (ev) => {
      ev?.preventDefault?.();
      loadModels(true);
    });
  }
  if (dom.form) {
    dom.form.addEventListener("submit", (ev) => {
      ev?.preventDefault?.();
      void submit();
    });
  }

  const ready = load();

  return {
    ready,
    submit,
    onProviderChange,
    onModelChange,
    modelsReady: () => modelsPending,
    state: () => ({ ...state }),
  };
}

if (typeof document !== "undefined") {
  import("./flow-nav.mjs")
    .then((m) => m.mountFlowNav(document.getElementById("flow-slot"), { current: "welcome" }))
    .catch(() => {});
}

if (typeof document !== "undefined") {
  const root = document.getElementById("welcome-root");
  if (root) mountWelcome(root);
}
