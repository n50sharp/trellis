// v1.1.0 C10 (docs/78-v110-design.md 1 M1, 6.5, 6.9 'C10'): Memory tab beside Learned skills on the Operation page
// (overlord and minion). Strictly read-only: no action buttons; every row shows source, ref, and 'tell Kheira' hint.
// v1.1.1 D5 (research/v1.1-memory-skills/05-v1.1.1-design.md D5, M7-M9): conflict pairs side-by-side (D2 conflict_with),
// fact history 'since D Mon (before: ...)' (D1 supersedes), and sleep-pass change quotes + undo words (D3 from).
// v1.1.2 M10-M12 (research/v1.1-memory-skills/06-v1.1.2-design.md section 0): read-only Lessons (sentence, task + result,
// helped/hurt counts, 'from <machine>' when shared) and Workflow skills (name, 'used n of 2 to keep' / kept / retired).
// Reuse: hermes hermes_cli/journey.py _build_payload + agent/learning_graph_render.py (row fields: text, source, state);
// Kheira learn.mjs (ensureCss, api, el, panel toggle, fitPanel, list pattern, learn-health-badges).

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

function stripItemPrefix(ref) {
  return ref.startsWith("item:") ? ref.slice(5) : ref;
}

function lessonFromNode(row) {
  const raw =
    typeof row?.from_node === "string"
      ? row.from_node
      : typeof row?.fromNode === "string"
        ? row.fromNode
        : typeof row?.source_node === "string"
          ? row.source_node
          : "";
  return raw.trim().replace(/^from\s+/i, "");
}

function hintFor(row, kind = "") {
  if (typeof row?.hint === "string" && row.hint.trim()) return row.hint.trim();
  const ref = typeof row?.ref === "string" ? row.ref.trim() : "";
  if (ref.startsWith("item:")) {
    const id = ref.slice(5);
    if (kind === "lessons") {
      if (lessonFromNode(row) || row?.scope === "fleet") {
        return `To change it, tell Kheira: forget item ${id} / keep this lesson on this machine`;
      }
      return `To change it, tell Kheira: forget item ${id} / change item ${id} to ...`;
    }
    if (Array.isArray(row?.conflict_with) && row.conflict_with.length > 0) {
      return `To change it, tell Kheira: keep ${id} / forget item ${id} / change item ${id} to ...`;
    }
    return `To change it, tell Kheira: forget item ${id} / change item ${id} to ...`;
  }
  if (ref.startsWith("note:")) {
    return `To change it, tell Kheira: forget ${ref} / change ${ref} to ...`;
  }
  if (ref.startsWith("skill:")) {
    const name = ref.slice(6);
    const retired = row?.state === "archived" || row?.workflow_status === "retired";
    return retired
      ? `To change it, tell Kheira: restore skill ${name}`
      : `To change it, tell Kheira: retire skill ${name} / restore skill ${name}`;
  }
  if (ref.startsWith("change:")) {
    const id = ref.slice(7);
    if (typeof row?.undo === "string" && row.undo.trim()) {
      return `To change it, tell Kheira: ${row.undo.trim()}`;
    }
    return `To change it, tell Kheira: undo background change ${id}`;
  }
  return ref ? `To change it, tell Kheira: change or forget ${ref}` : "To change it, tell Kheira in chat.";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatShortDate(raw) {
  if (typeof raw !== "string") return "";
  const s = raw.trim();
  if (!s) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) {
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${day} ${MONTHS[month - 1]}`;
    }
  }
  return s;
}

function truncateText(text, max = 140) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}...` : clean;
}

/** D1: format 'since D Mon (before: ...)' from supersedes chain or explicit before/history fields. */
function factHistoryText(row, itemByRef) {
  const sinceStr = formatShortDate(row?.since);
  const beforeParts = [];
  if (typeof row?.before === "string" && row.before.trim()) {
    beforeParts.push(row.before.trim());
  } else if (Array.isArray(row?.history) && row.history.length > 0) {
    for (const h of row.history) {
      if (!h || typeof h !== "object" || h.ref === row.ref) continue;
      const t = truncateText(h.text ?? h.ref ?? "");
      if (!t) continue;
      const d = formatShortDate(h.since ?? h.valid_from);
      beforeParts.push(d ? `${t} (${d})` : t);
    }
  } else if (typeof row?.supersedes === "string" && row.supersedes.trim()) {
    const visited = new Set([row.ref]);
    let cur = row.supersedes.trim();
    for (let hops = 0; hops < 12 && cur && !visited.has(cur); hops++) {
      visited.add(cur);
      const prev = itemByRef.get(cur);
      if (!prev) {
        beforeParts.push(cur);
        break;
      }
      const prevText = truncateText(prev.text ?? prev.ref ?? cur);
      const prevDate = formatShortDate(prev.since);
      beforeParts.push(prevDate ? `${prevText} (${prevDate})` : prevText);
      cur = typeof prev.supersedes === "string" ? prev.supersedes.trim() : "";
    }
  }
  if (sinceStr && beforeParts.length > 0) {
    return `since ${sinceStr} (before: ${beforeParts.join("; ")})`;
  }
  if (beforeParts.length > 0) {
    return `before: ${beforeParts.join("; ")}`;
  }
  if (sinceStr) {
    if (row?.state === "closed" && typeof row?.close_reason === "string" && row.close_reason.trim()) {
      return `since ${sinceStr} · ${row.close_reason.trim()}`;
    }
    return `since ${sinceStr}`;
  }
  return "";
}

/** D2: deduplicate open conflict_with pairs into side-by-side pairs. */
function buildConflictPairs(items) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const byRef = new Map();
  for (const row of items) {
    if (typeof row?.ref === "string" && row.ref.trim()) byRef.set(row.ref.trim(), row);
  }
  const seen = new Set();
  const pairs = [];
  for (const row of items) {
    const refA = typeof row?.ref === "string" ? row.ref.trim() : "";
    if (!refA || row?.state === "closed" || !Array.isArray(row?.conflict_with)) continue;
    for (const rawB of row.conflict_with) {
      const refB = typeof rawB === "string" ? rawB.trim() : "";
      if (!refB || refB === refA) continue;
      const other = byRef.get(refB);
      if (other && other.state === "closed") continue;
      const key = [refA, refB].sort().join("\0");
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({
        a: row,
        b: other ?? {
          ref: refB,
          text: "Other side is not in this view.",
          source: "tell Kheira: conflicts to see both",
          missing: true,
        },
        refA,
        refB,
      });
    }
  }
  return pairs;
}

