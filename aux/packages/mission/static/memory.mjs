// v1.1.0 C10 (docs/78-v110-design.md 1 M1, 6.5, 6.9 'C10'): Memory tab beside Learned skills on the Operation page
// (overlord and minion). Strictly read-only: no action buttons; every row shows source, ref, and 'tell Kheira' hint.
// Reuse: hermes hermes_cli/journey.py _build_payload + agent/learning_graph_render.py (row fields: text, source, state);
// Kheira learn.mjs (ensureCss, api, el, panel toggle, fitPanel, list pattern).

export const MEMORY_PAGE_LINE = "Deleted memories stop being used. The record of the chat they came from is kept.";

function el(doc, tag, cls, text) {
  const node = doc.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function ensureCss(doc) {
  if (!doc?.head || typeof doc.createElement !== "function") return;
  if (doc.querySelector?.('link[data-trellis-memory-css="1"]')) return;
  const href = import.meta?.url ? new URL("./memory.css", import.meta.url).href : "/mission/static/memory.css";
  if (!href.startsWith("http:") && !href.startsWith("https:") && !href.startsWith("/")) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.setAttribute("data-trellis-memory-css", "1");
  doc.head.append(link);
}

async function api(doFetch, url) {
  const res = await doFetch(url, { headers: { Accept: "application/json" } });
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

function hintFor(row) {
  if (typeof row?.hint === "string" && row.hint.trim()) return row.hint.trim();
  const ref = typeof row?.ref === "string" ? row.ref.trim() : "";
  if (ref.startsWith("item:")) {
    const id = ref.slice(5);
    return `To change it, tell Kheira: forget item ${id} / change item ${id} to ...`;
  }
  if (ref.startsWith("note:")) {
    return `To change it, tell Kheira: forget ${ref} / change ${ref} to ...`;
  }
  if (ref.startsWith("skill:")) {
    const name = ref.slice(6);
    return row?.state === "archived"
      ? `To change it, tell Kheira: restore skill ${name}`
      : `To change it, tell Kheira: retire skill ${name} / restore skill ${name}`;
  }
  if (ref.startsWith("change:")) {
    const id = ref.slice(7);
    return `To change it, tell Kheira: undo background change ${id}`;
  }
  return ref ? `To change it, tell Kheira: change or forget ${ref}` : "To change it, tell Kheira in chat.";
}

const HEALTH_STATE_LABELS = {
  working: "working",
  broken_after_working: "broken after working",
  never_worked: "never worked",
  retired: "retired",
  untested: "untested",
};

function skillHealthBadges(row, healthBySkill) {
  const ref = typeof row?.ref === "string" ? row.ref.trim() : "";
  const skillName = ref.startsWith("skill:") ? ref.slice(6) : String(row?.skill || row?.name || "");
  const h = row?.health && typeof row.health === "object" ? row.health : healthBySkill?.get(skillName);
  const state = row?.health_state ?? h?.state;
  const held = row?.held === true || h?.held === true || (typeof h?.held_since === "string" && h.held_since !== "");
  const needs = row?.needs_attention === true || row?.needs_attention === 1 || h?.needs_attention === true || h?.needs_attention === 1;
  if (!state && !held && !needs) return [];
  const out = [];
  if (state) {
    const s = String(state);
    const cls =
      s === "working"
        ? "is-working"
        : s === "broken_after_working"
          ? "is-broken"
          : s === "never_worked"
            ? "is-never"
            : s === "retired"
              ? "is-retired"
              : "is-untested";
    out.push({ label: HEALTH_STATE_LABELS[s] ?? s.replace(/_/g, " "), cls });
  }
  if (held) out.push({ label: "on hold", cls: "is-hold" });
  if (needs) out.push({ label: "needs you", cls: "is-needs-you" });
  return out;
}

function skillBadgeText(row) {
  let stateText = "in use";
  if (row?.state === "archived") stateText = "put away";
  else if (row?.state === "stale") {
    const days = Number(row?.unused_days ?? row?.unusedDays);
    stateText = Number.isFinite(days) && days >= 0 ? `not used for ${days} days` : "not used recently";
  }
  const maker = row?.made_by || row?.author || row?.agent;
  return maker ? `${stateText} · made by ${maker}` : stateText;
}

function statsText(stats) {
  if (!stats || typeof stats !== "object") return "";
  if (typeof stats.header === "string" && stats.header.trim()) return stats.header.trim();
  const parts = [];
  const tasks = stats.tasks_recorded ?? stats.tasksRecorded ?? stats.total;
  if (typeof tasks === "number" && Number.isFinite(tasks)) {
    const failedPct = stats.failed_pct ?? stats.failedPct ?? 0;
    parts.push(`${tasks} tasks recorded, ${failedPct}% failed`);
  }
  const cacheHit = stats.cache_hit_pct ?? stats.cacheHitPct ?? stats.prompt_cache_hit_pct;
  if (typeof cacheHit === "number" && Number.isFinite(cacheHit)) {
    parts.push(`prompt cache hits: ${cacheHit}% last 7 days`);
  }
  return parts.join(" · ");
}

/**
 * Mount the read-only Memory tab beside Learned skills on the Operation page (overlord and minion).
 * @param {Document} doc
 * @param {HTMLElement} slot
 * @param {{ fetch?: Function, apiBase?: string, win?: any, onOpen?: () => void }} ctx
 */
export function mountMemory(doc, slot, ctx = {}) {
  ensureCss(doc);
  const doFetch = ctx.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const apiBase = (ctx.apiBase ?? "/mission/api").replace(/\/$/, "");
  const win = ctx.win ?? (typeof window !== "undefined" ? window : null);

  const st = {
    open: false,
    query: "",
    line: MEMORY_PAGE_LINE,
    stats: null,
    items: [],
    notes: [],
    skills: [],
    changes: [],
    healthBySkill: new Map(),
    msg: "",
  };
  let destroyed = false;
  let reqSeq = 0;

  const root = el(doc, "span", "memory");
  const toggle = el(doc, "button", "btn btn-small memory-toggle", "Memory");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", "false");
  toggle.title = "What Kheira remembers, your profile, skills and background changes";

  const panel = el(doc, "div", "memory-panel");
  panel.hidden = true;
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", "Memory");

  const statsEl = el(doc, "p", "memory-stats");
  statsEl.hidden = true;

  const noticeEl = el(doc, "p", "memory-notice", MEMORY_PAGE_LINE);

  const searchInput = el(doc, "input", "memory-search");
  searchInput.type = "search";
  searchInput.setAttribute("placeholder", "Search memory...");
  searchInput.setAttribute("aria-label", "Search memory");

  const msgEl = el(doc, "p", "memory-msg");
  msgEl.setAttribute("role", "status");
  msgEl.hidden = true;

  const makeSection = (title, listCls) => {
    const sec = el(doc, "section", "memory-section");
    const head = el(doc, "h3", "memory-section-head", title);
    const list = el(doc, "ul", `memory-list ${listCls}`);
    sec.append(head, list);
    return { sec, list };
  };

  const itemsSec = makeSection("What I remember", "memory-items-list");
  const notesSec = makeSection("Notes and your profile", "memory-notes-list");
  const skillsSec = makeSection("Skills", "memory-skills-list");
  const changesSec = makeSection("Changes made in the background", "memory-changes-list");

  panel.append(statsEl, noticeEl, searchInput, msgEl, itemsSec.sec, notesSec.sec, skillsSec.sec, changesSec.sec);
  root.append(toggle, panel);
  slot.replaceChildren(root);
  slot.hidden = false;
  slot.dataset.memoryMounted = "1";

  function fitPanel() {
    if (!st.open || !panel.style) return;
    const vh = Number(win?.innerHeight) || 0;
    if (vh <= 0) return;
    const top = Number(panel.getBoundingClientRect?.().top);
    const offset = Number.isFinite(top) && top > 0 ? top : 0;
    const avail = Math.floor(vh - offset - 16);
    if (avail > 0) panel.style.maxHeight = `${Math.min(640, Math.max(180, avail))}px`;
  }

  function renderRows(listEl, rows, kind, emptyText) {
    if (!Array.isArray(rows) || rows.length === 0) {
      listEl.replaceChildren(el(doc, "li", "memory-empty", emptyText));
      return;
    }
    const items = rows.map((row) => {
      const li = el(doc, "li", "memory-row");
      const top = el(doc, "div", "memory-row-top");
      top.append(el(doc, "span", "memory-row-text", String(row?.text ?? row?.name ?? row?.ref ?? "")));
      if (kind === "skills") {
        top.append(el(doc, "span", "memory-row-badge", skillBadgeText(row)));
        for (const b of skillHealthBadges(row, st.healthBySkill)) {
          top.append(el(doc, "span", `memory-row-badge learn-health-badge ${b.cls}`, b.label));
        }
      } else if (kind === "items" && row?.state === "closed") {
        top.append(el(doc, "span", "memory-row-badge memory-row-closed", "stopped"));
      } else if (kind === "changes" && row?.state) {
        top.append(el(doc, "span", "memory-row-badge", String(row.state)));
      }
      const source = el(doc, "p", "memory-row-source", String(row?.source ?? "source unknown"));
      const meta = el(doc, "div", "memory-row-meta");
      meta.append(el(doc, "code", "memory-row-ref", String(row?.ref ?? "")));
      const hint = el(doc, "p", "memory-row-hint", hintFor(row));
      li.append(top, source, meta, hint);
      return li;
    });
    listEl.replaceChildren(...items);
  }

  function render() {
    toggle.setAttribute("aria-expanded", String(st.open));
    toggle.className = `btn btn-small memory-toggle${st.open ? " btn-primary" : ""}`;
    panel.hidden = !st.open;
    fitPanel();

    const header = statsText(st.stats);
    statsEl.textContent = header;
    statsEl.hidden = !header;

    noticeEl.textContent = st.line || MEMORY_PAGE_LINE;
    msgEl.textContent = st.msg;
    msgEl.hidden = !st.msg;

    renderRows(itemsSec.list, st.items, "items", "Nothing remembered yet.");
    renderRows(notesSec.list, st.notes, "notes", "No notes or profile entries yet.");
    renderRows(skillsSec.list, st.skills, "skills", "No skills recorded yet.");
    renderRows(changesSec.list, st.changes, "changes", "No background changes yet.");
  }

  async function refresh() {
    if (destroyed || !doFetch) return;
    const seq = ++reqSeq;
    const qs = st.query ? `?query=${encodeURIComponent(st.query)}` : "";
    const itemQs = st.query ? `?query=${encodeURIComponent(st.query)}&include_closed=1` : "?include_closed=1";
    const [metaRes, itemsRes, notesRes, skillsRes, changesRes, healthRes] = await Promise.allSettled([
      api(doFetch, `${apiBase}/memory`),
      api(doFetch, `${apiBase}/memory/items${itemQs}`),
      api(doFetch, `${apiBase}/memory/notes${qs}`),
      api(doFetch, `${apiBase}/memory/skills${qs}`),
      api(doFetch, `${apiBase}/memory/changes${qs}`),
      api(doFetch, `${apiBase}/skills/health`),
    ]);
    if (destroyed || seq !== reqSeq) return;

    const meta = metaRes.status === "fulfilled" ? metaRes.value : null;
    const itemsData = itemsRes.status === "fulfilled" ? itemsRes.value : null;
    const notesData = notesRes.status === "fulfilled" ? notesRes.value : null;
    const skillsData = skillsRes.status === "fulfilled" ? skillsRes.value : null;
    const changesData = changesRes.status === "fulfilled" ? changesRes.value : null;
    const healthData = healthRes.status === "fulfilled" ? healthRes.value : null;

    if (meta?.line || itemsData?.line) st.line = meta?.line || itemsData?.line;
    st.stats = meta?.stats ?? itemsData?.stats ?? meta?.outcomes ?? itemsData?.outcomes ?? null;
    if (itemsData?.items) st.items = itemsData.items;
    if (notesData?.notes) st.notes = notesData.notes;
    if (skillsData?.skills) st.skills = skillsData.skills;
    if (changesData?.changes) st.changes = changesData.changes;
    if (Array.isArray(healthData?.skills)) st.healthBySkill = new Map(healthData.skills.map((h) => [h.skill, h]));

    const firstErr = [itemsRes, notesRes, skillsRes, changesRes].find((r) => r.status === "rejected");
    st.msg = firstErr ? firstErr.reason?.message || "Could not load memory." : "";
    render();
  }

  function closePanel() {
    if (!st.open) return;
    st.open = false;
    render();
  }

  const onToggleClick = () => {
    st.open = !st.open;
    if (st.open) {
      ctx.onOpen?.();
      render();
      void refresh();
    } else {
      render();
    }
  };

  const onSearchInput = () => {
    st.query = String(searchInput.value ?? "").trim();
    if (st.open) void refresh();
  };

  toggle.addEventListener("click", onToggleClick);
  searchInput.addEventListener("input", onSearchInput);
  win?.addEventListener?.("resize", fitPanel);

  render();

  return {
    refresh,
    closePanel,
    destroy() {
      destroyed = true;
      toggle.removeEventListener?.("click", onToggleClick);
      searchInput.removeEventListener?.("input", onSearchInput);
      win?.removeEventListener?.("resize", fitPanel);
    },
  };
}
