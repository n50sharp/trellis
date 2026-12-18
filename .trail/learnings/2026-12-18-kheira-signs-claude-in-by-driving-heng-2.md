---
title: Kheira signs Claude in by driving claude auth login over plain pipes as its own account
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_cc94d061
cost: { minutes: 2, tokens: 41767 }
id: l-86bdd366
scope: repo
status: active
replaces: l-6bf39971
src: agent
touches:
  - aux/packages/agent-runtime/src/model_call.test.ts
---

## Decided
- The Claude sign-in (v1.3.2 cs1a, cs0 option A2) is `claude auth login --claudeai` run by aux itself, because aux runs as the same account as trellisd (SYSTEM on a Windows system install), so the login lands in that account's own .claude, which is where every agent's claude reads it. Kheira stores nothing; Claude Code keeps and refreshes the login.
- The runner and the status check share one command resolver and one env builder: `resolveClaudeCommand`, `scrubbedClaudeEnv` and `claudeInvocation` are exported from welcome/api.ts and used by welcome/claude_login.ts. Do not copy them: test (c) checks that both get the same env.
- The link is the first `https://claude.ai/` URL anywhere in stdout, after ANSI codes are stripped, and it only counts once whitespace follows it (`findClaudeLink`). That way a link split over two stdout chunks is never cut short, and changed wording around it does not matter.
- The code is checked in the route (POST .../claude/login/code: one line, not empty), written to stdin with a newline, then stdin is closed. Success means `claude auth status` reports ready afterwards, not the exit code.
- There is one runner per process (`processLogin` in api.ts), so one sign-in runs at a time and a second start gets 409. It is killed after 10 minutes (`LOGIN_TIMEOUT_MS`) and on DELETE. On Windows, a .cmd claude runs under cmd.exe, so the kill uses `taskkill /T` (the whole tree).
- The logs are only "claude sign-in: start / url-shown / done(rc=..) / timeout". The code and the link are never logged.
- The machine in the Claude-plan 401 sentence (errors.ts `claudePlanStop`) is `os.hostname()` of the agent process. This is a GUESS that agent and bridge share a machine (cs0 Evidence 8-10); the live check confirms it.

## Tried and ruled out
- A terminal (pty) was ruled out: `claude auth login` with no terminal prints the link and reads the code from stdin (cs0 Evidence 17). `claude setup-token` needs a terminal, so it was not used.
- Setting HOME, USERPROFILE or CLAUDE_CONFIG_DIR in the runner was ruled out: the login must land in the service account's own profile.

## Watch out
- aux/packages/agent-runtime/src/model_call.test.ts (K54 401 case, about line 1409) expects the same 401 sentence as errors.ts claudePlanStop (message with os.hostname(), hint "Welcome > Claude > Sign in to Claude."). Change both together, with errors_e1.test.ts.
- NOT VERIFIED live: that a real pasted code finishes the sign-in, and that claude.exe run as SYSTEM on Windows prints the same lines (cs0 Evidence 19-20). Only a fake claude has been tested.
- The Welcome page (button, link, code box) is cs1b. Minion sign-in and the claude.exe-in-a-user-folder point are not done here.
