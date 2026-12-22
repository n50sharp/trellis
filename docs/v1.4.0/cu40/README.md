# cu40: Kheira acts on the desktop without asking the owner

Owner (Cheng), 22 Dec 2026: "Yes when i using there is no need to ask for permission."

This is for desktop control only. It was not asked and not given for terminal commands, web pages, trust modes or password
fields, and those are unchanged.

## What changed

Three asks are removed. They are not answered with an automatic yes: the code that asked is gone.

| Ask on main | Where it was |
|---|---|
| "Let Kheira use Paint?", the first act on an app | `pane/src/desktop/consent.ts` |
| "bring Paint to the front and use the real mouse and keyboard there?" | `pane/src/desktop/consent.ts` |
| Save, Send, Delete, Buy, ctrl+s, Enter, an unnamed spot; inside a `desktop_program` the program stopped | `pane/src/desktop/driver.ts` |

- A `desktop_program` runs on through a Save. Only its limits stop it (25 acts, 120 seconds).
- When a window does not take background input, the model is now told to look again and use the real mouse and keyboard
  (route foreground). Before, it was told to stop and ask for a yes.
- Route foreground now really uses the real mouse and keyboard. Before this card it only brought the window to the front and then
  sent the same background input, so a window that ignores that input (Calculator, Google Earth's 3D view) refused it again.
- With route foreground, typing or a key at a spot clicks the spot first, because real typing goes to the control that has the
  focus. On a button, check box or link that click would press it, so the act is refused and nothing is sent.
- The tool texts say: "Act directly, do only what the request asked for, and tell the owner in your reply what was saved, sent,
  bought or deleted."

Design sections 6.1, 6.2 and 11b (`cu0-computer-use-design.md`) still describe the asks. The card wins.

## What still stops an act

| Rule | Test |
|---|---|
| Shells and system tools, elevated apps, the Windows administrator prompt, Kheira's own windows | `consent.test.ts` "fixed refusals: ..."; `driver.test.ts` "cu40: ... refuses ..." |
| A password field named by a ref or a point | `driver.test.ts` "cu7: type with a new line ...", "cu40: type and key into a password field ..." |
| Typing or a key aimed at a button, check box or link (real mouse and keyboard only) | `driver.test.ts` "cu40: foreground type and key on ... are refused ..." |
| The owner is typing (real mouse and keyboard only) | `driver.test.ts` "cu40: route foreground while the owner is at the keyboard ..."; `helper.test.ts` |
| Kheira never closes a window it did not open | `node.test.ts` "cu25: a window Kheira did not open ..." |
| A trust mode that drafts still drafts; one that confirms asks once | `driver.test.ts` "cu40: ... draft ...", "... confirm ..." |

The refusals now run on every act. Before, the code could leave them out when no owner ask was set up.

## The record

Every act still writes its audit row with the class of the act. This row is from the green run of `panes.test.ts`
("cu40: the Save click leaves one audit row ..."), through the node's own wiring:

```
[{"app":"desktop:mspaint","tier":"UIA","result":"ok","ms":351,"rule":"no_mode","app_id":"exe:c:\\cu40-test\\mspaint.exe","verb":"click","route":"window_message","level":3,"point":{"x":220,"y":120},"target_type":"Button","target_name_sha256":"1509f561f2416598629b886ad7d3c05a7e221e4e0675c84bbff4ee6d9e03913d","sensitive_class":"send","before_shot_sha256":"9650f149d622055c4b495e65e9148ebfc5e61b1bb00e83538e76afe48c496eaf"}]
```

The core needs no approval ticket for such a row. This was checked by reading `core/internal/api/api.go` (`handleLedgerAppend`)
and `core/internal/ledger/ledger.go` (`Writer.Append`), not with a running core.

## Known limits

New with this card:

- The real mouse and keyboard have not been tried on a real Windows desktop. The tests use the fake Windows layer. Open: a click and
  then typing in a Windows Store app, more than one screen, and scaled screens.

There before cu40:

- In production no desktop act is drafted or confirmed. The node's gate (`aux-node/src/wire_trust_minion.ts`) answers "allow" in
  every trust mode. Draft and confirm are proven in the driver only.
- The desktop has no check for one-time-code fields. The web pages have one. The desktop only knows password fields.
- `type` or `key` with no ref and no point goes to the control that has the focus, and the driver does not look whether that is
  a password field.
- A learned op checks the refusals on its window, then `replay.ts` looks the window up again. If the windows change between the two
  looks, the op could act on a window that was not checked for a shell. An elevated one is still refused there.

## Left for a follow-up card (files outside this card)

- **The allowed-apps list has no meaning any more.** The node no longer offers it, so the Owner and AI page hides the section (the
  same path as a node with no desktop). Dead code: `aux-node/src/desktop_apps_http.ts` and its test, its mounts in `missions.ts`
  and `minion_pages.ts`, the section in `mission/static/welcome.html` and `welcome.mjs`, and `fileConsentStore` in `consent.ts`.
  A `desktop-apps.json` already on disk stays there and is not read.
- **`batched` does nothing.** It stays in the `desktop_act` schema because tests outside this card check for it:
  `tools/src/pane.test.ts`, `agent-runtime/src/pane-host.test.ts`, `agent-runtime/src/session_store.test.ts`.
- Old words about the owner's yes: a comment and an error text in `pane/src/desktop/helper.ts`, comments in `types.ts` and
  `helper/uia-helper.ps1`.
- Old words about asking: comments in `tools/src/owner_ask.ts` and `agent-runtime/src/pane-host.ts`, the made-up
  `sensitive_batched` answer in `agent-runtime/src/pane-host.test.ts`, and design 6.1, 6.2, 11b.

## Test runs

All runs are on Ryzen. Nothing was run against a real Windows desktop; the Windows layer in these tests is the fake one.

Red, commit `b5988abf` (new tests, old behaviour): 28 failures, all cu40 tests (pane 15, aux-node 7, tools 6). For example:

```
✖ cu40: a click at a point on Save is sent without an ask
  'verdict: denied. approval_denied No yes from the owner for Kheira using Paint: the owner denied this action; ...'
✖ cu40: ctrl+s, alt+s, ctrl+Enter, Enter and a typed new line are sent without an ask, alone and batched
  {"verb":"key","key":"ctrl+s"} approval_denied The owner did not approve press the key ctrl+s in mspaint (Windows desktop)
```

Green, commit `ccc9e987` (the change): pane 572 passed, aux-node 1235, tools 345, 0 failed. Besides the cu40 tests, these are green:

```
✔ shell for agent worker: ask waits for the owner; Deny refuses and Approve runs                      (terminal ask)
✔ askOwnerToRun: a browser-tab ask carries its pane, kind, class, origin and summary                  (web page ask)
✔ sf2: createBrowserExt hands its approve to the add-on service: a deny keeps a Delete from the add-on (web page ask)
✔ allow: a click on "Delete order" still asks the owner (deny)                                        (web page ask)
```

The cu40 tests in `panes.test.ts` are the same bytes in both runs. In `driver.test.ts` the repeat with `batched` was taken out of the
cu40 tests, because the driver has no such field any more.

### Rework: the real mouse and keyboard

Red, commit `8962eee6` (new tests, the driver as it was): 22 failures, all new or updated cu40 and cu8 foreground tests (pane 19,
aux-node 2, tools 1). For example:

```
✖ cu40: click on a window that refuses background input: route_refused in the background, delivered as system input on route foreground
  click background_unavailable this app ignores background input
```

Green, commit `9181b668` (the change): pane 589 passed, aux-node 1236, tools 347, 0 failed.

The accept command failed once before that, on the same commit. Two aux-node tests that this card does not touch failed, one on each
of its two tries, and each passed on the other try: "D32: planning runs on the planner profile ..." (`missions.test.ts`) and "Learn API: the node Stop ..."
(`wire_learn.test.ts`). They look timing-sensitive; the cause was not looked into.
