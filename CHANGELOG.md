# Trellis beta: changes and owner requests

One file for what Cheng asked for, what is done, and what goes into each beta release.
Rules (Cheng, 27 Nov 2026):
1. Changes and bug fixes are **collected**, not built and pushed one by one. Cheng reviews the list and says
   when to build and push a release.
2. Beta releases are versioned. Cheng asked for v0.0.1, then chose **v0.10.0** for the first beta release
   (Trellis only installs a version higher than the one it has, and the machines run 0.9.x builds). Later beta
   releases count up from there (v0.10.1, v0.11.0, ...).
3. Every request Cheng makes is written here first, with its status.

Status words: **asked** (written down, nothing started) · **approved** (Cheng said build it) · **building** ·
**on main** (finished and checked, waiting for a release) · **released** (on the machines, with the version).

## Requests

| # | Asked (date) | Request (Cheng's words, shortened) | Status |
|---|---|---|---|
| R1 | 26 Nov | Agent can read what an app shows and control it (click, select, type), on ryzen and the minions | released (internal 0.9.20-ui) |
| R2 | 26 Nov | Prototype: no blocking rules, open any app or website | released (internal 0.9.11-ui) |
| R3 | 26 Nov | Browser extension with a side panel, attach my own tabs | released (internal 0.9.20-ui) |
| R4 | 27 Nov | Take over an app from the agent (Take over / type / Hand back) on ryzen | released (internal 0.9.20-ui) |
| R5 | 27 Nov | After Deny, the agent stops asking again for the same action | released (internal 0.9.20-ui) |
| R6 | 27 Nov | App view and main canvas in 16:9 | released (internal 0.9.20-ui) |
| R7 | 27 Nov | Mission name field; show the name instead of the code | released (internal 0.9.20-ui) |
| R8 | 27 Nov | App name "Trellis beta" | released (internal 0.9.20-ui) |
| R9 | 27 Nov | Confirm pop-up before switching Apprentice / Operator / Supervisor | released (internal 0.9.20-ui) |
| R10 | 27 Nov | @agent in the Agent Chat | released (internal 0.9.20-ui) |
| R11 | 27 Nov | Agent Chat 1.2x wider | released (internal 0.9.20-ui) |
| R12 | 27 Nov | Browser extension title "Trellis Browser Extension Beta" | released (internal 0.9.20-ui) |
| R13 | 27 Nov | Extension side panel chat failed "Assist failed (403)" | released (internal 0.9.20-ui) |
| R14 | 27 Nov | Minion page Menu drop-down hidden behind the chat (seen on effibit01) | on main; ryzen + Linux minion getting it now (internal 0.9.21-ui); effibit01 not yet |
| R15 | 27 Nov | Minion page: canvas, open apps there, show what the overlord opened on that machine | on main; ryzen + Linux minion getting it now (internal 0.9.21-ui); effibit01 not yet |
| R16 | 27 Nov | Browser extension at the minion end | on main; ryzen + Linux minion getting it now (internal 0.9.21-ui); effibit01 not yet |
| R17 | 27 Nov | Minion title "Trellis minion beta" | on main; ryzen + Linux minion getting it now (internal 0.9.21-ui); effibit01 not yet |
| R18 | 27 Nov | An attached browser tab joins the mission selected on the Operation page; that mission's agent can use it | building |
| R19 | 27 Nov | Clean up all the old missions (archive, "Clean up old missions", restore) | building |
| R20 | 27 Nov | Update effibit01 too (antivirus off first; Cheng is told before every effibit01 step) | partly: effibit01 on internal 0.9.19-ui, held |
| R21 | 27 Nov | Use ryzen as the testing platform through herdr | done (test kit on ryzen, checks run in ryzen herdr) |
| R22 | 27 Nov | Start version control: this beta release is v0.0.1 (then chosen: v0.10.0) | approved (first beta = v0.10.0) |
| R23 | 27 Nov | Keep this change file | done (this file) |

Offered, not asked yet: Agent Chat remembering more than the last 6 messages; the chat agent sharing the
planner's skills.

## Known gaps (not requests)
- Opening an app on effibit01 (Windows minion) has not been checked since its update.
- Google and DuckDuckGo block this network's searches (bot check); tests use Wikipedia.
- A mission cannot be cancelled or removed until R19 ships.

## Releases

Beta releases start at **v0.10.0** (git tag `v0.10.0`). Before that, the machines ran internal builds numbered 0.9.x-ui (the last
ones: 0.9.20-ui on ryzen and the Linux minion, 0.9.19-ui on effibit01, 0.9.21-ui being installed on ryzen and
the Linux minion now).

### v0.10.0 (not released yet)
Will contain everything marked "on main" or "building" above. Built and pushed to ryzen, the Linux minion and
effibit01 only when Cheng approves it. Until then nothing new is shipped (Cheng, 27 Nov): the internal 0.9.21-ui update
now finishing on ryzen and the Linux minion, and the two cards still building (R18, R19), are the last work let through.
