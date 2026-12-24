// The Operation page's side drawer (#ops-drawer: the mission's board and its tabs Alerts, Audit, Findings, Rules;
// spec 015 scenario 4; v1.2.0 N32 took it out of mountOperate). createDrawerController({ doc, api, state, feed, location,
// closeMenu, tabFetch, tabES }) opens and closes it and mounts its tabs for the shown mission. All DOM text uses textContent.

import { renderAudit } from "./audit-tab.mjs";
import { renderRules } from "./rules-tab.mjs";
import { renderFindings, renderFindingsList } from "./tabs-findings.mjs";
import { createTabRegistry } from "./tabs.mjs";

/** The Alerts tab: the mission chat's alert messages. */
export function renderAlertsTab(el, ctx = {}) {
  const doc = el.ownerDocument;
  const wrap = doc.createElement("div");
  wrap.className = "alerts-panel";
  const head = doc.createElement("div");
  head.className = "panel-header";
  const h2 = doc.createElement("h2");
  h2.textContent = "Alerts";
  const countPill = doc.createElement("span");
  countPill.className = "count-pill";
  countPill.textContent = "0";
  head.append(h2, countPill);
  const listEl = doc.createElement("div");
  listEl.className = "alerts-list";
  wrap.append(head, listEl);
  el.replaceChildren(wrap);

  const show = (alerts) => {
    countPill.textContent = String(alerts.length);
    renderFindingsList(listEl, alerts, { doc, emptyText: "No alerts yet." });
  };
  async function refresh() {
    if (!ctx.missionId || !ctx.fetch) return show([]);
    try {
      const res = await ctx.fetch(`${ctx.apiBase}/${encodeURIComponent(ctx.missionId)}/chat`, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const msgs = Array.isArray(data) ? data : (Array.isArray(data?.messages) ? data.messages : []);
      show(msgs.filter((m) => m?.type === "alert"));
    } catch {
      show([]);
    }
  }

  void refresh();
  return { refresh };
}

/** deps: api { base }, state (mountOperate's), feed (the page feed), location, closeMenu, tabFetch() / tabES() (sample mode aware). */
export function createDrawerController({ doc, api, state, feed, location, closeMenu, tabFetch, tabES }) {
  const $ = (id) => doc.getElementById(id);
  const el = { drawer: $("ops-drawer"), toggle: $("drawer-toggle-btn"), close: $("drawer-close-btn"), menuBtn: $("menu-drawer-btn"), tabs: $("ops-tabs") };
  let tabs = null;

  function setOpen(open) {
    state.drawerOpen = Boolean(open);
    if (el.drawer) {
      el.drawer.hidden = !state.drawerOpen;
      el.drawer.setAttribute("aria-hidden", state.drawerOpen ? "false" : "true");
    }
    el.toggle?.setAttribute("aria-expanded", state.drawerOpen ? "true" : "false");
  }

  /** The tabs follow the shown mission: mounted again on every mission switch. */
  function mountTabs() {
    if (!el.tabs) return;
    el.tabs.textContent = "";
    const reg = createTabRegistry();
    reg.registerTab({ id: "alerts", label: "Alerts", surfaces: ["page"], order: 20, render: renderAlertsTab });
    reg.registerTab({ id: "audit", label: "Audit", surfaces: ["page"], order: 30, render: renderAudit });
    reg.registerTab({ id: "findings", label: "Findings", surfaces: ["page"], order: 40, render: renderFindings });
    reg.registerTab({ id: "rules", label: "Rules", surfaces: ["page"], order: 50, render: renderRules });
    tabs = reg.mountTabs(
      el.tabs,
      "page",
      { missionId: state.selectedId, board: state.board, api: { base: api.base }, apiBase: api.base, fetch: tabFetch(), EventSource: tabES(), feed },
      { location },
    );
  }

  setOpen(false);
  el.toggle?.addEventListener("click", () => setOpen(!state.drawerOpen));
  el.menuBtn?.addEventListener("click", () => {
    closeMenu();
    setOpen(!state.drawerOpen);
  });
  el.close?.addEventListener("click", () => setOpen(false));

  return { setOpen, mountTabs, tabs: () => tabs };
}
