// R56: Trellis startup / loading screen (design A, war-room map table).
// Plain ES module, no build step. Uses textContent only; never writes HTML strings.

export const STARTUP_STORAGE_KEY = "trellis.startup.shown";

const MIN_DISPLAY_MS = 1500;
const MAX_DISPLAY_MS = 5000;
const FADE_DURATION_MS = 600;

function formatBetaVersion(raw) {
  if (typeof raw !== "string") return "beta";
  const trimmed = raw.trim().replace(/^v(?=\d)/i, "");
  return trimmed ? `beta v${trimmed}` : "beta";
}

function extractOnlineMachines(data) {
  if (!data || !Array.isArray(data.machines)) return [];
  const names = [];
  for (const m of data.machines) {
    if (!m || m.online !== true) continue;
    const label = typeof m.host === "string" && m.host.trim()
      ? m.host.trim()
      : typeof m.name === "string" && m.name.trim()
        ? m.name.trim()
        : typeof m.node_id === "string" && m.node_id.trim()
          ? m.node_id.trim()
          : "";
    if (label && !names.includes(label)) names.push(label);
  }
  return names;
}

function extractJoinedTeamMachines(data) {
  if (!data || typeof data !== "object") return [];
  const names = [];
  if (data.overlord && typeof data.overlord.name === "string" && data.overlord.name.trim()) {
    names.push(data.overlord.name.trim());
  }
  if (Array.isArray(data.members)) {
    for (const m of data.members) {
      if (!m || m.state !== "joined") continue;
      const label = typeof m.name === "string" && m.name.trim() ? m.name.trim() : "";
      if (label && !names.includes(label)) names.push(label);
    }
  }
  return names;
}

function ensureCss(doc) {
  if (!doc?.head || typeof doc.createElement !== "function") return;
  if (doc.querySelector?.('link[href*="startup.css"]')) return;
  const href = import.meta?.url ? new URL("./startup.css", import.meta.url).href : "/mission/static/startup.css";
  if (!href.startsWith("http:") && !href.startsWith("https:") && !href.startsWith("/")) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  doc.head.append(link);
}

/**
 * Mount the full-screen startup overlay once per browser session.
 * Returns a controller handle, or null when already shown in this session.
 */
