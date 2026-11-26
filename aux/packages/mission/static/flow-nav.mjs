// Flow bar (spec 015 design decision 1): four steps Welcome, Mission, Team, Operate, filled from GET /mission/api/flow.
// Card T216: a minion shows Welcome, Join, Operate. Once setup is complete the bar is hidden on operate.html
// (the Operation page has its own menu); on the settings pages it stays as a map.
export const MINION_STEPS = [
  { key: "welcome", label: "Welcome", href: "/mission/static/welcome.html" },
  { key: "join", label: "Join", href: "/mission/static/join.html" },
  { key: "operate", label: "Operate", href: "/mission/static/operate.html" },
];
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
    join: flow?.join?.state === "joined",
    operate: flow?.setup_complete === true,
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
  let links = {};
  let steps = FLOW_STEPS;
  const build = (list) => {
    steps = list;
    links = {};
    if (typeof nav.replaceChildren === "function") nav.replaceChildren();
    else nav.children.length = 0;
    list.forEach((s, i) => {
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
    out.links = links;
  };
  const out = { nav, links, ready: Promise.resolve() };
  build(FLOW_STEPS);
  el.appendChild(nav);

  const paint = (flow) => {
    if (flow.role === "minion" && steps !== MINION_STEPS) build(MINION_STEPS);
    // after Finish the Operation page has its own menu: no setup bar there
    nav.hidden = flow.setup_complete === true && current === "operate";
    const done = stepsDone(flow);
    for (const s of steps) {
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
  out.ready = ready;
  return out;
}
