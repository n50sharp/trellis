// Shared loading indicator for Trellis pages (R41).
// Plain ES module, no build step. Uses textContent only; never writes HTML strings.

function ensureCss(doc) {
  if (!doc?.head || typeof doc.createElement !== "function") return;
  if (doc.querySelector?.('link[data-trellis-loading-css="1"]')) return;
  const href = import.meta?.url ? new URL("./loading.css", import.meta.url).href : "/mission/static/loading.css";
  if (!href.startsWith("http:") && !href.startsWith("https:") && !href.startsWith("/")) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.setAttribute("data-trellis-loading-css", "1");
  doc.head.append(link);
}

/** Toggle a spinner + disabled + aria-busy state on a button element. */
export function setButtonLoading(btn, loading) {
  if (!btn) return;
  const doc = btn.ownerDocument;
  if (doc) ensureCss(doc);

  const isLoading = Boolean(loading);
  if (isLoading) {
    btn.disabled = true;
    btn.classList?.add?.("is-loading");
    btn.setAttribute?.("aria-busy", "true");
    if (doc && !btn.querySelector?.(".trellis-spinner")) {
      const spin = doc.createElement("span");
      spin.className = "trellis-spinner";
      spin.setAttribute("aria-hidden", "true");
      if (typeof btn.prepend === "function") {
        btn.prepend(spin);
      } else if (typeof btn.insertBefore === "function") {
        btn.insertBefore(spin, btn.firstChild ?? null);
      } else {
        btn.append?.(spin);
      }
    }
  } else {
    btn.disabled = false;
    btn.classList?.remove?.("is-loading");
    if (typeof btn.removeAttribute === "function") btn.removeAttribute("aria-busy");
    else btn.setAttribute?.("aria-busy", "false");
    const spin = btn.querySelector?.(".trellis-spinner");
    spin?.remove?.();
  }
}

const sharedByDoc = new WeakMap();

/** Create a reference-counted top progress bar for page loads, refreshes, and saves. */
export function createPageLoader(doc, host) {
  if (!doc || typeof doc.createElement !== "function") {
    return {
      start() {},
      stop() {},
      track: async (fn) => fn(),
      isLoading: () => false,
      destroy() {},
    };
  }
  ensureCss(doc);

  const target = host ?? doc.body ?? doc.documentElement;
  let state = sharedByDoc.get(doc);
  if (!state) {
    state = { bar: null, totalCount: 0, loaders: new Set() };
    sharedByDoc.set(doc, state);
  }

  function ensureBar() {
    if (state.bar && state.bar.parentNode) return state.bar;
    let bar = doc.querySelector?.(".trellis-progress-bar") ?? null;
    if (!bar && target) {
      bar = doc.createElement("div");
      bar.className = "trellis-progress-bar";
      bar.setAttribute("role", "progressbar");
      bar.setAttribute("aria-label", "Loading");
      bar.hidden = state.totalCount === 0;
      const fill = doc.createElement("div");
      fill.className = "trellis-progress-fill";
      bar.append(fill);
      if (typeof target.prepend === "function") {
        target.prepend(bar);
      } else {
        target.append?.(bar);
      }
    }
    state.bar = bar;
    return bar;
  }

  ensureBar();

  const token = Symbol("pageLoader");
  state.loaders.add(token);
  let localCount = 0;
  let destroyed = false;

  function sync() {
    const active = state.totalCount > 0;
    if (state.bar) state.bar.hidden = !active;
    if (doc.body) {
      if (active) doc.body.setAttribute?.("aria-busy", "true");
      else if (typeof doc.body.removeAttribute === "function") doc.body.removeAttribute("aria-busy");
      else doc.body.setAttribute?.("aria-busy", "false");
    }
  }

  function start() {
    if (destroyed) return;
    ensureBar();
    localCount += 1;
    state.totalCount += 1;
    sync();
  }

  function stop() {
    if (destroyed || localCount === 0) return;
    localCount -= 1;
    state.totalCount = Math.max(0, state.totalCount - 1);
    sync();
  }

  async function track(fn) {
    start();
    try {
      return await fn();
    } finally {
      stop();
    }
  }

  return {
    start,
    stop,
    track,
    isLoading: () => localCount > 0,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (localCount > 0) {
        state.totalCount = Math.max(0, state.totalCount - localCount);
        localCount = 0;
      }
      state.loaders.delete(token);
      sync();
      if (state.loaders.size === 0) {
        state.bar?.remove?.();
        state.bar = null;
        sharedByDoc.delete(doc);
      }
    },
  };
}

/** Run an async operation while showing button loading + optional page loader. */
export async function withButtonLoading(btn, fn, pageLoader = null) {
  setButtonLoading(btn, true);
  pageLoader?.start?.();
  try {
    return await fn();
  } finally {
    pageLoader?.stop?.();
    setButtonLoading(btn, false);
  }
}

const DEFAULT_SLOW_TEXT = "Connecting... Trellis is slow to answer";

/** Show or hide a small status note when the server is slow to answer. */
export function setSlowNote(doc, show, opts = {}) {
  if (!doc || typeof doc.createElement !== "function") return null;
  const target = opts.host ?? doc.body ?? doc.documentElement;
  if (!target) return null;
  let note = doc.querySelector?.(".trellis-slow-note") ?? target.querySelector?.(".trellis-slow-note") ?? null;
  if (!note) {
    if (!show) return null;
    note = doc.createElement("div");
    note.className = "trellis-slow-note";
    note.setAttribute("role", "status");
    note.setAttribute("aria-live", "polite");
    if (note.style) {
      note.style.position = "fixed";
      note.style.top = "8px";
      note.style.right = "12px";
      note.style.zIndex = "2001";
      note.style.padding = "4px 10px";
      note.style.borderRadius = "999px";
      note.style.fontSize = "12px";
      note.style.background = "rgba(24, 20, 18, 0.9)";
      note.style.color = "#f2b45e";
      note.style.border = "1px solid rgba(242, 180, 94, 0.35)";
      note.style.pointerEvents = "none";
    }
    if (typeof target.prepend === "function") target.prepend(note);
    else target.append?.(note);
  }
  const active = Boolean(show);
  note.hidden = !active;
  note.textContent = active ? (opts.text || DEFAULT_SLOW_TEXT) : "";
  return note;
}
