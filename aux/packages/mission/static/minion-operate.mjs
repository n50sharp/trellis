// Minion Operation page (served as /mission/static/operate.html on a minion): the tasks assigned to this machine
// with their state, plus the Agent Chat. No plan board, team or fleet controls. Menu: Settings (Owner and AI, Join)
// and Reset setup (POST /mission/api/flow/reset {"confirm":"reset"}, the same API as the overlord).
// All text goes in through textContent.

const STATE_LABEL = { queued: "Waiting", running: "Working", done: "Done", blocked: "Blocked" };
const LINK_LABEL = { none: "Not joined", pending: "Waiting", joined: "Joined" };

export function taskStateLabel(state) {
  return STATE_LABEL[state] ?? "Waiting";
}

function node(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null && text !== "") e.textContent = String(text);
  return e;
}

function defaultNavigate(url) {
  if (typeof globalThis.location === "undefined") return;
  if (typeof globalThis.location.assign === "function") globalThis.location.assign(url);
  else globalThis.location.href = url;
}

/** opts = { doc, fetch, navigate, mountAssist, pollMs }. pollMs 0 turns the refresh timer off. */
export function mountMinionOperate(opts = {}) {
  const doc = opts.doc ?? (typeof document !== "undefined" ? document : null);
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const navigate = opts.navigate ?? defaultNavigate;
  const byId = (id) => doc?.getElementById?.(id) ?? null;
  const dom = {
    linkState: byId("link-state"),
    login: byId("owner-login"),
    feedback: byId("operate-feedback"),
    menuBtn: byId("menu-btn"),
    menu: byId("menu"),
    resetBtn: byId("reset-btn"),
    list: byId("tasks-list"),
    empty: byId("tasks-empty"),
    count: byId("tasks-count"),
    assistSlot: byId("assist-slot"),
    dialog: byId("reset-dialog"),
    dialogError: byId("reset-error"),
    cancel: byId("reset-cancel"),
    confirm: byId("reset-confirm"),
  };
  let tasks = [];
  let resetting = false;

  const feedback = (el, msg, kind = "") => {
    if (!el) return;
    el.textContent = msg;
    el.className = kind ? `feedback-line ${kind}` : "feedback-line";
  };

  function paintTasks() {
    if (dom.count) dom.count.textContent = String(tasks.length);
    if (dom.empty) dom.empty.hidden = tasks.length > 0;
    if (!dom.list) return;
    const items = tasks.map((t) => {
      const li = node(doc, "li", "task-card");
      li.dataset.taskId = t.task_id;
      li.append(node(doc, "p", "task-title", t.title || t.task_id));
      const pill = node(doc, "span", `status-pill state-${t.state}`, taskStateLabel(t.state));
      pill.dataset.state = t.state;
      li.append(pill);
      const meta = [t.mission_id ? `mission ${t.mission_id}` : "", t.assigned_at ? `assigned ${t.assigned_at}` : "", t.task_id]
        .filter(Boolean)
        .join(" · ");
      li.append(node(doc, "p", "task-meta", meta));
      return li;
    });
    dom.list.replaceChildren(...items);
  }

  async function loadTasks() {
    if (!doFetch) return;
    try {
      const res = await doFetch("/mission/api/minion/tasks", { headers: { Accept: "application/json" } });
      if (!res?.ok) return;
      const data = await res.json();
      tasks = Array.isArray(data?.tasks) ? data.tasks : [];
      paintTasks();
    } catch {
      /* keep the list on screen; the next refresh tries again */
    }
  }

  async function loadFlow() {
    if (!doFetch) return;
    try {
      const res = await doFetch("/mission/api/flow", { headers: { Accept: "application/json" } });
      if (!res?.ok) return;
      const flow = await res.json();
      const state = flow?.join?.state in LINK_LABEL ? flow.join.state : "none";
      if (dom.linkState) {
        dom.linkState.textContent = state === "joined" && flow.join.overlord ? `Joined · ${flow.join.overlord}` : LINK_LABEL[state];
        dom.linkState.className = `status-pill state-${state}`;
        dom.linkState.dataset.state = state;
      }
      if (dom.login) dom.login.textContent = flow?.login || "—";
    } catch {
      /* the badge keeps its last text */
    }
  }

  function setMenu(open) {
    if (dom.menu) dom.menu.hidden = !open;
    dom.menuBtn?.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function setDialog(open) {
    if (dom.dialog) dom.dialog.hidden = !open;
    if (open) feedback(dom.dialogError, "");
    if (open) setMenu(false);
  }

  async function reset() {
    if (resetting) return false;
    resetting = true;
    if (dom.confirm) dom.confirm.disabled = true;
    try {
      const res = await doFetch("/mission/api/flow/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ confirm: "reset" }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        feedback(dom.dialogError, data?.error?.message || `Reset failed (${res.status})`, "err");
        return false;
      }
      navigate("/mission/");
      return true;
    } catch (err) {
      feedback(dom.dialogError, `Reset failed: ${err?.message ?? err}`, "err");
      return false;
    } finally {
      resetting = false;
      if (dom.confirm) dom.confirm.disabled = false;
    }
  }

  dom.menuBtn?.addEventListener("click", () => setMenu(dom.menu ? dom.menu.hidden : false));
  dom.resetBtn?.addEventListener("click", () => setDialog(true));
  dom.cancel?.addEventListener("click", () => setDialog(false));
  dom.confirm?.addEventListener("click", () => void reset());

  // Agent Chat: the shared panel, a fixed box with its input at the bottom.
  let assistHandle = null;
  const mountAssistFn = opts.mountAssist;
  if (dom.assistSlot && mountAssistFn) {
    assistHandle = mountAssistFn(dom.assistSlot, { screen: "operate", apiBase: "/mission/api", fetch: doFetch ?? undefined });
  }

  paintTasks();
  const ready = Promise.all([loadTasks(), loadFlow()]).then(() => {});
  const pollMs = opts.pollMs ?? 3000;
  let timer = null;
  if (pollMs > 0 && typeof setInterval === "function") {
    timer = setInterval(() => {
      void loadTasks();
      void loadFlow();
    }, pollMs);
    timer.unref?.();
  }

  return {
    ready,
    refresh: () => Promise.all([loadTasks(), loadFlow()]).then(() => {}),
    reset,
    state: () => ({ tasks: tasks.slice(), resetting }),
    close() {
      if (timer) clearInterval(timer);
      assistHandle?.close?.();
    },
  };
}

if (typeof document !== "undefined" && document.getElementById("operate-root")) {
  import("./flow-nav.mjs")
    .then((m) => m.mountFlowNav(document.getElementById("flow-slot"), { current: "operate" }))
    .catch(() => {});
  import("./assist-panel.mjs")
    .then((m) => mountMinionOperate({ mountAssist: m.mountAssist }))
    .catch(() => mountMinionOperate({}));
}
