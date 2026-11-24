// Tab shell and tab registry for the /mission/ page and the canvas side panels (T109, E36-S04).
// Specification references:
// - specs/009-missions/spec.md design decision 6 "Tabs": registerTab({id, label, surfaces, order, render}), surfaces
//   page, overlord_panel, minion_panel; render once on first open; hidden tabs keep their DOM; open tab in #tab=
// - Cheng 2026-11-23: "for the main page and side panel, have tabs so that we can extent with other features"
//
// The shell knows no tab by name: features and plugins (E33 / ADR-008) only call registerTab / replaceTab.
// All text goes in through textContent.

export const SURFACES = ["page", "overlord_panel", "minion_panel"];
export const TAB_ID = /^[a-z][a-z0-9-]{1,31}$/;

function validate(def) {
  if (!def || typeof def !== "object") throw new TypeError("tab definition must be an object");
  if (typeof def.id !== "string" || !TAB_ID.test(def.id)) throw new TypeError(`bad tab id ${JSON.stringify(def.id)}`);
  if (typeof def.label !== "string" || def.label.trim() === "") throw new TypeError(`tab ${def.id}: label is required`);
  if (!Array.isArray(def.surfaces) || def.surfaces.length === 0) throw new TypeError(`tab ${def.id}: surfaces must be a non-empty list`);
  for (const s of def.surfaces) if (!SURFACES.includes(s)) throw new TypeError(`tab ${def.id}: unknown surface ${JSON.stringify(s)}`);
  if (typeof def.order !== "number" || !Number.isFinite(def.order)) throw new TypeError(`tab ${def.id}: order must be a number`);
  if (typeof def.render !== "function") throw new TypeError(`tab ${def.id}: render must be a function`);
}

function hashTab(loc) {
  const m = /(?:^#|&)tab=([a-z][a-z0-9-]{1,31})(?:&|$)/.exec(loc?.hash ?? "");
  return m ? m[1] : null;
}

/** A separate registry (tests, or an isolated surface). The module exports one shared default registry. */
export function createTabRegistry() {
  const defs = new Map();

  function registerTab(def) {
    validate(def);
    if (defs.has(def.id)) throw new Error(`tab ${def.id} is already registered`);
    defs.set(def.id, { id: def.id, label: def.label, surfaces: [...def.surfaces], order: def.order, render: def.render });
  }

  /** Swap the render of an existing tab (the one allowed overwrite). */
  function replaceTab(def) {
    const cur = def && defs.get(def.id);
    if (!cur) throw new Error(`tab ${def?.id} is not registered`);
    if (typeof def.render !== "function") throw new TypeError(`tab ${def.id}: render must be a function`);
    cur.render = def.render;
  }

  /** Tabs of a surface: by order, ties by id. */
  function tabsFor(surface) {
    return [...defs.values()]
      .filter((d) => d.surfaces.includes(surface))
      .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /**
   * Build the tab strip for `surface` inside el. ctx = {missionId, minionId?, api}; ctx.surface is set here.
   * opts = {location?} (defaults to window.location). Returns {open(id), current(), ids}.
   */
  function mountTabs(el, surface, ctx = {}, opts = {}) {
    if (!SURFACES.includes(surface)) throw new TypeError(`unknown surface ${JSON.stringify(surface)}`);
    const doc = el.ownerDocument;
    const loc = opts.location ?? (typeof window !== "undefined" ? window.location : { hash: "" });
    const tctx = { ...ctx, surface };
    const tabs = tabsFor(surface);
    const strip = doc.createElement("nav");
    strip.className = "tabs-strip";
    strip.setAttribute("role", "tablist");
    const panels = doc.createElement("div");
    panels.className = "tabs-panels";
    const state = new Map(); // id -> {button, panel, renderedWith}
    let open = null;

    for (const t of tabs) {
      const b = doc.createElement("button");
      b.type = "button";
      b.className = "tabs-btn";
      b.textContent = t.label;
      b.dataset.tab = t.id;
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", "false");
      b.setAttribute("aria-controls", `tab-${t.id}`);
      b.addEventListener("click", () => show(t.id));
      const p = doc.createElement("section");
      p.className = "tabs-panel";
      p.id = `tab-${t.id}`;
      p.dataset.tab = t.id;
      p.setAttribute("role", "tabpanel");
      p.hidden = true;
      strip.append(b);
      panels.append(p);
      state.set(t.id, { button: b, panel: p, renderedWith: null });
    }
    el.append(strip, panels);

    function fail(panel, err) {
      const e = doc.createElement("p");
      e.className = "tabs-error";
      e.textContent = `This tab failed: ${err?.message ?? String(err)}`;
      panel.replaceChildren(e);
    }

    function renderOnce(id) {
      const st = state.get(id);
      const def = defs.get(id);
      if (!st || !def || st.renderedWith === def.render) return;
      if (st.renderedWith !== null) st.panel.replaceChildren(); // replaceTab after a render: draw the new one
      st.renderedWith = def.render;
      try {
        const r = def.render(st.panel, tctx);
        if (r && typeof r.then === "function") r.then(undefined, (err) => fail(st.panel, err));
      } catch (err) {
        fail(st.panel, err);
      }
    }

    function show(id) {
      if (!state.has(id)) return false;
      for (const [k, st] of state) {
        const on = k === id;
        st.panel.hidden = !on;
        st.button.classList.toggle("active", on);
        st.button.setAttribute("aria-selected", on ? "true" : "false");
      }
      open = id;
      renderOnce(id);
      if (hashTab(loc) !== id) loc.hash = `#tab=${id}`;
      return true;
    }

    const first = hashTab(loc);
    if (tabs.length > 0) show(first && state.has(first) ? first : tabs[0].id);
    if (!opts.location && typeof window !== "undefined") {
      window.addEventListener("hashchange", () => {
        const h = hashTab(loc);
        if (h && h !== open) show(h);
      });
    }
    return { open: show, current: () => open, ids: tabs.map((t) => t.id) };
  }

  return { registerTab, replaceTab, tabsFor, mountTabs };
}

const shared = createTabRegistry();
export const registerTab = shared.registerTab;
export const replaceTab = shared.replaceTab;
export const tabsFor = shared.tabsFor;
export const mountTabs = shared.mountTabs;
