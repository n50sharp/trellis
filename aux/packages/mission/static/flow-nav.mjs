// Flow bar (spec 015 design decision 1): four steps Welcome, Mission, Team, Operate, filled from GET /mission/api/flow.
export const FLOW_STEPS = [
  { key: "welcome", label: "Welcome", href: "/mission/static/welcome.html" },
  { key: "mission", label: "Mission", href: "/mission/static/mission-setup.html" },
  { key: "team", label: "Team", href: "/mission/static/team.html" },
  { key: "operate", label: "Operate", href: "/mission/static/operate.html" },
];

export function stepsDone(flow) {
  return {
    welcome: !!flow?.welcome_done,
    mission: flow?.mission_id != null,
    team: (flow?.team?.joined ?? 0) >= 1,
    operate: false,
  };
}

/** Mount the bar into el; current is one of the four step keys. Never throws; the bar renders without a flow answer. */
export function mountFlowNav(el, opts = {}) {
  if (!el) return null;
  const doc = opts.doc ?? el.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  if (!doc) return null;
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const current = opts.current ?? "";
  if (opts.css !== false && doc.head && typeof doc.head.appendChild === "function" && !doc.getElementById?.("flow-nav-css")) {
    const link = doc.createElement("link");
    link.id = "flow-nav-css";
    link.rel = "stylesheet";
    link.href = "/mission/static/flow-nav.css";
    doc.head.appendChild(link);
  }
  const nav = doc.createElement("nav");
  nav.className = "flow-nav";
  nav.setAttribute("aria-label", "Setup flow");
  const links = {};
  FLOW_STEPS.forEach((s, i) => {
    const a = doc.createElement("a");
    a.className = "flow-step";
    a.href = s.href;
    a.textContent = `${i + 1}. ${s.label}`;
    a.dataset.step = s.key;
    if (s.key === current) {
      a.classList.add("current");
      a.setAttribute("aria-current", "step");
    }
    links[s.key] = a;
    nav.appendChild(a);
  });
  el.appendChild(nav);

  const paint = (flow) => {
    const done = stepsDone(flow);
    for (const s of FLOW_STEPS) {
      const a = links[s.key];
      a.classList.toggle("done", done[s.key]);
      a.classList.toggle("todo", !done[s.key] && s.key !== current);
    }
  };
  const ready = doFetch
    ? Promise.resolve()
        .then(() => doFetch("/mission/api/flow", { headers: { Accept: "application/json" } }))
        .then((r) => (r && r.ok ? r.json() : null))
        .then((flow) => { if (flow) paint(flow); })
        .catch(() => {})
    : Promise.resolve();
  return { nav, links, ready };
}
