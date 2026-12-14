// The Operation page's top bar (spec 015 scenario 4; v1.2.0 N32 took it out of mountOperate): the mission's state in
// plain words, the header's mission picker and the Start bar.
// createMissionPickerController({ doc, api, state, ... }) lists the missions (open ones, then "Show done and archived
// missions" and "+ New mission" as list rows); createStartBarController({ doc, api, state, ... }) draws the state pill,
// Start, Continue and New mission, and starts a mission (a draft is planned first). All DOM text uses textContent.

import { missionLabel } from "./mission-label.mjs";
import { createMissionList } from "./mission-list.mjs";
import { MODE_LABELS } from "./mode.mjs";

/** The owner picked "No mission" in the picker (remembered, so a reload does not jump back to the first mission). */
export const NO_MISSION_PICK = "__none__";
/** The mission list's own rows (values no mission id can take). */
export const PICKER_ARCHIVED_ROW = "__archived__";
export const PICKER_NEW_ROW = "__new__";
export const NEW_MISSION_HREF = "./mission-setup.html?new=1";

/**
 * A mission the list offers: not achieved (done) and not archived (a deleted one is not sent at all).
 * Reuse: ported from mission/src/assist/assist.ts isOpenMission (the Talk to list), so the page and Talk to list the same missions.
 */
export function isOpenMission(m) {
  return Boolean(m) && m.state !== "done" && !m.archived;
}

/** True when a failed mission ended only because the owner stopped it (it can Continue from the step it stopped at). */
export function isStoppedMission(m) {
  return Boolean(m) && m.state === "failed" && !m.archived && (m.stopped === true || /^stopped by /i.test(String(m.state_reason || m.reason || "").trim()));
}

/** The status pill of a row in the header list, in the words of r198-mission-select-open.png. */
const ROW_PILL_WORDS = { draft: "draft", planned: "ready", running: "running", blocked: "paused", judging: "checking", done: "done", failed: "failed" };
export function missionRowPill(m) {
  if (m?.archived) return "archived";
  if (isStoppedMission(m)) return "stopped";
  return ROW_PILL_WORDS[m?.state] ?? (m?.state ? String(m.state) : "draft");
}
/** The one line of detail under a row's name: its mode, what it is doing, where it runs (only what the list knows). */
const ROW_DETAIL_WORDS = { draft: "not planned yet", planned: "not started", running: "running now", blocked: "waiting", judging: "checking the result", done: "achieved", failed: "ended with a problem" };
export function missionRowDetail(m) {
  const where = String(m?.machine_name || "").trim();
  const stateLine = m?.archived ? "archived, read only" : isStoppedMission(m) ? "stopped by you" : (ROW_DETAIL_WORDS[m?.state] ?? "");
  return [MODE_LABELS[m?.mode] ?? "", stateLine, where ? `on ${where}` : ""].filter(Boolean).join(" · ");
}

/** The mission's whole name for the tooltip (the list cuts long names); never its id. */
export function missionFullName(m) {
  const name = String(m?.name || m?.objective || m?.text || "").trim();
  return name || missionLabel(m);
}

/** A mission's state in plain words (the Start bar and the pill say the same words). */
export const STATE_WORDS = {
  draft: "Draft",
  planned: "Planned",
  running: "Running",
  blocked: "Blocked",
  judging: "Checking result",
  done: "Done",
  failed: "Failed",
};

export function missionStateWord(state) {
  return STATE_WORDS[state] ?? (state ? String(state) : "No mission");
}

function continueHintOf(block) {
  if (block?.node && block?.step) return `Runs again on ${block.node} from step ${block.step} with a fresh time limit`;
  if (block?.node) return `Runs again on ${block.node} with a fresh time limit`;
  if (block?.step) return `Runs again from step ${block.step} with a fresh time limit`;
  return "Runs again with a fresh time limit";
}

/**
 * Can the selected mission start, and if not, why in a sentence. A draft is planned first, then started.
 * Returns { word, canStart, reason, hint }: `reason` explains a disabled Start, `hint` is a note beside an enabled one.
 */
