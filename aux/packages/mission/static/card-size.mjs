// R43: Maximize / minimize controls for Main Canvas, Terminal, and Canvas 2 (Agent Chat stays fixed).
// Plain ES module, no build step. Session-only (never shared across screens); moves/resizes via CSS classes
// so iframes are never removed/re-appended and never reload.

const CARD_DEFS = [
  { id: "main", title: "Main Canvas" },
  { id: "terminal", title: "Terminal" },
  { id: "second", title: "Canvas 2" },
];

function createSvgIcon(doc, kind) {
  const mk = (tag) =>
    typeof doc.createElementNS === "function"
      ? doc.createElementNS("http://www.w3.org/2000/svg", tag)
      : doc.createElement(tag);
  const svg = mk("svg");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  if (kind === "minimize") {
    const line = mk("line");
    line.setAttribute("x1", "5");
    line.setAttribute("y1", "19");
    line.setAttribute("x2", "19");
    line.setAttribute("y2", "19");
    svg.append(line);
  } else if (kind === "restore") {
    const rect = mk("rect");
    rect.setAttribute("x", "7");
    rect.setAttribute("y", "4");
    rect.setAttribute("width", "13");
    rect.setAttribute("height", "13");
    rect.setAttribute("rx", "2");
    const path = mk("path");
    path.setAttribute("d", "M4 9v10a1 1 0 0 0 1 1h10");
    svg.append(rect, path);
  } else {
    // maximize
    const rect = mk("rect");
    rect.setAttribute("x", "4");
    rect.setAttribute("y", "4");
    rect.setAttribute("width", "16");
    rect.setAttribute("height", "16");
    rect.setAttribute("rx", "2");
    svg.append(rect);
  }
  return svg;
}

function makeButton(doc, cls, label, kind) {
  const btn = doc.createElement("button");
  btn.type = "button";
  btn.className = cls;
  btn.setAttribute("aria-label", label);
  btn.setAttribute("title", label);
  btn.title = label;
  btn.append(createSvgIcon(doc, kind));
  return btn;
}

function toggleClass(el, name, on) {
  if (!el?.classList) return;
  if (on) el.classList.add(name);
  else el.classList.remove(name);
}

/**
 * Mount maximize/minimize controls for Main Canvas, Terminal, and Canvas 2.
 * @param {Document} doc
 * @param {object} opts
 */
