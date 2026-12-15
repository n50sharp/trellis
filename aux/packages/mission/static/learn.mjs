// "Watch/Learn": one button on the Operation & minion pages starts both step recording and data-call
// capture on the same pane; Stop stops both and shows ONE review card with Steps and Data calls and one Save.
// Plain ES module, no build step. All text goes in through textContent; nothing writes HTML.

import { node as el, ensureCss } from "./page-kit.mjs";

const API_BASE = "/mission/api";
const MODE_URL = (base, id) => `${base}/${encodeURIComponent(id)}/mode`;

async function api(doFetch, url, init) {
  const res = await doFetch(url, { headers: { Accept: "application/json", ...(init?.body ? { "Content-Type": "application/json" } : {}) }, ...init });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const e = new Error(data?.error?.message || `HTTP ${res.status}`);
    e.code = data?.error?.code || `HTTP_${res.status}`;
    throw e;
  }
  return data;
}

/** What the chat says when it opens the list: how many skills, and of which apps. */
function skillsLine(skills) {
  if (!skills.length) return "The learned skills list is open. Nothing is learned yet.";
  const apps = new Map();
  for (const s of skills) apps.set(s.app?.name || "an unnamed app", (apps.get(s.app?.name || "an unnamed app") ?? 0) + 1);
  const each = [...apps].map(([name, n]) => `${n} in ${name}`).join(", ");
  return `${skills.length} learned skill${skills.length === 1 ? "" : "s"} to review: ${each}. The list is open.`;
}

/** Learning lives inside Apprentice mode (wire name "advisor"). */
export function learnVisible(mode) {
  return mode === "advisor";
}

const HEALTH_STATE_LABELS = {
  working: "working",
  broken_after_working: "broken after working",
  never_worked: "never worked",
  retired: "retired",
  untested: "untested",
};

const NOT_WORKING_HEALTH_STATES = new Set(["broken_after_working", "never_worked"]);

let nextNotWorkingListId = 0;

function skillHealthState(skill, healthBySkill) {
  const id = skill?.id ?? skill?.skill;
  const h = healthBySkill instanceof Map
    ? healthBySkill.get(id)
    : healthBySkill && typeof healthBySkill === "object"
      ? healthBySkill[id]
      : undefined;
  return String(h?.state ?? skill?.health?.state ?? skill?.health_state ?? skill?.state ?? "untested") || "untested";
}

/**
 * Split learned skills into { working, notWorking } preserving original order in each group.
 * Only "broken_after_working" and "never_worked" are not-working; "untested" and "retired" stay in working.
 */
export function splitSkillsByHealth(skills, healthBySkill) {
  const working = [];
  const notWorking = [];
  for (const s of Array.isArray(skills) ? skills : []) {
    if (NOT_WORKING_HEALTH_STATES.has(skillHealthState(s, healthBySkill))) {
      notWorking.push(s);
    } else {
      working.push(s);
    }
  }
  return { working, notWorking };
}

function healthStateLabel(state) {
  const s = String(state || "untested");
  return HEALTH_STATE_LABELS[s] ?? s.replace(/_/g, " ");
}

function healthBadges(h) {
  const state = String(h?.state || "untested");
  const tone =
    state === "working"
      ? "is-working"
      : state === "broken_after_working"
        ? "is-broken"
        : state === "never_worked"
          ? "is-never"
          : state === "retired"
            ? "is-retired"
            : "is-untested";
  const out = [{ label: healthStateLabel(state), cls: tone }];
  if (h?.held === true || (typeof h?.held_since === "string" && h.held_since !== "")) {
    out.push({ label: "on hold", cls: "is-hold" });
  }
  if (h?.needs_attention === true || h?.needs_attention === 1) {
    out.push({ label: "needs you", cls: "is-needs-you" });
  }
  return out;
}

function healthChatWords(h) {
  if (typeof h?.chat_words === "string" && h.chat_words.trim()) return h.chat_words.trim();
  const skill = String(h?.skill || "");
  if (h?.action === "rollback") return `tell Kheira: roll back ${skill}`;
  if (h?.action === "repair") return `tell Kheira: repair ${skill}`;
  if (h?.action === "relearn") return `tell Kheira: relearn ${skill}`;
  if (h?.action === "retire") return `tell Kheira: retire ${skill}`;
  if (h?.action === "try_again" || h?.held) return `tell Kheira: try ${skill} again`;
  if (h?.state === "retired") return `tell Kheira: restore skill ${skill}`;
  return `tell Kheira: check ${skill} health`;
}

function formatRunLine(prefix, runId, at, by, machine) {
  const extra = [at, by, machine].filter((v) => typeof v === "string" && v.trim() !== "");
  return extra.length > 0 ? `${prefix}: ${runId} (${extra.join(", ")})` : `${prefix}: ${runId}`;
}

export function stepsText(n) {
  return `${n} step${n === 1 ? "" : "s"}`;
}

/**
 * @param {Document} doc
 * @param {HTMLElement} slot
 * @param {{ fetch?: Function, apiBase?: string, missionId?: () => string, getPane?: () => ({ pane_id: string, label?: string, frame?: any } | null),
 *           pollMs?: number, win?: any, setInterval?: Function, clearInterval?: Function }} ctx
 */