export function startAvailability(mission, { sampleMode = false, judgement = null } = {}) {
  if (!mission) return { word: "No mission", canStart: false, reason: "Pick or create a mission first.", hint: "" };
  const word = missionStateWord(mission.state);
  if (sampleMode) return { word, canStart: false, reason: "This is sample data. Connect to the node to start a real mission.", hint: "" };
  if (mission.archived) return { word, canStart: false, reason: `This mission is archived. Say "restore ${missionLabel(mission)}" in the chat to start it again.`, hint: "" };
  switch (mission.state) {
    case "draft":
      return { word, canStart: true, reason: "", hint: mission.plan_error ? "Planning failed last time; Start tries again." : "It is planned first, then started." };
    case "planned":
      return { word, canStart: true, reason: "", hint: "The plan is ready." };
    case "running":
      // The owner can stop a running mission (every step on every machine; their attached tabs and opened apps stay)
      return { word, canStart: false, reason: "It is already running.", hint: "", canContinue: false, canStop: true, continueHint: "" };
    case "blocked": {
      const block = mission.block;
      if (!block || block.kind === "approval") {
        return { word, canStart: false, reason: "It is blocked and waiting for you. Approve or deny it in Agent Chat.", hint: "", canContinue: false, canStop: true, continueHint: "" };
      }
      if (block.kind === "question") {
        // A step waits for the owner's Retry / Skip / Stop in Agent Chat; Continue would start the step a second time, Stop ends the mission
        return { word, canStart: false, reason: String(block.text || "").trim() || "Waiting for you: reply Retry, Skip or Stop in Agent Chat.", hint: "", canContinue: false, canStop: true, continueHint: "" };
      }
      const reason = String(block.text || "").trim() || "This mission is blocked.";
      const canContinue = block.task_id !== "" || Boolean(block.node);
      return { word, canStart: false, reason, hint: "", canContinue, canStop: true, continueHint: continueHintOf(block) };
    }
    case "judging":
      // A mission that waits for the owner says so; "Checking result..." only while the judge turn runs.
      if (judgement?.waiting_for_owner) return { word, canStart: false, reason: "Waiting for you: check the goals and press Complete.", hint: "" };
      return { word, canStart: false, reason: "Checking result...", hint: "" };
    case "done":
      return { word, canStart: false, reason: "It is finished. Create a new mission to run it again.", hint: "" };
    case "failed":
      if (isStoppedMission(mission)) {
        const block = mission.block;
        const canContinue = block ? (block.task_id !== "" || Boolean(block.node)) : true;
        const reason = String(block?.text || mission.state_reason || "").trim() || "Stopped by you.";
        return { word: "Stopped", canStart: false, reason, hint: "", canContinue, canStop: false, continueHint: continueHintOf(block) };
      }
      // No retry offer; the owner starts a new mission (the canvas header shows a plain New mission)
      return { word, canStart: false, reason: 'Failed · it cannot be restarted. Say "new mission" to try again.', hint: "" };
    default:
      return { word, canStart: false, reason: "This mission cannot start from its current state.", hint: "" };
  }
}

const errorText = (err) => err?.rawMessage || (err instanceof Error ? err.message : String(err));

/**
 * deps: api { base, fetch, get(url), send(url, body, method) }, state (mountOperate's), opts (startPollMs, startTimeoutMs),
 * refresh(missionId) reads the missions again, toggleGoal() opens or closes the goal check.
 */