export function mountCardSize(doc, opts = {}) {
  const leftEl = opts.leftEl ?? null;
  const bottomEl = opts.bottomEl ?? null;
  const stripEl = opts.stripEl ?? null;
  const cardsInput = opts.cards ?? {};

  const state = {
    maximized: null,
    minimized: new Set(),
  };

  const controls = new Map();

  for (const def of CARD_DEFS) {
    const cfg = cardsInput[def.id];
    if (!cfg?.panel) continue;

    const actions = cfg.slot ?? doc.createElement("span");
    actions.className = actions.className ? `${actions.className}`.includes("card-size-actions") ? actions.className : `${actions.className} card-size-actions` : "card-size-actions";

    const minBtn = makeButton(doc, "card-size-btn card-size-minimize", `Minimize ${def.title}`, "minimize");
    minBtn.dataset.cardId = def.id;
    minBtn.dataset.cardAction = "minimize";

    const maxBtn = makeButton(doc, "card-size-btn card-size-maximize", `Maximize ${def.title}`, "maximize");
    maxBtn.dataset.cardId = def.id;
    maxBtn.dataset.cardAction = "maximize";
    maxBtn.setAttribute("aria-pressed", "false");

    actions.replaceChildren(minBtn, maxBtn);
    controls.set(def.id, { def, panel: cfg.panel, actions, minBtn, maxBtn });
  }

  function renderStrip() {
    if (!stripEl) return;
    const chips = [];
    for (const def of CARD_DEFS) {
      if (!controls.has(def.id)) continue;
      if (!state.minimized.has(def.id)) continue;
      const chip = doc.createElement("button");
      chip.type = "button";
      chip.className = "card-size-chip";
      chip.dataset.cardId = def.id;
      chip.dataset.cardAction = "restore";
      const label = `Restore ${def.title}`;
      chip.setAttribute("aria-label", label);
      chip.setAttribute("title", label);
      chip.title = label;
      chip.append(createSvgIcon(doc, "restore"));
      const text = doc.createElement("span");
      text.textContent = def.title;
      chip.append(text);
      chip.addEventListener("click", () => restoreCard(def.id));
      chips.push(chip);
    }
    stripEl.replaceChildren(...chips);
    stripEl.hidden = chips.length === 0;
  }

  function syncDom() {
    const hasMax = state.maximized !== null && controls.has(state.maximized);
    let visibleBottomCount = 0;
    let visibleCount = 0;

    for (const [id, entry] of controls.entries()) {
      const isMin = state.minimized.has(id);
      const isMax = hasMax && state.maximized === id;

      entry.panel.hidden = isMin;
      toggleClass(entry.panel, "is-minimized", isMin);
      toggleClass(entry.panel, "is-maximized", isMax);

      if (!isMin) {
        visibleCount++;
        if (id === "terminal" || id === "second") visibleBottomCount++;
      }

      const maxLabel = isMax ? `Restore ${entry.def.title}` : `Maximize ${entry.def.title}`;
      entry.maxBtn.setAttribute("aria-label", maxLabel);
      entry.maxBtn.setAttribute("title", maxLabel);
      entry.maxBtn.title = maxLabel;
      entry.maxBtn.setAttribute("aria-pressed", isMax ? "true" : "false");
      entry.maxBtn.replaceChildren(createSvgIcon(doc, isMax ? "restore" : "maximize"));
      entry.minBtn.hidden = isMax;
    }

    if (bottomEl) {
      const bottomHidden = visibleBottomCount === 0;
      bottomEl.hidden = bottomHidden;
      toggleClass(bottomEl, "is-hidden", bottomHidden);
      toggleClass(bottomEl, "single-visible", visibleBottomCount === 1);
    }

    const hasMin = state.minimized.size > 0;
    const mainHidden = state.minimized.has("main");
    if (leftEl) {
      toggleClass(leftEl, "has-maximized", hasMax);
      toggleClass(leftEl, "has-minimized", !hasMax && (mainHidden || visibleBottomCount === 0));
      toggleClass(leftEl, "has-strip", !hasMax && hasMin && !mainHidden && visibleBottomCount > 0);
      toggleClass(leftEl, "all-minimized", visibleCount === 0);
    }

    renderStrip();
  }

  function maximize(id) {
    if (!controls.has(id)) return;
    if (state.maximized === id) {
      restoreLayout();
      return;
    }
    state.maximized = id;
    state.minimized.clear();
    for (const otherId of controls.keys()) {
      if (otherId !== id) state.minimized.add(otherId);
    }
    syncDom();
  }

  function minimize(id) {
    if (!controls.has(id)) return;
    if (state.maximized === id) {
      state.maximized = null;
    }
    state.minimized.add(id);
    syncDom();
  }

  function restoreCard(id) {
    if (!controls.has(id)) return;
    if (state.maximized !== null) {
      restoreLayout();
      return;
    }
    state.minimized.delete(id);
    syncDom();
  }

  function restoreLayout() {
    state.maximized = null;
    state.minimized.clear();
    syncDom();
  }

  const cleanups = [];
  for (const [id, entry] of controls.entries()) {
    const onMin = () => minimize(id);
    const onMax = () => maximize(id);
    entry.minBtn.addEventListener("click", onMin);
    entry.maxBtn.addEventListener("click", onMax);
    cleanups.push(() => {
      entry.minBtn.removeEventListener?.("click", onMin);
      entry.maxBtn.removeEventListener?.("click", onMax);
    });
  }

  syncDom();

  return {
    terminalActions: controls.get("terminal")?.actions ?? null,
    maximize,
    minimize,
    restoreCard,
    restoreLayout,
    getState: () => ({
      maximized: state.maximized,
      minimized: [...state.minimized],
    }),
    destroy() {
      for (const fn of cleanups) fn();
      stripEl?.replaceChildren?.();
    },
  };
}
