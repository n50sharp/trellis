// Minion "Join the overlord" page (/mission/static/join.html), served by the minion's own loopback page server.
// Reads GET /mission/api/join and /mission/api/flow, saves the pasted line with POST /mission/api/join, and
// POST /mission/api/flow/finish once the minion has joined. All text goes in through textContent.

const TEXT = {
  none: "Not joined yet. Paste the join line from your overlord's Team page below.",
  pending: "Waiting for the overlord. Run the join line on this machine; this page updates when it is approved.",
  joined: "Joined. This machine is connected and the overlord can hand it tasks.",
};
const LABEL = { none: "Not joined", pending: "Waiting", joined: "Joined" };

export function joinStateText(state, overlord) {
  const s = state in TEXT ? state : "none";
  if (s === "joined" && overlord) return `Joined to ${overlord}. The overlord can hand this machine tasks.`;
  return TEXT[s];
}

function errorMessage(data, fallback) {
  return data?.error?.message || data?.message || fallback;
}

async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function defaultNavigate(url) {
  if (typeof globalThis.location === "undefined") return;
  if (typeof globalThis.location.assign === "function") globalThis.location.assign(url);
  else globalThis.location.href = url;
}

/** Mount the join controller; opts = { doc, fetch, navigate, pollMs }. pollMs 0 turns the refresh timer off. */
export function mountJoin(opts = {}) {
  const doc = opts.doc ?? (typeof document !== "undefined" ? document : null);
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const navigate = opts.navigate ?? defaultNavigate;
  const byId = (id) => doc?.getElementById?.(id) ?? null;
  const dom = {
    overlord: byId("overlord-name"),
    state: byId("join-state"),
    stateText: byId("join-state-text"),
    form: byId("join-form"),
    line: byId("join-line"),
    save: byId("join-save"),
    saved: byId("join-saved"),
    error: byId("join-error"),
    finish: byId("finish-btn"),
    back: byId("back-link"),
  };
  const view = { state: "none", overlord: "", setupComplete: false, line: "" };
  let busy = false;

  const feedback = (msg, kind = "") => {
    if (!dom.error) return;
    dom.error.textContent = msg;
    dom.error.className = kind ? `feedback-line ${kind}` : "feedback-line";
  };

  function paint() {
    const joined = view.state === "joined";
    if (dom.overlord) dom.overlord.textContent = view.overlord || "Not known yet";
    if (dom.state) {
      dom.state.textContent = LABEL[view.state] ?? LABEL.none;
      dom.state.className = `status-pill state-${view.state}`;
      dom.state.dataset.state = view.state;
    }
    if (dom.stateText) dom.stateText.textContent = joinStateText(view.state, view.overlord);
    if (dom.form) dom.form.hidden = joined;
    if (dom.saved) {
      dom.saved.hidden = !(view.line && !joined);
      dom.saved.textContent = view.line ? `Saved join line: ${view.line}` : "";
    }
    if (dom.finish) {
      dom.finish.disabled = !joined || busy;
      dom.finish.hidden = view.setupComplete;
    }
    if (dom.back) dom.back.hidden = !view.setupComplete;
  }

  async function load() {
    if (!doFetch) return;
    try {
      const [joinRes, flowRes] = await Promise.all([
        doFetch("/mission/api/join", { headers: { Accept: "application/json" } }),
        doFetch("/mission/api/flow", { headers: { Accept: "application/json" } }),
      ]);
      const join = joinRes?.ok ? await readJson(joinRes) : null;
      const flow = flowRes?.ok ? await readJson(flowRes) : null;
      if (join) {
        view.state = join.state in LABEL ? join.state : "none";
        view.overlord = typeof join.overlord === "string" ? join.overlord : "";
        view.line = typeof join.line === "string" ? join.line : "";
      }
      if (flow) view.setupComplete = flow.setup_complete === true;
      paint();
    } catch {
      /* the page keeps what it shows; the next refresh tries again */
    }
  }

  async function saveLine() {
    const line = String(dom.line?.value ?? "").trim();
    if (!line) {
      feedback("Paste the join line from the overlord's Team page.", "err");
      return false;
    }
    busy = true;
    if (dom.save) dom.save.disabled = true;
    feedback("Saving…");
    try {
      const res = await doFetch("/mission/api/join", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ line }),
      });
      const data = await readJson(res);
      if (!res.ok) {
        feedback(errorMessage(data, `Could not save the join line (${res.status})`), "err");
        return false;
      }
      if (dom.line) dom.line.value = "";
      feedback("");
      await load();
      return true;
    } catch (err) {
      feedback(`Could not save the join line: ${err?.message ?? err}`, "err");
      return false;
    } finally {
      busy = false;
      if (dom.save) dom.save.disabled = false;
      paint();
    }
  }

  async function finish() {
    if (view.state !== "joined" || busy) return false;
    busy = true;
    paint();
    try {
      const res = await doFetch("/mission/api/flow/finish", { method: "POST", headers: { Accept: "application/json" } });
      const data = await readJson(res);
      if (!res.ok) {
        feedback(errorMessage(data, `Could not finish setup (${res.status})`), "err");
        return false;
      }
      feedback("");
      navigate("/mission/static/operate.html");
      return true;
    } catch (err) {
      feedback(`Could not finish setup: ${err?.message ?? err}`, "err");
      return false;
    } finally {
      busy = false;
      paint();
    }
  }

  dom.form?.addEventListener("submit", (ev) => {
    ev?.preventDefault?.();
    void saveLine();
  });
  dom.finish?.addEventListener("click", () => void finish());

  paint();
  const ready = load();
  // Until joined, keep asking: the owner runs the line in a terminal and expects this page to notice.
  const pollMs = opts.pollMs ?? 3000;
  let timer = null;
  if (pollMs > 0 && typeof setInterval === "function") {
    timer = setInterval(() => {
      if (view.state !== "joined") void load();
    }, pollMs);
    timer.unref?.();
  }

  return {
    ready,
    refresh: load,
    saveLine,
    finish,
    state: () => ({ ...view }),
    close() {
      if (timer) clearInterval(timer);
    },
  };
}

if (typeof document !== "undefined" && document.getElementById("join-root")) {
  import("./flow-nav.mjs")
    .then((m) => m.mountFlowNav(document.getElementById("flow-slot"), { current: "join" }))
    .catch(() => {});
  mountJoin();
}
