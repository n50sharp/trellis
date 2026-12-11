// Trellis Terminal panel (spec 015 design decision 7, scenario 6; tasks.md 'HTTP shapes' /mission/api/terminal; T209).
// Plain ES module, no build step. All text goes in through textContent; never writes innerHTML.
import { pageEventSource } from "./shared-es.mjs";

export const PLACEHOLDER_TEXT = "Every command waits for your OK and is recorded. Do not type secrets.";
export const MAX_OUTPUT_BYTES = 32 * 1024;

export const SAMPLE_FIXTURE = {
  machines: [
    { node_id: "overlord", host: "overlord.example.test", os: "linux", role: "overlord", state: "active", online: true },
    { node_id: "node-1", host: "node-1.example.test", os: "linux", role: "minion", state: "active", online: true },
  ],
  rows: [
    {
      request_id: "t-sample-1",
      node: "node-1",
      command: "hostname",
      by: "owner@example.test",
      state: "done",
      exit_code: 0,
      output: "node-1.example.test\n",
      truncated: false,
      bytes: 20,
      duration_ms: 14,
      decision: "allow",
      at: "2026-11-25T00:00:00.000Z",
    },
  ],
};

function el(doc, tag, cls, text) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null && text !== "") n.textContent = String(text);
  return n;
}

function isElementHidden(node) {
  for (let cur = node; cur; cur = cur.parentNode ?? cur.parentElement ?? null) {
    if (cur.hidden) return true;
  }
  return false;
}

function ensureStylesheet(doc) {
  if (!doc?.head || typeof doc.querySelector !== "function") return;
  if (doc.querySelector('link[data-terminal-css="1"]')) return;
  const href = import.meta?.url ? new URL("./terminal.css", import.meta.url).href : "/mission/static/terminal.css";
  if (!href.startsWith("http:") && !href.startsWith("https:") && !href.startsWith("/")) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.setAttribute("data-terminal-css", "1");
  doc.head.append(link);
}

/** Pick online machines (overlord included) and default to the first minion. */
export function selectMachines(rawList) {
  const online = (Array.isArray(rawList) ? rawList : []).filter((m) => m && m.node_id && m.online !== false);
  const firstMinion = online.find((m) => m.role !== "overlord");
  const defaultNode = firstMinion ? firstMinion.node_id : (online[0]?.node_id ?? "");
  return { machines: online, defaultNode };
}

/** Truncate output to at most 32 KiB (UTF-8 byte length) and report whether it was cut. */
export function clipOutput(raw, truncatedFlag = false) {
  const text = typeof raw === "string" ? raw : "";
  if (!text) return { text: "", cut: Boolean(truncatedFlag) };
  const enc = new TextEncoder();
  const bytes = enc.encode(text);
  if (bytes.length <= MAX_OUTPUT_BYTES) {
    return { text, cut: Boolean(truncatedFlag) };
  }
  const dec = new TextDecoder("utf-8", { fatal: false });
  return { text: dec.decode(bytes.subarray(0, MAX_OUTPUT_BYTES)), cut: true };
}

/** Format a human-readable state/decision label for a terminal row. */
export function formatDecisionState(row, nowMs) {
  const rawState = String(row?.state ?? "awaiting_approval");
  const expMs = row?.expires_at ? Date.parse(row.expires_at) : NaN;
  const isExpired = rawState === "expired" || (rawState === "awaiting_approval" && Number.isFinite(expMs) && nowMs >= expMs);
  const state = isExpired ? "expired" : rawState;

  if (state === "awaiting_approval") return { state, label: "waits for your OK" };
  if (state === "running") return { state, label: "running" };
  if (state === "denied") return { state, label: "denied" };
  if (state === "expired") return { state, label: "expired" };
  if (state === "refused") {
    const dec = String(row?.decision ?? "").toLowerCase();
    if (dec === "forbid") return { state, label: "refused by policy" };
    if (dec === "stopped") return { state, label: "stopped" };
    return { state, label: dec ? `refused (${dec})` : "refused by policy" };
  }
  if (state === "failed") {
    const dec = String(row?.decision ?? "").toLowerCase();
    if (dec === "stopped") return { state, label: "stopped" };
    if (dec === "forbid") return { state, label: "refused by policy" };
    return { state, label: "failed" };
  }
  return { state, label: "done" };
}

