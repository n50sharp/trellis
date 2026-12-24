# Page-chat regression without the owner at effibit01 (card t_708b8f9e)

Cheng, 17 Dec: "Later can test using the inner browser and hence no need me to be there at the effibit01 for orisis".

## What changed

`scripts/regress-page-chat/run.sh` used to stop unless the owner had attached an OSIRIS tab. It now has two modes:

| Situation | What the run does |
|---|---|
| An OSIRIS tab is attached, add-on up to date | Uses the owner's tab, as before. He can watch. |
| An OSIRIS tab is attached, add-on out of date | Same Reload stop as before (exit 2). |
| No OSIRIS tab is attached | Opens `http://localhost:3000/` in a new pane of Kheira's own browser on the node, sends the same 12 requests, closes that pane. |

`--inner` and `--owner` force a mode. The result and the Telegram end line name the browser used. The 12 requests, the 14 criteria and `analyse.py` are unchanged.

## How the chat finds the inner pane

The page chat has no tab binding. The model picks a pane from `pane_list` (`auxiliary/packages/tools/src/pane.ts:385`), and falls back to its only open pane (`pane.ts:183`). A pane opened with `open-app` belongs to the node's agent (`auxiliary/packages/aux-node/src/wire_ui_minion.ts:1129`), so nothing in the product had to change.

Because of that, the run keeps the requests off the owner's tab by refusing to run beside one: inner mode sends nothing while an OSIRIS tab is attached, and checks again before each of the 12 requests. This is a check in the script. It is not a lock in Kheira: a model that decided to call `pane_open` itself could still open a tab in Edge while the add-on is paired.

## What is proved, and what is not

- `bash scripts/regress-page-chat/test_inner.sh`: 40 tests against a fake node on 127.0.0.1, including close on PASS, FAIL, an analyser crash, Ctrl-C and SIGTERM.
- On Ryzen (17 Dec), the real "does OSIRIS answer on the node" check, over ssh through `remote.sh`, against a stand-in page on port 3000: HTTP 200 with the page's title while it was up, `ECONNREFUSED` and exit 2 after it stopped.
- **Not done:** a full run (real `open-app`, 12 turns, `close-app`). Ryzen has Trellis installed but no Kheira page server on it, and this card may not touch effibit01. Whether Kheira's own browser renders OSIRIS well enough for the 12 turns to pass is first seen on the first live run there.

How to run it: `scripts/regress-page-chat/README.md`.
