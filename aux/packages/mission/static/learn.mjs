// "Watch me" (R72): learn by watching, part of Apprentice mode (Cheng 30 Nov: "The mode to learn is part of the apprentice
// mode"). On each Operation canvas header, in Apprentice mode only: the owner names a skill ("show cloud layer"), presses
// Start, takes over the app and does the task by hand; Stop saves a skill tied to that app ("<app name>: show cloud layer").
// The owner can list, replay, rename and delete the learned skills. Server: /mission/api/learn/* (mission/src/learn/http.ts).
// While recording, this page tells the embedded canvas the session id (postMessage trellis-learn); the canvas then shows each
// input batch to the learn service before the app receives it (canvas/static/lib/learn-tap.mjs).
// Plain ES module, no build step. All text goes in through textContent; nothing writes HTML.

const API_BASE = "/mission/api";
const MODE_URL = (base, id) => `${base}/${encodeURIComponent(id)}/mode`;

function el(doc, tag, cls, text) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null && text !== "") n.textContent = String(text);
  return n;
}

function ensureCss(doc) {
  if (!doc?.head || typeof doc.createElement !== "function") return;
  if (doc.querySelector?.('link[data-trellis-learn-css="1"]')) return;
  const href = import.meta?.url ? new URL("./learn.css", import.meta.url).href : "/mission/static/learn.css";
  if (!href.startsWith("http:") && !href.startsWith("https:") && !href.startsWith("/")) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.setAttribute("data-trellis-learn-css", "1");
  doc.head.append(link);
}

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

