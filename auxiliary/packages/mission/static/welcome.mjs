// Trellis welcome page (/mission/static/welcome.html).
// Implements specs/015-ui-flow/spec.md scenario 1 and specs/015-ui-flow/tasks.md "HTTP shapes" (welcome, flow, POST /ops/setup/provider).
// Plain ES module, no build step. All DOM text updates use textContent only.

import { createPageLoader, setButtonLoading } from "./loading.mjs";
import { waitForReconnect } from "./restart.mjs";
import { navigate as pageNavigate } from "./page-kit.mjs";

export const OTHER_MODEL_VALUE = "__other__";
export const STORED_KEY_HINT = "A key is stored. Leave empty to keep it.";

export const NOUS_STATUS_COPY = {
  not_configured: "Nous sign-in is not set up yet; use an API key",
  signed_out: "Not signed in",
  pending: "Waiting for sign-in approval…",
  signed_in: "Signed in with Nous",
  expired: "Nous sign-in expired: sign in again",
  minion: "Not signed in; sign in on the overlord",
};

export const MINION_NOUS_COPY = {
  signed_in: "Signed in through the overlord",
  waiting_for_overlord: "Waiting for the overlord",
  expired: "Waiting for the overlord",
  api_key_fallback: "Using the API key",
  signed_out: "Not signed in; sign in on the overlord",
};

/** The overlord's Nous lines in fleet.status degraded[] (core fleetd ops.go fillNous). */
export const NOUS_NOTICE_KINDS = ["nous", "nous_plan"];

/**
 * The overlord's Nous lines (API key fallback, "sign in again", agents stopped, plan limit) from a
 * GET /mission/api/machines body: the overlord row's degraded entries, sign-in line first. Plain text only.
 */
export function nousNoticeLines(body) {
  const rows = Array.isArray(body?.machines) ? body.machines : [];
  const overlord = rows.find((r) => r && typeof r === "object" && r.role === "overlord");
  const degraded = Array.isArray(overlord?.degraded) ? overlord.degraded : [];
  const lines = [];
  for (const what of NOUS_NOTICE_KINDS) {
    for (const d of degraded) {
      if (d && d.what === what && typeof d.detail === "string" && d.detail.trim()) lines.push(d.detail.trim());
    }
  }
  return lines;
}

function safeHttpUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : "";
  } catch {
    return "";
  }
}

