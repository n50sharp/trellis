// R78 (v0.11.1): the goal check, right beside the mission picker on the Operation page.
// Specification: CHANGELOG rows R78/D45/D48 (Cheng 30 Nov: Complete beside the mission, no second Complete button anywhere
// else); the server side is GET /mission/api/<id>/judgement, POST .../confirm and POST .../override {verdict, note}
// (src/judge/confirm.ts). Plain ES module, textContent only, no build step.
//
//   const gc = mountGoalCheck(slot, { fetch, apiBase, onView(view|null), onChange(view) });
//   await gc.setMission(missionId, missionState)   // reads the judgement; hides itself when there is none
//   gc.toggle()                                    // the "Checking result" pill on the Start bar opens and closes it
//
// After Complete or Override the judgement is read again at once and onChange() is called so the page re-reads the mission
// and shows Done without a reload.

const API_BASE = "/mission/api";
const SHOWN_STATES = ["judging", "done", "failed"];
const WORDS = { met: "Met", unmet: "Not met", unknown: "Not clear" };

export function verdictWord(verdict) {
  return WORDS[verdict] ?? "Not clear";
}

/** The short words on the pill in the top bar. */
export function pillText(view) {
  if (!view) return "";
  if (view.state === "done") return "Goal check: done";
  if (view.state === "failed") return "Goal check: failed";
  if (view.waiting_for_owner) return "Goal check: waiting for you";
  return "Goal check: checking";
}

/** The one plain line that says where the goal check stands. */
export function statusLine(view) {
  if (!view) return "";
  if (view.state === "done") return "Done. The goals are checked and the mission is finished.";
  if (view.state === "failed") return "Failed. A goal was not met, so the mission ended.";
  if (view.waiting_for_owner) return "Waiting for you: check the goals and press Complete.";
  return "Checking result...";
}

async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function plainError(err) {
  return err?.rawMessage || (err instanceof Error ? err.message : String(err ?? "")) || "something went wrong";
}