export function mountLearn(doc, slot, ctx = {}) {
  ensureCss(doc, "learn.css", "data-trellis-learn-css");
  const doFetch = ctx.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const apiBase = ctx.apiBase ?? API_BASE;
  const win = ctx.win ?? (typeof window !== "undefined" ? window : null);
  const startTimer = ctx.setInterval ?? (typeof setInterval === "function" ? setInterval.bind(globalThis) : null);
  const stopTimer = ctx.clearInterval ?? (typeof clearInterval === "function" ? clearInterval.bind(globalThis) : null);
  const pollMs = ctx.pollMs ?? 8000;
  const now = ctx.now ?? (() => Date.now());
  const idleStatusMs = ctx.idleStatusMs ?? 15_000;
  const alwaysShow = Boolean(ctx.alwaysShow);
  const isVisible = (mode = st.mode) => alwaysShow || learnVisible(mode);
  const shown = () => isVisible() || (st.open && st.listAsked);
  const isHidden = () => doc?.visibilityState === "hidden";

  const st = {
    mode: "",
    open: false,
    listAsked: false, // the chat asked for the skills list: the panel shows in any mode until it is closed
    busy: false,
    apiBusy: false,
    rec: null, // {id, name, steps, secrets, pane_id}
    apiRec: null, // {id, pane_id, app, state, seen, calls, writes}
    review: null, // {review_id, session_id, app, step, stepNote, ops: [], writes: []}
    editingStep: false,
    editingOp: "", // review op id being renamed
    skills: [],
    ops: [],
    editing: "", // skill id being renamed
    confirmDelete: "",
    confirmDeleteAll: false,
    confirmTryAgain: false,
    tryAgainRunning: false,
    tryAgainStop: false,
    tryAgainProgress: "",
    notWorkingOpen: false,
    // This node shares skills with other machines, and the skills still waiting for their app here
    sharing: false,
    waiting: [],
    // The planner's lessons per app (null: this machine does not plan, the section stays hidden)
    planner: null,
    confirmLesson: "",
    // read-only skill health summaries and cached per-skill details
    health: [],
    healthBySkill: new Map(),
    healthDetails: new Map(),
    healthHint: "",
    msg: "",
    msgTone: "",
  };
  let destroyed = false;
  let loadedOnce = false;
  let recTimer = null;
  let apiTimer = null;
  let unsubMode = null;
  let lastApiStatusAt = -Infinity;
  const notWorkingListId = `learn-not-working-list-${++nextNotWorkingListId}`;

  const root = el(doc, "span", "learn");
  const toggle = el(doc, "button", "btn btn-small learn-toggle", "Watch/Learn");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-pressed", "false");
  toggle.title = "Watch steps and learn data calls together";
  const panel = el(doc, "div", "learn-panel");
  panel.hidden = true;
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", "Watch and learn");

  const intro = el(doc, "p", "learn-intro", "Press Watch/Learn to record your steps and this app's data calls together. Passwords are never saved.");
  const startBox = el(doc, "div", "learn-start");
  const nameLabel = el(doc, "label", "learn-label", "Name of the skill (optional)");
  const nameInput = el(doc, "input", "learn-name");
  nameInput.type = "text";
  nameInput.setAttribute("placeholder", "for example: show cloud layer");
  nameInput.setAttribute("maxlength", "80");
  nameInput.setAttribute("aria-label", "Name of the skill");
  const appLine = el(doc, "p", "learn-app");
  const startBtn = el(doc, "button", "btn sm btn-primary learn-start-btn", "Start");
  startBtn.type = "button";
  startBox.append(nameLabel, nameInput, appLine, startBtn);

  const recBox = el(doc, "div", "learn-rec");
  recBox.hidden = true;
  const recStatus = el(doc, "p", "learn-rec-status");
  recStatus.setAttribute("role", "status");
  const recHint = el(doc, "p", "learn-hint", "Press Take over in the app, then do the task. Every click, key, scroll and data call is watched.");
  const recActions = el(doc, "div", "learn-actions");
  const stopBtn = el(doc, "button", "btn sm btn-primary learn-stop", "Stop");
  stopBtn.type = "button";
  const cancelBtn = el(doc, "button", "btn sm learn-cancel", "Cancel");
  cancelBtn.type = "button";
  recActions.append(stopBtn, cancelBtn);
  recBox.append(recStatus, recHint, recActions);

  const msg = el(doc, "p", "learn-msg");
  msg.setAttribute("role", "status");
  msg.hidden = true;

  const reviewCard = el(doc, "section", "learn-review-card");
  reviewCard.setAttribute("aria-label", "Review recorded steps and data calls");
  reviewCard.hidden = true;

  const closeBtn = el(doc, "button", "btn sm learn-close", "Close");
  closeBtn.type = "button";
  if (closeBtn.style) closeBtn.style.alignSelf = "flex-end";
  const listHead = el(doc, "h3", "learn-list-head", "Learned skills");
  const list = el(doc, "ul", "learn-list");
  const notWorkingSection = el(doc, "li", "learn-not-working");
  const notWorkingToggle = el(doc, "button", "btn sm learn-not-working-toggle");
  notWorkingToggle.type = "button";
  notWorkingToggle.setAttribute("aria-expanded", "false");
  notWorkingToggle.setAttribute("aria-controls", notWorkingListId);
  const notWorkingList = el(doc, "ul", "learn-list learn-not-working-list");
  notWorkingList.id = notWorkingListId;
  notWorkingList.hidden = true;
  notWorkingToggle.addEventListener("click", () => {
    st.notWorkingOpen = !st.notWorkingOpen;
    notWorkingToggle.setAttribute("aria-expanded", String(st.notWorkingOpen));
    notWorkingList.hidden = !st.notWorkingOpen;
  });
  const tryAgainBtn = el(doc, "button", "btn sm btn-primary learn-try-again-not-working");
  tryAgainBtn.type = "button";
  const tryAgainConfirm = el(doc, "div", "learn-try-again-confirm");
  tryAgainConfirm.hidden = true;
  const tryAgainConfirmText = el(doc, "p", "learn-try-again-confirm-text");
  const tryAgainYes = el(doc, "button", "btn sm btn-primary learn-try-again-confirm-yes", "Confirm");
  tryAgainYes.type = "button";
  const tryAgainNo = el(doc, "button", "btn sm learn-try-again-confirm-no", "Cancel");
  tryAgainNo.type = "button";
  tryAgainConfirm.append(tryAgainConfirmText, tryAgainYes, tryAgainNo);
  const tryAgainProgress = el(doc, "div", "learn-try-again-progress");
  tryAgainProgress.hidden = true;
  const tryAgainStatus = el(doc, "p", "learn-try-again-status");
  tryAgainStatus.setAttribute("role", "status");
  const tryAgainStopBtn = el(doc, "button", "btn sm btn-danger learn-try-again-stop", "Stop");
  tryAgainStopBtn.type = "button";
  tryAgainProgress.append(tryAgainStatus, tryAgainStopBtn);
  tryAgainBtn.addEventListener("click", () => {
    st.confirmTryAgain = true;
    st.confirmDeleteAll = false;
    renderList();
  });
  tryAgainNo.addEventListener("click", () => {
    st.confirmTryAgain = false;
    renderList();
  });
  tryAgainYes.addEventListener("click", () => {
    void tryAgainNotWorking();
  });
  tryAgainStopBtn.addEventListener("click", () => {
    st.tryAgainStop = true;
    tryAgainStopBtn.disabled = true;
    tryAgainStatus.textContent = st.tryAgainProgress ? `Stopping after ${st.tryAgainProgress.replace(/^\d+ of \d+:\s*/, "")}…` : "Stopping…";
  });
  const deleteAllBtn = el(doc, "button", "btn sm btn-danger learn-delete-all-not-working");
  deleteAllBtn.type = "button";
  const deleteAllConfirm = el(doc, "div", "learn-delete-all-confirm");
  deleteAllConfirm.hidden = true;
  const deleteAllConfirmText = el(doc, "p", "learn-delete-all-confirm-text");
  const deleteAllYes = el(doc, "button", "btn sm btn-danger learn-delete-all-confirm-yes", "Confirm delete");
  deleteAllYes.type = "button";
  const deleteAllNo = el(doc, "button", "btn sm learn-delete-all-confirm-no", "Cancel");
  deleteAllNo.type = "button";
  deleteAllConfirm.append(deleteAllConfirmText, deleteAllYes, deleteAllNo);
  deleteAllBtn.addEventListener("click", () => {
    st.confirmDeleteAll = true;
    st.confirmTryAgain = false;
    renderList();
  });
  deleteAllNo.addEventListener("click", () => {
    st.confirmDeleteAll = false;
    renderList();
  });
  deleteAllYes.addEventListener("click", () => {
    void removeAllNotWorking();
  });
  notWorkingSection.append(notWorkingToggle, tryAgainBtn, deleteAllBtn, tryAgainConfirm, tryAgainProgress, deleteAllConfirm, notWorkingList);
  const healthPanel = el(doc, "section", "learn-health-panel");
  healthPanel.setAttribute("aria-label", "Skill health");
  healthPanel.hidden = true;
  const healthHead = el(doc, "h3", "learn-health-head", "Skill health");
  const healthHintEl = el(doc, "p", "learn-health-hint");
  healthHintEl.hidden = true;
  const healthList = el(doc, "ul", "learn-health-list");
  healthPanel.append(healthHead, healthHintEl, healthList);
  const opsHead = el(doc, "h3", "learn-ops-head", "Learned ops");
  const opsList = el(doc, "ul", "learn-ops-list");
  // What the mission planner learned from earlier missions, per app, each lesson with Delete
  const planHead = el(doc, "h3", "learn-plan-head", "Planner lessons");
  const planNote = el(doc, "p", "learn-plan-note", "What the mission planner learned from earlier missions in each app. It uses these when it plans; delete one to stop that.");
  const planList = el(doc, "ul", "learn-plan-list");
  planHead.hidden = planNote.hidden = planList.hidden = true;
  panel.append(closeBtn, reviewCard, msg, intro, startBox, recBox, listHead, list, healthPanel, opsHead, opsList, planHead, planNote, planList);
  root.append(toggle, panel);
  slot.replaceChildren(root);
  slot.dataset.learnMounted = "1";

  function paneNow() {
    try {
      return ctx.getPane?.() ?? null;
    } catch {
      return null;
    }
  }

  function setMsg(text, tone = "") {
    st.msg = text;
    st.msgTone = tone;
    renderMsg();
  }

  function renderMsg() {
    msg.textContent = st.msg;
    msg.hidden = st.msg === "";
    msg.className = `learn-msg${st.msgTone ? ` learn-msg-${st.msgTone}` : ""}`;
  }

  function tellCanvas(session, on) {
    const frame = paneNow()?.frame ?? st.rec?.frame;
    try {
      frame?.contentWindow?.postMessage?.({ type: "trellis-learn", session, on }, win?.location?.origin || "*");
    } catch {
      // a canvas that is gone has nothing to tell
    }
  }

  /** Where a skill came from, in plain words. */
  function origin(s) {
    const out = [];
    if (s.made_on) out.push(el(doc, "span", "learn-made-on", `made on ${s.made_on}`));
    if (s.made_by === "source") out.push(el(doc, "span", "learn-from-code", "from code"));
    return out;
  }

  /** A shared skill is on other machines too, so Delete asks which. Every machine is the usual answer. */
  function askWhere(s) {
    const box = el(doc, "span", "learn-delete-ask");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", `Delete ${s.title}`);
    const choice = (cls, text, run) => {
      const b = el(doc, "button", `btn sm ${cls}`, text);
      b.type = "button";
      b.addEventListener("click", run);
      return b;
    };
    box.append(
      el(doc, "span", "learn-delete-question", "Remove from this machine only, or from every machine?"),
      choice("btn-danger learn-delete-all", "Every machine", () => void remove(s, "all")),
      choice("learn-delete-here", "This machine only", () => void remove(s, "here")),
      choice("learn-delete-cancel", "Cancel", () => {
        st.confirmDelete = "";
        renderList();
      }),
    );
    return box;
  }

  function renderSkillRow(s) {
    const li = el(doc, "li", "learn-item");
    li.dataset.skill = s.id;
    if (st.editing === s.id) {
      const input = el(doc, "input", "learn-rename-input");
      input.type = "text";
      input.value = s.name;
      input.setAttribute("aria-label", `New name for ${s.title}`);
      const save = el(doc, "button", "btn sm btn-primary learn-rename-save", "Save");
      save.type = "button";
      const cancel = el(doc, "button", "btn sm learn-rename-cancel", "Cancel");
      cancel.type = "button";
      save.addEventListener("click", () => void rename(s, input.value));
      cancel.addEventListener("click", () => {
        st.editing = "";
        renderList();
      });
      li.append(el(doc, "span", "learn-app-name", `${s.app?.name ?? ""}:`), input, save, cancel);
      return li;
    }
    const title = el(doc, "span", "learn-title", s.title);
    const meta = el(doc, "span", "learn-meta", stepsText(s.steps));
    // The skill's one test run, in plain words: working / not working yet: <reason> / untested: may change data
    const test = el(doc, "span", "learn-test", typeof s.test_words === "string" && s.test_words ? s.test_words : "untested");
    test.setAttribute("data-test", s.test?.status ?? "untested");
    if (st.sharing && st.confirmDelete === s.id) {
      li.append(title, askWhere(s));
      return li;
    }
    const acts = el(doc, "span", "learn-item-actions");
    const replay = el(doc, "button", "btn sm learn-replay", "Replay");
    replay.type = "button";
    replay.disabled = st.busy || st.tryAgainRunning || !paneNow();
    replay.addEventListener("click", () => void replayIt(s));
    const ren = el(doc, "button", "btn sm learn-rename", "Rename");
    ren.type = "button";
    ren.addEventListener("click", () => {
      st.editing = s.id;
      st.confirmDelete = "";
      renderList();
    });
    const del = el(doc, "button", "btn sm learn-delete", st.confirmDelete === s.id ? "Really delete?" : "Delete");
    del.type = "button";
    if (st.confirmDelete === s.id) del.classList.add("btn-danger");
    del.addEventListener("click", () => void remove(s));
    acts.append(replay, ren, del);
    const h = st.healthBySkill.get(s.id);
    if (h) {
      const badges = el(doc, "span", "learn-health-badges");
      for (const b of healthBadges(h)) {
        badges.append(el(doc, "span", `learn-health-badge ${b.cls}`, b.label));
      }
      li.append(title, meta, test, badges, ...origin(s), acts);
    } else {
      li.append(title, meta, test, ...origin(s), acts);
    }
    if (s.share_note) li.append(el(doc, "span", "learn-share-note", s.share_note));
    return li;
  }

  function renderList() {
    const { working, notWorking } = splitSkillsByHealth(st.skills, st.healthBySkill);
    const rows = working.map(renderSkillRow);
    for (const w of st.waiting) {
      const li = el(doc, "li", "learn-item learn-item-waiting");
      li.dataset.skill = w.skill;
      li.append(el(doc, "span", "learn-title", w.title), ...origin(w), el(doc, "span", "learn-share-note", w.reason));
      rows.push(li);
    }
    if (notWorking.length > 0) {
      notWorkingToggle.textContent = `Not working (${notWorking.length})`;
      notWorkingToggle.setAttribute("aria-expanded", String(st.notWorkingOpen));
      tryAgainBtn.textContent = `Try again (${notWorking.length})`;
      tryAgainBtn.disabled = st.busy || st.apiBusy || st.tryAgainRunning;
      deleteAllBtn.textContent = `Delete all not working (${notWorking.length})`;
      deleteAllBtn.disabled = st.tryAgainRunning;
      const apps = [...new Set(notWorking.map((s) => s.app?.name || s.app_name || "").filter(Boolean))];
      const appPart = apps.length > 0 ? ` across ${apps.join(", ")}` : "";
      tryAgainConfirm.hidden = !st.confirmTryAgain || st.tryAgainRunning;
      if (st.confirmTryAgain && !st.tryAgainRunning) {
        tryAgainConfirmText.textContent = `Learn ${notWorking.length} not working skill${notWorking.length === 1 ? "" : "s"} again from scratch${appPart}? Each starts over from its saved page and is checked again; this may take several minutes.`;
      }
      tryAgainProgress.hidden = !st.tryAgainRunning;
      if (st.tryAgainRunning) {
        tryAgainStatus.textContent = st.tryAgainProgress;
        tryAgainStopBtn.disabled = st.tryAgainStop;
      }
      deleteAllConfirm.hidden = !st.confirmDeleteAll || st.tryAgainRunning;
      if (st.confirmDeleteAll && !st.tryAgainRunning) {
        deleteAllConfirmText.textContent = `Delete ${notWorking.length} not working skill${notWorking.length === 1 ? "" : "s"}${appPart}? This cannot be undone.`;
      }
      notWorkingList.hidden = !st.notWorkingOpen;
      notWorkingList.replaceChildren(...notWorking.map(renderSkillRow));
      rows.push(notWorkingSection);
    } else {
      st.notWorkingOpen = false;
      st.confirmTryAgain = false;
      st.confirmDeleteAll = false;
      tryAgainConfirm.hidden = true;
      tryAgainProgress.hidden = true;
      deleteAllConfirm.hidden = true;
      notWorkingList.replaceChildren();
    }
    if (rows.length === 0) {
      const empty = el(doc, "li", "learn-empty", "Nothing learned yet.");
      list.replaceChildren(empty);
    } else list.replaceChildren(...rows);
  }

  function renderChangedList(changedList, lines) {
    if (!Array.isArray(lines) || lines.length === 0) {
      changedList.replaceChildren(el(doc, "li", "learn-health-changed-empty", "No recorded changes."));
      return;
    }
    const items = lines.map((line) => {
      const text = typeof line === "string" ? line : String(line?.text ?? "");
      return el(doc, "li", "learn-health-changed-item", text);
    });
    changedList.replaceChildren(...items);
  }

  async function loadHealthDetail(skill, changedList) {
    if (!doFetch || destroyed) return;
    if (st.healthDetails.has(skill)) {
      renderChangedList(changedList, st.healthDetails.get(skill)?.what_changed);
      return;
    }
    changedList.replaceChildren(el(doc, "li", "learn-health-changed-loading", "Loading changes..."));
    try {
      const detail = await api(doFetch, `${apiBase}/skills/health/${encodeURIComponent(skill)}`);
      if (destroyed) return;
      st.healthDetails.set(skill, detail);
      renderChangedList(changedList, detail?.what_changed);
    } catch {
      if (!destroyed) changedList.replaceChildren(el(doc, "li", "learn-health-changed-empty", "Could not load changes."));
    }
  }

  /** read-only Skill health panel (badges, runs, failure groups, cause, chat words, lazy what-changed). */
  function renderHealth() {
    const shown = Array.isArray(st.health) && st.health.length > 0;
    healthPanel.hidden = !shown;
    if (!shown) {
      healthList.replaceChildren();
      return;
    }
    healthHintEl.textContent = st.healthHint;
    healthHintEl.hidden = !st.healthHint;
    const rows = st.health.map((h) => {
      const li = el(doc, "li", "learn-health-row");
      li.dataset.skill = h.skill;
      const top = el(doc, "div", "learn-health-top");
      top.append(el(doc, "span", "learn-health-title", h.title || h.skill));
      const badges = el(doc, "span", "learn-health-badges");
      for (const b of healthBadges(h)) {
        badges.append(el(doc, "span", `learn-health-badge ${b.cls}`, b.label));
      }
      top.append(badges);
      li.append(top);

      if (h.last_good_run) {
        li.append(el(doc, "p", "learn-health-line learn-health-good", formatRunLine("Last good run", h.last_good_run, h.last_good_at, h.last_good_by, h.last_good_machine)));
      }
      if (h.first_bad_run) {
        li.append(el(doc, "p", "learn-health-line learn-health-bad", formatRunLine("First bad run", h.first_bad_run, h.first_bad_at, h.first_bad_by, h.first_bad_machine)));
      }
      if (h.groups_summary) {
        li.append(el(doc, "p", "learn-health-line learn-health-groups", h.groups_summary));
      }
      if (h.cause) {
        li.append(el(doc, "p", "learn-health-line learn-health-cause", `Cause: ${h.cause}`));
      }
      const chatLine = el(doc, "p", "learn-health-line learn-health-chat");
      chatLine.append(el(doc, "span", "learn-health-chat-label", "Say in chat: "));
      chatLine.append(el(doc, "code", "learn-health-chat-words", healthChatWords(h)));
      li.append(chatLine);

      const hasChanged = Boolean(h.first_bad_run || h.state === "broken_after_working" || h.state === "never_worked" || (Array.isArray(h.what_changed) && h.what_changed.length > 0));
      if (hasChanged) {
        const details = el(doc, "details", "learn-health-changed");
        const summary = el(doc, "summary", "learn-health-changed-toggle", "What changed");
        const changedList = el(doc, "ul", "learn-health-changed-list");
        const cached = st.healthDetails.get(h.skill);
        if (cached?.what_changed) renderChangedList(changedList, cached.what_changed);
        else if (Array.isArray(h.what_changed)) renderChangedList(changedList, h.what_changed);
        details.append(summary, changedList);
        details.addEventListener("toggle", () => {
          if (details.open) void loadHealthDetail(h.skill, changedList);
        });
        li.append(details);
      }
      return li;
    });
    healthList.replaceChildren(...rows);
  }

  /** The planner's lessons, per app: the lesson in plain words, Delete (asks once more), and "This was done" for a refused page. */
  function renderPlanner() {
    const apps = st.planner;
    const shown = Array.isArray(apps);
    planHead.hidden = planNote.hidden = planList.hidden = !shown;
    if (!shown) return;
    const rows = [];
    for (const a of apps) {
      const lessons = Array.isArray(a?.lessons) ? a.lessons : [];
      if (lessons.length === 0) continue;
      const li = el(doc, "li", "learn-plan-app");
      li.dataset.app = a.app;
      li.append(el(doc, "span", "learn-plan-app-name", a.app_name || a.app));
      const ul = el(doc, "ul", "learn-plan-lessons");
      for (const l of lessons) {
        const item = el(doc, "li", "learn-plan-item");
        item.dataset.lesson = l.id;
        item.append(el(doc, "span", "learn-plan-text", l.text));
        const acts = el(doc, "span", "learn-item-actions");
        if (l.kind === "words" && !l.accepted) {
          const ok = el(doc, "button", "btn sm learn-plan-accept", "This was done");
          ok.type = "button";
          ok.title = "The page showed the step done: accept it next time";
          ok.addEventListener("click", () => void lessonAction("accept", a.app, l.id));
          acts.append(ok);
        }
        const sure = st.confirmLesson === l.id;
        const del = el(doc, "button", `btn sm learn-plan-delete${sure ? " btn-danger" : ""}`, sure ? "Really delete?" : "Delete");
        del.type = "button";
        del.addEventListener("click", () => {
          if (st.confirmLesson !== l.id) {
            st.confirmLesson = l.id;
            renderPlanner();
            return;
          }
          void lessonAction("delete", a.app, l.id);
        });
        acts.append(del);
        item.append(acts);
        ul.append(item);
      }
      li.append(ul);
      rows.push(li);
    }
    if (rows.length === 0) planList.replaceChildren(el(doc, "li", "learn-empty", "Nothing learned yet: the planner learns from each mission's steps."));
    else planList.replaceChildren(...rows);
  }

  async function refreshPlanner() {
    if (!doFetch || destroyed) return;
    try {
      const data = await api(doFetch, `${apiBase}/planner/lessons`);
      st.planner = Array.isArray(data?.apps) ? data.apps : [];
    } catch {
      st.planner = null; // this machine does not plan missions
    }
    renderPlanner();
  }

  async function lessonAction(action, app, id) {
    if (!doFetch) return;
    st.confirmLesson = "";
    try {
      const data = await api(doFetch, `${apiBase}/planner/lessons/${action}`, { method: "POST", body: JSON.stringify({ app, id }) });
      setMsg(data?.message || (action === "delete" ? "Lesson deleted." : "Noted."), "ok");
    } catch (err) {
      setMsg(err?.message || "That did not work.", "bad");
    }
    await refreshPlanner();
  }

  function collectOps(skills, topOps, reviewMessages) {
    const out = [];
    const seen = new Set();
    const pushOp = (raw, skillTitle) => {
      if (typeof raw === "string") {
        const name = raw.trim();
        if (!name) return;
        const key = `${name}|${name}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ id: name, name, method: "", path: "", kind: "http", stale: false, skillTitle: skillTitle || "" });
        return;
      }
      if (!raw || typeof raw !== "object") return;
      const name = String(raw.title || raw.name || raw.id || raw.op_id || "").trim();
      const id = String(raw.id || raw.op_id || name).trim();
      if (!id && !name) return;
      const key = `${id}|${name}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({
        id: id || name,
        name: name || id,
        method: raw.method ? String(raw.method) : raw.request?.method ? String(raw.request.method) : "",
        path: raw.path ? String(raw.path) : raw.request?.url ? String(raw.request.url) : "",
        kind: raw.kind ? String(raw.kind) : "http",
        stale: Boolean(raw.stale),
        skillTitle: skillTitle || "",
      });
    };
    if (Array.isArray(topOps)) for (const op of topOps) pushOp(op, "");
    for (const s of skills || []) {
      const listOps = Array.isArray(s?.read_ops) ? s.read_ops : Array.isArray(s?.ops) ? s.ops : [];
      for (const op of listOps) pushOp(op, s.title || s.name || "");
    }
    for (const m of reviewMessages || []) {
      const r = m?.review;
      if (!r || r.state !== "saved" || !Array.isArray(r.ops)) continue;
      const appName = r.app?.name || "";
      for (const op of r.ops) {
        if (op?.choice === "keep") pushOp(op, appName);
      }
    }
    return out;
  }

  function renderOps() {
    const rows = st.ops.map((op) => {
      const li = el(doc, "li", "learn-op-item");
      li.dataset.op = op.id;
      const name = el(doc, "span", "learn-op-name", op.name);
      const detail = op.method && op.path ? `${op.method} ${op.path}` : op.kind || op.skillTitle || "";
      const meta = el(doc, "span", "learn-op-meta", detail);
      const badge = el(doc, "span", `learn-op-badge${op.stale ? " is-stale" : " is-ready"}`, op.stale ? "stale" : "ready");
      li.append(name, meta, badge);
      return li;
    });
    if (rows.length === 0) {
      opsList.replaceChildren(el(doc, "li", "learn-empty", "No learned ops yet."));
    } else opsList.replaceChildren(...rows);
  }

  function renderReview() {
    if (!st.review) {
      reviewCard.hidden = true;
      reviewCard.replaceChildren();
      return;
    }
    reviewCard.hidden = false;
    const head = el(doc, "div", "learn-review-head");
    const title = el(doc, "h3", "learn-review-title", st.review.app ? `Review · ${st.review.app}` : "Review");
    const dismiss = el(doc, "button", "btn sm learn-review-dismiss", "Close");
    dismiss.type = "button";
    dismiss.addEventListener("click", () => {
      st.review = null;
      st.editingStep = false;
      st.editingOp = "";
      renderReview();
    });
    head.append(title, dismiss);

    const body = el(doc, "div", "learn-review-body");

    // Part 1: Steps (recorded skill, keep/drop/rename)
    const stepSection = el(doc, "div", "learn-review-section");
    stepSection.append(el(doc, "h4", "learn-review-section-title", "Steps"));
    if (st.review.step) {
      const s = st.review.step;
      const stepCard = el(doc, "div", `learn-review-step${s.keep ? " is-kept" : " is-dropped"}`);
      const sTop = el(doc, "div", "learn-review-row");
      const sTitle = el(doc, "span", "learn-review-step-title learn-review-name", `${s.title} (${stepsText(s.steps)})`);
      sTop.append(sTitle);
      if (st.editingStep) {
        const editRow = el(doc, "div", "learn-review-edit");
        const input = el(doc, "input", "learn-step-rename-input learn-op-rename-input");
        input.type = "text";
        input.value = s.name;
        input.setAttribute("aria-label", `Rename ${s.title}`);
        const save = el(doc, "button", "btn sm btn-primary learn-step-rename-save", "Save");
        save.type = "button";
        const cancelRen = el(doc, "button", "btn sm learn-step-rename-cancel", "Cancel");
        cancelRen.type = "button";
        save.addEventListener("click", () => {
          const next = (input.value || "").replace(/\s+/g, " ").trim();
          if (!next) return;
          void renameReviewStep(next);
        });
        cancelRen.addEventListener("click", () => {
          st.editingStep = false;
          renderReview();
        });
        editRow.append(input, save, cancelRen);
        stepCard.append(sTop, editRow);
      } else {
        const acts = el(doc, "div", "learn-review-actions");
        const keepBtn = el(doc, "button", `btn sm learn-step-keep${s.keep ? " is-active" : ""}`, "Keep");
        keepBtn.type = "button";
        keepBtn.setAttribute("aria-pressed", String(Boolean(s.keep)));
        keepBtn.disabled = st.busy || st.apiBusy;
        keepBtn.addEventListener("click", () => {
          s.keep = true;
          renderReview();
        });
        const dropBtn = el(doc, "button", `btn sm learn-step-drop${!s.keep ? " is-active" : ""}`, "Drop");
        dropBtn.type = "button";
        dropBtn.setAttribute("aria-pressed", String(!s.keep));
        dropBtn.disabled = st.busy || st.apiBusy;
        dropBtn.addEventListener("click", () => {
          s.keep = false;
          renderReview();
        });
        const renBtn = el(doc, "button", "btn sm learn-step-rename", "Rename");
        renBtn.type = "button";
        renBtn.disabled = st.busy || st.apiBusy;
        renBtn.addEventListener("click", () => {
          st.editingStep = true;
          renderReview();
        });
        acts.append(keepBtn, dropBtn, renBtn);
        stepCard.append(sTop, acts);
      }
      stepSection.append(stepCard);
    } else {
      stepSection.append(el(doc, "p", "learn-review-meta", st.review.stepNote || "No steps recorded."));
    }
    body.append(stepSection);

    // Part 2: Data calls (learned ops, Keep/Drop/Rename)
    const opsSection = el(doc, "div", "learn-review-section");
    opsSection.append(el(doc, "h4", "learn-review-section-title", "Data calls"));
    const ul = el(doc, "ul", "learn-review-list");
    for (const op of st.review.ops) {
      const li = el(doc, "li", `learn-review-item${op.keep ? " is-kept" : " is-dropped"}`);
      li.dataset.op = op.id;
      const top = el(doc, "div", "learn-review-row");
      const name = el(doc, "span", "learn-review-name", op.name);
      const status = el(doc, "span", `learn-op-status ${op.status === "failed" ? "is-failed" : "is-works"}`, op.status);
      if (op.reason) status.title = op.reason;
      top.append(name, status);

      const metaText = [op.method && op.path ? `${op.method} ${op.path}` : "", op.description || "", op.reason && op.status === "failed" ? op.reason : ""].filter(Boolean).join(" · ");
      const meta = metaText ? el(doc, "p", "learn-review-meta", metaText) : null;

      if (st.editingOp === op.id) {
        const editRow = el(doc, "div", "learn-review-edit");
        const input = el(doc, "input", "learn-op-rename-input");
        input.type = "text";
        input.value = op.name;
        input.setAttribute("aria-label", `Rename ${op.name}`);
        const save = el(doc, "button", "btn sm btn-primary learn-op-rename-save", "Save");
        save.type = "button";
        const cancel = el(doc, "button", "btn sm learn-op-rename-cancel", "Cancel");
        cancel.type = "button";
        save.addEventListener("click", () => {
          const next = (input.value || "").replace(/\s+/g, " ").trim();
          if (!next) return;
          void decideOp(op, "rename", next);
        });
        cancel.addEventListener("click", () => {
          st.editingOp = "";
          renderReview();
        });
        editRow.append(input, save, cancel);
        li.append(top, ...(meta ? [meta] : []), editRow);
      } else {
        const acts = el(doc, "div", "learn-review-actions");
        const keepBtn = el(doc, "button", `btn sm learn-op-keep${op.keep ? " is-active" : ""}`, "Keep");
        keepBtn.type = "button";
        keepBtn.setAttribute("aria-pressed", String(Boolean(op.keep)));
        keepBtn.disabled = st.apiBusy;
        keepBtn.addEventListener("click", () => void decideOp(op, "keep"));
        const isDropped = op.choice === "drop" || (op.choice === undefined && !op.keep);
        const dropBtn = el(doc, "button", `btn sm learn-op-drop${isDropped ? " is-active" : ""}`, "Drop");
        dropBtn.type = "button";
        dropBtn.setAttribute("aria-pressed", String(isDropped));
        dropBtn.disabled = st.apiBusy;
        dropBtn.addEventListener("click", () => void decideOp(op, "drop"));
        const renBtn = el(doc, "button", "btn sm learn-op-rename", "Rename");
        renBtn.type = "button";
        renBtn.disabled = st.apiBusy;
        renBtn.addEventListener("click", () => {
          st.editingOp = op.id;
          renderReview();
        });
        acts.append(keepBtn, dropBtn, renBtn);
        li.append(top, ...(meta ? [meta] : []), acts);
      }
      ul.append(li);
    }
    if (st.review.ops.length === 0) {
      opsSection.append(el(doc, "p", "learn-review-meta", "No data calls captured."));
    }
    opsSection.append(ul);
    if (st.review.writes.length > 0) {
      opsSection.append(el(doc, "p", "learn-review-writes-head", "Seen, not saved (changes stay on the screen path)"));
      const wUl = el(doc, "ul", "learn-review-writes");
      for (const w of st.review.writes) {
        const text = w.label ? `${w.label}${w.count > 1 ? ` (${w.count})` : ""}` : `${w.method || "POST"} ${w.path || ""}`.trim();
        wUl.append(el(doc, "li", "learn-review-write", text));
      }
      opsSection.append(wUl);
    }
    body.append(opsSection);

    const keptStep = Boolean(st.review.step?.keep);
    const keptOps = st.review.ops.filter((o) => o.keep).length;
    const anythingKept = keptStep || keptOps > 0;
    const footer = el(doc, "div", "learn-review-footer");
    const saveBtn = el(doc, "button", "btn sm btn-primary learn-review-save", "Save");
    saveBtn.type = "button";
    saveBtn.disabled = st.busy || st.apiBusy || !anythingKept;
    saveBtn.addEventListener("click", () => void saveReview());
    footer.append(saveBtn);
    reviewCard.replaceChildren(head, body, footer);
  }

  function fitPanel() {
    if (!st.open || !shown() || !panel.style) return;
    const vh = Number(win?.innerHeight) || 0;
    if (vh <= 0) return;
    const top = Number(panel.getBoundingClientRect?.().top);
    const offset = Number.isFinite(top) && top > 0 ? top : 0;
    const avail = Math.floor(vh - offset - 16);
    if (avail > 0) panel.style.maxHeight = `${Math.min(620, Math.max(160, avail))}px`;
  }

  function closePanel() {
    if (!st.open) return;
    st.open = false;
    st.listAsked = false;
    render();
  }

  /** The chat's "show my skills": the panel on the list, never a watch (the toggle would start one). Answers the chat's line. */
  async function openList() {
    ctx.onOpen?.();
    st.open = true;
    st.listAsked = true;
    render();
    const failure = await refreshSkills();
    if (failure) throw new Error(`I could not load your learned skills (${failure.message})`);
    render();
    return skillsLine(st.skills);
  }
  panel.openList = openList; // chat-cards.mjs learn_list reaches it here
  closeBtn.addEventListener("click", closePanel);

  function render() {
    const visible = shown();
    const live = Boolean(st.rec || st.apiRec);
    slot.hidden = !visible;
    toggle.setAttribute("aria-expanded", String(st.open && visible));
    toggle.setAttribute("aria-pressed", String(live));
    panel.hidden = !(st.open && visible);
    fitPanel();
    toggle.className = `btn btn-small learn-toggle${live ? " btn-primary learn-live" : st.open ? " btn-primary" : ""}`;
    toggle.textContent = live ? "Watching/Learning…" : "Watch/Learn";
    toggle.disabled = st.busy || st.apiBusy || st.tryAgainRunning;
    const pane = paneNow();
    appLine.textContent = pane ? `App: ${pane.label || pane.pane_id}` : "Open an app on this machine in the canvas first.";
    startBtn.disabled = st.busy || st.apiBusy || st.tryAgainRunning || !pane || live;
    // the list can be read in any mode (K15); recording stays Apprentice only
    intro.hidden = !isVisible();
    startBox.hidden = live || !isVisible();
    recBox.hidden = !live;
    if (live) {
      const parts = [];
      if (st.rec) parts.push(`Watching: ${st.rec.name} · ${stepsText(st.rec.steps)}${st.rec.secrets ? ` · ${st.rec.secrets} secret${st.rec.secrets === 1 ? "" : "s"} not kept` : ""}`);
      if (st.apiRec) parts.push("Learning data calls");
      recStatus.textContent = parts.join(" · ");
    }
    stopBtn.disabled = st.busy || st.apiBusy;
    cancelBtn.disabled = st.busy || st.apiBusy;
    renderMsg();
    if (!st.editingOp && !st.editingStep) renderReview();
    // the Replay buttons follow busy and the pane; a rename in progress is left alone
    if (!st.editing) renderList();
    renderOps();
  }

  const isSessionActive = () => Boolean(st.rec || st.apiRec || st.busy || st.apiBusy);

  async function maybeRefreshApiStatus() {
    if (destroyed || !doFetch || !isVisible() || isHidden()) return;
    if (isSessionActive() || now() - lastApiStatusAt >= idleStatusMs) {
      await refreshApiStatus();
    }
  }

  async function applyModeData(data) {
    const next = typeof data?.mode === "string" ? data.mode : "";
    const changed = next !== st.mode;
    st.mode = next;
    // leaving Apprentice mode ends any active recording without saving it (unless alwaysShow keeps it open)
    if (!isVisible(next) && (st.rec || st.apiRec)) await cancel(true);
    if (isVisible(next)) {
      if (changed || !loadedOnce) {
        loadedOnce = true;
        await refreshSkills();
      }
      await maybeRefreshApiStatus();
    }
    if (!destroyed) render();
  }

  async function refreshMode() {
    if (isHidden()) return;
    const id = ctx.missionId?.() ?? "";
    if (!doFetch || destroyed || !id) {
      if (alwaysShow && doFetch && !destroyed) {
        if (!loadedOnce) {
          loadedOnce = true;
          await refreshSkills();
        }
        await maybeRefreshApiStatus();
        if (!destroyed) render();
        return;
      }
      if (st.mode !== "") {
        st.mode = "";
        render();
      }
      return;
    }
    try {
      const data = await api(doFetch, MODE_URL(apiBase, id));
      await applyModeData(data);
    } catch {
      if (alwaysShow && !destroyed) {
        if (!loadedOnce) {
          loadedOnce = true;
          await refreshSkills();
        }
        await maybeRefreshApiStatus();
      }
      // keep what is shown
      if (!destroyed) render();
    }
  }

  async function fetchReviews() {
    if (!doFetch || destroyed) return [];
    try {
      const data = await api(doFetch, `${apiBase}/assist/learn-reviews`);
      return Array.isArray(data?.messages) ? data.messages : [];
    } catch {
      return [];
    }
  }

  /** Answers the error when the list could not be read (it then stays as it was). */
  async function refreshSkills() {
    if (!doFetch || destroyed) return;
    let failure;
    try {
      const [data, reviewMessages, healthData] = await Promise.all([
        api(doFetch, `${apiBase}/learn/skills`),
        fetchReviews(),
        api(doFetch, `${apiBase}/skills/health`).catch(() => null),
      ]);
      st.skills = Array.isArray(data?.skills) ? data.skills : [];
      st.sharing = data?.sharing === true;
      st.waiting = Array.isArray(data?.waiting) ? data.waiting : [];
      st.ops = collectOps(st.skills, data?.ops, reviewMessages);
      if (Array.isArray(healthData?.skills)) {
        st.health = healthData.skills;
        st.healthBySkill = new Map(healthData.skills.map((h) => [h.skill, h]));
        st.healthHint = typeof healthData.chat_hint === "string" ? healthData.chat_hint : "";
      }
      if (st.editing && !st.skills.some((s) => s.id === st.editing)) st.editing = "";
      renderList();
      renderHealth();
      renderOps();
    } catch (e) {
      failure = e; // the list stays as it was
    }
    await refreshPlanner();
    return failure;
  }

  // An attached browser tab (add-on id x-<tab>-<hex>) always takes the add-on routes, even when a page forgot its source:
  // the local Watch/Learn routes never hear the owner's clicks on a tab and ask a "Record this app's data calls" card for nothing
  const isExtPane = (p) => p?.source === "browser_ext" || /^x-[A-Za-z0-9_-]+-[0-9a-f]{6}$/.test(String(p?.pane_id ?? ""));

  function ensureApiTimer() {
    if (!startTimer || pollMs <= 0 || apiTimer !== null || destroyed) return;
    apiTimer = startTimer(() => void refreshApiStatus().then(() => { if (!destroyed) render(); }), Math.min(pollMs, 2000));
    if (typeof apiTimer === "object") apiTimer?.unref?.();
  }

  function ensureRecTimer() {
    if (!startTimer || recTimer !== null || destroyed) return;
    recTimer = startTimer(() => void pollRec(), 1000);
    if (typeof recTimer === "object") recTimer?.unref?.();
  }

  async function refreshApiStatus() {
    if (!doFetch || destroyed || !isVisible() || isHidden()) return;
    lastApiStatusAt = now();
    const pane = paneNow();
    const hadApiRec = Boolean(st.apiRec);
    try {
      if (isExtPane(pane)) {
        const data = await api(doFetch, `${apiBase}/browser/learn/status?pane_id=${encodeURIComponent(pane.pane_id)}`);
        st.apiRec = data?.api?.learning && data?.api?.session ? { ...data.api.session, source: "browser_ext" } : null;
        if (data?.rec?.recording && data?.rec?.session && !st.rec) {
          const s = data.rec.session;
          st.rec = { id: s.id, name: s.name, steps: s.steps ?? 0, secrets: s.secrets ?? 0, pane_id: pane.pane_id, source: "browser_ext", frame: pane.frame };
          tellCanvas(s.id, true);
          ensureRecTimer();
        } else if (!data?.rec?.recording && st.rec && isExtPane(st.rec)) {
          endStepRec();
        }
      } else {
        const qs = pane?.pane_id ? `?pane_id=${encodeURIComponent(pane.pane_id)}` : "";
        const data = await api(doFetch, `${apiBase}/learn/api/status${qs}`);
        const sessions = Array.isArray(data?.sessions) ? data.sessions : [];
        const match = pane?.pane_id ? sessions.find((s) => s.pane_id === pane.pane_id) : sessions[0];
        st.apiRec = match || null;
      }
      if (st.apiRec) {
        ensureApiTimer();
      } else {
        endApiTimer();
        if (hadApiRec) await refreshSkills();
      }
    } catch {
      // keep current badge state
    }
  }

  function endApiTimer() {
    if (apiTimer !== null && stopTimer) stopTimer(apiTimer);
    apiTimer = null;
  }

  function fromLearnReview(r) {
    if (!r || typeof r !== "object") return null;
    const ops = (Array.isArray(r.ops) ? r.ops : []).map((o, i) => {
      const vState = o?.verify?.state;
      const status = vState === "failed" ? "failed" : vState === "unchecked" ? "unchecked" : "works";
      return {
        id: String(o.id || `op-${i + 1}`),
        name: String(o.title || o.name || o.id || `Op ${i + 1}`),
        description: Array.isArray(o.takes) && o.takes.length ? `Takes: ${o.takes.join(", ")}` : "",
        method: "",
        path: "",
        kind: "http",
        status,
        reason: o?.verify?.detail ? String(o.verify.detail) : "",
        keep: o.choice === "keep",
        choice: o.choice ?? null,
      };
    });
    const writes = (Array.isArray(r.seen_not_saved) ? r.seen_not_saved : []).map((w) => ({
      label: String(w.label || ""),
      count: Number(w.count || 0),
    }));
    return {
      review_id: String(r.id || ""),
      session_id: String(r.session_id || ""),
      app: String(r.app?.name || ""),
      ops,
      writes,
    };
  }

  function normalizeReview(data, fallbackApp) {
    if (data?.review?.id) return fromLearnReview(data.review);
    const rawOps = Array.isArray(data?.candidates)
      ? data.candidates
      : Array.isArray(data?.review?.ops)
        ? data.review.ops
        : Array.isArray(data?.endpoints)
          ? data.endpoints.filter((e) => !e.write).map((e, i) => ({
              id: `ep-${i + 1}`,
              name: `${e.method || "GET"} ${e.path || "/"}`,
              method: e.method || "GET",
              path: e.path || "/",
              kind: "http",
              status: "works",
            }))
          : [];
    const ops = rawOps.map((c, i) => {
      const failed = c.status === "failed" || c.works === false || c.verify?.state === "failed";
      return {
        id: String(c.id || c.op_id || `op-${i + 1}`),
        name: String(c.title || c.name || c.description || c.path || `Op ${i + 1}`),
        description: c.description ? String(c.description) : "",
        method: c.method ? String(c.method) : "",
        path: c.path ? String(c.path) : "",
        kind: c.kind ? String(c.kind) : "http",
        status: failed ? "failed" : "works",
        reason: c.reason || c.error || c.verify?.detail ? String(c.reason || c.error || c.verify?.detail) : "",
        keep: c.choice !== undefined ? c.choice === "keep" : c.keep !== undefined ? Boolean(c.keep) : !failed,
        choice: c.choice,
      };
    });
    const rawWrites = Array.isArray(data?.writes)
      ? data.writes
      : Array.isArray(data?.review?.writes)
        ? data.review.writes
        : Array.isArray(data?.endpoints)
          ? data.endpoints.filter((e) => e.write)
          : [];
    const writes = rawWrites.map((w) => ({ method: String(w.method || "POST"), path: String(w.path || "/") }));
    if (ops.length === 0 && writes.length === 0 && !data?.review) return null;
    return {
      review_id: data?.review_id || data?.review?.id || "",
      session_id: data?.session?.id || data?.review?.session_id || "",
      app: data?.session?.app?.name || data?.review?.app || fallbackApp || "",
      ops,
      writes,
    };
  }

  async function decideOp(op, action, name) {
    if (!st.review) return;
    if (!st.review.review_id || !doFetch) {
      if (action === "keep") op.keep = true;
      else if (action === "drop") op.keep = false;
      else if (action === "rename" && name) op.name = name;
      st.editingOp = "";
      renderReview();
      return;
    }
    st.apiBusy = true;
    renderReview();
    try {
      const body = { review_id: st.review.review_id, action, op_id: op.id, ...(name !== undefined ? { name } : {}) };
      const data = await api(doFetch, `${apiBase}/assist/learn-review`, { method: "POST", body: JSON.stringify(body) });
      if (data?.review) {
        const nextRev = fromLearnReview(data.review);
        if (nextRev) {
          st.review.ops = nextRev.ops;
          st.review.writes = nextRev.writes;
        }
      }
      st.editingOp = "";
      setMsg("", "");
    } catch (e) {
      setMsg(e.message, "bad");
    }
    st.apiBusy = false;
    render();
  }

  async function renameReviewStep(next) {
    if (!st.review?.step || !doFetch) return;
    const s = st.review.step;
    st.busy = true;
    renderReview();
    try {
      const data = await api(doFetch, `${apiBase}/learn/skills/${encodeURIComponent(s.id)}/rename`, {
        method: "POST",
        body: JSON.stringify({ name: next }),
      });
      if (data?.skill) {
        s.name = data.skill.name ?? next;
        s.title = data.skill.title ?? (s.appName ? `${s.appName}: ${next}` : next);
      } else {
        s.name = next;
        s.title = s.appName ? `${s.appName}: ${next}` : next;
      }
      st.editingStep = false;
      setMsg("", "");
    } catch (e) {
      setMsg(e.message, "bad");
    }
    st.busy = false;
    render();
  }

  async function saveReview() {
    if (!st.review || !doFetch) return;
    const step = st.review.step;
    const keptStep = Boolean(step?.keep);
    const keptOps = st.review.ops.filter((o) => o.keep);
    if (!keptStep && keptOps.length === 0) return;
    st.busy = true;
    st.apiBusy = true;
    render();
    try {
      const notes = [];
      if (step && !step.keep) {
        await api(doFetch, `${apiBase}/learn/skills/${encodeURIComponent(step.id)}`, { method: "DELETE" });
      } else if (step && step.keep) {
        notes.push(step.title);
      }
      if (keptOps.length > 0) {
        if (!st.review.review_id) {
          setMsg("Open the review card in Agent Chat to save these data calls.", "bad");
          st.busy = false;
          st.apiBusy = false;
          render();
          return;
        }
        const data = await api(doFetch, `${apiBase}/assist/learn-review`, {
          method: "POST",
          body: JSON.stringify({ review_id: st.review.review_id, action: "save" }),
        });
        notes.push(data?.review?.saved?.message || data?.message || `${keptOps.length} data call${keptOps.length === 1 ? "" : "s"}`);
      }
      st.review = null;
      st.editingStep = false;
      st.editingOp = "";
      setMsg(notes.length ? `Saved: ${notes.join(" · ")}.` : "Saved.", "ok");
      await refreshSkills();
    } catch (e) {
      setMsg(e.message, "bad");
    }
    st.busy = false;
    st.apiBusy = false;
    render();
  }

  function endStepRec() {
    const endedId = st.rec?.id;
    st.rec = null;
    endRecTimer();
    if (endedId) tellCanvas(endedId, false);
    render();
    if (endedId) void refreshSkills();
  }

  async function pollRec() {
    if (!st.rec || !doFetch || destroyed || isHidden()) return;
    try {
      const s = isExtPane(st.rec)
        ? await api(doFetch, `${apiBase}/browser/learn/status?pane_id=${encodeURIComponent(st.rec.pane_id)}`).then((d) => (d?.rec?.recording ? d.rec.session : null))
        : (await api(doFetch, `${apiBase}/learn/${encodeURIComponent(st.rec.id)}`))?.session;
      if (!s || s.state !== "recording") {
        endStepRec();
        return;
      }
      if (st.rec) {
        st.rec.steps = s.steps ?? st.rec.steps;
        st.rec.secrets = s.secrets ?? 0;
        render();
      }
    } catch (e) {
      if (e?.code === "E_NOT_FOUND") {
        endStepRec();
      }
      // a poll that fails keeps the last count
    }
  }

  function endRecTimer() {
    if (recTimer !== null && stopTimer) stopTimer(recTimer);
    recTimer = null;
  }

  async function start() {
    if (st.busy || st.apiBusy || !doFetch) return;
    const pane = paneNow();
    if (!pane) {
      ctx.onOpen?.();
      st.open = true;
      setMsg("Open an app on this machine in the canvas first.", "bad");
      render();
      return;
    }
    const typed = (nameInput.value || "").replace(/\s+/g, " ").trim();
    const name = typed || (pane.label ? `${pane.label} task` : "Learned task");
    ctx.onOpen?.();
    st.busy = true;
    st.apiBusy = true;
    st.open = true;
    st.review = null;
    st.editingStep = false;
    st.editingOp = "";
    render();

    const ext = isExtPane(pane);
    let stepRes;
    let apiRes;
    if (ext) {
      try {
        const res = await api(doFetch, `${apiBase}/browser/learn/watch/start`, {
          method: "POST",
          body: JSON.stringify({ pane_id: pane.pane_id, name, ...(pane.label ? { app_name: pane.label } : {}) }),
        });
        stepRes = res.rec
          ? { status: "fulfilled", value: res.rec }
          : { status: "rejected", reason: new Error(res.rec_error || "unavailable") };
        apiRes = res.api
          ? { status: "fulfilled", value: res.api }
          : { status: "rejected", reason: new Error(res.api_error || "unavailable") };
      } catch (err) {
        stepRes = { status: "rejected", reason: err };
        apiRes = { status: "rejected", reason: err };
      }
    } else {
      const apiBody = { pane_id: pane.pane_id, ...(pane.label ? { app_name: pane.label } : {}) };
      const recP = api(doFetch, `${apiBase}/learn/start`, { method: "POST", body: JSON.stringify({ name, pane_id: pane.pane_id }) });
      const apiP = api(doFetch, `${apiBase}/learn/api/start`, { method: "POST", body: JSON.stringify(apiBody) });
      [stepRes, apiRes] = await Promise.allSettled([recP, apiP]);
    }

    if (stepRes.status === "fulfilled") {
      const s = stepRes.value.session;
      st.rec = { id: s.id, name: s.name, steps: 0, secrets: 0, pane_id: pane.pane_id, ...(ext ? { source: "browser_ext" } : {}), frame: pane.frame };
      tellCanvas(s.id, true);
      ensureRecTimer();
    }
    if (apiRes.status === "fulfilled") {
      st.apiRec = ext ? { ...apiRes.value.session, source: "browser_ext" } : apiRes.value.session;
      ensureApiTimer();
    }

    if (stepRes.status === "fulfilled" && apiRes.status === "fulfilled") {
      setMsg("", "");
    } else if (stepRes.status === "fulfilled" && apiRes.status === "rejected") {
      setMsg(`Data calls could not start (${apiRes.reason?.message || "unavailable"}); still watching steps.`, "");
    } else if (stepRes.status === "rejected" && apiRes.status === "fulfilled") {
      setMsg(`Steps could not start (${stepRes.reason?.message || "unavailable"}); still learning data calls.`, "");
    } else {
      setMsg(`Could not start: ${stepRes.reason?.message || apiRes.reason?.message || "unavailable"}`, "bad");
    }

    st.busy = false;
    st.apiBusy = false;
    render();
  }

  async function stop() {
    if (!st.rec && !st.apiRec) return;
    st.busy = true;
    st.apiBusy = true;
    render();
    const rec = st.rec;
    const apiRec = st.apiRec;
    let stepSkill = null;
    let stepErr = null;
    let apiRev = null;
    let apiErr = null;

    if (rec) {
      try {
        await pollRec();
        const data = isExtPane(rec)
          ? await api(doFetch, `${apiBase}/browser/learn/rec/stop`, { method: "POST", body: JSON.stringify({ pane_id: rec.pane_id, save: true }) })
          : await api(doFetch, `${apiBase}/learn/${encodeURIComponent(rec.id)}/stop`, { method: "POST", body: JSON.stringify({ save: true }) });
        stepSkill = data?.skill || null;
      } catch (e) {
        stepErr = e;
      }
      tellCanvas(rec.id, false);
      endRecTimer();
      st.rec = null;
      nameInput.value = "";
    }

    if (apiRec) {
      try {
        const data = isExtPane(apiRec)
          ? await api(doFetch, `${apiBase}/browser/learn/api/stop`, { method: "POST", body: JSON.stringify({ pane_id: apiRec.pane_id }) })
          : await api(doFetch, `${apiBase}/learn/api/stop`, {
              method: "POST",
              body: JSON.stringify({ session_id: apiRec.id, pane_id: apiRec.pane_id }),
            });
        if (data?.review_id || (Array.isArray(data?.endpoints) && data.endpoints.length > 0)) {
          const msgs = await fetchReviews();
          const match = msgs.find((m) => m?.review && (m.review.id === data?.review_id || m.review.session_id === apiRec.id));
          if (match?.review) apiRev = fromLearnReview(match.review);
        }
        if (!apiRev) apiRev = normalizeReview(data, apiRec.app?.name || "");
      } catch (e) {
        apiErr = e;
      }
      endApiTimer();
      st.apiRec = null;
    }

    if (stepSkill || apiRev) {
      st.review = {
        review_id: apiRev?.review_id || "",
        session_id: apiRev?.session_id || "",
        app: apiRev?.app || stepSkill?.app?.name || paneNow()?.label || "",
        step: stepSkill ? {
          id: stepSkill.id,
          title: stepSkill.title,
          name: stepSkill.name,
          steps: stepSkill.steps ?? 0,
          keep: true,
          appName: stepSkill.app?.name || "",
        } : null,
        stepNote: stepErr ? stepErr.message : "",
        ops: apiRev?.ops || [],
        writes: apiRev?.writes || [],
      };
      st.editingStep = false;
      st.editingOp = "";
      st.open = true;
      setMsg("", "");
    } else if (stepErr || apiErr) {
      setMsg((stepErr || apiErr).message, "bad");
    }

    await refreshSkills();
    st.busy = false;
    st.apiBusy = false;
    render();
  }

  async function cancel(quiet = false) {
    if (!st.rec && !st.apiRec) return;
    const rec = st.rec;
    const apiRec = st.apiRec;
    st.busy = true;
    st.apiBusy = true;
    render();
    if (rec) {
      try {
        if (isExtPane(rec)) {
          await api(doFetch, `${apiBase}/browser/learn/rec/stop`, { method: "POST", body: JSON.stringify({ pane_id: rec.pane_id, save: false }) });
        } else {
          await api(doFetch, `${apiBase}/learn/${encodeURIComponent(rec.id)}/stop`, { method: "POST", body: JSON.stringify({ save: false }) });
        }
      } catch {
        // already gone on the server: fine
      }
      tellCanvas(rec.id, false);
      endRecTimer();
      st.rec = null;
    }
    if (apiRec) {
      try {
        if (isExtPane(apiRec)) {
          await api(doFetch, `${apiBase}/browser/learn/api/stop`, { method: "POST", body: JSON.stringify({ pane_id: apiRec.pane_id }) });
        } else {
          await api(doFetch, `${apiBase}/learn/api/stop`, {
            method: "POST",
            body: JSON.stringify({ session_id: apiRec.id, pane_id: apiRec.pane_id }),
          });
        }
      } catch {
        // already gone on the server: fine
      }
      endApiTimer();
      st.apiRec = null;
    }
    st.busy = false;
    st.apiBusy = false;
    if (!quiet) setMsg("Stopped. Nothing was saved.", "");
    render();
  }

  async function replayIt(s) {
    const pane = paneNow();
    if (!pane) return setMsg("Open the app in the canvas first.", "bad");
    st.busy = true;
    setMsg(`Running ${s.title}…`, "");
    renderList();
    try {
      const r = await api(doFetch, `${apiBase}/learn/skills/${encodeURIComponent(s.id)}/replay`, { method: "POST", body: JSON.stringify({ pane_id: pane.pane_id }) });
      const notes = (r.steps || []).map((x) => x.note).filter(Boolean);
      setMsg([r.message, ...notes].join(" "), r.status === "done" ? "ok" : "bad");
    } catch (e) {
      setMsg(e.message, "bad");
    }
    st.busy = false;
    renderList();
  }

  async function rename(s, next) {
    try {
      await api(doFetch, `${apiBase}/learn/skills/${encodeURIComponent(s.id)}/rename`, { method: "POST", body: JSON.stringify({ name: next }) });
      st.editing = "";
      setMsg("Renamed.", "ok");
      await refreshSkills();
    } catch (e) {
      setMsg(e.message, "bad");
    }
  }

  async function remove(s, scope) {
    if (st.confirmDelete !== s.id) {
      st.confirmDelete = s.id;
      st.editing = "";
      renderList();
      return;
    }
    st.confirmDelete = "";
    try {
      await api(doFetch, `${apiBase}/learn/skills/${encodeURIComponent(s.id)}${scope ? `?scope=${scope}` : ""}`, { method: "DELETE" });
      const done = { all: `Deleted ${s.title}. It leaves the other machines in a few minutes.`, here: `Removed ${s.title} from this machine only.` };
      setMsg(done[scope] ?? `Deleted ${s.title}.`, "ok");
      await refreshSkills();
    } catch (e) {
      setMsg(e.message, "bad");
      renderList();
    }
  }

  function originOfUrl(u) {
    try {
      return u ? new URL(u).origin : "";
    } catch {
      return "";
    }
  }

  function pickPaneForSkill(s) {
    const want = originOfUrl(s?.app?.origin);
    const all = typeof ctx.getPanes === "function" ? ctx.getPanes() : [];
    if (Array.isArray(all) && want) {
      const hit = all.find((p) => p?.pane_id && originOfUrl(p.origin || p.url || p.app) === want);
      if (hit) return hit.pane_id;
    }
    const cur = paneNow();
    if (cur?.pane_id) {
      const curOrigin = originOfUrl(cur.origin || cur.url || cur.app);
      if (!curOrigin || !want || curOrigin === want) return cur.pane_id;
    }
    return "";
  }

  async function tryAgainNotWorking() {
    if (!doFetch || st.tryAgainRunning) return;
    st.confirmTryAgain = false;
    st.confirmDeleteAll = false;
    st.tryAgainRunning = true;
    st.tryAgainStop = false;
    st.tryAgainProgress = "";
    render();
    await refreshSkills();
    if (destroyed) return;
    const { notWorking } = splitSkillsByHealth(st.skills, st.healthBySkill);
    if (notWorking.length === 0) {
      st.tryAgainRunning = false;
      setMsg("No not working skills to try again.", "ok");
      render();
      return;
    }
    const nowWorking = [];
    const stillNotWorking = [];
    for (let i = 0; i < notWorking.length; i++) {
      if (destroyed || st.tryAgainStop) break;
      const s = notWorking[i];
      const label = s.title || s.name || s.id;
      st.tryAgainProgress = `${i + 1} of ${notWorking.length}: ${label}`;
      setMsg(st.tryAgainProgress, "");
      renderList();
      const paneId = pickPaneForSkill(s);
      if (!paneId) {
        stillNotWorking.push({ name: label, reason: `open ${s.app?.name || "the app"} in the canvas first` });
        continue;
      }
      try {
        const r = await api(doFetch, `${apiBase}/learn/skills/${encodeURIComponent(s.id)}/relearn`, {
          method: "POST",
          body: JSON.stringify({ pane_id: paneId }),
        });
        if (r?.status === "working") {
          nowWorking.push(label);
        } else {
          stillNotWorking.push({ name: label, reason: r?.reason || "did not pass its check" });
        }
      } catch (e) {
        stillNotWorking.push({ name: label, reason: e?.message || "re-learn failed" });
      }
    }
    if (destroyed) return;
    const stopped = st.tryAgainStop;
    st.tryAgainRunning = false;
    st.tryAgainStop = false;
    st.tryAgainProgress = "";
    await refreshSkills();
    if (destroyed) return;
    const head = `${stopped ? "Stopped. " : ""}Now working: ${nowWorking.length}, still not working: ${stillNotWorking.length}`;
    if (stillNotWorking.length > 0) {
      const reasons = stillNotWorking.map((x) => `${x.name} (still not working: ${x.reason})`).join("; ");
      setMsg(`${head}: ${reasons}.`, "bad");
    } else {
      setMsg(`${head}.`, "ok");
    }
    render();
  }

  async function removeAllNotWorking() {
    st.confirmDeleteAll = false;
    await refreshSkills();
    const { notWorking } = splitSkillsByHealth(st.skills, st.healthBySkill);
    if (notWorking.length === 0) {
      setMsg("No not working skills to delete.", "ok");
      renderList();
      return;
    }
    const scope = st.sharing ? "all" : "";
    let deleted = 0;
    const failed = [];
    for (const s of notWorking) {
      try {
        await api(doFetch, `${apiBase}/learn/skills/${encodeURIComponent(s.id)}${scope ? `?scope=${scope}` : ""}`, { method: "DELETE" });
        deleted++;
      } catch {
        failed.push(s.title || s.name || s.id);
      }
    }
    if (failed.length > 0) {
      setMsg(`Deleted ${deleted} of ${notWorking.length}; ${failed.length} could not be deleted (${failed.join(", ")})`, "bad");
    } else {
      setMsg(`Deleted ${deleted} of ${notWorking.length} not working skill${notWorking.length === 1 ? "" : "s"}.`, "ok");
    }
    await refreshSkills();
  }

  toggle.addEventListener("click", () => {
    if (st.busy || st.apiBusy || st.tryAgainRunning) return;
    if (st.rec || st.apiRec || st.review) {
      st.open = !st.open;
      if (st.open) ctx.onOpen?.();
      render();
      if (st.open) void refreshSkills();
      return;
    }
    if (st.open) return closePanel();
    if (paneNow()) {
      void start();
      return;
    }
    ctx.onOpen?.();
    st.open = true;
    render();
    void refreshSkills();
  });
  win?.addEventListener?.("resize", fitPanel);
  startBtn.addEventListener("click", () => void start());
  stopBtn.addEventListener("click", () => void stop());
  cancelBtn.addEventListener("click", () => void cancel());
  nameInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault?.();
      void start();
    }
  });

  if (pollMs > 0 && doFetch) {
    if (ctx.feed) {
      unsubMode = ctx.feed.subscribe({
        key: `${apiBase}:mode`,
        getUrl: () => {
          const id = ctx.missionId?.() ?? "";
          return id ? MODE_URL(apiBase, id) : "";
        },
        intervalMs: pollMs,
        fetch: doFetch,
        onData: (data) => void applyModeData(data),
      });
    } else {
      let modeInFlight = false;
      const pollMode = async () => {
        if (destroyed || modeInFlight || doc?.visibilityState === "hidden") return;
        modeInFlight = true;
        try {
          await refreshMode();
        } finally {
          modeInFlight = false;
        }
      };
      const onVisibility = () => {
        if (!destroyed && doc?.visibilityState !== "hidden") void pollMode();
      };
      doc?.addEventListener?.("visibilitychange", onVisibility);
      const modeTimer = startTimer(() => void pollMode(), pollMs);
      modeTimer?.unref?.();
      unsubMode = () => {
        stopTimer(modeTimer);
        doc?.removeEventListener?.("visibilitychange", onVisibility);
      };
    }
  }
  slot.hidden = true;
  renderList();
  renderOps();
  render();
  void refreshMode();

  return {
    refresh: refreshMode,
    refreshSkills,
    closePanel,
    state: () => ({
      mode: st.mode,
      open: st.open,
      recording: st.rec ? { ...st.rec, frame: undefined } : null,
      apiRecording: st.apiRec ? { ...st.apiRec } : null,
      review: st.review ? { ...st.review, ops: st.review.ops.map((o) => ({ ...o })) } : null,
      skills: st.skills.length,
      ops: st.ops.length,
    }),
    destroy() {
      destroyed = true;
      win?.removeEventListener?.("resize", fitPanel);
      endRecTimer();
      endApiTimer();
      unsubMode?.();
      unsubMode = null;
      if (st.rec) tellCanvas(st.rec.id, false);
      slot.replaceChildren();
      delete slot.dataset.learnMounted;
    },
  };
}
