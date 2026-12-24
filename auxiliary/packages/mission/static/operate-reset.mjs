// The Operation page menu's Reset and Restart dialogs (spec 015 scenario 4; v1.2.0 N32 took them out of mountOperate).
// createResetController({ doc, api, state, pageLoader, navigate, closeMenu, refresh, opts }): Reset posts /flow/reset and
// goes to the welcome page; Restart is restart.mjs's controller, and the page reloads once the node answers again.

import { setButtonLoading } from "./loading.mjs";
import { createRestartController } from "./restart.mjs";

export function createResetController({ doc, api, state, pageLoader, navigate, closeMenu, refresh, opts }) {
  const $ = (id) => doc.getElementById(id);
  const el = {
    menuBtn: $("menu-reset-btn"),
    backdrop: $("reset-dialog-backdrop"),
    error: $("reset-dialog-error"),
    cancel: $("reset-cancel-btn"),
    confirm: $("reset-confirm-btn"),
    restartBackdrop: $("restart-dialog-backdrop"),
  };

  function setError(text) {
    if (!el.error) return;
    el.error.textContent = text || "";
    el.error.hidden = !text;
  }

  function setOpen(open) {
    state.resetOpen = Boolean(open);
    if (el.backdrop) el.backdrop.hidden = !state.resetOpen;
    if (!state.resetOpen) setError("");
  }

  async function submit() {
    if (!api.fetch || state.resetting) return false;
    state.resetting = true;
    setButtonLoading(el.confirm, true);
    if (el.cancel) el.cancel.disabled = true;
    pageLoader.start();
    setError("");
    try {
      await api.send(`${api.base}/flow/reset`, { confirm: "reset" });
      setOpen(false);
      navigate("./welcome.html");
      return true;
    } catch (err) {
      setError(err?.rawMessage || (err instanceof Error ? err.message : String(err)));
      return false;
    } finally {
      state.resetting = false;
      pageLoader.stop();
      setButtonLoading(el.confirm, false);
      if (el.cancel) el.cancel.disabled = false;
    }
  }

  setOpen(false);
  el.menuBtn?.addEventListener("click", () => {
    closeMenu();
    setOpen(true);
  });
  el.cancel?.addEventListener("click", () => {
    if (!state.resetting) setOpen(false);
  });
  el.confirm?.addEventListener("click", () => void submit());
  el.backdrop?.addEventListener("click", (ev) => {
    if (ev?.target === el.backdrop && !state.resetting) setOpen(false);
  });

  let reloadedOnce = false;
  const restart = createRestartController({
    doc,
    fetch: api.fetch,
    pageLoader,
    auxBtn: $("menu-restart-aux-btn"),
    allBtn: $("menu-restart-all-btn"),
    backdrop: el.restartBackdrop,
    title: $("restart-dialog-title"),
    message: $("restart-dialog-message"),
    error: $("restart-dialog-error"),
    nodeWrap: $("restart-node-wrap"),
    nodeSelect: $("restart-node-select"),
    cancelBtn: $("restart-cancel-btn"),
    confirmBtn: $("restart-confirm-btn"),
    healthUrl: "/mission/api/missions",
    initialDelayMs: opts.restartInitialDelayMs,
    pollMs: opts.restartPollMs,
    timeoutMs: opts.restartTimeoutMs,
    onCloseMenu: closeMenu,
    onReconnected: () => {
      if (reloadedOnce) return;
      reloadedOnce = true;
      if (opts.onRestartReconnected) opts.onRestartReconnected();
      else if (doc.defaultView?.location?.reload) doc.defaultView.location.reload();
      else void refresh(state.selectedId);
    },
  });
  el.restartBackdrop?.addEventListener("click", (ev) => {
    if (ev?.target === el.restartBackdrop && !restart.isBusy()) restart.close();
  });

  return { setOpen, submit };
}
