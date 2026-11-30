---
title: "R75-7 spike: UIA needs a user-session helper; Electron CDP works only unpackaged"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_a9359b02
cost: { minutes: 34, tokens: 257923 }
id: l-ce5653c5
scope: repo
status: active
src: agent
touches:
  - docs/spikes/r75-uia-spike.md
---

Decided: R75-8 must run UIA in a separate process in the owner's logged-in session (session 1). TrellisAux/trellisd are SYSTEM in session 0 and see 0 windows. Proven path: one-off scheduled task with Interactive principal (spikes/r75-uia/run-in-session1.ps1), 1.5 s start, plus 1.7 s Add-Type compile per process, so use a long-lived helper. Found: UIA event handlers must be compiled C# that only enqueues (UiaRecorder in uia-lib.ps1); Name-change events are about 70 percent noise; a real click and a programmatic Invoke raise the same Invoke event; XAML apps (Calculator) drop Invokes sent under about 300 ms apart, so Invoke-UiaOp settles 350 ms per step. Windows 11 Notepad restores the owner's tabs and unsaved drafts on every launch: write only into a tab the op created (notepad.ps1 proves it by RuntimeId diff) and redact window/tab titles in snapshots. Electron: unpackaged apps (Obsidian, VS Code, Antigravity, Discord) pass with --remote-debugging-pipe plus throw-away --user-data-dir (cdp-probe.mjs); MSIX apps (Claude Desktop, Outlook new) do not, and WebView2 honoured WEBVIEW2_USER_DATA_FOLDER but ignored WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS and the per-exe policy key. Ruled out: PowerShell scriptblock event handlers (not tried, runspace-on-foreign-thread risk), launching Teams/WhatsApp (owner's live accounts), uiAccess. Watch out: Defender was passive (Trend Micro active) so AMSI/behavioural reaction to inline Add-Type and mouse_event is untested; ship the helper as a fixed signed file. SendKeys needs {+} for a plus. Report: docs/spikes/r75-uia-spike.md.