/** R38: label of a tool-call state (the same words as a command's). */
export function formatCallState(call) {
  switch (call?.state) {
    case "ok": return { state: "ok", label: "ok" };
    case "failed": return { state: "failed", label: "failed" };
    case "waiting": return { state: "waiting", label: "waits for your OK" };
    case "denied": return { state: "denied", label: "denied" };
    default: return { state: "running", label: "running" };
  }
}

/** Merge commands and tool calls into one list in time order (commands only: just the commands). */
export function mergeLines(rows, calls, filter) {
  const lines = (Array.isArray(rows) ? rows : []).map((r) => ({ type: "cmd", at: Date.parse(r.at) || 0, row: r }));
  if (filter !== "commands") {
    for (const c of Array.isArray(calls) ? calls : []) lines.push({ type: "call", at: Date.parse(c.at) || 0, seq: c.seq ?? 0, call: c });
  }
  return lines.map((l, i) => ({ ...l, i })).sort((a, b) => a.at - b.at || a.i - b.i);
}

function readErrorMessage(body, status) {
  const code = body?.error?.code;
  const msg = body?.error?.message;
  if (code && msg) return `${code}: ${msg}`;
  if (code) return String(code);
  if (msg) return String(msg);
  return `Request failed (${status})`;
}

/** Mount the Terminal panel into `el`. */
export function mountTerminal(container, opts = {}) {
  const doc = opts.doc ?? container.ownerDocument;
  ensureStylesheet(doc);

  const apiBase = opts.apiBase ?? "/mission/api";
  const stopRoute = opts.stopRoute === undefined ? "/ops/stop" : opts.stopRoute;
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const ES = pageEventSource(opts.EventSource, { keepNull: true });
  const now = opts.now ?? (() => Date.now());
  const setTimer = opts.setInterval ?? ((fn, ms) => globalThis.setInterval(fn, ms));
  const clearTimer = opts.clearInterval ?? ((id) => globalThis.clearInterval(id));

  const root = el(doc, "div", "term-root");

  // Header bar with machine picker & sample-data indicator
  const bar = el(doc, "div", "term-bar");
  const title = el(doc, "span", "term-title", "Terminal");
  const controls = el(doc, "div", "term-controls");

  const machineSelect = el(doc, "select", "term-machine");
  machineSelect.id = "term-machine";
  machineSelect.setAttribute("aria-label", "Target machine");

  const sampleTag = el(doc, "span", "term-sample-tag", "Sample data");
  sampleTag.hidden = true;

  const filterSelect = el(doc, "select", "term-filter");
  filterSelect.id = "term-filter";
  filterSelect.setAttribute("aria-label", "Show");
  for (const [v, label] of [["all", "All tool calls"], ["commands", "Commands only"]]) {
    const opt = el(doc, "option", "", label);
    opt.value = v;
    filterSelect.append(opt);
  }
  filterSelect.value = "all";

  // R83: Clear empties the list on screen and remembers the newest call (per page); nothing is deleted from the ledger.
  const clearBtn = el(doc, "button", "term-clear", "Clear");
  clearBtn.type = "button";
  clearBtn.setAttribute("title", "Clear this list. The calls stay in the history.");

  controls.append(sampleTag, filterSelect, machineSelect, clearBtn);
  if (opts.headerActions) {
    controls.append(opts.headerActions);
  }
  bar.append(title, controls);

  const stoppedLine = el(doc, "div", "term-stopped-line", "Stopped");
  stoppedLine.hidden = true;

  const errorLine = el(doc, "div", "term-error");
  errorLine.hidden = true;

  const logEl = el(doc, "div", "term-log");
  logEl.setAttribute("role", "log");
  logEl.setAttribute("aria-live", "polite");

  const form = el(doc, "form", "term-form");
  const promptEl = el(doc, "span", "term-prompt", "$");
  const input = el(doc, "input", "term-input");
  input.type = "text";
  input.placeholder = PLACEHOLDER_TEXT;
  input.setAttribute("aria-label", "Terminal command");
  input.setAttribute("autocomplete", "off");
  input.setAttribute("spellcheck", "false");
  form.append(promptEl, input);

  root.append(bar, stoppedLine, errorLine, logEl, form);
  // The minion page shows this machine's agent tool calls only (typed commands run from the overlord's page).
  if (opts.callsOnly) {
    form.hidden = true;
    machineSelect.hidden = true;
    filterSelect.hidden = true;
  }
  container.replaceChildren(root);

  let closed = false;
  let sampleMode = false;
  let stopped = Boolean(opts.stopped) || Boolean(doc.body?.classList?.contains?.("fleet-stopped"));
  let selectedNode = "";
  let machines = [];
  let rows = [];
  let calls = [];
  let filter = "all";
  let lastMission = null;
  const expanded = new Set();
  const MAX_CALLS = 200;
  const inFlightDecisions = new Set();
  const inFlightResults = new Set();
  const callNodes = new Map();
  let emptyNode = null;

  // R83: the clear point = the newest call id (and time) when the owner pressed Clear, kept per page in localStorage.
  let storage = null;
  try {
    storage = opts.storage !== undefined ? opts.storage : (typeof localStorage !== "undefined" ? localStorage : null);
  } catch {
    storage = null;
  }
  let pagePath = "";
  try {
    pagePath = String(globalThis.location?.pathname ?? "");
  } catch {
    pagePath = "";
  }
  const clearStoreKey = `trellis.terminal.clear:${opts.clearKey ?? pagePath}`;
  let clearPoint = null; // { call_id, at } or null
  try {
    const raw = storage?.getItem?.(clearStoreKey);
    const v = raw ? JSON.parse(raw) : null;
    if (v && typeof v === "object" && (typeof v.call_id === "string" || typeof v.at === "string")) clearPoint = { call_id: typeof v.call_id === "string" ? v.call_id : "", at: typeof v.at === "string" ? v.at : "" };
  } catch {
    clearPoint = null;
  }
  const clearAtMs = () => (clearPoint?.at ? Date.parse(clearPoint.at) || 0 : 0);
  // Calls rows older than the cap (200) are dropped from the screen: the top line says how many.
  let hiddenOlder = 0;
  const hiddenNote = el(doc, "div", "term-hidden-note");

  function syncHiddenNote() {
    if (hiddenOlder > 0) {
      hiddenNote.textContent = `${hiddenOlder} older call${hiddenOlder === 1 ? "" : "s"} hidden`;
      if (hiddenNote.parentNode !== logEl) renderLog();
    } else if (hiddenNote.parentNode === logEl) {
      hiddenNote.remove();
    }
  }

  function clearScreen() {
    const at = new Date(now()).toISOString();
    const id = calls.length > 0 ? calls[calls.length - 1].call_id : (clearPoint?.call_id ?? "");
    clearPoint = { call_id: id, at };
    try {
      storage?.setItem?.(clearStoreKey, JSON.stringify(clearPoint));
    } catch {
      /* storage blocked: the clear still holds until the page is reloaded */
    }
    calls = [];
    rows = [];
    callNodes.clear();
    expanded.clear();
    hiddenOlder = 0;
    renderLog();
  }
  clearBtn.addEventListener("click", () => clearScreen());
  // Command history for Up/Down arrow keys
  const history = [];
  let historyIdx = -1;
  let draftCommand = "";

  function setError(msg) {
    if (!msg) {
      errorLine.hidden = true;
      errorLine.textContent = "";
    } else {
      errorLine.textContent = String(msg);
      errorLine.hidden = false;
    }
  }

  function applyStoppedUI() {
    const isStopped = stopped || Boolean(doc.body?.classList?.contains?.("fleet-stopped"));
    input.disabled = isStopped;
    stoppedLine.hidden = !isStopped;
  }

  function renderMachineOptions() {
    machineSelect.replaceChildren();
    if (machines.length === 0) {
      const opt = el(doc, "option", "", "No online machines");
      opt.value = "";
      machineSelect.append(opt);
      selectedNode = "";
      machineSelect.value = "";
      return;
    }
    for (const m of machines) {
      const label = m.host && m.host !== m.node_id ? `${m.node_id} (${m.host})` : m.node_id;
      const suffix = m.role === "overlord" ? " [overlord]" : "";
      const opt = el(doc, "option", "", `${label}${suffix}`);
      opt.value = m.node_id;
      machineSelect.append(opt);
    }
    if (!selectedNode || !machines.some((m) => m.node_id === selectedNode)) {
      selectedNode = selectMachines(machines).defaultNode;
    }
    machineSelect.value = selectedNode;
  }

  function hhmmss(iso) {
    const d = new Date(Date.parse(iso) || 0);
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
  }

  /** One tool call: time, agent, tool, arguments, status, excerpt; click expands the full result. */
  function renderCallInto(entry, call) {
    const { state, label } = formatCallState(call);
    entry.dataset.callId = call.call_id;
    entry.dataset.state = state;
    const children = [];
    const head = el(doc, "div", "term-call-row");
    head.append(
      el(doc, "span", "term-call-time", hhmmss(call.at)),
      el(doc, "span", "term-call-agent", call.agent || "agent"),
      el(doc, "span", "term-call-tool", call.tool || "tool"),
      el(doc, "span", "term-call-args", call.args_summary || ""),
      el(doc, "span", `term-state-${state}`, label),
    );
    if (state === "waiting" && call.approval_id) {
      const actions = el(doc, "div", "term-actions");
      const busy = inFlightDecisions.has(call.call_id);
      const approve = el(doc, "button", "term-btn term-btn-run", "Approve");
      approve.type = "button";
      approve.disabled = busy;
      approve.addEventListener("click", () => void decideCall(call.call_id, "approve"));
      const deny = el(doc, "button", "term-btn term-btn-cancel", "Deny");
      deny.type = "button";
      deny.disabled = busy;
      deny.addEventListener("click", () => void decideCall(call.call_id, "deny"));
      actions.append(approve, deny);
      head.append(actions);
    }
    children.push(head);
    const hasResult = typeof call.result === "string" && call.result.length > 0;
    if (call.excerpt || hasResult) {
      const open = expanded.has(call.call_id);
      const ex = el(doc, "button", "term-call-excerpt", open ? "Hide result" : call.excerpt || "Show result");
      ex.type = "button";
      ex.setAttribute("aria-expanded", open ? "true" : "false");
      ex.addEventListener("click", () => {
        if (expanded.has(call.call_id)) {
          expanded.delete(call.call_id);
          updateCallNode(call);
          return;
        }
        expanded.add(call.call_id);
        updateCallNode(call);
        if (typeof call.result !== "string" && doFetch) {
          void fetchCallResult(call.call_id);
        }
      });
      children.push(ex);
      if (open) {
        const pre = el(doc, "pre", "term-output");
        pre.textContent = clipOutput(call.result || call.excerpt, call.truncated).text;
        children.push(pre);
        if (call.truncated) children.push(el(doc, "div", "term-cut-note", "output cut at 32 KiB"));
      }
    }
    entry.replaceChildren(...children);
    return entry;
  }

  function renderCall(call) {
    let entry = callNodes.get(call.call_id);
    if (!entry) {
      entry = el(doc, "div", "term-entry term-call");
      callNodes.set(call.call_id, entry);
    }
    return renderCallInto(entry, call);
  }

  function updateCallNode(call) {
    const entry = callNodes.get(call.call_id);
    if (entry) renderCallInto(entry, call);
  }

  async function fetchCallResult(callId) {
    if (closed || !doFetch || inFlightResults.has(callId)) return;
    inFlightResults.add(callId);
    try {
      const res = await doFetch(`${apiBase}/terminal/calls/${encodeURIComponent(callId)}`, { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      const body = await res.json().catch(() => null);
      const fetched = body?.call ?? (body?.call_id ? body : null);
      if (!fetched) return;
      const idx = calls.findIndex((c) => c.call_id === callId);
      if (idx >= 0) {
        calls[idx] = { ...calls[idx], ...fetched, result: typeof fetched.result === "string" ? fetched.result : "" };
        updateCallNode(calls[idx]);
      }
    } catch {
      /* ignore */
    } finally {
      inFlightResults.delete(callId);
    }
  }

  function appendNewCalls(added) {
    if (emptyNode && emptyNode.parentNode === logEl) {
      emptyNode.remove();
      emptyNode = null;
    }
    const nodes = added.map((c) => renderCall(c));
    if (nodes.length > 0) logEl.append(...nodes);
    while (calls.length > MAX_CALLS) {
      const old = calls.shift();
      hiddenOlder += 1;
      const oldNode = callNodes.get(old.call_id);
      if (oldNode) {
        oldNode.remove();
        callNodes.delete(old.call_id);
      }
      expanded.delete(old.call_id);
    }
    syncHiddenNote();
    logEl.scrollTop = logEl.scrollHeight || 0;
  }

  function renderLog() {
    const lines = mergeLines(rows, calls, filter);
    if (lines.length === 0) {
      emptyNode = el(doc, "div", "term-empty", clearPoint ? "Cleared. New calls show up here." : "No commands yet. Type a command below and press Enter.");
      logEl.replaceChildren(emptyNode);
      return;
    }
    emptyNode = null;

    const nowMs = now();
    const fragmentNodes = [];
    for (const line of lines) {
      if (line.type === "call") {
        fragmentNodes.push(renderCall(line.call));
        continue;
      }
      const row = line.row;
      const entry = el(doc, "div", "term-entry");
      entry.dataset.requestId = row.request_id;
      const { state, label } = formatDecisionState(row, nowMs);
      entry.dataset.state = state;

      const cmdRow = el(doc, "div", "term-cmd-row");
      const cmdText = el(doc, "span", "term-cmd", `${row.node}$ ${row.command}`);
      cmdRow.append(cmdText);

      if (state === "awaiting_approval") {
        const actions = el(doc, "div", "term-actions");
        const busy = inFlightDecisions.has(row.request_id);
        const runBtn = el(doc, "button", "term-btn term-btn-run", "Run");
        runBtn.type = "button";
        runBtn.disabled = busy;
        runBtn.addEventListener("click", () => {
          void decide(row.request_id, "approve");
        });

        const cancelBtn = el(doc, "button", "term-btn term-btn-cancel", "Cancel");
        cancelBtn.type = "button";
        cancelBtn.disabled = busy;
        cancelBtn.addEventListener("click", () => {
          void decide(row.request_id, "deny");
        });

        actions.append(runBtn, cancelBtn);
        cmdRow.append(actions);
      }

      entry.append(cmdRow);

      const meta = el(doc, "div", "term-meta");
      meta.append(el(doc, "span", `term-state-${state}`, label));
      if (row.exit_code !== undefined && row.exit_code !== null) {
        meta.append(el(doc, "span", "term-exit", `exit ${row.exit_code}`));
      }
      if (row.duration_ms !== undefined && row.duration_ms !== null) {
        meta.append(el(doc, "span", "term-dur", `${row.duration_ms}ms`));
      }
      if (row.request_id) {
        meta.append(el(doc, "span", "term-id", row.request_id));
      }
      entry.append(meta);

      if (typeof row.output === "string" && (row.output.length > 0 || state === "done")) {
        const clipped = clipOutput(row.output, row.truncated);
        if (clipped.text.length > 0) {
          const pre = el(doc, "pre", "term-output");
          pre.textContent = clipped.text;
          entry.append(pre);
        }
        if (clipped.cut) {
          entry.append(el(doc, "div", "term-cut-note", "output cut at 32 KiB"));
        }
      } else if (row.truncated) {
        entry.append(el(doc, "div", "term-cut-note", "output cut at 32 KiB"));
      }

      fragmentNodes.push(entry);
    }

    if (hiddenOlder > 0) {
      hiddenNote.textContent = `${hiddenOlder} older call${hiddenOlder === 1 ? "" : "s"} hidden`;
      fragmentNodes.unshift(hiddenNote);
    }
    logEl.replaceChildren(...fragmentNodes);
    logEl.scrollTop = logEl.scrollHeight || 0;
  }

  function upsertRow(updated) {
    const idx = rows.findIndex((r) => r.request_id === updated.request_id);
    if (idx >= 0) {
      rows[idx] = { ...rows[idx], ...updated };
    } else {
      rows.push(updated);
      if (rows.length > 50) rows = rows.slice(-50);
    }
  }

  async function decide(requestId, decision) {
    if (closed || inFlightDecisions.has(requestId)) return;
    const row = rows.find((r) => r.request_id === requestId);
    if (!row || formatDecisionState(row, now()).state !== "awaiting_approval") return;

    inFlightDecisions.add(requestId);
    renderLog();
    setError("");

    try {
      if (!doFetch) throw new Error("fetch unavailable");
      const res = await doFetch(`${apiBase}/terminal/${encodeURIComponent(requestId)}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ decision }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(readErrorMessage(body, res.status));
        return;
      }
      upsertRow({
        request_id: requestId,
        state: body.state ?? (decision === "approve" ? "running" : "denied"),
        decision,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send decision");
    } finally {
      inFlightDecisions.delete(requestId);
      renderLog();
    }
  }

  async function decideCall(callId, decision) {
    if (closed || inFlightDecisions.has(callId)) return;
    inFlightDecisions.add(callId);
    const current = calls.find((c) => c.call_id === callId);
    if (current) updateCallNode(current);
    setError("");
    try {
      if (!doFetch) throw new Error("fetch unavailable");
      const res = await doFetch(`${apiBase}/terminal/calls/${encodeURIComponent(callId)}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ decision }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(readErrorMessage(body, res.status));
        return;
      }
      calls = calls.map((c) => (c.call_id === callId ? { ...c, state: body.state ?? (decision === "approve" ? "running" : "denied") } : c));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send decision");
    } finally {
      inFlightDecisions.delete(callId);
      const updated = calls.find((c) => c.call_id === callId);
      if (updated) updateCallNode(updated);
    }
  }

  async function refreshActiveCalls(hintCallId) {
    if (!doFetch || calls.length === 0) return;
    const targets = calls.filter((c) => c.state === "running" || c.state === "waiting" || (hintCallId && c.call_id === hintCallId));
    if (targets.length === 0) return;
    await Promise.all(targets.map(async (c) => {
      try {
        const wantFull = expanded.has(c.call_id);
        const res = await doFetch(`${apiBase}/terminal/calls/${encodeURIComponent(c.call_id)}${wantFull ? "" : "?lite=1"}`, { headers: { Accept: "application/json" } });
        if (!res.ok) return;
        const body = await res.json().catch(() => null);
        const fetched = body?.call ?? (body?.call_id ? body : null);
        if (!fetched) return;
        const idx = calls.findIndex((x) => x.call_id === c.call_id);
        if (idx < 0) return;
        const prev = calls[idx];
        const next = wantFull ? { ...prev, ...fetched } : { ...prev, ...fetched, result: prev.result };
        if (
          prev.state !== next.state ||
          prev.excerpt !== next.excerpt ||
          prev.approval_id !== next.approval_id ||
          prev.duration_ms !== next.duration_ms ||
          (wantFull && prev.result !== next.result)
        ) {
          calls[idx] = next;
          updateCallNode(next);
        }
      } catch {
        /* ignore */
      }
    }));
  }

  async function loadCalls(hintCallId = "") {
    if (!doFetch || filter === "commands") return false;
    try {
      const mission = typeof opts.getMission === "function" ? String(opts.getMission() ?? "") : String(opts.missionId ?? "");
      if (lastMission !== null && mission !== lastMission) {
        calls = [];
        callNodes.clear();
        expanded.clear();
      }
      lastMission = mission;

      const params = new URLSearchParams();
      if (mission) params.set("mission", mission);
      params.set("lite", "1");
      if (calls.length > 0) params.set("after", calls[calls.length - 1].call_id);
      else if (clearPoint?.call_id) params.set("after", clearPoint.call_id);
      const url = `${apiBase}/terminal/calls?${params.toString()}`;

      const [res] = await Promise.all([
        doFetch(url, { headers: { Accept: "application/json" } }),
        refreshActiveCalls(hintCallId),
      ]);
      if (!res.ok) return false;
      const body = await res.json().catch(() => null);
      if (!body || !Array.isArray(body.calls)) return false;

      if (calls.length === 0) {
        calls = body.calls.slice(-MAX_CALLS);
        hiddenOlder = Math.max(0, body.calls.length - MAX_CALLS);
        renderLog();
        return true;
      }

      const added = [];
      for (const c of body.calls) {
        const idx = calls.findIndex((x) => x.call_id === c.call_id);
        if (idx >= 0) {
          const prev = calls[idx];
          const next = { ...prev, ...c, result: prev.result };
          calls[idx] = next;
          updateCallNode(next);
        } else {
          added.push(c);
        }
      }
      if (added.length > 0) {
        calls.push(...added);
        if (rows.length === 0 && filter === "all") {
          appendNewCalls(added);
        } else {
          if (calls.length > MAX_CALLS) {
            const drop = calls.slice(0, calls.length - MAX_CALLS);
            calls = calls.slice(-MAX_CALLS);
            hiddenOlder += drop.length;
            for (const d of drop) {
              callNodes.delete(d.call_id);
              expanded.delete(d.call_id);
            }
          }
          renderLog();
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  async function submitCommand() {
    if (closed) return;
    applyStoppedUI();
    if (input.disabled) return;

    const command = String(input.value ?? "");
    if (!command.trim()) return;
    const node = machineSelect.value || selectedNode;
    if (!node) {
      setError("No online machine selected");
      return;
    }

    setError("");
    if (history.length === 0 || history[history.length - 1] !== command) {
      history.push(command);
    }
    historyIdx = -1;
    draftCommand = "";
    input.value = "";

    try {
      if (!doFetch) throw new Error("fetch unavailable");
      const res = await doFetch(`${apiBase}/terminal`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ node, command }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(readErrorMessage(body, res.status));
        return;
      }
      upsertRow({
        request_id: body.request_id,
        node: body.node ?? node,
        command: body.command ?? command,
        state: body.state ?? "awaiting_approval",
        expires_at: body.expires_at,
        at: body.at ?? new Date(now()).toISOString(),
      });
      renderLog();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit command");
    }
  }

  async function loadMachines() {
    if (typeof opts.getMachines === "function") {
      const list = await opts.getMachines();
      machines = selectMachines(list).machines;
      renderMachineOptions();
      return true;
    }
    if (!doFetch) return false;
    try {
      const res = await doFetch(`${apiBase}/machines`, { headers: { Accept: "application/json" } });
      if (!res.ok) return false;
      const body = await res.json().catch(() => null);
      const list = Array.isArray(body?.machines) ? body.machines : Array.isArray(body) ? body : null;
      if (!list) return false;
      machines = selectMachines(list).machines;
      renderMachineOptions();
      return true;
    } catch {
      return false;
    }
  }

  async function loadRows() {
    if (!doFetch) return false;
    try {
      const res = await doFetch(`${apiBase}/terminal`, { headers: { Accept: "application/json" } });
      if (!res.ok) return false;
      const body = await res.json().catch(() => null);
      if (!body || !Array.isArray(body.rows)) return false;
      // R83: typed commands from before the last Clear stay off the screen (they are still in the ledger)
      const cut = clearAtMs();
      rows = body.rows.filter((r) => !(cut && Date.parse(r.at) <= cut)).slice(-50);
      renderLog();
      return true;
    } catch {
      return false;
    }
  }

  async function loadStopState() {
    if (opts.stopped !== undefined) {
      stopped = Boolean(opts.stopped);
      applyStoppedUI();
      return;
    }
    if (!stopRoute || !doFetch) {
      applyStoppedUI();
      return;
    }
    try {
      const res = await doFetch(stopRoute, { headers: { Accept: "application/json" } });
      if (res.ok) {
        const body = await res.json().catch(() => null);
        if (body && typeof body.stopped === "boolean") {
          stopped = body.stopped;
        }
      }
    } catch {
      /* ignore stop check failure */
    }
    applyStoppedUI();
  }

  async function refresh() {
    if (closed) return;
    if (opts.callsOnly) {
      await loadCalls();
      renderLog();
      return;
    }
    const [okMachines, okRows] = await Promise.all([loadMachines(), loadRows(), loadStopState(), loadCalls()]);
    if (closed) return;
    if (!okMachines && !okRows) {
      sampleMode = true;
      sampleTag.hidden = false;
      machines = selectMachines(SAMPLE_FIXTURE.machines).machines;
      rows = SAMPLE_FIXTURE.rows.map((r) => ({ ...r }));
      renderMachineOptions();
      renderLog();
    } else {
      sampleMode = false;
      sampleTag.hidden = true;
      if (!okMachines) {
        machines = selectMachines(SAMPLE_FIXTURE.machines).machines;
        renderMachineOptions();
      }
      if (!okRows) {
        renderLog();
      }
    }
  }

  filterSelect.addEventListener("change", () => {
    filter = filterSelect.value === "commands" ? "commands" : "all";
    if (filter === "all") void loadCalls();
    renderLog();
  });

  machineSelect.addEventListener("change", () => {
    selectedNode = machineSelect.value;
  });

  form.addEventListener("submit", (ev) => {
    ev?.preventDefault?.();
    void submitCommand();
  });

  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault?.();
      void submitCommand();
      return;
    }
    if (ev.key === "ArrowUp") {
      if (history.length === 0) return;
      ev.preventDefault?.();
      if (historyIdx === -1) {
        draftCommand = String(input.value ?? "");
        historyIdx = history.length - 1;
      } else if (historyIdx > 0) {
        historyIdx -= 1;
      }
      input.value = history[historyIdx];
      return;
    }
    if (ev.key === "ArrowDown") {
      if (historyIdx === -1) return;
      ev.preventDefault?.();
      if (historyIdx < history.length - 1) {
        historyIdx += 1;
        input.value = history[historyIdx];
      } else {
        historyIdx = -1;
        input.value = draftCommand;
      }
    }
  });

  let stream = null;
  if (ES) {
    try {
      const streamUrl = opts.streamUrl ?? `${apiBase}/stream`;
      stream = new ES(streamUrl);
      stream.addEventListener?.("terminal", (ev) => {
        if (!closed) {
          let hintId = "";
          try {
            const d = typeof ev?.data === "string" ? JSON.parse(ev.data) : null;
            if (d && typeof d.request_id === "string") hintId = d.request_id;
          } catch {
            /* ignore */
          }
          void loadRows();
          void loadCalls(hintId);
        }
      });
    } catch {
      stream = null;
    }
  }

  const callsPollMs = typeof opts.callsPollMs === "number" ? opts.callsPollMs : 30_000;
  const expiryTimer = setTimer(() => {
    if (closed || doc?.visibilityState === "hidden" || isElementHidden(container)) return;
    applyStoppedUI();
    void loadCalls(); // the live feed also polls: the stream only says "something changed"
    if (rows.some((r) => r.state === "awaiting_approval")) {
      renderLog();
    }
  }, callsPollMs);
  expiryTimer?.unref?.();
  const onVisibility = () => {
    if (!closed && doc?.visibilityState !== "hidden" && !isElementHidden(container)) void loadCalls();
  };
  doc?.addEventListener?.("visibilitychange", onVisibility);
  // D106 review: a card restored after being minimized loads its calls at once (a DOM-only check each second, no request while hidden)
  let wasHidden = isElementHidden(container);
  const restoreTimer = setTimer(() => {
    const hidden = isElementHidden(container);
    if (wasHidden && !hidden && !closed && doc?.visibilityState !== "hidden") void loadCalls();
    wasHidden = hidden;
  }, typeof opts.restoreCheckMs === "number" ? opts.restoreCheckMs : 1000);
  restoreTimer?.unref?.();

  applyStoppedUI();
  renderMachineOptions();
  renderLog();
  void refresh();

  return {
    refresh,
    setNode(nodeId) {
      if (typeof nodeId !== "string" || !nodeId) return;
      selectedNode = nodeId;
      if (machines.some((m) => m.node_id === nodeId)) {
        machineSelect.value = nodeId;
      }
    },
    setStopped(next) {
      stopped = Boolean(next);
      applyStoppedUI();
    },
    close() {
      closed = true;
      stream?.close?.();
      clearTimer(expiryTimer);
      clearTimer(restoreTimer);
      doc?.removeEventListener?.("visibilitychange", onVisibility);
    },
  };
}
