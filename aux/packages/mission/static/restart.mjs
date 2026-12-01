// Shared Restart control + confirm dialog + R41 loading + auto-reconnect (R34, v0.10.5).
// Plain ES module, no build step. All text goes in via textContent; never writes HTML strings.

import { createPageLoader, setButtonLoading } from "./loading.mjs";

export const RESTART_ROUTE = "/ops/restart";

export function restartCopy(target, nodeLabel = "") {
  const where = nodeLabel ? ` on ${nodeLabel}` : "";
  if (target === "all") {
    return {
      title: `Restart Trellis${where}?`,
      message:
        "This restarts Trellis (core + aux). Running work will stop, and this page will reconnect automatically when Trellis is back.",
      confirmLabel: "Restart Trellis",
    };
  }
  return {
    title: `Restart agents${where}?`,
    message:
      "This restarts the aux runtime (agents, chat, and open panes). Running work will stop, and this page will reconnect automatically when Trellis is back.",
    confirmLabel: "Restart agents",
  };
}

async function extractError(res) {
  try {
    const data = await res?.json?.();
    if (data?.message) return String(data.message);
    if (typeof data?.error === "string" && data.error) return data.error;
  } catch {
    // fall through
  }
  return `Restart failed (HTTP ${res?.status ?? 0})`;
}

/**
 * Poll `healthUrl` until it responds with 2xx so the page reconnects by itself after a restart.
 */