export function createStartBarController({ doc, api, state, opts, refresh, toggleGoal }) {
  const $ = (id) => doc.getElementById(id);
  const el = {
    pill: $("mission-state"),
    word: $("start-state"),
    reason: $("start-reason"),
    start: $("start-mission-btn"),
    cont: $("continue-mission-btn"),
    // A failed or finished mission offers a plain New mission in the canvas header (never a primary Start)
    newMission: $("canvas-new-mission-btn"),
  };

  /** The state pill and the bar, for the selected mission as it is now. */
  function render() {
    const mission = state.selectedMission;
    const stateNow = mission?.state || "";
    const stopped = isStoppedMission(mission);
    if (el.pill) {
      el.pill.textContent = stopped ? "stopped" : (stateNow || "No mission");
      el.pill.className = `status-pill state-${stateNow || "draft"}`;
    }
    const a = startAvailability(mission, { sampleMode: state.sampleMode, judgement: state.judgement });
    // The bar is contextual: Start only while the mission can start, Continue only when it can continue (blocked or stopped);
    // a really failed or finished mission shows a plain New mission (never a primary Start, never a retry); Stop is the header's (stop.mjs) or the chat's.
    const closed = Boolean(mission) && !state.sampleMode && ((stateNow === "failed" && !a.canContinue) || stateNow === "done");
    if (el.word) {
      el.word.textContent = a.word;
      // The "Checking result" state opens the goal check beside the mission picker
      const opens = stateNow === "judging" && Boolean(state.judgement);
      el.word.className = `start-state state-${stateNow || "draft"} sr-only${opens ? " is-clickable" : ""}`;
      el.word.setAttribute("title", opens ? "Open the goal check" : "");
    }
    if (el.start) {
      el.start.hidden = !a.canStart || Boolean(a.canContinue);
      el.start.disabled = !a.canStart || state.starting;
      el.start.textContent = state.starting ? state.startingWord || "Starting..." : "Start mission";
      el.start.setAttribute("title", a.canStart ? "Start this mission" : a.reason);
    }
    if (el.cont) {
      el.cont.hidden = !a.canContinue || Boolean(state.blockPosting);
      el.cont.setAttribute("title", a.continueHint || "");
    }
    if (el.newMission) {
      el.newMission.hidden = !closed;
      el.newMission.setAttribute("title", "Set up a new mission");
    }
    if (el.reason && !state.starting && !state.blockPosting) {
      // no mission: the canvas says it (the no-mission state), the bar stays quiet
      el.reason.textContent = !mission ? "" : a.canStart ? a.hint : a.reason;
      el.reason.className = "start-reason";
      el.reason.setAttribute("title", el.reason.textContent);
    }
  }

  function note(text, isError = false) {
    if (!el.reason) return;
    el.reason.textContent = text || "";
    el.reason.className = isError ? "start-reason is-error" : "start-reason";
  }

  /** Continue on a blocked mission: the step runs again with a fresh time limit. */
  async function continueMission() {
    const mission = state.selectedMission;
    if (!api.fetch || !mission || state.blockPosting || state.sampleMode) return false;
    const missionId = mission.mission_id;
    state.blockPosting = true;
    render();
    note("Continuing...");
    try {
      await api.send(`${api.base}/${encodeURIComponent(missionId)}/continue`, {});
      state.blockPosting = false;
      await refresh(missionId);
      return true;
    } catch (err) {
      state.blockPosting = false;
      render();
      note(errorText(err), true);
      return false;
    }
  }

  /** A draft mission: send the existing edit path (same text) so the overlord plans it, then wait until it is planned. */
  async function planDraft(mission) {
    const text = String(mission.text || mission.objective || "").trim();
    if (!text) throw new Error("This mission has no text to plan from. Open its setup and add one.");
    const url = `${api.base}/missions/${encodeURIComponent(mission.mission_id)}`;
    await api.send(url, { text }, "PATCH");
    const deadline = Date.now() + (opts.startTimeoutMs ?? 120000);
    for (;;) {
      const got = await api.get(url);
      const m = got?.mission ?? got;
      if (m?.state && m.state !== "draft") return m;
      if (m?.plan_error) throw new Error(`Planning did not finish: ${m.plan_error}`);
      if (Date.now() > deadline) throw new Error("Planning is taking long. Try Start again in a moment.");
      await new Promise((r) => setTimeout(r, opts.startPollMs ?? 1000));
    }
  }

  async function start() {
    const mission = state.selectedMission;
    if (!api.fetch || !mission || state.starting || state.sampleMode) return false;
    if (!startAvailability(mission).canStart) return false;
    const missionId = mission.mission_id;
    const draft = mission.state === "draft";
    state.starting = true;
    state.startingWord = draft ? "Planning..." : "Starting...";
    render();
    note(draft ? "Planning the mission first..." : "Starting...");
    try {
      if (draft) {
        await planDraft(mission);
        state.startingWord = "Starting...";
        render();
        note("Planned. Starting...");
      }
      const started = await api.send(`${api.base}/${encodeURIComponent(missionId)}/start`, {});
      state.starting = false;
      await refresh(missionId);
      // Start shows the plan in Agent Chat and waits for the one OK; the mission runs when it is approved there
      if (started?.awaiting_plan_approval === true) note("The plan is waiting for your OK in Agent Chat. Approve it there and the mission starts.");
      return true;
    } catch (err) {
      state.starting = false;
      render();
      note(errorText(err), true);
      return false;
    } finally {
      state.starting = false;
      state.startingWord = "";
    }
  }

  el.start?.addEventListener("click", () => void start());
  el.cont?.addEventListener("click", () => void continueMission());
  el.word?.addEventListener("click", () => {
    if (state.selectedMission?.state === "judging") toggleGoal();
  });

  return { render, start };
}