function parseExpiryMs(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

// v1.4.0 cu8e (design 6.2; 11b Q4, Q8): the apps the owner chose Always allow for on this machine, each with Ask again.
export const DESKTOP_APPS_TITLE = "Apps Kheira may use on this machine";
export const DESKTOP_APPS_EMPTY = "No app is always allowed. Kheira asks in the mission chat the first time it uses an app.";
export const DESKTOP_APPS_NOTE = "Ask again means Kheira asks you in the chat next time. Using the real mouse and keyboard is asked once per mission and is not listed here.";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function sinceText(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : ` since ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

export const ISOLATION_COPY = {
  on: "Isolation: on - each agent runs in its own locked account",
  off: "Isolation: off - agents run as you",
  unavailable: "Isolation: not available - the admin helper is not installed (install it once with admin to turn this on)",
};

export const ISOLATION_LOSS_LIST = [
  "Your files, browser logins and cookies, and SSH keys",
  "Other agents' work and Kheira's key store and ledger",
  "Anything you are signed in to on this PC",
  "Kheira itself (policy and upgrade files)",
];

export const ISOLATION_PLATFORM_NOTE = "Linux keeps a lighter sandbox; Windows has none yet.";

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
      models: [],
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
    {
      id: "claude",
      label: "Claude Code (subscription)",
      base_url: "https://api.anthropic.com",
      api: "anthropic-messages",
      key_header: "",
      key_scheme: "",
      models: [],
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

// cs1b (cs0 option A2, Overlord only): the plain words the owner sees while signing in to Claude. The page shows
// the link and passes the pasted code on; it keeps neither (docs/v1.3.2/cs0-claude-signin.md, Verdict).
const CLAUDE_LOGIN_URL = "/mission/api/welcome/claude/login";
const CLAUDE_CODE_URL = "/mission/api/welcome/claude/login/code";
const CLAUDE_LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const CLAUDE_NOT_SIGNED_LINE = "Claude is not signed in for Kheira yet. Kheira runs as its own Windows account, so your own Claude sign-in on this PC does not count.";
const CLAUDE_STEP1 = "1. Open this link and sign in with your Claude account: ";
const CLAUDE_STEP2 = "2. Claude shows a code. Copy it and paste it here.";
const CLAUDE_BAD_CODE_LINE = "That code did not work. Codes work once and only for a few minutes. Start again.";
const CLAUDE_TIMED_OUT_LINE = "The sign-in timed out. Start again.";
const CLAUDE_START_FAILED_LINE = "Could not start the Claude sign-in. Try again.";
const CLAUDE_EMPTY_CODE_LINE = "Paste the code Claude showed you.";
const CLAUDE_ASKING_LIST = "Asking Claude Code for its models…";
const CLAUDE_NO_LIST = "Claude Code did not answer with its model list, so no list is shown.";
const CLAUDE_JSON_HEADERS = { Accept: "application/json", "Content-Type": "application/json" };

function claudeDoneLine(plan) {
  const who = typeof plan === "string" && plan.trim() ? `Signed in to Claude (${plan.trim()}).` : "Signed in to Claude.";
  return `${who} Chat, missions and the planner use this sign-in. Kheira does not keep your password or token; Claude Code keeps the sign-in on this PC.`;
}

/**
 * Mount the interactive welcome controller onto root.
 */
/**
 * No Refresh list (the model list
 * loads on open and on provider change); after setup the wizard step nav hides and a plain "Done" goes back to
 * Operation. Keys are still sent only by the Save (Continue) button.
 */
export function mountWelcome(root, opts = {}) {
  const doc = opts.doc ?? root?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const navigate = opts.navigate ?? pageNavigate;
  const nousPollMs = typeof opts.nousPollMs === "number" ? opts.nousPollMs : 2000;
  const setLoginTimer = opts.timers?.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearLoginTimer = opts.timers?.clearTimeout ?? ((h) => globalThis.clearTimeout(h));
  const win = opts.win ?? (typeof window !== "undefined" ? window : null);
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
    modelNote: byId("model-note"),
    effortField: byId("effort-field"),
    effortSelect: byId("reasoning-effort"),
    effortNote: byId("effort-unknown-note"),
    keyInput: byId("ai-key"),
    keyHint: byId("key-hint"),
    keyField: byId("key-field"),
    claudeSection: null,
    claudeCostNote: null,
    claudeStatus: null,
    claudeHint: null,
    claudeRefreshBtn: null,
    nousSection: null,
    nousNotice: null,
    nousModeSubBtn: null,
    nousModeKeyBtn: null,
    nousSubPanel: null,
    nousStatus: null,
    nousPendingBox: null,
    nousUserCode: null,
    nousVerifyLink: null,
    nousSignInBtn: null,
    nousSignOutBtn: null,
    isolationStatus: byId("isolation-status"),
    isolationOnBtn: byId("isolation-on"),
    isolationOffBtn: byId("isolation-off"),
    isolationConfirm: byId("isolation-confirm"),
    isolationConfirmTitle: byId("isolation-confirm-title"),
    isolationLossList: byId("isolation-loss-list"),
    isolationPlatformNote: byId("isolation-platform-note"),
    isolationConfirmOffBtn: byId("isolation-confirm-off"),
    isolationCancelOffBtn: byId("isolation-cancel-off"),
    isolationRestart: byId("isolation-restart"),
    isolationRestartNote: byId("isolation-restart-note"),
    isolationRestartBtn: byId("isolation-restart-btn"),
    appsSection: byId("desktop-apps-section"),
    appsTitle: byId("desktop-apps-title"),
    appsList: byId("desktop-apps-list"),
    appsEmpty: byId("desktop-apps-empty"),
    appsNote: byId("desktop-apps-note"),
    continueBtn: byId("continue-btn"),
    errorLine: byId("welcome-error"),
    flowSlot: byId("flow-slot"),
    headActions: byId("welcome-head-actions"),
    sub: byId("welcome-sub"),
  };

  const state = {
    providers: [],
    selectedProviderId: "",
    selectedModel: "",
    // the model the node runs, as the page opened, and what the note under the picker says when nothing is wrong with it
    savedModel: "",
    listNote: "",
    // models that can reason -> their effort ("" = Default), including what the owner picked on this page
    efforts: {},
    // models in use that the server cannot tell can reason: the choice shows with a note and is not sent
    unknownModels: new Set(),
    // models whose models.toml section already carries the "computer_use" capability
    keySet: false,
    flow: null,
    setupComplete: false,
    submitting: false,
    modelsLoading: false,
    isolation: { state: "unavailable", configured: "auto" },
    isolationRestartNeeded: false,
    role: "overlord",
    nousMode: "subscription",
    nous: {
      state: "signed_out",
      message: "",
      userCode: "",
      verificationUrl: "",
      expiresAtMs: null,
    },
    nousNotices: [],
    claude: {
      state: "",
      line: "",
      hint: "",
      // what the last sign-in attempt told the owner (wrong code, timed out, ...); never the code itself
      notice: "",
    },
  };
  // the sign-in in flight: only flags and a timer, never the link's code or the pasted one
  const login = { active: false, busy: false, timer: null };
  let appsPending = Promise.resolve();
  let modelsPending = Promise.resolve();
  let nousPending = Promise.resolve();
  let claudePending = Promise.resolve();
  let nousPollTimer = null;

  function ensureBackToOperateButton() {
    if (!doc || !dom.form) return null;
    let backLink = byId("back-to-operate-btn");
    if (!backLink) {
      backLink = doc.createElement("a");
      backLink.id = "back-to-operate-btn";
      backLink.className = "btn";
      backLink.href = STEP_URLS.operate;
      backLink.textContent = "Done";
      backLink.title = "Back to Operation";
      if (dom.headActions) {
        dom.headActions.appendChild(backLink);
      } else if (typeof dom.form.insertBefore === "function" && dom.errorLine && dom.errorLine.parentNode === dom.form) {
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
    // The wizard step nav only while setup is not complete; after it the page is "Owner and AI" settings
    if (dom.flowSlot) dom.flowSlot.hidden = state.setupComplete;
    if (dom.sub && state.setupComplete) dom.sub.textContent = "Owner and AI";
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
    renderEffort();
  }

  function renderEffort() {
    if (!dom.effortField || !dom.effortSelect) return;
    const id = currentModelChoice();
    dom.effortField.hidden = !Object.hasOwn(state.efforts, id);
    if (!dom.effortField.hidden) dom.effortSelect.value = state.efforts[id];
    if (dom.effortNote) dom.effortNote.hidden = !state.unknownModels.has(id);
  }

  function markUnknownModel(welcomeData) {
    const id = welcomeData?.reasoning_unknown;
    if (!id) return;
    if (state.role === "minion") {
      delete state.efforts[id];
      return;
    }
    state.unknownModels.add(id);
    state.efforts[id] ??= "";
  }

  function renderKeyHint() {
    if (!dom.keyHint) return;
    dom.keyHint.hidden = !state.keySet;
    dom.keyHint.textContent = state.keySet ? STORED_KEY_HINT : "";
  }

  function stopNousPoll() {
    if (nousPollTimer !== null) {
      clearTimeout(nousPollTimer);
      nousPollTimer = null;
    }
  }

  function scheduleNousPoll() {
    stopNousPoll();
    if (nousPollMs <= 0 || !doFetch) return;
    nousPollTimer = setTimeout(() => {
      nousPollTimer = null;
      void fetchNousStatus();
    }, nousPollMs);
  }

  function ensureNousUi() {
    if (!doc || !dom.form) return;
    if (dom.nousSection) return;
    if (dom.keyInput?.parentNode && dom.keyInput.parentNode !== dom.form) {
      dom.keyField = dom.keyInput.parentNode;
    }

    const section = doc.createElement("div");
    section.id = "nous-auth-section";
    section.className = "field";
    section.hidden = true;

    const label = doc.createElement("label");
    label.textContent = "Nous sign-in";

    const modeSwitch = doc.createElement("div");
    modeSwitch.id = "nous-mode-switch";
    modeSwitch.className = "isolation-switch";
    modeSwitch.setAttribute("role", "group");
    modeSwitch.setAttribute("aria-label", "Nous sign-in method");

    const subBtn = doc.createElement("button");
    subBtn.type = "button";
    subBtn.id = "nous-mode-sub";
    subBtn.className = "btn";
    subBtn.setAttribute("aria-pressed", "true");
    subBtn.textContent = "Nous subscription (sign in)";

    const keyBtn = doc.createElement("button");
    keyBtn.type = "button";
    keyBtn.id = "nous-mode-key";
    keyBtn.className = "btn";
    keyBtn.setAttribute("aria-pressed", "false");
    keyBtn.textContent = "Nous API key";

    modeSwitch.append(subBtn, keyBtn);

    // Plan limit, "sign in again", API key fallback; shown in both modes.
    const notice = doc.createElement("div");
    notice.id = "nous-notice";
    notice.className = "field-hint";
    notice.setAttribute("aria-live", "polite");
    notice.hidden = true;

    const subPanel = doc.createElement("div");
    subPanel.id = "nous-sub-panel";
    subPanel.className = "isolation-confirm";

    const statusLine = doc.createElement("p");
    statusLine.id = "nous-status";
    statusLine.className = "field-hint";
    statusLine.setAttribute("aria-live", "polite");

    const pendingBox = doc.createElement("div");
    pendingBox.id = "nous-pending-box";
    pendingBox.hidden = true;

    const codeLine = doc.createElement("p");
    codeLine.className = "field-hint";
    const codePrefix = doc.createElement("span");
    codePrefix.textContent = "Code: ";
    const userCodeEl = doc.createElement("span");
    userCodeEl.id = "nous-user-code";
    userCodeEl.className = "mono-text";
    codeLine.append(codePrefix, userCodeEl);

    const linkLine = doc.createElement("p");
    linkLine.className = "field-hint";
    const verifyLink = doc.createElement("a");
    verifyLink.id = "nous-verify-link";
    verifyLink.href = "#";
    verifyLink.target = "_blank";
    verifyLink.rel = "noopener noreferrer";
    verifyLink.textContent = "Open Nous sign-in page";
    if (verifyLink.style) {
      verifyLink.style.color = "var(--accent)";
      verifyLink.style.fontWeight = "600";
    }
    linkLine.append(verifyLink);

    pendingBox.append(codeLine, linkLine);

    const signInBtn = doc.createElement("button");
    signInBtn.type = "button";
    signInBtn.id = "nous-signin-btn";
    signInBtn.className = "btn";
    signInBtn.textContent = "Sign in with Nous";

    const signOutBtn = doc.createElement("button");
    signOutBtn.type = "button";
    signOutBtn.id = "nous-signout-btn";
    signOutBtn.className = "btn";
    signOutBtn.hidden = true;
    signOutBtn.textContent = "Sign out";

    subPanel.append(statusLine, pendingBox, signInBtn, signOutBtn);
    section.append(label, modeSwitch, notice, subPanel);

    const anchor = dom.keyField || dom.keyInput || dom.continueBtn || dom.errorLine;
    if (typeof dom.form.insertBefore === "function" && anchor && anchor.parentNode === dom.form) {
      dom.form.insertBefore(section, anchor);
    } else {
      dom.form.appendChild(section);
    }

    dom.nousSection = section;
    dom.nousNotice = notice;
    dom.nousModeSubBtn = subBtn;
    dom.nousModeKeyBtn = keyBtn;
    dom.nousSubPanel = subPanel;
    dom.nousStatus = statusLine;
    dom.nousPendingBox = pendingBox;
    dom.nousUserCode = userCodeEl;
    dom.nousVerifyLink = verifyLink;
    dom.nousSignInBtn = signInBtn;
    dom.nousSignOutBtn = signOutBtn;

    subBtn.addEventListener("click", () => setNousMode("subscription"));
    keyBtn.addEventListener("click", () => setNousMode("api_key"));
    signInBtn.addEventListener("click", () => { void startNousSignIn(); });
    signOutBtn.addEventListener("click", () => { void signOutNous(); });
  }

  function setNousMode(mode) {
    state.nousMode = mode === "api_key" ? "api_key" : "subscription";
    renderNousAuth();
  }

  function renderNousNotices(show) {
    if (!dom.nousNotice || !doc) return;
    const lines = show ? state.nousNotices : [];
    dom.nousNotice.replaceChildren(...lines.map((line) => {
      const p = doc.createElement("p");
      p.textContent = line;
      return p;
    }));
    dom.nousNotice.hidden = lines.length === 0;
  }

  function isNoKeyProvider(p) {
    return Boolean(p && !p.key_header && !p.key_scheme);
  }

  function ensureClaudeUi() {
    if (!doc || !dom.form) return;
    if (dom.claudeSection) return;
    if (!dom.keyField && dom.keyInput?.parentNode && dom.keyInput.parentNode !== dom.form) {
      dom.keyField = dom.keyInput.parentNode;
    }

    const section = doc.createElement("div");
    section.id = "claude-auth-section";
    section.className = "field";
    section.hidden = true;

    const label = doc.createElement("label");
    label.textContent = "Claude Code (subscription)";

    const box = doc.createElement("div");
    box.className = "isolation-confirm";

    const costNote = doc.createElement("p");
    costNote.id = "claude-cost-note";
    costNote.className = "field-hint";
    costNote.textContent = "Claude subscription (no cost tracking)";

    const statusLine = doc.createElement("p");
    statusLine.id = "claude-status";
    statusLine.className = "field-hint";
    statusLine.setAttribute("aria-live", "polite");

    const hintLine = doc.createElement("p");
    hintLine.id = "claude-hint";
    hintLine.className = "field-hint";

    const refreshBtn = doc.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.id = "claude-status-refresh";
    refreshBtn.className = "btn";
    refreshBtn.textContent = "Check status";

    const signinBtn = doc.createElement("button");
    signinBtn.type = "button";
    signinBtn.id = "claude-signin-btn";
    signinBtn.className = "btn pri";
    signinBtn.textContent = "Sign in to Claude";
    signinBtn.hidden = true;

    const steps = doc.createElement("div");
    steps.id = "claude-login-steps";
    steps.hidden = true;
    const step1 = doc.createElement("p");
    step1.id = "claude-step1";
    step1.className = "field-hint";
    const link = doc.createElement("a");
    link.id = "claude-login-link";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    step1.append(CLAUDE_STEP1, link);
    const step2 = doc.createElement("p");
    step2.id = "claude-step2";
    step2.className = "field-hint";
    step2.textContent = CLAUDE_STEP2;
    const codeInput = doc.createElement("input");
    codeInput.id = "claude-code";
    codeInput.type = "text";
    codeInput.value = "";
    codeInput.placeholder = "Paste the code";
    codeInput.setAttribute("aria-label", "Paste the code");
    codeInput.setAttribute("autocomplete", "off");
    codeInput.setAttribute("spellcheck", "false");
    const finishBtn = doc.createElement("button");
    finishBtn.type = "button";
    finishBtn.id = "claude-finish-btn";
    finishBtn.className = "btn pri";
    finishBtn.textContent = "Finish sign-in";
    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.id = "claude-cancel-btn";
    cancelBtn.className = "btn";
    cancelBtn.textContent = "Cancel";
    steps.append(step1, step2, codeInput, finishBtn, cancelBtn);

    box.append(costNote, statusLine, hintLine, refreshBtn, signinBtn, steps);
    section.append(label, box);

    const anchor = dom.keyField || dom.keyInput || dom.continueBtn || dom.errorLine;
    if (typeof dom.form.insertBefore === "function" && anchor && anchor.parentNode === dom.form) {
      dom.form.insertBefore(section, anchor);
    } else {
      dom.form.appendChild(section);
    }

    dom.claudeSection = section;
    dom.claudeCostNote = costNote;
    dom.claudeStatus = statusLine;
    dom.claudeHint = hintLine;
    dom.claudeRefreshBtn = refreshBtn;
    dom.claudeSigninBtn = signinBtn;
    dom.claudeSteps = steps;
    dom.claudeLink = link;
    dom.claudeCodeInput = codeInput;
    dom.claudeFinishBtn = finishBtn;
    dom.claudeCancelBtn = cancelBtn;
    refreshBtn.addEventListener("click", () => { void fetchClaudeStatus(); });
    signinBtn.addEventListener("click", () => { void startClaudeLogin(); });
    finishBtn.addEventListener("click", () => { void finishClaudeLogin(); });
    cancelBtn.addEventListener("click", () => { void cancelClaudeLogin(); });
  }

  function renderClaudeAuth() {
    ensureClaudeUi();
    if (!dom.claudeSection) return;
    const isClaude = isNoKeyProvider(currentProvider());
    dom.claudeSection.hidden = !isClaude;
    if (!isClaude) return;

    if (dom.keyField) dom.keyField.hidden = true;
    if (dom.keyInput) dom.keyInput.hidden = true;
    if (dom.keyHint) dom.keyHint.hidden = true;
    if (dom.claudeCostNote) dom.claudeCostNote.textContent = "Claude subscription (no cost tracking)";
    // Sign-in from this page is the Overlord's only (cs1): a minion page keeps showing Claude Code's own status.
    const canSignIn = state.role !== "minion" && state.claude.state === "not_signed_in";
    const own = canSignIn ? CLAUDE_NOT_SIGNED_LINE : state.claude.line;
    if (dom.claudeStatus) dom.claudeStatus.textContent = state.claude.notice || own || "Checking Claude Code on this machine…";
    // "run claude auth login on this machine" would sign in the wrong Windows account, so it is not shown here
    const hint = canSignIn ? "" : state.claude.hint;
    if (dom.claudeHint) {
      dom.claudeHint.textContent = hint || "";
      dom.claudeHint.hidden = !hint;
    }
    if (dom.claudeSigninBtn) dom.claudeSigninBtn.hidden = !canSignIn || login.active;
    if (dom.claudeSteps) dom.claudeSteps.hidden = !login.active;
    if (dom.claudeFinishBtn) dom.claudeFinishBtn.disabled = login.busy;
    if (dom.claudeCancelBtn) dom.claudeCancelBtn.disabled = login.busy;
  }

  function endClaudeLogin() {
    if (login.timer !== null) clearLoginTimer(login.timer);
    login.timer = null;
    login.active = false;
    if (dom.claudeCodeInput) dom.claudeCodeInput.value = "";
  }

  /** Best effort: tells the node to stop a waiting sign-in. The page cannot do more if this fails. */
  function sendClaudeCancel() {
    if (!doFetch) return Promise.resolve(null);
    return Promise.resolve(doFetch(CLAUDE_LOGIN_URL, { method: "DELETE", headers: { Accept: "application/json" }, keepalive: true })).catch(() => null);
  }

  function startClaudeLogin() {
    const run = (async () => {
      if (!doFetch || login.busy || login.active) return null;
      login.busy = true;
      state.claude.notice = "";
      setButtonLoading(dom.claudeSigninBtn, true);
      try {
        const res = await doFetch(CLAUDE_LOGIN_URL, { method: "POST", headers: CLAUDE_JSON_HEADERS, body: "{}" });
        const data = await readJsonSafe(res);
        if (!res?.ok) {
          state.claude.notice = errorMessage(data, CLAUDE_START_FAILED_LINE);
          return null;
        }
        const url = typeof data?.url === "string" ? data.url : "";
        // only a plain https link is shown as a link: this text comes from another program's output
        if (data?.state !== "waiting_code" || !url.startsWith("https://")) {
          state.claude.notice = CLAUDE_START_FAILED_LINE;
          void sendClaudeCancel();
          return null;
        }
        dom.claudeLink.href = url;
        dom.claudeLink.textContent = url;
        login.active = true;
        login.timer = setLoginTimer(() => { void timeOutClaudeLogin(); }, CLAUDE_LOGIN_TIMEOUT_MS);
        login.timer?.unref?.();
        return data;
      } catch {
        state.claude.notice = CLAUDE_START_FAILED_LINE;
        return null;
      } finally {
        login.busy = false;
        setButtonLoading(dom.claudeSigninBtn, false);
        renderClaudeAuth();
        if (login.active) dom.claudeCodeInput?.focus?.();
      }
    })();
    claudePending = run;
    return run;
  }

  function finishClaudeLogin() {
    const run = (async () => {
      if (!doFetch || login.busy || !login.active) return null;
      const code = (dom.claudeCodeInput?.value ?? "").trim();
      if (!code) {
        state.claude.notice = CLAUDE_EMPTY_CODE_LINE;
        renderClaudeAuth();
        return null;
      }
      // the box is emptied before the request leaves; the code lives only in this request's body
      dom.claudeCodeInput.value = "";
      state.claude.notice = "";
      login.busy = true;
      renderClaudeAuth();
      setButtonLoading(dom.claudeFinishBtn, true);
      try {
        const res = await doFetch(CLAUDE_CODE_URL, { method: "POST", headers: CLAUDE_JSON_HEADERS, body: JSON.stringify({ code }) });
        const data = await readJsonSafe(res);
        if (res?.ok && data?.state === "signed_in") {
          endClaudeLogin();
          state.claude = { state: "ready", line: claudeDoneLine(data?.status?.plan), hint: "", notice: "" };
          return data;
        }
        if (res?.ok) {
          endClaudeLogin();
          state.claude.notice = typeof data?.line === "string" && data.line ? data.line : CLAUDE_BAD_CODE_LINE;
          return data;
        }
        // 400 = the box was not a usable code; the sign-in still waits, so keep the box
        if (res?.status === 400) {
          state.claude.notice = errorMessage(data, CLAUDE_EMPTY_CODE_LINE);
          return null;
        }
        endClaudeLogin();
        state.claude.notice = errorMessage(data, CLAUDE_BAD_CODE_LINE);
        void sendClaudeCancel();
        return null;
      } catch {
        endClaudeLogin();
        state.claude.notice = CLAUDE_BAD_CODE_LINE;
        void sendClaudeCancel();
        return null;
      } finally {
        login.busy = false;
        setButtonLoading(dom.claudeFinishBtn, false);
        renderClaudeAuth();
      }
    })();
    claudePending = run;
    return run;
  }

  /** Cancel button, leaving the page and choosing another provider: stop a waiting sign-in, say nothing if none waits. */
  function cancelClaudeLogin() {
    if (!login.active) return Promise.resolve(null);
    endClaudeLogin();
    state.claude.notice = "";
    renderClaudeAuth();
    const run = sendClaudeCancel();
    claudePending = run;
    return run;
  }

  function timeOutClaudeLogin() {
    if (!login.active) return Promise.resolve(null);
    endClaudeLogin();
    state.claude.notice = CLAUDE_TIMED_OUT_LINE;
    renderClaudeAuth();
    const run = sendClaudeCancel();
    claudePending = run;
    return run;
  }

  function fetchClaudeStatus() {
    const run = (async () => {
      if (!doFetch) return null;
      setButtonLoading(dom.claudeRefreshBtn, true);
      try {
        const res = await doFetch("/mission/api/welcome/claude/status", { headers: { Accept: "application/json" } });
        if (!res?.ok) {
          state.claude = { state: "", line: "Could not check Claude Code status.", hint: "", notice: "" };
          renderClaudeAuth();
          return null;
        }
        const data = await readJsonSafe(res);
        state.claude = {
          state: typeof data?.state === "string" ? data.state : "",
          line: typeof data?.line === "string" ? data.line : "",
          hint: typeof data?.hint === "string" ? data.hint : "",
          notice: "",
        };
        renderClaudeAuth();
        return data;
      } catch {
        state.claude = { state: "", line: "Could not check Claude Code status.", hint: "", notice: "" };
        renderClaudeAuth();
        return null;
      } finally {
        setButtonLoading(dom.claudeRefreshBtn, false);
      }
    })();
    claudePending = run;
    return run;
  }

  function renderNousAuth() {
    ensureNousUi();
    if (!dom.nousSection) return;
    const active = currentProvider();
    const isNous = active?.id === "nous";
    const isNoKey = isNoKeyProvider(active);
    renderNousNotices(isNous && state.role !== "minion");
    if (!isNous) {
      dom.nousSection.hidden = true;
      if (dom.keyField) dom.keyField.hidden = isNoKey;
      if (dom.keyInput) dom.keyInput.hidden = isNoKey;
      if (isNoKey && dom.keyHint) dom.keyHint.hidden = true;
      else renderKeyHint();
      stopNousPoll();
      renderClaudeAuth();
      return;
    }
    renderClaudeAuth();

    dom.nousSection.hidden = false;
    const isSub = state.nousMode === "subscription";
    if (dom.nousModeSubBtn) dom.nousModeSubBtn.setAttribute("aria-pressed", isSub ? "true" : "false");
    if (dom.nousModeKeyBtn) dom.nousModeKeyBtn.setAttribute("aria-pressed", isSub ? "false" : "true");
    if (dom.nousSubPanel) dom.nousSubPanel.hidden = !isSub;

    if (dom.keyField) dom.keyField.hidden = isSub;
    if (dom.keyInput) dom.keyInput.hidden = isSub;
    if (isSub && dom.keyHint) dom.keyHint.hidden = true;
    else if (!isSub) renderKeyHint();

    if (!isSub) {
      stopNousPoll();
      return;
    }

    if (state.role === "minion") {
      const st = state.nous.state;
      const line = state.nous.line || MINION_NOUS_COPY[st] || MINION_NOUS_COPY.signed_out;
      if (dom.nousStatus) dom.nousStatus.textContent = line;
      if (dom.nousPendingBox) dom.nousPendingBox.hidden = true;
      if (dom.nousSignInBtn) {
        dom.nousSignInBtn.hidden = true;
        dom.nousSignInBtn.disabled = true;
      }
      if (dom.nousSignOutBtn) dom.nousSignOutBtn.hidden = true;
      stopNousPoll();
      return;
    }

    const st = state.nous.state;
    if (dom.nousStatus) {
      if (st === "not_configured") dom.nousStatus.textContent = NOUS_STATUS_COPY.not_configured;
      else if (st === "pending") dom.nousStatus.textContent = NOUS_STATUS_COPY.pending;
      else if (st === "signed_in") dom.nousStatus.textContent = NOUS_STATUS_COPY.signed_in;
      else if (st === "expired") dom.nousStatus.textContent = state.nous.message || NOUS_STATUS_COPY.expired;
      else dom.nousStatus.textContent = NOUS_STATUS_COPY.signed_out;
    }

    const safeUrl = safeHttpUrl(state.nous.verificationUrl);
    const showPending = st === "pending" && (Boolean(state.nous.userCode) || Boolean(safeUrl));
    if (dom.nousPendingBox) dom.nousPendingBox.hidden = !showPending;
    if (dom.nousUserCode) dom.nousUserCode.textContent = showPending ? state.nous.userCode : "";
    if (dom.nousVerifyLink) {
      dom.nousVerifyLink.href = safeUrl || "#";
      dom.nousVerifyLink.hidden = !safeUrl;
    }

    if (st === "signed_in") {
      if (dom.nousSignInBtn) dom.nousSignInBtn.hidden = true;
      if (dom.nousSignOutBtn) {
        dom.nousSignOutBtn.hidden = false;
        dom.nousSignOutBtn.disabled = state.submitting;
      }
    } else {
      if (dom.nousSignInBtn) {
        dom.nousSignInBtn.hidden = false;
        dom.nousSignInBtn.disabled = st === "not_configured" || state.submitting;
      }
      if (dom.nousSignOutBtn) dom.nousSignOutBtn.hidden = true;
    }
  }

  function applyNousStatus(data) {
    const st = typeof data?.state === "string" ? data.state : "signed_out";
    state.nous = {
      state: st,
      line: typeof data?.line === "string" ? data.line : "",
      message: typeof data?.message === "string" ? data.message : "",
      userCode: typeof data?.user_code === "string" ? data.user_code : "",
      verificationUrl: typeof data?.verification_url === "string" ? data.verification_url : "",
      expiresAtMs: parseExpiryMs(data?.expires_at),
    };
    renderNousAuth();
    if (st === "pending" && state.role !== "minion" && currentProvider()?.id === "nous" && state.nousMode === "subscription") {
      scheduleNousPoll();
    } else {
      stopNousPoll();
    }
  }

  async function fetchNousNotices() {
    try {
      const res = await doFetch("/mission/api/machines", { headers: { Accept: "application/json" } });
      state.nousNotices = res?.ok ? nousNoticeLines(await readJsonSafe(res)) : [];
    } catch {
      state.nousNotices = [];
    }
  }

  function fetchNousStatus() {
    const run = (async () => {
      if (!doFetch) return null;
      const isMinion = state.role === "minion";
      const notices = isMinion ? Promise.resolve() : fetchNousNotices();
      const showNotices = async () => {
        if (isMinion) return;
        await notices;
        renderNousNotices(currentProvider()?.id === "nous" && state.role !== "minion");
      };
      try {
        if (isMinion) {
          const res = await doFetch("/mission/api/welcome", { headers: { Accept: "application/json" } });
          if (!res?.ok) return null;
          const data = await readJsonSafe(res);
          const nous = data?.nous && typeof data.nous.state === "string"
            ? data.nous
            : { state: "signed_out", line: MINION_NOUS_COPY.signed_out };
          applyNousStatus(nous);
          return nous;
        }
        const res = await doFetch("/ops/setup/nous/status", { headers: { Accept: "application/json" } });
        await notices;
        if (!res?.ok) {
          await showNotices();
          return null;
        }
        const data = await readJsonSafe(res);
        if (data && typeof data.state === "string") {
          applyNousStatus(data);
        }
        return data;
      } catch {
        await showNotices();
        return null;
      }
    })();
    nousPending = run;
    return run;
  }

  function startNousSignIn() {
    const run = (async () => {
      if (!doFetch || state.submitting || state.role === "minion") return false;
      setButtonLoading(dom.nousSignInBtn, true);
      setFeedback(dom.errorLine, "");
      try {
        const res = await doFetch("/ops/setup/nous/start", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: "{}",
        });
        const data = await readJsonSafe(res);
        if (!res.ok) {
          setFeedback(dom.errorLine, errorMessage(data, `Nous sign-in failed (${res.status})`), "err");
          return false;
        }
        applyNousStatus({
          state: "pending",
          user_code: data?.user_code || "",
          verification_url: data?.verification_url || "",
          expires_at: data?.expires_at || "",
        });
        return true;
      } catch (err) {
        setFeedback(dom.errorLine, `Nous sign-in failed: ${err?.message ?? err}`, "err");
        return false;
      } finally {
        setButtonLoading(dom.nousSignInBtn, false);
        renderNousAuth();
      }
    })();
    nousPending = run;
    return run;
  }

  function signOutNous() {
    const run = (async () => {
      if (!doFetch || state.submitting || state.role === "minion") return false;
      setButtonLoading(dom.nousSignOutBtn, true);
      setFeedback(dom.errorLine, "");
      try {
        const res = await doFetch("/ops/setup/nous/signout", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: "{}",
        });
        const data = await readJsonSafe(res);
        if (!res.ok) {
          setFeedback(dom.errorLine, errorMessage(data, `Nous sign-out failed (${res.status})`), "err");
          return false;
        }
        applyNousStatus({ state: data?.state || "signed_out" });
        return true;
      } catch (err) {
        setFeedback(dom.errorLine, `Nous sign-out failed: ${err?.message ?? err}`, "err");
        return false;
      } finally {
        setButtonLoading(dom.nousSignOutBtn, false);
        renderNousAuth();
      }
    })();
    nousPending = run;
    return run;
  }

  function renderIsolation() {
    const iso = state.isolation || { state: "unavailable", configured: "auto" };
    const st = iso.state === "on" || iso.state === "off" ? iso.state : "unavailable";
    if (dom.isolationStatus) {
      dom.isolationStatus.textContent = ISOLATION_COPY[st];
    }
    if (dom.isolationOnBtn) {
      dom.isolationOnBtn.disabled = st === "unavailable";
      dom.isolationOnBtn.setAttribute("aria-pressed", st === "on" ? "true" : "false");
    }
    if (dom.isolationOffBtn) {
      dom.isolationOffBtn.setAttribute("aria-pressed", st !== "on" ? "true" : "false");
    }
    if (dom.isolationLossList && doc && (!dom.isolationLossList.children || dom.isolationLossList.children.length === 0)) {
      const items = ISOLATION_LOSS_LIST.map((text) => {
        const li = doc.createElement("li");
        li.textContent = text;
        return li;
      });
      dom.isolationLossList.replaceChildren(...items);
    }
    if (dom.isolationConfirmTitle) {
      dom.isolationConfirmTitle.textContent = "Turn off isolation? Agents will run as you and can reach:";
    }
    if (dom.isolationPlatformNote) {
      dom.isolationPlatformNote.textContent = ISOLATION_PLATFORM_NOTE;
    }
    if (dom.isolationRestart) {
      dom.isolationRestart.hidden = !state.isolationRestartNeeded;
    }
    if (dom.isolationRestartNote && state.isolationRestartNeeded) {
      dom.isolationRestartNote.textContent = "Saved. Restart Kheira for this change to take effect.";
    }
  }

  // The Always apps of this machine. The section shows only in settings mode and only while the node answers 200 (a node with no
  // desktop answers 404). Nothing here adds an app: Always is only given in the mission chat's ask.
  function hideDesktopApps() {
    if (dom.appsSection) dom.appsSection.hidden = true;
    dom.appsList?.replaceChildren();
  }

  function renderDesktopApps(apps) {
    if (!dom.appsSection || !doc) return;
    if (dom.appsTitle) dom.appsTitle.textContent = DESKTOP_APPS_TITLE;
    if (dom.appsNote) dom.appsNote.textContent = DESKTOP_APPS_NOTE;
    const rows = apps.map((app) => {
      const li = doc.createElement("li");
      const name = doc.createElement("span");
      name.className = "desktop-app-name";
      name.textContent = String(app.name || "This app");
      const since = doc.createElement("span");
      since.className = "desktop-app-since";
      since.textContent = ` (always allowed${sinceText(app.since)})`;
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "btn";
      btn.textContent = "Ask again";
      btn.addEventListener("click", () => {
        void forgetDesktopApp(app.app_id);
      });
      li.append(name, since, btn);
      return li;
    });
    dom.appsList?.replaceChildren(...rows);
    if (dom.appsEmpty) {
      dom.appsEmpty.textContent = DESKTOP_APPS_EMPTY;
      dom.appsEmpty.hidden = rows.length > 0;
    }
    dom.appsSection.hidden = false;
  }

  async function loadDesktopApps() {
    if (!doFetch || !state.setupComplete || !dom.appsSection) return hideDesktopApps();
    try {
      const res = await doFetch("/mission/api/desktop/apps", { headers: { Accept: "application/json" } });
      const data = res?.ok ? await readJsonSafe(res) : null;
      if (!data || !Array.isArray(data.apps)) return hideDesktopApps();
      renderDesktopApps(data.apps);
    } catch {
      hideDesktopApps();
    }
  }

  // Ask again: one press forgets that one app (no confirm step: Kheira just asks again in the chat). The answer is the new list.
  function forgetDesktopApp(appId) {
    const run = (async () => {
      try {
        const res = await doFetch("/mission/api/desktop/apps/forget", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ app_id: appId }),
        });
        const data = await readJsonSafe(res);
        if (res.ok && Array.isArray(data?.apps)) {
          renderDesktopApps(data.apps);
          return true;
        }
        setFeedback(dom.errorLine, errorMessage(data, "Kheira could not do that. Try again."), "err");
      } catch (err) {
        setFeedback(dom.errorLine, `Kheira could not do that: ${err?.message ?? err}`, "err");
      }
      await loadDesktopApps(); // what the machine really holds now
      return false;
    })();
    appsPending = run;
    return run;
  }

  function showIsolationConfirm(show) {
    if (dom.isolationConfirm) dom.isolationConfirm.hidden = !show;
  }

  async function saveIsolation(mode) {
    if (!doFetch || state.submitting) return false;
    const btn = mode === "off" ? dom.isolationConfirmOffBtn : dom.isolationOnBtn;
    state.submitting = true;
    setButtonLoading(btn, true);
    pageLoader.start();
    try {
      const res = await doFetch("/mission/api/welcome/isolation", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ mode }),
      });
      const data = await readJsonSafe(res);
      if (!res.ok) {
        setFeedback(dom.errorLine, errorMessage(data, `Isolation save failed (${res.status})`), "err");
        return false;
      }
      state.isolation = {
        state: data?.state || state.isolation.state,
        configured: data?.configured || mode,
      };
      state.isolationRestartNeeded = Boolean(data?.restart_required ?? true);
      showIsolationConfirm(false);
      renderIsolation();
      setFeedback(dom.errorLine, "Isolation setting saved.", "ok");
      return true;
    } catch (err) {
      setFeedback(dom.errorLine, `Isolation save failed: ${err?.message ?? err}`, "err");
      return false;
    } finally {
      state.submitting = false;
      pageLoader.stop();
      setButtonLoading(btn, false);
    }
  }

  async function restartTrellis() {
    if (!doFetch || state.submitting) return false;
    state.submitting = true;
    setButtonLoading(dom.isolationRestartBtn, true);
    pageLoader.start();
    if (dom.isolationRestartNote) dom.isolationRestartNote.textContent = "Restarting Kheira…";
    try {
      const res = await doFetch("/ops/restart", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ target: "all" }),
      });
      const data = await readJsonSafe(res);
      if (!res.ok) {
        setFeedback(dom.errorLine, errorMessage(data, `Restart failed (${res.status})`), "err");
        return false;
      }
      const back = await waitForReconnect({ fetch: doFetch, ...(opts.restartWait ?? {}) });
      if (back) {
        state.isolationRestartNeeded = false;
        await load();
        setFeedback(dom.errorLine, "Kheira restarted.", "ok");
      } else if (dom.isolationRestartNote) {
        dom.isolationRestartNote.textContent = "Restart requested. Reload this page in a moment.";
      }
      return true;
    } catch (err) {
      setFeedback(dom.errorLine, `Restart failed: ${err?.message ?? err}`, "err");
      return false;
    } finally {
      state.submitting = false;
      pageLoader.stop();
      setButtonLoading(dom.isolationRestartBtn, false);
    }
  }

  function onProviderChange(nextId) {
    state.selectedProviderId = nextId;
    const active = currentProvider();
    if (dom.baseUrlLine) dom.baseUrlLine.textContent = active?.base_url || "";
    renderModels("");
    renderNousAuth();
    setFeedback(dom.errorLine, "");
    loadModels(false);
    if (!isNoKeyProvider(active)) void cancelClaudeLogin();
    if (nextId === "nous") {
      void fetchNousStatus();
    } else if (isNoKeyProvider(active)) {
      void fetchClaudeStatus();
    }
  }

  function onModelChange(nextVal) {
    state.selectedModel = nextVal;
    if (dom.modelOther) {
      const showOther = nextVal === OTHER_MODEL_VALUE;
      dom.modelOther.hidden = !showOther;
      if (!showOther) dom.modelOther.value = "";
    }
    renderEffort();
    renderListNote();
    setFeedback(dom.errorLine, "");
  }

  /** cu17b: a saved Claude model that Claude Code does not list stays the choice; the note asks the owner to choose again. */
  function renderListNote() {
    if (!dom.modelNote) return;
    const provider = currentProvider();
    const keep = currentModelChoice();
    const gone = provider?.id === "claude" && provider.models.length > 0 && keep && keep === state.savedModel && !provider.models.some((m) => m.id === keep);
    dom.modelNote.textContent = gone ? `${keep} is no longer in Claude's list; choose again` : state.listNote;
  }

  function currentModelChoice() {
    if (state.selectedModel === OTHER_MODEL_VALUE) return String(dom.modelOther?.value || "").trim();
    return state.selectedModel || "";
  }

  /** The full live model list of the provider (cached on the node; refresh=true asks the node to refetch). */
  function loadModels(refresh) {
    const run = (async () => {
      const provider = currentProvider();
      if (!doFetch || !provider) return;
      const id = provider.id;
      if (id === "claude") {
        state.listNote = CLAUDE_ASKING_LIST;
        renderListNote();
      }
      let data = null;
      try {
        const res = await doFetch(`/mission/api/welcome/models?provider=${encodeURIComponent(id)}${refresh ? "&refresh=1" : ""}`, { headers: { Accept: "application/json" } });
        if (res?.ok) data = await readJsonSafe(res);
      } catch {
        data = null;
      }
      if (state.selectedProviderId !== id) return; // the owner moved on to another provider meanwhile
      const keep = currentModelChoice();
      const none = !data || !Array.isArray(data.models) || data.models.length === 0;
      if (none && id === "claude") {
        state.providers = state.providers.map((p) => (p.id === id ? { ...p, models: [] } : p));
        renderModels(keep);
        state.listNote = (typeof data?.message === "string" && data.message) || CLAUDE_NO_LIST;
        renderListNote();
        return;
      }
      if (none) {
        state.listNote = provider.models?.length
          ? "Could not load the live model list. Showing the built-in list."
          : `There is no model list for ${provider.label || id}. Type the model id.`;
        renderListNote();
        return;
      }
      const models = data.models.filter((m) => m && typeof m.id === "string" && m.id);
      state.providers = state.providers.map((p) => (p.id === id ? { ...p, models } : p));
      for (const m of models) {
        if (m.reasoning !== true) continue;
        state.unknownModels.delete(m.id);
        state.efforts[m.id] ??= "";
      }
      const isLiveList = data.source === "live" || data.source === "cache";
      let selected = keep;
      let staleWarning = "";
      let mappedNote = "";
      if (id !== "claude" && isLiveList && keep && !models.some((m) => m.id === keep)) {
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
      if (mappedNote) state.listNote = mappedNote;
      else if (msg) state.listNote = msg;
      else if (data.source === "builtin") state.listNote = "Showing the built-in list.";
      else state.listNote = `${models.length} models from ${provider.label || id}${data.fetched_at ? `, updated ${data.fetched_at}` : ""}.`;
      renderListNote();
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
    state.efforts = { ...welcomeData?.reasoning_efforts };
    state.savedModel = welcomeData?.model || "";
    markUnknownModel(welcomeData);
    const savedProvider = welcomeData?.provider || "";
    const hasSaved = Boolean(savedProvider) && state.providers.some((p) => p.id === savedProvider);
    state.selectedProviderId = hasSaved ? savedProvider : state.providers[0]?.id || "";

    if (dom.nameInput && welcomeData?.name) {
      dom.nameInput.value = welcomeData.name;
    }
    if (dom.keyInput) {
      dom.keyInput.value = "";
    }

    if (welcomeData?.isolation && typeof welcomeData.isolation === "object") {
      state.isolation = {
        state: welcomeData.isolation.state || "unavailable",
        configured: welcomeData.isolation.configured || "auto",
      };
    } else {
      state.isolation = { state: "unavailable", configured: "auto" };
    }

    renderProviders();
    renderModels(welcomeData?.model || "");
    renderKeyHint();
    renderIsolation();
    renderNousAuth();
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
      state.role = state.flow?.role || welcomeData?.role || "overlord";

      applyWelcomeData(welcomeData, false);
      syncSettingsMode();
      appsPending = loadDesktopApps(); // runs beside the model and sign-in loads below
      if (currentProvider()?.id === "nous") {
        let nousData = null;
        if (state.role === "minion") {
          nousData = welcomeData?.nous && typeof welcomeData.nous.state === "string"
            ? welcomeData.nous
            : { state: "signed_out", line: MINION_NOUS_COPY.signed_out };
          applyNousStatus(nousData);
        } else {
          nousData = await fetchNousStatus();
        }
        if (state.role === "minion") {
          const st = nousData?.state;
          if (st === "signed_in" || st === "waiting_for_overlord" || st === "expired" || st === "api_key_fallback") {
            state.nousMode = "subscription";
          } else if (state.keySet) {
            state.nousMode = "api_key";
          } else {
            state.nousMode = "subscription";
          }
        } else {
          if (nousData?.state === "signed_in" || nousData?.state === "pending") {
            state.nousMode = "subscription";
          } else if (state.keySet) {
            state.nousMode = "api_key";
          } else {
            state.nousMode = "subscription";
          }
        }
        renderNousAuth();
      }
      loadModels(false);
      if (isNoKeyProvider(currentProvider())) {
        void fetchClaudeStatus();
      }
      await appsPending;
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

    const noKey = isNoKeyProvider(preset);
    const rawKey = noKey ? "" : String(dom.keyInput?.value || "").trim();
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
        body: JSON.stringify({ name, provider: preset.id, model, ...(Object.hasOwn(state.efforts, model) && !state.unknownModels.has(model) ? { reasoning_effort: state.efforts[model] } : {}) }),
      });
      const welcomeData = await readJsonSafe(welcomeRes);
      if (!welcomeRes.ok) {
        setFeedback(dom.errorLine, errorMessage(welcomeData, `Welcome save failed (${welcomeRes.status})`), "err");
        return false;
      }

      if (state.setupComplete) {
        markUnknownModel(welcomeData);
        renderEffort();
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
  dom.modelOther?.addEventListener("input", () => {
    renderEffort();
  });
  dom.effortSelect?.addEventListener("change", () => {
    state.efforts[currentModelChoice()] = dom.effortSelect.value;
  });
  if (dom.isolationOnBtn) {
    dom.isolationOnBtn.addEventListener("click", () => {
      showIsolationConfirm(false);
      void saveIsolation("on");
    });
  }
  if (dom.isolationOffBtn) {
    dom.isolationOffBtn.addEventListener("click", () => {
      showIsolationConfirm(true);
    });
  }
  if (dom.isolationConfirmOffBtn) {
    dom.isolationConfirmOffBtn.addEventListener("click", () => {
      void saveIsolation("off");
    });
  }
  if (dom.isolationCancelOffBtn) {
    dom.isolationCancelOffBtn.addEventListener("click", () => {
      showIsolationConfirm(false);
    });
  }
  if (dom.isolationRestartBtn) {
    dom.isolationRestartBtn.addEventListener("click", () => {
      void restartTrellis();
    });
  }
  if (dom.form) {
    dom.form.addEventListener("submit", (ev) => {
      ev?.preventDefault?.();
      void submit();
    });
  }

  // leaving the page ends a waiting Claude sign-in on the node (it would otherwise run its full 10 minutes)
  win?.addEventListener?.("pagehide", () => { void cancelClaudeLogin(); });

  const ready = load();

  return {
    ready,
    submit,
    saveIsolation,
    restartTrellis,
    onProviderChange,
    onModelChange,
    setNousMode,
    modelsReady: () => modelsPending,
    desktopAppsReady: () => appsPending,
    forgetDesktopApp,
    nousReady: () => nousPending,
    claudeReady: () => claudePending,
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