export async function waitForReconnect(opts = {}) {
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  if (!doFetch) return false;
  const healthUrl = opts.healthUrl || RESTART_ROUTE;
  const initialDelayMs = typeof opts.initialDelayMs === "number" ? opts.initialDelayMs : 800;
  const intervalMs = typeof opts.intervalMs === "number" && opts.intervalMs > 0 ? opts.intervalMs : 1000;
  const timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? opts.timeoutMs : 60_000;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const now = opts.now ?? (() => Date.now());

  const sleep = (ms) => (ms > 0 ? new Promise((resolve) => setTimer(resolve, ms)) : Promise.resolve());
  const deadline = now() + timeoutMs;

  if (initialDelayMs > 0) {
    await sleep(initialDelayMs);
  }

  while (now() <= deadline) {
    try {
      const res = await doFetch(healthUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (res && res.ok) {
        return true;
      }
    } catch {
      // Expected while core or aux is restarting.
    }
    opts.onTick?.();
    if (now() + intervalMs > deadline) break;
    await sleep(intervalMs);
  }
  return false;
}

/**
 * Bind the Restart menu items, confirm dialog, R41 loading indicator, and auto-reconnect.
 */
export function createRestartController(opts = {}) {
  const doc = opts.doc ?? null;
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const pageLoader = opts.pageLoader ?? createPageLoader(doc);

  const el = {
    auxBtn: opts.auxBtn ?? null,
    allBtn: opts.allBtn ?? null,
    backdrop: opts.backdrop ?? null,
    title: opts.title ?? null,
    message: opts.message ?? null,
    error: opts.error ?? null,
    nodeWrap: opts.nodeWrap ?? null,
    nodeSelect: opts.nodeSelect ?? null,
    cancelBtn: opts.cancelBtn ?? null,
    confirmBtn: opts.confirmBtn ?? null,
  };

  let target = "aux";
  let busy = false;
  let openFlag = false;
  let reconnectedOnce = false;

  function setError(msg) {
    if (!el.error) return;
    el.error.textContent = msg || "";
    el.error.hidden = !msg;
  }

  function selectedNode() {
    return el.nodeSelect?.value ? String(el.nodeSelect.value) : "";
  }

  function selectedNodeLabel() {
    if (!el.nodeSelect || !el.nodeSelect.value) return "";
    const opt = el.nodeSelect.options?.[el.nodeSelect.selectedIndex];
    return opt?.textContent ? String(opt.textContent) : String(el.nodeSelect.value);
  }

  function syncCopy() {
    const copy = restartCopy(target, selectedNodeLabel());
    if (el.title) el.title.textContent = copy.title;
    if (el.message) el.message.textContent = copy.message;
    if (el.confirmBtn) el.confirmBtn.textContent = copy.confirmLabel;
  }

  async function refreshNodes() {
    if (!el.nodeSelect || !doFetch) return;
    try {
      const res = await doFetch(RESTART_ROUTE, { headers: { Accept: "application/json" } });
      if (!res?.ok) return;
      const data = await res.json();
      const nodes = Array.isArray(data?.nodes) ? data.nodes : [];
      if (typeof doc?.createElement === "function" && typeof el.nodeSelect.replaceChildren === "function") {
        const mainOpt = doc.createElement("option");
        mainOpt.value = "";
        mainOpt.textContent = "Main machine (overlord)";
        const optsList = [mainOpt];
        for (const n of nodes) {
          const o = doc.createElement("option");
          o.value = String(n.node_id || "");
          o.textContent = n.host ? `${n.host} (${n.node_id})` : String(n.node_id || "");
          optsList.push(o);
        }
        el.nodeSelect.replaceChildren(...optsList);
      }
      if (el.nodeWrap) el.nodeWrap.hidden = false;
    } catch {
      // Keep default Main machine option.
    }
  }

  async function open(nextTarget = "aux") {
    if (busy) return;
    target = nextTarget === "all" ? "all" : "aux";
    openFlag = true;
    opts.onCloseMenu?.();
    setError("");
    syncCopy();
    if (el.backdrop) el.backdrop.hidden = false;
    await refreshNodes();
    syncCopy();
  }

  function close() {
    if (busy) return;
    openFlag = false;
    setError("");
    if (el.backdrop) el.backdrop.hidden = true;
  }

  async function confirm() {
    if (busy || !doFetch) return;
    busy = true;
    setError("");
    setButtonLoading(el.confirmBtn, true);
    if (el.cancelBtn) el.cancelBtn.disabled = true;
    pageLoader.start();

    try {
      const node = selectedNode();
      let res = null;
      try {
        res = await doFetch(RESTART_ROUTE, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            target,
            ...(node ? { node } : {}),
          }),
        });
      } catch {
        // Aux or core can close the connection mid-request while restarting;
        // treat a network/no-reply failure on POST as restart started and poll for reconnect.
        res = null;
      }
      if (res && !res.ok) {
        const msg = await extractError(res);
        setError(msg);
        setButtonLoading(el.confirmBtn, false);
        if (el.cancelBtn) el.cancelBtn.disabled = false;
        pageLoader.stop();
        busy = false;
        return;
      }

      if (el.message) {
        el.message.textContent = "Restarting… waiting for Trellis to reconnect.";
      }
      const reconnected = await waitForReconnect({
        fetch: doFetch,
        healthUrl: opts.healthUrl || RESTART_ROUTE,
        initialDelayMs: opts.initialDelayMs,
        intervalMs: opts.pollMs,
        timeoutMs: opts.timeoutMs,
        setTimer: opts.setTimer,
        now: opts.now,
      });

      setButtonLoading(el.confirmBtn, false);
      if (el.cancelBtn) el.cancelBtn.disabled = false;
      pageLoader.stop();
      busy = false;

      if (reconnected) {
        openFlag = false;
        if (el.backdrop) el.backdrop.hidden = true;
        if (!reconnectedOnce) {
          reconnectedOnce = true;
          opts.onReconnected?.(target, node);
        }
      } else {
        setError("Trellis did not respond in time. Reload this page to check.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setButtonLoading(el.confirmBtn, false);
      if (el.cancelBtn) el.cancelBtn.disabled = false;
      pageLoader.stop();
      busy = false;
    }
  }

  el.auxBtn?.addEventListener?.("click", () => void open("aux"));
  el.allBtn?.addEventListener?.("click", () => void open("all"));
  el.nodeSelect?.addEventListener?.("change", () => syncCopy());
  el.cancelBtn?.addEventListener?.("click", () => close());
  el.confirmBtn?.addEventListener?.("click", () => void confirm());

  return {
    open,
    close,
    confirm,
    isOpen: () => openFlag,
    isBusy: () => busy,
    getTarget: () => target,
  };
}