/**
 * The missions the picker lists, in their order: the open ones, the shown one even when it is closed (so the list can show
 * it), and with "Show done and archived missions" on every one the page has.
 */
export function pickerMissions(missions, { selectedId = "", showClosed = false } = {}) {
  const list = Array.isArray(missions) ? missions : [];
  return showClosed ? list.slice() : list.filter((m) => isOpenMission(m) || (selectedId && m.mission_id === selectedId));
}

/**
 * The header's mission picker: the mission title is a button and its list a listbox (operate.html); a page with a
 * <select id="mission-picker"> keeps the same rows as options.
 * deps: api { base, fetch, get(url) }, state (mountOperate's), navigate(url), chooseMission(id, source, { readOnly }),
 * selectMission(id), refresh(preferId), rememberNoMission() (the owner chose "No mission").
 */
export function createMissionPickerController({ doc, api, state, navigate, chooseMission, selectMission, refresh, rememberNoMission }) {
  const $ = (id) => doc.getElementById(id);
  const picker = $("mission-picker");
  const listEl = $("mission-list");
  const nameEl = $("mission-select-name");
  const isButton = () => picker?.tagName === "BUTTON";
  const visible = () => (state.showArchived ? state.missions : state.missions.filter((m) => !m.archived));
  let rows = [];
  const menu = createMissionList({
    button: picker,
    list: listEl,
    canOpen: () => Boolean(listEl) && isButton(),
    render: () => renderButton(),
    count: () => rows.length,
    currentIndex: () => rows.findIndex((r) => r.kind === "mission" && r.mission.mission_id === state.selectedId),
    typeName: (i) => (rows[i].kind === "mission" ? missionLabel(rows[i].mission) : ""),
    pick: (i) => pick(i),
  });

  const option = (value, text, title = "") => {
    const opt = doc.createElement("option");
    opt.value = value;
    opt.textContent = text;
    if (title) opt.title = title;
    return opt;
  };

  /**
   * "No mission", the open missions (and the shown one), each as "<name> · <state>" with the whole name as its tooltip
   * (never the id); then "Show done and archived missions" and "+ New mission" as the list's last rows (Refresh and the
   * page-level archived checkbox are gone: the list reads the missions again when that row is picked).
   */
  function render() {
    if (!picker) return;
    if (isButton()) return renderButton();
    picker.textContent = "";
    const none = option("", "No mission");
    if (!state.selectedId) none.selected = true;
    picker.appendChild(none);
    for (const m of pickerMissions(visible(), { selectedId: state.selectedId, showClosed: state.showArchived })) {
      const opt = option(m.mission_id, `${missionLabel(m)} · ${missionStateWord(m.state)}${m.archived ? " · archived" : ""}`, missionFullName(m));
      if (m.mission_id === state.selectedId) opt.selected = true;
      picker.appendChild(opt);
    }
    if (!state.sampleMode) {
      picker.appendChild(option(PICKER_ARCHIVED_ROW, state.showArchived ? "Hide done and archived missions" : "Show done and archived missions"));
      picker.appendChild(option(PICKER_NEW_ROW, "+ New mission", "Set up a new mission"));
    }
    picker.value = state.selectedId;
    // long names are cut in the closed list (max ~280 px, operate.css); the whole name is the tooltip
    picker.setAttribute("title", `Mission: ${state.selectedMission ? missionFullName(state.selectedMission) : "No mission"}`);
  }

  /** The list's rows: open missions (and the shown one), "Show done and archived missions" with the closed ones under it, "+ New mission". */
  function listRows() {
    const all = visible();
    const out = all.filter((m) => isOpenMission(m) || (m.mission_id === state.selectedId && !state.showArchived)).map((m) => ({ kind: "mission", mission: m }));
    if (state.sampleMode) return out;
    if (state.missions.length > 0 || state.showArchived) {
      out.push({ kind: "archived" });
      if (state.showArchived) for (const m of all.filter((x) => !isOpenMission(x))) out.push({ kind: "mission", mission: m, closed: true });
    }
    out.push({ kind: "new" });
    return out;
  }

  function rowEl(r, i) {
    const row = doc.createElement("div");
    row.id = `mission-opt-${i}`;
    row.setAttribute("role", "option");
    if (r.kind === "mission") {
      const m = r.mission;
      const current = m.mission_id === state.selectedId;
      row.className = `mission-row${r.closed ? " mission-row-closed" : ""}${current ? " is-current" : ""}`;
      row.setAttribute("aria-selected", current ? "true" : "false");
      row.setAttribute("title", missionFullName(m));
      const text = doc.createElement("span");
      text.className = "mission-row-text";
      const nm = doc.createElement("span");
      nm.className = "mission-row-name";
      nm.textContent = missionLabel(m);
      const detail = doc.createElement("span");
      detail.className = "mission-row-detail";
      detail.textContent = missionRowDetail(m) || missionStateWord(m.state);
      text.append(nm, detail);
      const pill = doc.createElement("span");
      pill.className = `mission-row-pill pill-${missionRowPill(m)}`;
      pill.textContent = missionRowPill(m);
      row.append(text, pill);
    } else {
      row.className = r.kind === "archived" ? `mission-row-action mission-row-archived${state.showArchived ? " is-on" : ""}` : "mission-row-action mission-row-new";
      row.setAttribute("aria-selected", "false");
      if (r.kind === "archived") row.setAttribute("aria-expanded", state.showArchived ? "true" : "false");
      row.textContent = r.kind === "archived" ? (state.showArchived ? "Hide done and archived missions" : "Show done and archived missions") : "+ New mission";
    }
    menu.bindRow(row, i);
    return row;
  }

  function renderButton() {
    const shown = state.selectedMission;
    const name = shown ? missionLabel(shown) : "No mission";
    if (nameEl) nameEl.textContent = name;
    picker.value = state.selectedId;
    if (picker.dataset) {
      picker.dataset.missionId = state.selectedId;
      picker.dataset.missionName = shown ? name : "";
    }
    picker.setAttribute?.("data-mission-id", state.selectedId);
    picker.setAttribute("title", `Mission: ${shown ? missionFullName(shown) : "No mission"}. Pick a mission: it shows on this page and its chat opens in Talk to.`);
    if (!listEl) return;
    rows = listRows();
    listEl.replaceChildren(...rows.map(rowEl));
    menu.redrawn();
  }

  /** A row of the list was picked (click, Enter or Space). */
  async function pick(i) {
    const r = rows[i];
    if (!r) return;
    if (r.kind === "new") {
      // 3b row 5: the setup page; its chat has no mission (the Overlord's)
      menu.setOpen(false);
      navigate(NEW_MISSION_HREF);
      return;
    }
    if (r.kind === "archived") {
      // "Show done and archived missions": the closed ones expand in place (read once with include_archived); the list stays open
      state.showArchived = !state.showArchived;
      if (state.showArchived && api.fetch && !state.sampleMode) {
        try {
          const data = await api.get(`${api.base}/missions?include_archived=1`);
          if (Array.isArray(data?.missions)) state.missions = data.missions;
        } catch {
          /* the open ones stay listed */
        }
      }
      menu.setActive(i);
      renderButton();
      return;
    }
    menu.setOpen(false);
    // done and archived missions open the page read-only and never move Talk to (they have no chat there)
    await chooseMission(r.mission.mission_id, "picker", { readOnly: !isOpenMission(r.mission) });
  }

  picker?.addEventListener("change", () => {
    // The button's change event is the page telling mode.mjs, never an owner's pick
    if (isButton()) return;
    const picked = picker.value;
    // The list's own rows act and leave the shown mission as it is
    if (picked === PICKER_NEW_ROW) {
      picker.value = state.selectedId;
      navigate(NEW_MISSION_HREF);
      return;
    }
    if (picked === PICKER_ARCHIVED_ROW) {
      state.showArchived = !state.showArchived;
      picker.value = state.selectedId;
      void refresh(state.selectedId || NO_MISSION_PICK);
      return;
    }
    void selectMission(picked).then(() => {
      if (!picked) rememberNoMission();
    });
  });

  /** A new mission is shown: the picker says so, and mode.mjs follows it through the button's change event. */
  function selected() {
    render();
    if (isButton() && picker.dispatchEvent) picker.dispatchEvent(new Event("change"));
  }

  return { menu, render, selected, visible };
}
