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
  const pollMs = ctx.pollMs ?? 8000;

  const st = {
    mode: "",
    open: false,
    busy: false,
    apiBusy: false,
    rec: null, // {id, name, steps, secrets, pane_id}
    apiRec: null, // {id, pane_id, app, state, seen, calls, writes}
    review: null, // {session_id, app, ops: [], writes: []}
    editingOp: "", // review op id being renamed
    skills: [],
    ops: [],
    editing: "", // skill id being renamed
    confirmDelete: "",
    msg: "",
    msgTone: "",
  };
  let destroyed = false;
  let recTimer = null;
  let apiTimer = null;
  let unsubMode = null;

  const root = el(doc, "span", "learn");
  const toggle = el(doc, "button", "btn sm learn-toggle", "Watch me");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", "false");
  toggle.title = "Teach Trellis a task by doing it once";
  const apiToggle = el(doc, "button", "btn sm learn-api-toggle", "Learn API");
  apiToggle.type = "button";
  apiToggle.setAttribute("aria-pressed", "false");
  apiToggle.title = "Learn this app's read-only API calls in Apprentice mode";
  const apiBadge = el(doc, "span", "learn-api-badge", "Learning API");
  apiBadge.setAttribute("role", "status");
  apiBadge.hidden = true;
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

  const reviewCard = el(doc, "section", "learn-review-card");
  reviewCard.setAttribute("aria-label", "Review learned API ops");
  reviewCard.hidden = true;

  const listHead = el(doc, "h3", "learn-list-head", "Learned skills");
  const list = el(doc, "ul", "learn-list");
  const opsHead = el(doc, "h3", "learn-ops-head", "Learned ops");
  const opsList = el(doc, "ul", "learn-ops-list");
  panel.append(reviewCard, msg, intro, startBox, recBox, listHead, list, opsHead, opsList);
  root.append(toggle, apiToggle, apiBadge, panel);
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
    const title = el(doc, "h3", "learn-review-title", st.review.app ? `Review learned ops · ${st.review.app}` : "Review learned ops");
    const dismiss = el(doc, "button", "btn sm learn-review-dismiss", "Close");
    dismiss.type = "button";
    dismiss.addEventListener("click", () => {
      st.review = null;
      st.editingOp = "";
      renderReview();
    });
    head.append(title, dismiss);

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

    const body = el(doc, "div", "learn-review-body");
    body.append(ul);
    if (st.review.writes.length > 0) {
      body.append(el(doc, "p", "learn-review-writes-head", "Seen, not saved (changes stay on the screen path)"));
      const wUl = el(doc, "ul", "learn-review-writes");
      for (const w of st.review.writes) {
        const text = w.label ? `${w.label}${w.count > 1 ? ` (${w.count})` : ""}` : `${w.method || "POST"} ${w.path || ""}`.trim();
        wUl.append(el(doc, "li", "learn-review-write", text));
      }
      body.append(wUl);
    }

    const keptCount = st.review.ops.filter((o) => o.keep).length;
    const footer = el(doc, "div", "learn-review-footer");
    const saveBtn = el(doc, "button", "btn sm btn-primary learn-review-save", keptCount > 0 ? `Save ${keptCount} kept op${keptCount === 1 ? "" : "s"}` : "Save kept ops");
    saveBtn.type = "button";
    saveBtn.disabled = st.busy || st.apiBusy || keptCount === 0;
    saveBtn.addEventListener("click", () => void saveReview());
    footer.append(saveBtn);
    reviewCard.replaceChildren(head, body, footer);
  }

  function render() {
    const visible = learnVisible(st.mode);
    slot.hidden = !visible;
    toggle.setAttribute("aria-expanded", String(st.open && visible));
    panel.hidden = !(st.open && visible);
    toggle.className = `btn sm learn-toggle${st.rec ? " learn-live" : ""}`;
    toggle.textContent = st.rec ? "Watching…" : "Watch me";
    apiToggle.className = `btn sm learn-api-toggle${st.apiRec ? " learn-api-live" : ""}`;
    apiToggle.setAttribute("aria-pressed", String(Boolean(st.apiRec)));
    apiToggle.disabled = st.apiBusy;
    apiBadge.hidden = !(visible && st.apiRec);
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
    if (!st.editingOp) renderReview();
    // the Replay buttons follow busy and the pane; a rename in progress is left alone
    if (!st.editing) renderList();
    renderOps();
  }

  async function applyModeData(data) {
    const next = typeof data?.mode === "string" ? data.mode : "";
    if (next !== st.mode) {
      st.mode = next;
      // leaving Apprentice mode ends a recording without saving it
      if (!learnVisible(next) && st.rec) await cancel(true);
      if (!learnVisible(next) && st.apiRec) await stopApi(true);
      if (learnVisible(next)) {
        await refreshSkills();
        await refreshApiStatus();
      }
    } else if (learnVisible(next)) {
      await refreshApiStatus();
    }
    if (!destroyed) render();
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
      await applyModeData(data);
    } catch {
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

  async function refreshSkills() {
    if (!doFetch || destroyed) return;
    try {
      const [data, reviewMessages] = await Promise.all([api(doFetch, `${apiBase}/learn/skills`), fetchReviews()]);
      st.skills = Array.isArray(data?.skills) ? data.skills : [];
      st.ops = collectOps(st.skills, data?.ops, reviewMessages);
      if (st.editing && !st.skills.some((s) => s.id === st.editing)) st.editing = "";
      renderList();
      renderOps();
    } catch {
      // the list stays as it was
    }
  }

  async function refreshApiStatus() {
    if (!doFetch || destroyed || !learnVisible(st.mode)) return;
    const pane = paneNow();
    try {
      const qs = pane?.pane_id ? `?pane_id=${encodeURIComponent(pane.pane_id)}` : "";
      const data = await api(doFetch, `${apiBase}/learn/api/status${qs}`);
      const sessions = Array.isArray(data?.sessions) ? data.sessions : [];
      const match = pane?.pane_id ? sessions.find((s) => s.pane_id === pane.pane_id) : sessions[0];
      st.apiRec = match || null;
      if (!st.apiRec) endApiTimer();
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

  async function toggleApi() {
    if (st.apiBusy || !doFetch) return;
    if (st.apiRec) {
      await stopApi(false);
      return;
    }
    const pane = paneNow();
    if (!pane) {
      st.open = true;
      setMsg("Open an app on this machine in the canvas first.", "bad");
      render();
      return;
    }
    st.apiBusy = true;
    render();
    try {
      const body = { pane_id: pane.pane_id, ...(pane.label ? { app_name: pane.label } : {}) };
      const data = await api(doFetch, `${apiBase}/learn/api/start`, { method: "POST", body: JSON.stringify(body) });
      st.apiRec = data.session;
      setMsg("", "");
      if (startTimer && pollMs > 0 && apiTimer === null) {
        apiTimer = startTimer(() => void refreshApiStatus().then(() => { if (!destroyed) render(); }), Math.min(pollMs, 2000));
        if (typeof apiTimer === "object") apiTimer?.unref?.();
      }
    } catch (e) {
      st.open = true;
      setMsg(`Could not start Learn API: ${e.message}`, "bad");
    }
    st.apiBusy = false;
    render();
  }

  async function stopApi(quiet = false) {
    if (!st.apiRec) return;
    const rec = st.apiRec;
    st.apiBusy = true;
    render();
    try {
      const data = await api(doFetch, `${apiBase}/learn/api/stop`, { method: "POST", body: JSON.stringify({ session_id: rec.id, pane_id: rec.pane_id }) });
      st.apiRec = null;
      endApiTimer();
      if (!quiet) {
        let rev = null;
        if (data?.review_id || (Array.isArray(data?.endpoints) && data.endpoints.length > 0)) {
          const msgs = await fetchReviews();
          const match = msgs.find((m) => m?.review && (m.review.id === data?.review_id || m.review.session_id === rec.id));
          if (match?.review) rev = fromLearnReview(match.review);
        }
        if (!rev) rev = normalizeReview(data, rec.app?.name || "");
        if (rev) {
          st.review = rev;
          st.editingOp = "";
          st.open = true;
        }
        setMsg(data?.message || "Stopped Learn API.", "ok");
        await refreshSkills();
      }
    } catch (e) {
      if (quiet) {
        st.apiRec = null;
        endApiTimer();
      } else {
        st.open = true;
        setMsg(e.message, "bad");
      }
    }
    st.apiBusy = false;
    render();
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
      if (data?.review) st.review = fromLearnReview(data.review);
      st.editingOp = "";
      setMsg("", "");
    } catch (e) {
      setMsg(e.message, "bad");
    }
    st.apiBusy = false;
    render();
  }

  async function saveReview() {
    if (!st.review || !doFetch) return;
    const kept = st.review.ops.filter((o) => o.keep);
    if (kept.length === 0) return;
    if (!st.review.review_id) {
      setMsg("Open the review card in Agent Chat to save these ops.", "bad");
      return;
    }
    st.apiBusy = true;
    render();
    try {
      const data = await api(doFetch, `${apiBase}/assist/learn-review`, {
        method: "POST",
        body: JSON.stringify({ review_id: st.review.review_id, action: "save" }),
      });
      const savedMsg = data?.review?.saved?.message || data?.message;
      st.review = null;
      st.editingOp = "";
      setMsg(savedMsg || `Saved ${kept.length} learned op${kept.length === 1 ? "" : "s"}.`, "ok");
      await refreshSkills();
    } catch (e) {
      setMsg(e.message, "bad");
    }
    st.apiBusy = false;
    render();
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
  apiToggle.addEventListener("click", () => void toggleApi());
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
