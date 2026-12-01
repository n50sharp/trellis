// Machines tab for /mission/ page (T125; specs/010-ops-setup/spec.md scenario 3 & design decision 7; mockup S40-machines).
// Replaces the T121/T109 "machines" placeholder on surface "page".
// Plain ES module, no build. All text goes in through textContent; never writes HTML strings.

import "./tabs-builtin.mjs";
import { replaceTab as sharedReplaceTab } from "./tabs.mjs";
import { renderUpdates } from "./updates.mjs";
import { renderBackupCard } from "./backup-card.mjs";
import { getPageFeed } from "./live-feed.mjs";

const API_BASE = "/mission/api";
export const REFRESH_INTERVAL_MS = 2_000;
export const SETUP_HREF = "/mission/static/setup.html";

function node(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null && text !== "") e.textContent = String(text);
  return e;
}

export function watchHref(paneId) {
  return `/canvas/?pane=${encodeURIComponent(paneId)}`;
}

function ensureStylesheet(doc) {
  if (!doc?.head || typeof doc.querySelector !== "function") return;
  if (doc.querySelector('link[href$="machines.css"]')) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  try {
    link.href = new URL("./machines.css", import.meta.url).href;
  } catch {
    link.href = "./machines.css";
  }
  doc.head.append(link);
}

/** Format a machine's last-seen timestamp or heartbeat age in plain words. */
export function formatLastSeen(machine, nowMs = Date.now()) {
  let ageMs =
    typeof machine?.heartbeat_age_ms === "number" && Number.isFinite(machine.heartbeat_age_ms)
      ? Math.max(0, machine.heartbeat_age_ms)
      : null;
  if (ageMs === null && typeof machine?.last_seen === "string" && machine.last_seen) {
    const parsed = Date.parse(machine.last_seen);
    if (Number.isFinite(parsed) && parsed > 0) {
      ageMs = Math.max(0, nowMs - parsed);
    }
  }
  if (ageMs === null) return "Never seen";
  if (ageMs < 5_000) return "Last seen just now";
  const sec = Math.floor(ageMs / 1_000);
  if (sec < 60) return `Last seen ${sec} s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `Last seen ${min} m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `Last seen ${hr} h ago`;
  const days = Math.floor(hr / 24);
  return `Last seen ${days} d ago`;
}

function healthLabel(machine) {
  const degraded = Array.isArray(machine?.degraded) ? machine.degraded : [];
  if (degraded.length > 0) {
    const text = degraded
      .map((d) => (d?.detail ? `${d.what}: ${d.detail}` : String(d?.what ?? "")))
      .filter(Boolean)
      .join("; ");
    return { text: `Degraded: ${text}`, degraded: true };
  }
  if (machine?.state && machine.state !== "active") {
    return { text: `State: ${machine.state}`, degraded: false };
  }
  if (machine?.online) {
    return { text: "Health: good", degraded: false };
  }
  return { text: "Health: unreachable", degraded: false };
}

function renderMachineCard(doc, machine, nowMs) {
  const isOnline = machine?.online === true;
  const state = machine?.state || "active";
  const isOffline = !isOnline || state !== "active";

  const card = node(doc, "article", isOffline ? "card machine-card machine-offline" : "card machine-card");
  if (machine?.node_id) card.dataset.nodeId = machine.node_id;
  card.dataset.role = machine?.role || "minion";
  card.dataset.state = state;

  // Header: OS, name/role, online status dot.
  const head = node(doc, "header", "machine-head");
  head.append(node(doc, "span", "machine-os", machine?.os || "unknown"));

  const titleGroup = node(doc, "div", "machine-title-group");
  const displayName = machine?.host || machine?.node_id || "machine";
  titleGroup.append(node(doc, "span", "machine-name", displayName));
  const roleParts = [machine?.role === "overlord" ? "overlord" : "minion"];
  if (machine?.node_id && machine.node_id !== displayName) roleParts.push(machine.node_id);
  titleGroup.append(node(doc, "span", "machine-role", roleParts.join(" · ")));
  head.append(titleGroup);

  const statusText = isOnline ? "online" : state !== "active" ? state : "offline";
  const statusCls = isOnline
    ? "machine-status is-online"
    : state !== "active"
      ? "machine-status is-warn"
      : "machine-status";
  const statusPill = node(doc, "span", statusCls);
  statusPill.append(node(doc, "span", "machine-dot"));
  statusPill.append(node(doc, "span", "machine-status-text", statusText));
  head.append(statusPill);
  card.append(head);

  // Health + optional right-aligned outbox depth.
  const meta = node(doc, "div", "machine-meta");
  const health = healthLabel(machine);
  meta.append(node(doc, "span", health.degraded ? "machine-health is-degraded" : "machine-health", health.text));
  if (typeof machine?.outbox_depth === "number") {
    const outbox = node(doc, "span", "machine-outbox");
    outbox.append(node(doc, "span", "machine-outbox-label", "Outbox"));
    outbox.append(node(doc, "span", "machine-num", String(machine.outbox_depth)));
    meta.append(outbox);
  }
  card.append(meta);

  // Current task line + "watch" link to /canvas/?pane=<pane_id> when present.
  const cur = machine?.current;
  if (cur && (cur.task_id || cur.progress)) {
    const taskBox = node(doc, "div", "machine-task");
    const summary = cur.progress ? `${cur.task_id}: ${cur.progress}` : cur.task_id;
    const label = cur.mission_id ? `Running ${summary} (${cur.mission_id})` : `Running ${summary}`;
    taskBox.append(node(doc, "span", "machine-task-text", label));
    if (cur.pane_id) {
      const link = node(doc, "a", "machine-watch", "watch");
      link.href = watchHref(cur.pane_id);
      taskBox.append(link);
    }
    card.append(taskBox);
  } else {
    const idleBox = node(doc, "div", "machine-task is-idle");
    idleBox.append(node(doc, "span", "machine-task-text", "Idle — no active task"));
    card.append(idleBox);
  }

  // Footer: last seen in plain words.
  const foot = node(doc, "footer", isOnline ? "machine-foot is-online" : "machine-foot");
  foot.append(node(doc, "span", "machine-dot"));
  foot.append(node(doc, "span", "machine-last-seen", formatLastSeen(machine, nowMs)));
  card.append(foot);

  return card;
}

