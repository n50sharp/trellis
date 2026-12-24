// Flow bar of a minion: Welcome -> Join -> Operation (no Mission or Team step). Same mountFlowNav(el, {current})
// contract as static/flow-nav.mjs, which the minion page server replaces with this file under the same URL
// (aux-node/src/minion_pages.ts) until the shared bar reads `role` from GET /mission/api/flow.
export const FLOW_STEPS = [
  { key: "welcome", label: "Welcome", href: "/mission/static/welcome.html" },
  { key: "join", label: "Join", href: "/mission/static/join.html" },
  { key: "operate", label: "Operation", href: "/mission/static/operate.html" },
];

export function stepsDone(flow) {
  return {
    welcome: !!flow?.welcome_done,
    join: flow?.join?.state === "joined",
    operate: flow?.setup_complete === true,
  };
}

/** Mount the bar into el; never throws, and renders without a flow answer. */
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
        .then((flow) => {
          if (flow) paint(flow);
        })
        .catch(() => {})
    : Promise.resolve();
  return { nav, links, ready };
}
