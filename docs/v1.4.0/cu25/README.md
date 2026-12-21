# v1.4.0 cu25: close-app closes a desktop window Kheira opened (part 2 of 2, route and messages)

Owner decision (Cheng, 21 Dec 2026, "All" on the cu20 findings): close-app works for a desktop window Kheira opened. Part 1 (cu24)
gave the helper a `close` verb; this card is the route and the messages. Ryzen install and the live gate are NOT done here.

## What changed (plain)
- Close app on a desktop window Kheira opened now closes it and answers 200 `{pane_id, node_id}`.
- A desktop window Kheira did not open (the owner's own, or one Open app only found already open: cu22 `reused`) is refused:
  403 `E_NOT_ALLOWED`, "Kheira did not open that window, so it will not close it. Close it on the machine."
- An app that asks to save: 409 `E_ASKS_TO_SAVE`, "That app asks to save first, so Kheira left its window open. Save or discard on the
  machine, then close it." The window stays open and stays a pane row. Kheira never answers the save question.
- Web (browser) panes and the minion page's browser panes close as before.
- The old 501 sentence "Close it on the machine; Kheira does not close desktop apps yet" (`DESKTOP_CLOSE_MESSAGE`) is gone.

## Where (code)
- `aux/packages/pane/src/desktop/node.ts`: `NodeDesktop.closeWindow(paneId)`. Each opened row now remembers `opener` (false for a `reused`
  window this node had no row for); only `opener` windows reach the helper's `closeWindow` (cu24). `closed` / `already_closed` drop the row;
  `asks_to_save` keeps it. Absent on a node that is not Windows.
- `aux/packages/mission/src/openapp/minion.ts`: `closeDesktopApp(desktop, paneId)` (shared), `DESKTOP_ASKS_TO_SAVE_MESSAGE`, the `close_app`
  branch of the minion handler, `OpenAppDesktop.closeWindow`.
- `aux/packages/mission/src/openapp/service.ts`: `close()` for a desktop pane goes to the machine's desktop path (main machine:
  `askLocalDesktop`, now also taking `close_app`; other machine: `ask`), status 403/409 in `failure()`.
- `aux/packages/aux-node/src/wire_ui_minion.ts`: the minion page's `close(paneId)` for a desktop pane.

## Tests (red on main, green after)
- Four checks of step 2: (1) close of a Kheira-opened window calls the close and answers 200, (2) a window Kheira did not open is refused,
  (3) asks_to_save is answered as that and the window stays, (4) browser and minion-page web close unchanged. They are in
  `desktop.test.ts` (service and minion handler), `node.test.ts` (NodeDesktop, 7 tests), `r81_open_desktop.test.ts` (overlord, fleet minion, minion page).
- Tests changed on purpose (they pinned the old 501 sentence): `desktop.test.ts` (service close test, minion handler close line),
  `r81_open_desktop.test.ts` (overlord and minion page close lines), `kheira_names.test.ts` (now checks `DESKTOP_ASKS_TO_SAVE_MESSAGE`).
- `red-run.txt`: tests committed first (3509cfed): mission 2 files fail (import), pane fail 7, aux-node fail 6.
- `green-run.txt`: after the change (916281e4): mission pass 4416 fail 0, pane pass 541 fail 0, aux-node pass 1230 fail 0, rc=0.