/** Render machine cards into `container` via textContent only. */
export function renderMachinesList(container, machines, opts = {}) {
  const doc = opts.doc ?? container.ownerDocument;
  const nowMs = typeof opts.now === "function" ? opts.now() : (opts.now ?? Date.now());
  const list = Array.isArray(machines) ? machines : [];

  const nodes = [];
  if (list.length > 0) {
    const grid = node(doc, "div", "machines-grid");
    for (const m of list) {
      grid.append(renderMachineCard(doc, m, nowMs));
    }
    nodes.push(grid);
  }

  const hasMinion = list.some((m) => m?.role !== "overlord");
  if (list.length === 0 || !hasMinion) {
    const empty = node(doc, "div", "card machines-empty");
    empty.append(node(doc, "span", "machines-empty-text", "No minions in this fleet yet."));
    const setupLink = node(doc, "a", "machines-setup-link", "Set up a machine");
    setupLink.href = SETUP_HREF;
    empty.append(setupLink);
    nodes.push(empty);
  }

  container.replaceChildren(...nodes);
}

/** Render the Machines tab on surface "page" and refresh every 2 s. */
export function renderMachines(el, ctx = {}) {
  const doc = el.ownerDocument;
  ensureStylesheet(doc);

  const base = ctx.apiBase ?? ctx.api?.base ?? API_BASE;
  const machinesUrl = ctx.machinesUrl ?? `${base}/machines`;
  const doFetch = ctx.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const setIntervalFn = ctx.setInterval ?? globalThis.setInterval;
  const clearIntervalFn = ctx.clearInterval ?? globalThis.clearInterval;
  const refreshMs = ctx.refreshMs ?? REFRESH_INTERVAL_MS;
  const now = ctx.now ?? Date.now;

  const wrap = node(doc, "div", "machines-panel");
  const head = node(doc, "div", "machines-head");
  head.append(node(doc, "h2", "machines-heading", "Machines"));
  head.append(node(doc, "p", "machines-sub", "Overlord and joined minions, refreshed every 2 s."));
  const body = node(doc, "div", "machines-body");
  const updatesSlot = node(doc, "div", "machines-updates"); // spec 013 T186: version drift above the machine list
  updatesSlot.id = "updates-slot";
  const backupSlot = node(doc, "div", "machines-backup"); // spec 013 T185: backup card under it
  backupSlot.id = "backup-slot";
  wrap.append(head, updatesSlot, body, backupSlot);
  el.replaceChildren(wrap);
  renderUpdates(updatesSlot, ctx);
  renderBackupCard(backupSlot, ctx);

  let stopped = false;
  let unsub = null;

  const stop = () => {
    stopped = true;
    unsub?.();
    unsub = null;
  };

  function applyData(data) {
    if (stopped) return;
    renderMachinesList(body, Array.isArray(data?.machines) ? data.machines : [], { doc, now });
  }

  function applyError(err) {
    if (stopped) return;
    body.replaceChildren(node(doc, "p", "machines-error", `Machines unavailable: ${err?.message ?? err}`));
  }

  async function refresh() {
    if (stopped) return;
    if (!doFetch) {
      renderMachinesList(body, Array.isArray(ctx.machines) ? ctx.machines : [], { doc, now });
      return;
    }
    try {
      const res = await doFetch(machinesUrl, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      applyData(data);
    } catch (err) {
      applyError(err);
    }
  }

  if (refreshMs > 0 && doFetch) {
    const feed = ctx.feed ?? getPageFeed(doc, {
      fetch: doFetch,
      now,
      setInterval: setIntervalFn,
      clearInterval: clearIntervalFn,
      tickMs: refreshMs,
    });
    const pollInterval = ctx.refreshMs !== undefined ? refreshMs : (ctx.feed || feed.topicCount() > 0 ? 8_000 : refreshMs);
    unsub = feed.subscribe({
      key: machinesUrl,
      url: machinesUrl,
      intervalMs: pollInterval,
      fetch: doFetch,
      onData: (data) => {
        if (typeof el.isConnected === "boolean" && !el.isConnected) {
          stop();
          return;
        }
        applyData(data);
      },
      onError: (err) => {
        if (typeof el.isConnected === "boolean" && !el.isConnected) {
          stop();
          return;
        }
        applyError(err);
      },
    });
  }

  if (ctx.signal && typeof ctx.signal.addEventListener === "function") {
    ctx.signal.addEventListener("abort", stop);
  }

  const ready = refresh();
  return { refresh, stop, ready };
}

export function registerMachinesTab(replace = sharedReplaceTab) {
  replace({ id: "machines", render: renderMachines });
}

registerMachinesTab();