export function mountGoalCheck(slot, opts = {}) {
  const doc = opts.doc ?? slot.ownerDocument;
  const doFetch = opts.fetch ?? null;
  const apiBase = opts.apiBase ?? API_BASE;
  const st = { id: "", missionState: "", view: null, open: true, busy: false, error: "", note: "", sig: "" };
  let token = 0;

  async function call(path, init) {
    const res = await doFetch(`${apiBase}/${encodeURIComponent(st.id)}/${path}`, init);
    const data = await readJson(res);
    if (!res.ok) {
      const err = new Error(data?.error?.message || `HTTP ${res.status}`);
      err.rawMessage = data?.error?.message || "";
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function el(tag, cls, text) {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function button(id, label, onClick, cls = "btn btn-small") {
    const b = el("button", cls, label);
    b.id = id;
    b.type = "button";
    b.disabled = st.busy;
    b.addEventListener("click", onClick);
    return b;
  }

  function render() {
    const view = st.view;
    const sig = JSON.stringify([view, st.open, st.busy, st.error]);
    if (sig === st.sig) return;
    st.sig = sig;
    slot.hidden = !view;
    if (!view) {
      slot.replaceChildren();
      return;
    }
    slot.className = `goal-check${view.waiting_for_owner ? " is-waiting" : ""}`;
    // The top bar keeps only this one-line pill (same height as the picker); the body is a drop-down anchored under it.
    const head = el("button", `goal-pill state-${view.state}`);
    head.type = "button";
    head.id = "goal-pill-btn";
    head.setAttribute("aria-expanded", st.open ? "true" : "false");
    head.setAttribute("aria-controls", "goal-check-body");
    head.title = statusLine(view);
    head.append(el("span", "goal-pill-text", pillText(view)), el("span", "goal-pill-short", "Goals"), el("span", "goal-chev", st.open ? "\u25b4" : "\u25be"));
    head.addEventListener("click", () => {
      st.open = !st.open;
      render();
    });

    const body = el("div", "goal-body");
    body.id = "goal-check-body";
    body.hidden = !st.open;
    body.append(el("p", `goal-status state-${view.state}`, statusLine(view)));
    const list = el("ul", "goal-list");
    if (view.rows.length === 0) list.append(el("li", "goal-row", "No goals were set."));
    for (const r of view.rows) {
      const li = el("li", `goal-row verdict-${r.verdict}`);
      li.append(el("span", "goal-mark", verdictWord(r.verdict)), el("span", "goal-text", r.text));
      list.append(li);
    }
    body.append(list);
    if (view.waiting_for_owner) {
      const anyUnmet = view.rows.some((r) => r.verdict !== "met");
      const actions = el("div", "goal-actions");
      actions.append(button("goal-complete-btn", "Complete", () => void complete(), "btn btn-small btn-primary"));
      if (anyUnmet) actions.append(el("span", "goal-hint", "A goal is not met: Complete ends the mission as failed. Override with a note to change that."));
      const note = el("textarea", "goal-note");
      note.id = "goal-note";
      note.value = st.note;
      note.setAttribute("placeholder", "Why are you overriding? (a note is needed)");
      note.setAttribute("aria-label", "Note for the override");
      note.addEventListener("input", () => {
        st.note = note.value;
      });
      const over = el("div", "goal-override");
      over.append(el("span", "goal-override-label", "Override with a note:"), button("goal-override-met-btn", "Override: met", () => void override("met")), button("goal-override-unmet-btn", "Override: not met", () => void override("unmet")));
      body.append(actions, note, over);
    }
    if (st.error) {
      const err = el("p", "goal-error", st.error);
      err.setAttribute("role", "alert");
      body.append(err);
    }
    slot.replaceChildren(head, body);
  }

  async function refresh() {
    const my = ++token;
    if (!st.id || !doFetch || !SHOWN_STATES.includes(st.missionState)) {
      st.view = null;
      render();
      opts.onView?.(null);
      return null;
    }
    let view = null;
    let keep = false;
    try {
      view = await call("judgement", { headers: { Accept: "application/json" } });
    } catch (err) {
      keep = err?.status !== 404; // 404: no judgement yet; another failure keeps what is shown
    }
    if (my !== token) return st.view;
    if (!keep) st.view = view && Array.isArray(view.rows) ? view : null;
    render();
    opts.onView?.(st.view);
    return st.view;
  }

  /** The owner pressed Complete or Override: post, read the judgement again at once, then tell the page. */
  async function act(path, body, failWord) {
    if (st.busy || !st.view?.waiting_for_owner) return false;
    st.busy = true;
    st.error = "";
    render();
    try {
      await call(path, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) });
      st.note = "";
      st.busy = false;
      const view = await refresh();
      await opts.onChange?.(view);
      return true;
    } catch (err) {
      st.busy = false;
      st.error = `${failWord}: ${plainError(err)}`;
      render();
      return false;
    }
  }

  const complete = () => act("confirm", {}, "Could not complete");

  function override(verdict) {
    const note = st.note.trim();
    if (!note) {
      st.error = "Add a note first: say why you are overriding.";
      render();
      return Promise.resolve(false);
    }
    return act("override", { verdict, note }, "Could not override");
  }

  return {
    /** Point the goal check at a mission; resolves when its judgement has been read. */
    setMission(id, missionState) {
      if (id !== st.id) {
        st.note = "";
        st.error = "";
        st.open = missionState === "judging"; // a finished mission shows only its one-line result until opened
      }
      st.id = id || "";
      st.missionState = missionState || "";
      return refresh();
    },
    refresh,
    complete,
    override,
    toggle() {
      if (!st.view) return false;
      st.open = !st.open;
      render();
      return st.open;
    },
    open() {
      if (!st.view) return;
      st.open = true;
      render();
    },
    view: () => st.view,
    destroy() {
      token++;
      slot.hidden = true;
      slot.replaceChildren();
    },
  };
}
