// "Connect my browser": the one dialog both Operation pages open (v1.2 card N31, research/v1.2/03-thermo-nuclear.md).
// A single-use ticket (valid 30 s), the node address, the extension download and the tabs the owner attached (polled
// while the dialog is open). A minion serves it too: it is listed in aux-node minion_pages.ts.
import { renderExtUpdateBanner } from "./ext-update.mjs";
import { node } from "./page-kit.mjs";

/**
 * `els` are the page's elements (browser*, extUpdateBanner, menuConnectBrowserBtn). `readStatus` and `requestTicket`
 * are the page's own calls, null without fetch; a failed one throws with the error text that page shows.
 */
export function mountBrowserConnect({ doc, els, readStatus, requestTicket, closeMenu, now, setInterval: every, clearInterval: stop }) {
  const ui = { open: false, expiresAt: 0, tick: null, poll: null, seq: 0 };

  function setError(text) {
    if (!els.browserError) return;
    els.browserError.textContent = text || "";
    els.browserError.hidden = !text;
  }

  function renderTimer() {
    if (!els.browserTimer) return;
    const left = Math.max(0, Math.ceil((ui.expiresAt - now()) / 1000));
    els.browserTimer.textContent = left > 0 ? `valid for ${left} s` : "expired: choose New ticket";
    if (left <= 0 && els.browserTicket) els.browserTicket.textContent = "—";
  }

  function renderStatus(status) {
    const tabs = Array.isArray(status?.tabs) ? status.tabs : [];
    renderExtUpdateBanner(doc, els.extUpdateBanner, status);
    if (els.browserStatus) {
      els.browserStatus.textContent = status?.connected
        ? `Connected${status.browser ? ` (${status.browser})` : ""}: ${tabs.length} ${tabs.length === 1 ? "tab" : "tabs"} attached.`
        : "Waiting for the extension.";
    }
    els.browserTabs?.replaceChildren(...tabs.map((t) => node(doc, "li", "", `${t.title || t.app || t.pane_id} · ${t.url || ""}`)));
  }

  /** `force` reads with the dialog closed too: the update banner is on the page itself. */
  async function poll(force = false) {
    if (!readStatus || (!force && !ui.open) || doc?.visibilityState === "hidden") return;
    try {
      renderStatus(await readStatus());
    } catch {
      /* the next poll tries again */
    }
  }

  async function newTicket() {
    if (!requestTicket) return;
    const seq = ++ui.seq;
    setError("");
    try {
      const t = await requestTicket();
      if (seq !== ui.seq) return;
      if (els.browserTicket) els.browserTicket.textContent = t.ticket;
      if (els.browserAddress) {
        els.browserAddress.textContent =
          t.address && !/^https?:\/\/canvas\/?$/i.test(t.address) ? t.address : typeof location !== "undefined" ? location.origin : "";
      }
      if (els.browserDownload && t.download) els.browserDownload.href = t.download;
      ui.expiresAt = now() + (Number(t.ttl_s) || 30) * 1000;
      renderTimer();
    } catch (err) {
      setError(err?.rawMessage || (err instanceof Error ? err.message : String(err)));
    }
  }

  function stopTimers() {
    if (ui.tick !== null) stop?.(ui.tick);
    if (ui.poll !== null) stop?.(ui.poll);
    ui.tick = ui.poll = null;
  }

  function setOpen(open) {
    ui.open = Boolean(open);
    if (els.browserBackdrop) els.browserBackdrop.hidden = !ui.open;
    stopTimers();
    if (!ui.open) {
      ui.seq++;
      setError("");
      return;
    }
    void newTicket();
    void poll();
    if (every) {
      ui.tick = every(renderTimer, 1000);
      ui.poll = every(() => void poll(), 3000);
      ui.tick?.unref?.();
      ui.poll?.unref?.();
    }
  }

  els.menuConnectBrowserBtn?.addEventListener("click", () => {
    closeMenu();
    setOpen(true);
  });
  els.browserNewBtn?.addEventListener("click", () => void newTicket());
  els.browserCloseBtn?.addEventListener("click", () => setOpen(false));
  els.browserBackdrop?.addEventListener("click", (ev) => {
    if (ev?.target === els.browserBackdrop) setOpen(false);
  });

  return { setOpen, isOpen: () => ui.open, poll, renderStatus, stopTimers };
}