/** Learning lives inside Apprentice mode (wire name "advisor"). */
export function learnVisible(mode) {
  return mode === "advisor";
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
  ensureCss(doc);
  const doFetch = ctx.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const apiBase = ctx.apiBase ?? API_BASE;
  const win = ctx.win ?? (typeof window !== "undefined" ? window : null);
  const startTimer = ctx.setInterval ?? (typeof setInterval === "function" ? setInterval.bind(globalThis) : null);
  const stopTimer = ctx.clearInterval ?? (typeof clearInterval === "function" ? clearInterval.bind(globalThis) : null);
  const pollMs = ctx.pollMs ?? 4000;

  const st = {
    mode: "",
    open: false,
    busy: false,
    rec: null, // {id, name, steps, secrets, pane_id}
    skills: [],
    editing: "", // skill id being renamed
    confirmDelete: "",
    msg: "",
    msgTone: "",
  };
  let destroyed = false;
  let recTimer = null;
  let modeTimer = null;

  const root = el(doc, "span", "learn");
  const toggle = el(doc, "button", "btn sm learn-toggle", "Watch me");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", "false");
  toggle.title = "Teach Trellis a task by doing it once";
  const panel = el(doc, "div", "learn-panel");
  panel.hidden = true;
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", "Learn by watching");

  const intro = el(doc, "p", "learn-intro", "Show me once: name it, press Start, take over the app and do it by hand. I keep it as a skill for this app. Passwords are never saved.");
  const startBox = el(doc, "div", "learn-start");
  const nameLabel = el(doc, "label", "learn-label", "Name of the skill");
  const nameInput = el(doc, "input", "learn-name");
  nameInput.type = "text";
  nameInput.setAttribute("placeholder", "for example: show cloud layer");
  nameInput.setAttribute("maxlength", "80");
  nameInput.setAttribute("aria-label", "Name of the skill");
  const appLine = el(doc, "p", "learn-app");
  const startBtn = el(doc, "button", "btn sm btn-primary learn-start-btn", "Start watching");
  startBtn.type = "button";
  startBox.append(nameLabel, nameInput, appLine, startBtn);

  const recBox = el(doc, "div", "learn-rec");
  recBox.hidden = true;
  const recStatus = el(doc, "p", "learn-rec-status");
  recStatus.setAttribute("role", "status");
  const recHint = el(doc, "p", "learn-hint", "Press Take over in the app, then do the task. Every click, key and scroll becomes a step.");
  const recActions = el(doc, "div", "learn-actions");
  const stopBtn = el(doc, "button", "btn sm btn-primary learn-stop", "Stop and save");
  stopBtn.type = "button";
  const cancelBtn = el(doc, "button", "btn sm learn-cancel", "Cancel");
  cancelBtn.type = "button";
  recActions.append(stopBtn, cancelBtn);
  recBox.append(recStatus, recHint, recActions);

  const msg = el(doc, "p", "learn-msg");
  msg.setAttribute("role", "status");
  msg.hidden = true;
  const listHead = el(doc, "h3", "learn-list-head", "Learned skills");
  const list = el(doc, "ul", "learn-list");
  panel.append(intro, startBox, recBox, msg, listHead, list);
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

  function renderList() {
    const rows = st.skills.map((s) => {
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
      const acts = el(doc, "span", "learn-item-actions");
      const replay = el(doc, "button", "btn sm learn-replay", "Replay");
      replay.type = "button";
      replay.disabled = st.busy || !paneNow();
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
      li.append(title, meta, acts);
      return li;
    });
    if (rows.length === 0) {
      const empty = el(doc, "li", "learn-empty", "Nothing learned yet.");
      list.replaceChildren(empty);
    } else list.replaceChildren(...rows);
  }

  function render() {
    const visible = learnVisible(st.mode);
    slot.hidden = !visible;
    toggle.setAttribute("aria-expanded", String(st.open && visible));
    panel.hidden = !(st.open && visible);
    toggle.className = `btn sm learn-toggle${st.rec ? " learn-live" : ""}`;
    toggle.textContent = st.rec ? "Watching…" : "Watch me";
    const pane = paneNow();
    appLine.textContent = pane ? `App: ${pane.label || pane.pane_id}` : "Open an app on this machine in the canvas first.";
    startBtn.disabled = st.busy || !pane || Boolean(st.rec);
    startBox.hidden = Boolean(st.rec);
    recBox.hidden = !st.rec;
    if (st.rec) {
      recStatus.textContent = `Watching: ${st.rec.name} · ${stepsText(st.rec.steps)}${st.rec.secrets ? ` · ${st.rec.secrets} secret${st.rec.secrets === 1 ? "" : "s"} not kept` : ""}`;
    }
    stopBtn.disabled = st.busy;
    cancelBtn.disabled = st.busy;
    renderMsg();
    // the Replay buttons follow busy and the pane; a rename in progress is left alone
    if (!st.editing) renderList();
  }

  async function refreshMode() {
    const id = ctx.missionId?.() ?? "";
    if (!doFetch || destroyed || !id) {
      if (st.mode !== "") {
        st.mode = "";
        render();
      }
      return;
    }
    try {
      const data = await api(doFetch, MODE_URL(apiBase, id));
      const next = typeof data?.mode === "string" ? data.mode : "";
      if (next !== st.mode) {
        st.mode = next;
        // leaving Apprentice mode ends a recording without saving it
        if (!learnVisible(next) && st.rec) await cancel(true);
        if (learnVisible(next)) await refreshSkills();
      }
    } catch {
      // keep what is shown
    }
    if (!destroyed) render();
  }

  async function refreshSkills() {
    if (!doFetch || destroyed) return;
    try {
      const data = await api(doFetch, `${apiBase}/learn/skills`);
      st.skills = Array.isArray(data?.skills) ? data.skills : [];
      if (st.editing && !st.skills.some((s) => s.id === st.editing)) st.editing = "";
      renderList();
    } catch {
      // the list stays as it was
    }
  }

  async function pollRec() {
    if (!st.rec || !doFetch || destroyed) return;
    try {
      const data = await api(doFetch, `${apiBase}/learn/${encodeURIComponent(st.rec.id)}`);
      const s = data?.session;
      if (s && st.rec) {
        st.rec.steps = s.steps ?? st.rec.steps;
        st.rec.secrets = s.secrets ?? 0;
        render();
      }
    } catch {
      // a poll that fails keeps the last count
    }
  }

  function endRecTimer() {
    if (recTimer !== null && stopTimer) stopTimer(recTimer);
    recTimer = null;
  }

  async function start() {
    const pane = paneNow();
    const name = (nameInput.value || "").replace(/\s+/g, " ").trim();
    if (!pane) return setMsg("Open an app on this machine in the canvas first.", "bad");
    if (name === "") {
      setMsg("Give the skill a name first, for example: show cloud layer", "bad");
      nameInput.focus?.();
      return;
    }
    st.busy = true;
    render();
    try {
      const data = await api(doFetch, `${apiBase}/learn/start`, { method: "POST", body: JSON.stringify({ name, pane_id: pane.pane_id }) });
      const s = data.session;
      st.rec = { id: s.id, name: s.name, steps: 0, secrets: 0, pane_id: pane.pane_id, frame: pane.frame };
      tellCanvas(s.id, true);
      if (startTimer) {
        recTimer = startTimer(() => void pollRec(), 1000);
        if (typeof recTimer === "object") recTimer?.unref?.();
      }
      setMsg("", "");
    } catch (e) {
      setMsg(`Could not start: ${e.message}`, "bad");
    }
    st.busy = false;
    render();
  }

  async function stop() {
    if (!st.rec) return;
    st.busy = true;
    render();
    const rec = st.rec;
    try {
      await pollRec();
      const data = await api(doFetch, `${apiBase}/learn/${encodeURIComponent(rec.id)}/stop`, { method: "POST", body: JSON.stringify({ save: true }) });
      tellCanvas(rec.id, false);
      endRecTimer();
      st.rec = null;
      nameInput.value = "";
      setMsg(`Saved: ${data.skill.title} (${stepsText(data.skill.steps)}). Ask any agent to "${data.skill.name}" in this app.`, "ok");
      await refreshSkills();
    } catch (e) {
      // nothing recorded or a name clash: the recording stays open so the owner can go on or cancel
      setMsg(e.message, "bad");
    }
    st.busy = false;
    render();
  }

  async function cancel(quiet = false) {
    if (!st.rec) return;
    const rec = st.rec;
    st.busy = true;
    render();
    try {
      await api(doFetch, `${apiBase}/learn/${encodeURIComponent(rec.id)}/stop`, { method: "POST", body: JSON.stringify({ save: false }) });
    } catch {
      // already gone on the server: fine
    }
    tellCanvas(rec.id, false);
    endRecTimer();
    st.rec = null;
    st.busy = false;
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

  async function remove(s) {
    if (st.confirmDelete !== s.id) {
      st.confirmDelete = s.id;
      st.editing = "";
      renderList();
      return;
    }
    st.confirmDelete = "";
    try {
      await api(doFetch, `${apiBase}/learn/skills/${encodeURIComponent(s.id)}`, { method: "DELETE" });
      setMsg(`Deleted ${s.title}.`, "ok");
      await refreshSkills();
    } catch (e) {
      setMsg(e.message, "bad");
      renderList();
    }
  }

  toggle.addEventListener("click", () => {
    st.open = !st.open;
    render();
    if (st.open) void refreshSkills();
  });
  startBtn.addEventListener("click", () => void start());
  stopBtn.addEventListener("click", () => void stop());
  cancelBtn.addEventListener("click", () => void cancel());
  nameInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault?.();
      void start();
    }
  });

  if (startTimer && pollMs > 0) {
    modeTimer = startTimer(() => void refreshMode(), pollMs);
    if (typeof modeTimer === "object") modeTimer?.unref?.();
  }
  slot.hidden = true;
  renderList();
  render();
  void refreshMode();

  return {
    refresh: refreshMode,
    refreshSkills,
    state: () => ({ mode: st.mode, open: st.open, recording: st.rec ? { ...st.rec, frame: undefined } : null, skills: st.skills.length }),
    destroy() {
      destroyed = true;
      endRecTimer();
      if (modeTimer !== null && stopTimer) stopTimer(modeTimer);
      if (st.rec) tellCanvas(st.rec.id, false);
      slot.replaceChildren();
      delete slot.dataset.learnMounted;
    },
  };
}
