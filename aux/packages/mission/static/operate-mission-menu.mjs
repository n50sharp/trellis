// The Settings menu's mission rows (spec 015 scenario 4; K3: v1.1.2 took them out, the owner had no other way to edit,
// archive or delete a mission): Missions (the setup page of the SHOWN mission), Archive, Clean up old, Delete this and
// Delete all archived, each behind a confirm dialog. "New mission" is a plain link in operate.html.
// createMissionMenuController({ doc, api, state, pageLoader, navigate, closeMenu, refresh }).

import { setButtonLoading } from "./loading.mjs";
import { missionLabel } from "./mission-label.mjs";
import { NO_MISSION_PICK } from "./operate-startbar.mjs";
import { node } from "./page-kit.mjs";

export function createMissionMenuController({ doc, api, state, pageLoader, navigate, closeMenu, refresh }) {
  const $ = (id) => doc.getElementById(id);
  /** The dialog on screen: { kind: "archive" | "cleanup" | "delete", run } */
  let asked = null;
  let busy = false;

  const part = (name) => $(`${asked.kind}-dialog-${name}`);
  const button = (name) => $(`${asked.kind}-${name}-btn`);
  const post = (path, body = {}) => api.send(`${api.base}/missions${path}`, body);
  const missionsWord = (n) => (n === 1 ? "mission" : "missions");

  function say(text) {
    const error = asked && part("error");
    if (!error) return;
    error.textContent = text;
    error.hidden = !text;
  }

  function hide() {
    if (!asked) return;
    say("");
    part("backdrop").hidden = true;
    asked = null;
  }

  /** Cancel, Escape and a click beside the box: not while the call is running. */
  function close() {
    if (!busy) hide();
  }

  /** Opens one dialog; run() makes the call and returns the mission the page should then show. */
  function ask(kind, message, run, { title = "", okText = "", nothing = false } = {}) {
    if (busy || !$(`${kind}-dialog-backdrop`)) return;
    hide();
    asked = { kind, run };
    if (title) part("title").textContent = title;
    part("message").textContent = message;
    const ok = button("confirm");
    ok.disabled = nothing;
    if (okText) ok.textContent = okText;
    part("backdrop").hidden = false;
  }

  async function confirm() {
    if (!asked || busy || !api.fetch) return;
    const ok = button("confirm");
    const cancel = button("cancel");
    busy = true;
    setButtonLoading(ok, true);
    cancel.disabled = true;
    pageLoader.start();
    say("");
    try {
      const next = await asked.run();
      hide();
      await refresh(next);
    } catch (err) {
      say(err?.rawMessage || (err instanceof Error ? err.message : String(err)));
    } finally {
      busy = false;
      pageLoader.stop();
      setButtonLoading(ok, false);
      cancel.disabled = false;
    }
  }

  function askArchive() {
    const id = state.selectedId;
    const label = missionLabel(state.selectedMission);
    const message = state.selectedMission.state === "running"
      ? `Stop and archive "${label}"? Its running tasks will be cancelled and open panes closed. History and findings are kept.`
      : `Archive "${label}"? History and findings are kept, and you can restore it later.`;
    ask("archive", message, async () => {
      await post(`/${encodeURIComponent(id)}/archive`);
      return state.showArchived ? id : "__newest__";
    });
  }

  function askCleanup() {
    const shown = state.selectedId;
    const n = state.missions.filter((m) => !m.archived && m.state !== "running" && m.mission_id !== shown).length;
    const message = n === 0
      ? "No old missions to archive. Running missions and the currently selected mission are kept."
      : `Archive ${n} old ${missionsWord(n)}? Running missions and the currently selected mission are kept. You can restore archived missions later.`;
    ask("cleanup", message, async () => {
      await post("/cleanup", { keep: shown ? [shown] : [] });
      return shown || NO_MISSION_PICK;
    }, { nothing: n === 0 });
  }

  function askDelete() {
    const id = state.selectedId;
    const label = missionLabel(state.selectedMission);
    ask("delete", `Delete "${label}" for good? It disappears from every list and cannot be restored. The audit record keeps a note that it was deleted.`, async () => {
      await api.send(`${api.base}/missions/${encodeURIComponent(id)}`, undefined, "DELETE");
      return "__newest__";
    }, { title: "Delete mission", okText: "Delete" });
  }

  async function askDeleteArchived() {
    const data = await api.get(`${api.base}/missions?include_archived=1`).catch(() => null);
    const n = (data?.missions ?? []).filter((m) => m.archived && m.state !== "running").length;
    const message = n === 0
      ? "There are no archived missions to delete."
      : `Delete ${n} archived ${missionsWord(n)} for good? They disappear from every list and cannot be restored. The audit record keeps a note for each.`;
    ask("delete", message, async () => {
      await post("/delete-archived");
      return state.selectedId || NO_MISSION_PICK;
    }, { title: "Delete all archived", okText: n === 0 ? "Delete" : `Delete ${n} ${missionsWord(n)}`, nothing: n === 0 });
  }

  // ---- the menu rows: each one says in one line why it is off ----
  const sample = () => (state.sampleMode ? "This is sample data." : "");
  const noMission = () => sample() || (state.selectedMission ? "" : "Pick a mission first.");
  const rows = [
    ["menu-settings-missions", () => noMission() || (state.selectedMission.archived ? "This mission is archived." : ""),
      () => navigate(`./mission-setup.html?mission=${encodeURIComponent(state.selectedId)}`)],
    ["menu-archive-mission-btn", () => noMission() || (state.selectedMission.archived ? "This mission is already archived." : ""), askArchive],
    ["menu-cleanup-missions-btn", sample, askCleanup],
    ["menu-delete-mission-btn", () => noMission() || (state.selectedMission.state === "running" ? "It is running. Stop it first." : ""), askDelete],
    ["menu-delete-archived-btn", sample, () => void askDeleteArchived()],
  ];

  /** Called when the menu opens. */
  function render() {
    for (const [id, why] of rows) {
      const row = $(id);
      if (!row) continue;
      const reason = why();
      row.disabled = Boolean(reason);
      row.setAttribute("title", reason);
      let line = row.querySelector?.(".menu-item-why");
      if (!line) row.appendChild((line = node(doc, "span", "menu-item-why")));
      line.textContent = reason;
      line.hidden = !reason;
    }
  }

  for (const [id, why, act] of rows) {
    $(id)?.addEventListener("click", () => {
      if (why()) return;
      closeMenu();
      act();
    });
  }
  for (const kind of ["archive", "cleanup", "delete"]) {
    const backdrop = $(`${kind}-dialog-backdrop`);
    $(`${kind}-cancel-btn`)?.addEventListener("click", close);
    $(`${kind}-confirm-btn`)?.addEventListener("click", () => void confirm());
    backdrop?.addEventListener("click", (ev) => {
      if (ev?.target === backdrop) close();
    });
  }

  return { render, close, isOpen: () => Boolean(asked) };
}
