---
title: "cu41: what counts as knowing which box has the focus"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_deec5f85
cost: { minutes: 1, tokens: 2433 }
id: l-4e715d2b
scope: repo
status: active
replaces: l-dfc12847
src: agent
touches:
  - aux/packages/pane/src/desktop/helper/uia-helper.ps1
  - aux/packages/pane/src/desktop/helper.test.ts
---

## Decided
FocusPasswordCheck (aux/packages/pane/src/desktop/helper/uia-helper.ps1, called by InputAct and SystemInput for type/key with no point) calls a box 'not a password' only on a real answer: AutomationElement.FocusedElement inside the target window, or the thread's focused child window when its element has HasKeyboardFocus and is not a Window/Pane/Group/Custom/Document. A child whose element says IsPassword is refused even without keyboard focus, because refusing is the safe side. Anything else returns a warning sentence and typing goes on, since the card says act as before and never ask the owner.
## Tried and ruled out
Trusting the fallback element as it is: TrellisUiaInput.Focus returns the top window itself when it finds no child, and a WinUI or browser host window has controls with no window of their own, so IsPassword=false there means nothing.
## Watch out
Containers are rejected only on the fallback path; a FocusedElement inside the window is believed even if it is a pane or document. A window behind another may give no keyboard focus, so a background type into its password box can end in the warning, not the refusal. aux/packages/pane/src/desktop/helper.test.ts runs the real function in PowerShell over faked UI Automation types, which cannot show what Windows really reports; without powershell.exe or pwsh that test skips.