export function initStartupScreen(opts = {}) {
  const doc = opts.doc ?? (typeof document !== "undefined" ? document : null);
  const win = opts.win ?? (typeof window !== "undefined" ? window : null);
  if (!doc || typeof doc.createElement !== "function") return null;

  let storage = opts.storage;
  if (storage === undefined) {
    try {
      storage = win?.sessionStorage ?? (typeof sessionStorage !== "undefined" ? sessionStorage : null);
    } catch {
      storage = null;
    }
  }

  try {
    if (storage?.getItem?.(STARTUP_STORAGE_KEY) === "1") {
      return null;
    }
    storage?.setItem?.(STARTUP_STORAGE_KEY, "1");
  } catch {
    // Proceed without persistence if sessionStorage is blocked.
  }

  const fetchFn = opts.fetchFn ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const timers = opts.timers ?? {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
  };

  ensureCss(doc);

  const reducedMotion = Boolean(
    win?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches,
  );

  const stage = doc.createElement("div");
  stage.className = reducedMotion ? "startup-stage is-reduced-motion" : "startup-stage";
  stage.setAttribute("aria-label", "Trellis starting up");

  const art = doc.createElement("div");
  art.className = "startup-art";
  art.setAttribute("role", "img");
  art.setAttribute(
    "aria-label",
    "A commander leans over a glowing map table while field commanders work at terminals at its sides, lit in ember orange light.",
  );

  const scrim = doc.createElement("div");
  scrim.className = "startup-scrim";

  const panel = doc.createElement("main");
  panel.className = "startup-panel";

  const title = doc.createElement("h1");
  title.textContent = "Trellis";

  const tag = doc.createElement("p");
  tag.className = "startup-tag";
  tag.textContent = "Your agents, one view.";

  const verEl = doc.createElement("p");
  verEl.className = "startup-ver";
  verEl.textContent = "beta";

  const loadBox = doc.createElement("div");
  loadBox.className = "startup-load";

  const bar = doc.createElement("div");
  bar.className = "startup-bar";

  const fill = doc.createElement("div");
  fill.className = "startup-fill";
  bar.append(fill);

  const statusEl = doc.createElement("p");
  statusEl.className = "startup-status";
  statusEl.setAttribute("role", "status");
  statusEl.setAttribute("aria-live", "polite");
  statusEl.textContent = "Starting...";

  loadBox.append(bar, statusEl);
  panel.append(title, tag, verEl, loadBox);
  stage.append(art, scrim, panel);

  const mountTarget = doc.body ?? doc.documentElement;
  mountTarget?.append?.(stage);

  const startMs = timers.now();
  let ready = false;
  let fading = false;
  let removed = false;
  let minTimerId = null;
  let capTimerId = null;
  let fadeTimerId = null;
  let fillTimerId = null;

  const originalFetch = win && typeof win.fetch === "function" ? win.fetch : null;
  let restoredFetch = false;

  function restoreFetch() {
    if (originalFetch && win && !restoredFetch) {
      restoredFetch = true;
      win.fetch = originalFetch;
    }
  }

  function removeNow() {
    if (removed) return;
    removed = true;
    if (minTimerId !== null) timers.clearTimeout(minTimerId);
    if (capTimerId !== null) timers.clearTimeout(capTimerId);
    if (fadeTimerId !== null) timers.clearTimeout(fadeTimerId);
    if (fillTimerId !== null) timers.clearTimeout(fillTimerId);
    win?.removeEventListener?.("keydown", onKeyDown);
    win?.removeEventListener?.("trellis:ready", onReadyEvent);
    doc?.removeEventListener?.("trellis:ready", onReadyEvent);
    restoreFetch();
    stage.remove?.();
  }

  function beginFade() {
    if (removed || fading) return;
    fading = true;
    if (!ready) {
      statusEl.textContent = "Ready";
    }
    if (!reducedMotion && fill.style) {
      fill.style.transform = "scaleX(1)";
    }
    if (reducedMotion) {
      removeNow();
      return;
    }
    stage.classList?.add?.("is-fading");
    fadeTimerId = timers.setTimeout(removeNow, FADE_DURATION_MS);
  }

  function markReady() {
    if (removed || ready) return;
    ready = true;
    statusEl.textContent = "Ready";
    if (!reducedMotion && fill.style) {
      fill.style.transform = "scaleX(1)";
    }
    const elapsed = Math.max(0, timers.now() - startMs);
    const remaining = MIN_DISPLAY_MS - elapsed;
    if (remaining <= 0) {
      beginFade();
    } else if (minTimerId === null) {
      minTimerId = timers.setTimeout(beginFade, remaining);
    }
  }

  function onClick() {
    removeNow();
  }

  function onKeyDown(ev) {
    if (ev?.key === "Escape") {
      removeNow();
    }
  }

  function onReadyEvent() {
    markReady();
  }

  stage.addEventListener?.("click", onClick);
  win?.addEventListener?.("keydown", onKeyDown);
  win?.addEventListener?.("trellis:ready", onReadyEvent);
  doc?.addEventListener?.("trellis:ready", onReadyEvent);

  if (originalFetch && opts.observeFetch !== false) {
    win.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input?.url ?? "";
      try {
        return await originalFetch(input, init);
      } finally {
        if (
          !removed &&
          url.includes("/mission/api/") &&
          !url.endsWith("/mission/api/version") &&
          !url.endsWith("/mission/api/machines") &&
          !url.endsWith("/mission/api/team")
        ) {
          markReady();
        }
      }
    };
  }

  if (!reducedMotion) {
    fillTimerId = timers.setTimeout(() => {
      if (!removed && !ready && fill.style) {
        fill.style.transform = "scaleX(0.45)";
      }
    }, 20);
  }

  capTimerId = timers.setTimeout(beginFade, MAX_DISPLAY_MS);

  async function loadMetadata() {
    if (!fetchFn || removed) return;
    statusEl.textContent = "Connecting machines...";

    const versionPromise = fetchFn("/mission/api/version", { headers: { Accept: "application/json" } })
      .then(async (res) => {
        if (!res || !res.ok) return;
        const data = await res.json();
        if (!removed && data && typeof data.version === "string" && data.version.trim()) {
          verEl.textContent = formatBetaVersion(data.version);
        }
      })
      .catch(() => {});

    const machinesPromise = fetchFn("/mission/api/machines", { headers: { Accept: "application/json" } })
      .then(async (res) => {
        if (res && res.ok) {
          const data = await res.json();
          return extractOnlineMachines(data);
        }
        const teamRes = await fetchFn("/mission/api/team", { headers: { Accept: "application/json" } }).catch(() => null);
        if (teamRes && teamRes.ok) {
          const teamData = await teamRes.json();
          return extractJoinedTeamMachines(teamData);
        }
        return [];
      })
      .then((names) => {
        if (removed || names.length === 0) return;
        const machinesEl = doc.createElement("p");
        machinesEl.className = "startup-machines";
        machinesEl.textContent = `Machines: ${names.join(", ")}`;
        stage.append(machinesEl);
      })
      .catch(() => {});

    await Promise.all([versionPromise, machinesPromise]);
    if (!removed && !ready) {
      statusEl.textContent = "Loading agents...";
      if (!reducedMotion && fill.style) {
        fill.style.transform = "scaleX(0.75)";
      }
    }
  }

  void loadMetadata();

  return {
    markReady,
    skip: removeNow,
    destroy: removeNow,
  };
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  initStartupScreen();
}