/** D3: extract quoted source words from change row `from` field. */
function extractFromQuotes(row) {
  const raw = row?.from;
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const out = [];
  for (const entry of list) {
    if (typeof entry === "string" && entry.trim()) {
      out.push({ event_id: "", words: entry.trim() });
    } else if (entry && typeof entry === "object" && typeof entry.words === "string" && entry.words.trim()) {
      out.push({
        event_id: typeof entry.event_id === "string" ? entry.event_id.trim() : "",
        words: entry.words.trim(),
      });
    }
  }
  return out;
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

function lessonCountsText(row) {
  const h = Math.max(0, Math.floor(Number(row?.helped ?? 0) || 0));
  const r = Math.max(0, Math.floor(Number(row?.hurt ?? 0) || 0));
  return `helped ${h} ${h === 1 ? "time" : "times"}, hurt ${r}`;
}

function lessonSourceText(row) {
  const task = typeof row?.task === "string" ? row.task.trim() : "";
  const result = typeof row?.result === "string" ? row.result.trim() : "";
  if (task) {
    const resLabel = result ? ` (${result === "done" ? "ok" : result})` : "";
    return `from task: "${truncateText(task, 120)}"${resLabel}`;
  }
  const src = typeof row?.source === "string" ? row.source.trim() : "";
  return src || "source unknown";
}

function workflowStatusBadge(row) {
  const raw = String(row?.workflow_status ?? row?.status ?? row?.state ?? "").toLowerCase();
  const target = Number.isFinite(Number(row?.keep_target)) && Number(row.keep_target) > 0 ? Math.floor(Number(row.keep_target)) : 2;
  const usedOk = Math.max(0, Math.floor(Number(row?.used_ok ?? row?.good_runs ?? row?.ok_runs ?? row?.used ?? 0) || 0));
  const badRuns = Math.max(0, Math.floor(Number(row?.failed_runs ?? row?.bad_runs ?? 0) || 0));
  if (raw === "retired" || raw === "archived") {
    const reason =
      typeof row?.retired_reason === "string" && row.retired_reason.trim()
        ? row.retired_reason.trim()
        : badRuns >= 2
          ? "failed twice"
          : "";
    return { label: reason ? `retired: ${reason}` : "retired", cls: "is-retired" };
  }
  if (raw === "candidate") {
    return { label: `used ${usedOk} of ${target} to keep`, cls: "is-candidate" };
  }
  return { label: "kept", cls: "is-working" };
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
    lessons: [],
    workflows: [],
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
  toggle.title = "What Kheira remembers, lessons, workflow skills, your profile, skills and background changes";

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

  const conflictsSec = makeSection("Conflicts to settle", "memory-conflicts-list");
  conflictsSec.sec.hidden = true;
  const lessonsSec = makeSection("Lessons", "memory-lessons-list");
  const workflowsSec = makeSection("Workflow skills", "memory-workflows-list");
  const itemsSec = makeSection("What I remember", "memory-items-list");
  const notesSec = makeSection("Notes and your profile", "memory-notes-list");
  const skillsSec = makeSection("Skills", "memory-skills-list");
  const changesSec = makeSection("Changes made in the background", "memory-changes-list");

  panel.append(statsEl, noticeEl, searchInput, msgEl, conflictsSec.sec, lessonsSec.sec, workflowsSec.sec, itemsSec.sec, notesSec.sec, skillsSec.sec, changesSec.sec);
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

  function renderConflictSide(side) {
    const box = el(doc, "div", "memory-conflict-side");
    const top = el(doc, "div", "memory-row-top");
    top.append(el(doc, "span", "memory-row-text", String(side?.text ?? side?.ref ?? "")));
    top.append(el(doc, "span", "memory-row-badge memory-row-conflict", "conflict"));
    const source = el(doc, "p", "memory-row-source", String(side?.source ?? "source unknown"));
    const meta = el(doc, "div", "memory-row-meta");
    meta.append(el(doc, "code", "memory-row-ref", String(side?.ref ?? "")));
    box.append(top, source, meta);
    return box;
  }

  function renderConflicts(pairs) {
    if (!Array.isArray(pairs) || pairs.length === 0) {
      conflictsSec.sec.hidden = true;
      conflictsSec.list.replaceChildren();
      return;
    }
    conflictsSec.sec.hidden = false;
    const nodes = pairs.map((pair) => {
      const li = el(doc, "li", "memory-row memory-conflict-pair");
      const sides = el(doc, "div", "memory-conflict-sides");
      sides.append(renderConflictSide(pair.a), renderConflictSide(pair.b));
      const hint = el(
        doc,
        "p",
        "memory-row-hint",
        `To settle it, tell Kheira: keep ${stripItemPrefix(pair.refA)} / keep ${stripItemPrefix(pair.refB)}`,
      );
      li.append(sides, hint);
      return li;
    });
    conflictsSec.list.replaceChildren(...nodes);
  }

  function renderRows(listEl, rows, kind, emptyText, itemByRef = new Map()) {
    if (!Array.isArray(rows) || rows.length === 0) {
      listEl.replaceChildren(el(doc, "li", "memory-empty", emptyText));
      return;
    }
    const items = rows.map((row) => {
      const li = el(doc, "li", "memory-row");
      const top = el(doc, "div", "memory-row-top");
      const title = kind === "workflows" ? String(row?.name ?? row?.text ?? row?.ref ?? "") : String(row?.text ?? row?.name ?? row?.ref ?? "");
      top.append(el(doc, "span", "memory-row-text", title));
      const badges = el(doc, "span", "memory-row-badges");
      if (kind === "lessons") {
        badges.append(el(doc, "span", "memory-row-badge memory-row-lesson-counts", lessonCountsText(row)));
        const fromNode = lessonFromNode(row);
        if (fromNode) badges.append(el(doc, "span", "memory-row-badge memory-row-from-node", `from ${fromNode}`));
      } else if (kind === "workflows") {
        const wf = workflowStatusBadge(row);
        badges.append(el(doc, "span", `memory-row-badge learn-health-badge ${wf.cls}`, wf.label));
        const fromNode = lessonFromNode(row);
        if (fromNode) badges.append(el(doc, "span", "memory-row-badge memory-row-from-node", `from ${fromNode}`));
      } else if (kind === "skills") {
        badges.append(el(doc, "span", "memory-row-badge", skillBadgeText(row)));
        for (const b of skillHealthBadges(row, st.healthBySkill)) {
          badges.append(el(doc, "span", `memory-row-badge learn-health-badge ${b.cls}`, b.label));
        }
      } else if (kind === "items") {
        if (row?.state === "closed") {
          badges.append(el(doc, "span", "memory-row-badge memory-row-closed", "stopped"));
        }
        if (Array.isArray(row?.conflict_with) && row.conflict_with.length > 0 && row?.state !== "closed") {
          badges.append(el(doc, "span", "memory-row-badge memory-row-conflict", "conflict"));
        }
      } else if (kind === "changes" && row?.state) {
        badges.append(el(doc, "span", "memory-row-badge", String(row.state)));
      }
      if (badges.children.length > 0) {
        top.append(el(doc, "span", "memory-row-sep", " "), badges, el(doc, "span", "memory-row-sep", " "));
      }
      li.append(top);

      if (kind === "workflows" && typeof row?.text === "string" && row.text.trim() && row.text.trim() !== title.trim()) {
        li.append(el(doc, "p", "memory-row-desc", row.text.trim()));
      } else if (kind === "items") {
        const factLine = factHistoryText(row, itemByRef);
        if (factLine) li.append(el(doc, "p", "memory-row-fact", factLine));
      } else if (kind === "changes") {
        const quotes = extractFromQuotes(row);
        if (quotes.length > 0) {
          const quotesBox = el(doc, "div", "memory-change-quotes");
          for (const q of quotes) {
            quotesBox.append(el(doc, "p", "memory-change-quote", `From: "${q.words}"`));
          }
          li.append(quotesBox);
        }
      }

      const source = el(doc, "p", "memory-row-source", kind === "lessons" ? lessonSourceText(row) : String(row?.source ?? "source unknown"));
      const meta = el(doc, "div", "memory-row-meta");
      meta.append(el(doc, "code", "memory-row-ref", String(row?.ref ?? "")));
      const hint = el(doc, "p", "memory-row-hint", hintFor(row, kind));
      li.append(source, meta, hint);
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

    const itemByRef = new Map();
    for (const row of st.items) {
      if (typeof row?.ref === "string" && row.ref.trim()) itemByRef.set(row.ref.trim(), row);
    }
    renderConflicts(buildConflictPairs(st.items));
    renderRows(lessonsSec.list, st.lessons, "lessons", "No lessons learned yet.");
    renderRows(workflowsSec.list, st.workflows, "workflows", "No workflow skills yet.");
    renderRows(itemsSec.list, st.items, "items", "Nothing remembered yet.", itemByRef);
    renderRows(notesSec.list, st.notes, "notes", "No notes or profile entries yet.");
    renderRows(skillsSec.list, st.skills, "skills", "No skills recorded yet.");
    renderRows(changesSec.list, st.changes, "changes", "No background changes yet.");
  }

  async function refresh() {
    if (destroyed || !doFetch) return;
    const seq = ++reqSeq;
    const qs = st.query ? `?query=${encodeURIComponent(st.query)}` : "";
    const itemQs = st.query ? `?query=${encodeURIComponent(st.query)}&include_closed=1` : "?include_closed=1";
    const [metaRes, itemsRes, notesRes, skillsRes, changesRes, lessonsRes, workflowsRes, healthRes] = await Promise.allSettled([
      api(doFetch, `${apiBase}/memory`),
      api(doFetch, `${apiBase}/memory/items${itemQs}`),
      api(doFetch, `${apiBase}/memory/notes${qs}`),
      api(doFetch, `${apiBase}/memory/skills${qs}`),
      api(doFetch, `${apiBase}/memory/changes${qs}`),
      api(doFetch, `${apiBase}/memory/lessons${qs}`),
      api(doFetch, `${apiBase}/memory/workflows${qs}`),
      api(doFetch, `${apiBase}/skills/health`),
    ]);
    if (destroyed || seq !== reqSeq) return;

    const meta = metaRes.status === "fulfilled" ? metaRes.value : null;
    const itemsData = itemsRes.status === "fulfilled" ? itemsRes.value : null;
    const notesData = notesRes.status === "fulfilled" ? notesRes.value : null;
    const skillsData = skillsRes.status === "fulfilled" ? skillsRes.value : null;
    const changesData = changesRes.status === "fulfilled" ? changesRes.value : null;
    const lessonsData = lessonsRes.status === "fulfilled" ? lessonsRes.value : null;
    const workflowsData = workflowsRes.status === "fulfilled" ? workflowsRes.value : null;
    const healthData = healthRes.status === "fulfilled" ? healthRes.value : null;

    if (meta?.line || itemsData?.line) st.line = meta?.line || itemsData?.line;
    st.stats = meta?.stats ?? itemsData?.stats ?? meta?.outcomes ?? itemsData?.outcomes ?? null;
    if (itemsData?.items) st.items = itemsData.items;
    if (notesData?.notes) st.notes = notesData.notes;
    if (skillsData?.skills) st.skills = skillsData.skills;
    if (changesData?.changes) st.changes = changesData.changes;
    if (lessonsData?.lessons) st.lessons = lessonsData.lessons;
    if (workflowsData?.workflows) st.workflows = workflowsData.workflows;
    if (Array.isArray(healthData?.skills)) st.healthBySkill = new Map(healthData.skills.map((h) => [h.skill, h]));

    const isNotFound = (r) => r.status === "rejected" && (r.reason?.code === "HTTP_404" || r.reason?.code === "E_NOT_FOUND");
    const firstErr = [
      itemsRes,
      notesRes,
      skillsRes,
      changesRes,
      ...(isNotFound(lessonsRes) ? [] : [lessonsRes]),
      ...(isNotFound(workflowsRes) ? [] : [workflowsRes]),
    ].find((r) => r.status === "rejected");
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
