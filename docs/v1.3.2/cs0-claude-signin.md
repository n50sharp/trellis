# cs0: Claude sign-in the Hermes way (link, sign in, paste the code) for chat, worker and planner

Author: ChiefEngineer (t_4cfc059f). Reviewer: Reach. Design only: no product code changed. Item 18.
Main at `928b3844` (after mr0 `f86d18f0`). Design section: `docs/v1.3.2/v132-design.md` "cs0". The card body and
the design agree, with one addition: option A is split into A1 (the body's A, login kept in the core vault) and A2
(Kheira drives Claude Code's own sign-in). The body's A wording ("keeps the login in the core vault") is A1.

## 1. Question

Cheng, 17 Dec (verbatim): "The way claude sign in is not correct. Look at hermes, i need to cut and paste the auth
code after i sign in."

Item 17 is the symptom: on Ryzen, after Welcome was set to Claude, the mission worker stopped with "Claude Code is not
signed in, or its sign-in has expired", although Cheng had signed in to Claude Code on that machine.

So: how should the owner sign in to Claude for Kheira, so that one sign-in serves the chat, the worker and the
planner, and how does Kheira show the link and take the pasted code?

Short answer: the sign-in Kheira uses today belongs to the Windows account SYSTEM, not to Cheng. Cheng signed in as
himself, so Kheira's Claude had no login. The fix is a "Sign in to Claude" step in Welcome that runs Claude Code's own
sign-in as Kheira's account: Welcome shows the link, Cheng signs in, pastes the code into Welcome, and Claude Code keeps
the login. Kheira stores nothing.

## Evidence

Every line says VERIFIED (I ran it or read it today, 18 Dec) or GUESS.

### Why the worker said "not signed in" on Ryzen (live, read-only, 18 Dec)

I only read things on Ryzen over ssh: service list, process owners, file existence, timestamps and folder rights.
Nothing was started, stopped, installed or signed in. No credential file was opened.

1. VERIFIED. Kheira runs as SYSTEM. `Get-CimInstance Win32_Service` -> `Name: TrellisBoot, StartName: LocalSystem,
   State: Running`. Process owners: `29020 SYSTEM "C:\Program Files\Trellis\bin\trellisd.exe" serve --ledger
   C:\ProgramData\Trellis\core\ledger.db ...` and `47432 SYSTEM "C:\Program Files\Trellis\bin\node.exe"
   "C:\ProgramData\Trellis\aux\b\node_modules\@trellis\aux-node\src\main.js" --socket \\.\pipe\trellis`.
2. VERIFIED. Cheng's own login exists, SYSTEM's does not:
   `C:\Users\winuser\.claude\.credentials.json exists=True`,
   `C:\Windows\System32\config\systemprofile\.claude\.credentials.json exists=False`.
3. VERIFIED. SYSTEM's Claude Code ran at both failure times. `systemprofile\.claude` holds `backups` and `plugins`
   written `17/12/2026 9:52:14 pm` (13:52:14Z) and `sessions` written `17/12/2026 10:07:38 pm` (14:07:38Z).
   The worker failures in the aux log are at `13:52:22.684Z` and `14:07:41.453Z`
   (`docs/v1.3.2/mr0/ryzen-aux-2026-12-17.log`, lines 8 and 10). Each is 3 to 8 seconds after SYSTEM's `claude` ran.
4. VERIFIED. SYSTEM finds `claude` through the machine PATH, which holds `C:\Users\winuser\.local\bin`
   (`where.exe claude` -> `C:\Users\winuser\.local\bin\claude.exe`). So SYSTEM runs Cheng's copy of the program, with
   SYSTEM's home folder, and so with SYSTEM's (empty) login.
5. VERIFIED. SYSTEM's Claude folder is readable only by SYSTEM and Administrators:
   `icacls ...\systemprofile\.claude` -> `NT AUTHORITY\SYSTEM:(I)(OI)(CI)(F)`, `BUILTIN\Administrators:(I)(OI)(CI)(F)`.
6. GUESS (strong). Cheng ran `claude auth login` in his own terminal, as `winuser`. That signed in `winuser`, which Kheira
   never uses. Every hint Kheira shows says exactly that: "Run claude auth login on this machine" (code below).
7. NOT VERIFIED. What Welcome's Claude status line showed on 17 Dec. The probe runs in aux (SYSTEM), so by code it
   should have said "installed, but not signed in". I did not call the route on Ryzen.

### The code path: one Claude login for every agent (main `928b3844`)

8. VERIFIED (code, and mr0). Every agent's Claude call (chat `overlord-assist`, worker `overlord`, planner
   `overlord-plan`) goes through the core egress. trellisd itself starts `claude`:
   `core/cmd/trellisd/serve_egress.go:46` `egress.ClaudeBridge(filepath.Dir(path))` ->
   `core/internal/egress/bridge.go:27-28` `claudebridge.New("claude", workDir)`.
9. VERIFIED. A new `claude` process per request (`claudebridge.go:228-262`, `exec.LookPath(b.command)` at `:232`), with
   trellisd's environment minus every `ANTHROPIC_*` and `CLAUDE_CODE_*` (`childEnv`, `claudebridge.go:211-224`). So it
   signs in with whatever Claude Code finds under trellisd's home folder. A login made later is used by the next
   request, with no restart.
10. VERIFIED. aux is the same OS user as trellisd. `servePrincipal` accepts only the daemon's own user as aux
    (`core/cmd/trellisd/main.go:709-720`), and on Ryzen both are SYSTEM (line 1).
11. VERIFIED. Welcome's Claude check runs in aux: `claude --version` and `claude auth status`
    (`aux/packages/mission/src/welcome/api.ts:128-197`), with an env that drops `ANTHROPIC_*` / `CLAUDE_CODE_*` like the
    bridge (`scrubbedClaudeEnv`, `api.ts:78-104`). Its hints: `"Run claude auth login on this machine, then refresh this
    check."` (`api.ts:184`) and `"Uses this machine's Claude Code login. Kheira stores no key or token."` (`api.ts:196`).
    Route: `GET /mission/api/welcome/claude/status` (`api.ts:231-232`).
12. VERIFIED. A 401 from that `claude` becomes the step error the owner read:
    `"Claude Code is not signed in, or its sign-in has expired. Sign in again on that machine, then try again."`
    (`aux/packages/agent-runtime/src/errors.ts:374-378`). It does not say which Windows account must sign in.
13. VERIFIED. The core vault exists (`core/internal/vault/vault.go`, `vault_windows.go`, DPAPI) and already keeps the
    Nous login, with a refresher (`core/internal/nousauth/refresh.go`). Option A1 would follow that pattern.

### How Hermes does it (plugin claude-subscription-directsdk-experimental)

The path in the card (`/home/ngom/.hermes/hermes-agent/plugins/...`) does not exist on this box. I read the installed
copy at `/home/ngom/.hermes/profiles/dev/plugins/claude-subscription-directsdk-experimental/`.

14. VERIFIED. Hermes does not run its own sign-in. It runs Claude Code's: "Logged out on a terminal starts `claude auth
    login` inline; it opens the browser and takes the pasted code, then the flow re-checks and continues. Without a TTY it
    prints the instruction and stops." (`README.md:237`). "Authentication belongs to the official CLI. The plugin never
    opens, copies, refreshes, or prints its credential files." (`README.md:56`).
15. VERIFIED. Hermes has three login routes, in this order (`directsdk_setup.py:62-64`, `:286-302`, `:305-381`):
    Claude Code's own login for the user Hermes runs as; `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`; or a
    `claude_config_dir` setting pointing at a folder signed in with `CLAUDE_CONFIG_DIR=<dir> claude auth login`. Its
    "logged out" hint names the account problem we hit: "Run `claude auth login` as the user Hermes runs as"
    (`directsdk_setup.py:62-63`).
16. VERIFIED. Refresh: Claude Code refreshes its own login. Hermes' only part is to let a 401-then-retry through once
    (`README.md:41`) and to clear an empty stale `.oauth_refresh.lock` (`README.md:56`, `directsdk.py:1178-1179`).

### What `claude` does with no terminal (this box, Claude Code 2.1.346, throwaway home folder)

Run: `env -i PATH=$PATH HOME=$T CLAUDE_CONFIG_DIR=$T/.claude timeout 20 claude auth login </dev/null`.

17. VERIFIED. `claude auth login` with no terminal prints the link and waits for a pasted code on stdin:
    ```
    Opening browser to sign in…
    If the browser didn't open, visit:
    https://claude.ai/oauth/authorize?<redacted>
    Paste code here if prompted >
    ```
    `rc=124` (killed by `timeout` while waiting). So Kheira can run it with plain pipes, read the link from stdout and
    write the pasted code to stdin. That is the Hermes flow, without a terminal.
18. VERIFIED. `claude setup-token` with no terminal prints nothing and waits (`rc=124`, empty output). It needs a real
    terminal, so Kheira cannot drive it with pipes.
19. NOT VERIFIED. That writing a real pasted code to stdin finishes the sign-in and writes `.credentials.json`. I did not
    sign in (no account use on this card). cs1's first live step must prove it on Ryzen.
20. NOT VERIFIED. That Claude Code on Windows, run as SYSTEM with no browser, prints the same lines. Same program, so
    likely; cs1 checks it.

### Anthropic's rule (from K54, `docs/v1.3.0/k54-claude-subscription-provider.md:193-206`)

21. VERIFIED (quoted in K54). "developers may not collect, store, or intermediate Claude.ai credentials or session tokens
    — sign-in to a Claude account must complete through Anthropic's own flow." Allowed: "an end user ... signing in to the
    unmodified Claude Code binary with their own Claude subscription".

## Options

What every option must do: one sign-in reaches the chat, the worker and the planner (by line 8 they share one `claude`
path, so any option that fixes that path fixes all three), works for a Windows service running as SYSTEM, and survives
a restart.

### A1. Kheira runs the OAuth sign-in itself and keeps the token in the core vault (the card's A)

Kheira builds the claude.ai authorize link, takes the pasted code, swaps it for an access and refresh token, keeps them
in the core vault (DPAPI, like Nous), refreshes them like `nousauth/refresh.go`, and hands the token to each `claude` as
`CLAUDE_CODE_OAUTH_TOKEN`.
- Where the secret lives: core vault (DPAPI, SYSTEM). Who can read it: SYSTEM, Administrators, and trellisd's code.
- Refresh / expiry: Kheira's own refresher; it must track Claude's OAuth client and token rules, which are not public.
- Windows service user: works, nothing depends on a home folder.
- Cost: L. New OAuth client code in core, a vault entry, a refresher, the bridge stops stripping one variable.
- Risk: HIGH. This is what Anthropic's rule forbids: Kheira collects, stores and intermediates the session token, and
  the sign-in is Kheira's own client, not Claude Code's (line 21; K54 ruled the same shape out, `k54...md:219`). It can
  also break whenever Claude changes its OAuth client.
- Migration: none for the owner. Rollback: remove the vault entry; the bridge falls back to Claude Code's own login.

### A2. Kheira drives Claude Code's own sign-in, as Kheira's account (recommended)

Welcome gets a "Sign in to Claude" button. aux (same account as trellisd, line 10) starts
`claude auth login --claudeai` with the same cleaned env as the status check (`api.ts:78-104`). It reads the link from
stdout (line 17) and Welcome shows it. Cheng opens it on any device, signs in, copies the code Claude shows, and pastes
it into Welcome. aux writes it to the waiting `claude` and closes stdin. When `claude` exits, aux reruns
`claude auth status` and Welcome shows "Ready (Claude Max, Claude Code 2.1.x)".
- Where the secret lives: in Claude Code's own store under Kheira's account. On a system install that is
  `C:\Windows\System32\config\systemprofile\.claude\.credentials.json` (SYSTEM and Administrators only, line 5). On a
  user install it is the user's own `~/.claude`. Kheira never reads, copies or logs it. The pasted code passes through
  Welcome and aux once; it is a one-time code, good only for the `claude` process that made the link.
- Refresh / expiry: Claude Code refreshes its own login, as today (line 16). If the login is revoked, the next request
  is a 401 and the owner signs in again from Welcome.
- Windows service user: this is what fixes it. The login lands where Kheira's `claude` looks.
- Cost: M. aux: one small login runner (start, link, code, done, cancel, 10-minute timeout, one at a time) and three
  routes. Welcome: button, link, code box. errors.ts: wording. Core: none.
- Risk: MEDIUM-LOW. Rule: the sign-in completes in Anthropic's own flow and the unmodified Claude Code keeps the login,
  the allowed case. The one grey point is that the pasted code travels through Kheira's page instead of being typed
  into a terminal (OWNER DECIDES 2). Technical: line 19 and 20 are not proven yet; the output lines may change between
  Claude Code versions (the runner must find the first `https://claude.ai/` link, not match a whole line).
- Migration: none. Existing logins keep working. Rollback: drop the button; `claude auth logout` as SYSTEM (or delete
  that one folder as admin) removes the login.

### B. Keep Claude Code's own login and make Kheira use Cheng's login folder

Point Kheira's `claude` at Cheng's folder (`CLAUDE_CONFIG_DIR=C:\Users\winuser\.claude`), or move Ryzen to the user
install (`TrellisBoot-User`, runs as `winuser`, `packaging/get/install.ps1:22-23`) so every agent runs as Cheng.
- Where the secret lives: Cheng's `~/.claude`. Who can read it: Cheng, and SYSTEM (all of it).
- Refresh / expiry: two programs refresh one login: Cheng's own Claude Code and Kheira's. When Claude rotates the
  refresh token, one side can be left with a dead token (the stale-lock bug Hermes works around, line 16). GUESS on how
  often; not measured.
- Windows service user: B1 makes SYSTEM borrow a user's folder (a new setting, and it breaks when that user changes);
  B2 drops the system install (per-agent accounts, boot before log-on) on Ryzen.
- Cost: B1 S (one setting in core, bridge + status probe); B2 a reinstall.
- Risk: MEDIUM. Not what Cheng asked (no link, no paste). Ties Kheira to one person's desktop login. A minion with no
  signed-in desktop user cannot use it.
- Migration: B1 a setting per machine; B2 reinstall. Rollback: unset / reinstall.

### C. A long-lived token pasted once (`claude setup-token`)

Cheng runs `claude setup-token` in his own terminal (it needs one, line 18), signs in, gets a one-year
`sk-ant-oat...` token and pastes it into Welcome. Kheira keeps it in the vault and gives it to each `claude` as
`CLAUDE_CODE_OAUTH_TOKEN` (the bridge strips that today, `claudebridge.go:211-224`).
- Where the secret lives: core vault; also, briefly, Cheng's terminal and clipboard. Who can read it: SYSTEM,
  Administrators. Anyone who copies it has a year of Cheng's plan.
- Refresh / expiry: none; it dies after a year or when revoked, and Kheira cannot renew it.
- Windows service user: works.
- Cost: S/M (vault entry, Welcome box, bridge passes one variable).
- Risk: MEDIUM. Anthropic documents the token for CI and scripts (K54 `:210-212`), but Kheira would store a Claude
  credential, which the rule names. The paste is a token, not a code, and the sign-in happens outside Kheira.
- Migration: none. Rollback: delete the vault entry.

## Verdict

**Recommendation: A2.** Kheira drives Claude Code's own `claude auth login` as its own account; Welcome shows the link
and takes the pasted code; Claude Code keeps and refreshes the login; Kheira stores nothing.

Why it wins:
- It fixes the real cause (lines 1-4): the login must belong to the account Kheira runs as, and A2 makes exactly that
  account sign in. One login, one place, and the chat, worker and planner all use it (lines 8-10), with no restart
  (line 9).
- It is the flow Cheng asked for and the one Hermes uses: the link, sign in, paste the code (lines 14, 17).
- It stays inside Anthropic's rule as K54 read it: Anthropic's own sign-in page, the unmodified Claude Code, Kheira
  stores no Claude credential (line 21).

Why the others lost:
- A1: Kheira would collect and store the session token with its own sign-in client, the case the rule forbids, and it
  breaks when Claude changes its OAuth client.
- B: no link and no paste; it ties Kheira to Cheng's desktop login, two programs refresh one login, and minions have no
  desktop user.
- C: Kheira stores a one-year Claude credential, there is no refresh, and the sign-in step still needs a terminal.

Welcome wording (cs1 builds these exact lines; Reach may tune them):
- Not signed in: "Claude is not signed in for Kheira yet. Kheira runs as its own Windows account, so your own Claude
  sign-in on this PC does not count." Button: "Sign in to Claude".
- After the button: "1. Open this link and sign in with your Claude account: <link>  2. Claude shows a code. Copy it
  and paste it here." Box: "Paste the code". Button: "Finish sign-in".
- Done: "Signed in to Claude (<plan>). Chat, missions and the planner use this sign-in. Kheira does not keep your
  password or token; Claude Code keeps the sign-in on this PC."
- Wrong or old code: "That code did not work. Codes work once and only for a few minutes. Start again."
- 10 minutes with no code: "The sign-in timed out. Start again."
- Step error on a 401 (errors.ts): "Claude is not signed in for Kheira on <machine>, or the sign-in has expired. Open
  Welcome on that machine and press Sign in to Claude." Hint: "Welcome > Claude > Sign in to Claude."

OWNER DECIDES (before cs1):
1. Pick A2, A1, B or C. My recommendation is A2.
2. A2's grey point: the one-time code goes through Kheira's page into Claude Code, instead of being typed into a
   terminal. Acceptable? (Hermes types it into a terminal; Kheira has no terminal as SYSTEM.)
3. Minions: each machine must sign in with its own Claude Code (K54 G1). Should the Overlord's Welcome offer
   "Sign in to Claude" for a minion too (the link comes from the minion's `claude`, the code is sent to it), or does
   each minion sign in from its own Welcome? cs1 as cut covers the Overlord only.
4. Watch out, separate from sign-in: SYSTEM runs `claude.exe` from `C:\Users\winuser\.local\bin` because the machine PATH
   holds that folder (line 4). A program in a user's own folder run as SYSTEM is a security hole (whoever can write that
   folder runs code as SYSTEM). Fix it now (install Claude Code for all users and point Kheira at that path), later, or
   accept it on Ryzen?

## Cards

**cs1 (HELD, owner picks in cs0).** If Cheng picks A2, change the held card in `scripts/v132_cards.py:469-478`:
- Title: "v1.3.2 cs1: Claude sign-in in Welcome (link, paste the code), as Kheira's own account, one login for chat,
  worker and planner".
- owns, replace with:
  - `aux/packages/mission/src/welcome/claude_login.ts` (new: the login runner)
  - `aux/packages/mission/src/welcome/claude_login.test.ts` (new)
  - `aux/packages/mission/src/welcome/api.ts` (routes; share `scrubbedClaudeEnv` and `resolveClaudeCommand` with the runner;
    new hints)
  - `aux/packages/mission/src/welcome/api.test.ts` (exists; route tests)
  - `aux/packages/mission/static/welcome.mjs`, `welcome.html`, `welcome.test.mjs`
  - `aux/packages/agent-runtime/src/errors.ts` and `errors_e1.test.ts` (401 wording)
  - `.trail/learnings/**`
  - Drop `welcome/providers.ts` and `providers.test.ts`: the provider list does not change.
  - No core file: the bridge already uses whatever login the account has (line 9).
- Routes (aux, same auth as the other Welcome routes):
  - `POST /mission/api/welcome/claude/login` starts it -> `{state:"waiting_code", url}`. 409 if one is already running.
  - `POST /mission/api/welcome/claude/login/code` with `{code}` -> `{state:"signed_in"|"failed", line}`.
  - `DELETE /mission/api/welcome/claude/login` cancels.
  - Status stays `GET .../claude/status`.
- Runner rules:
  - One login at a time.
  - Kill after 10 minutes, and on cancel.
  - Never log stdin or the code; log only start, url-shown, done(rc), timeout.
  - Find the first `https://claude.ai/` URL anywhere in stdout.
  - After exit, rerun `claude auth status` and return its line.
  - `--claudeai` always (never Console billing).
- Tests first (fail on main, fake `claude` script that prints the three lines of Evidence 17 and writes a marker file
  when it reads a code):
  - (a) start returns the link;
  - (b) posting a code reaches the fake's stdin and status turns ready;
  - (c) the runner and the status check get the same env (no `ANTHROPIC_*` / `CLAUDE_CODE_*`, same HOME/USERPROFILE);
  - (d) the code never appears in the log;
  - (e) timeout and cancel kill the process;
  - (f) a 401 step error names the machine and points at Welcome.
  - Replace the card's "one sign-in reaches all three agents" test: by code all three share one bridge (Evidence 8-9), so
    that part is proven by the live check, not a unit test.
- Live check (orchestrator, after Cheng's install yes):
  - on Ryzen, sign in from Welcome;
  - `Test-Path ...\systemprofile\.claude\.credentials.json` -> True;
  - then one chat answer, one mission step and one plan on a Claude model, each with a ledger egress row on profile
    `claude`.
  - This also proves Evidence 19-20.
- after: `["cs0", "mr1"]` stays (mr1 makes the model change reach the running agents).
- pts 5, tier complex: unchanged.

If Cheng picks A1 or C, cs1 also owns `core/internal/claudebridge/claudebridge.go` + test (pass
`CLAUDE_CODE_OAUTH_TOKEN`) and a vault entry in `core/cmd/trellisd/serve_vault.go` + test; A1 adds a refresher like
`core/internal/nousauth/refresh.go`. If he picks B, cs1 shrinks to a `claude_config_dir` setting in core and the status
probe (S, 2 pts).

**New small card, only if Cheng says "fix now" on point 4 (not held, not cut here):** a check that warns in Welcome
when Kheira's `claude` path is inside a user's folder, plus an installer note to install Claude Code for all users.
I do not cut it without Cheng's word.

## What is verified and what is a guess (handoff list)

- VERIFIED: trellisd and aux run as SYSTEM on Ryzen (process owners), SYSTEM has no Claude credentials file and Cheng
  has one (Test-Path), SYSTEM's `claude` ran 3-8 s before each "not signed in" (folder times vs aux log), SYSTEM finds
  `claude` in Cheng's folder through the machine PATH (where.exe), folder rights (icacls).
- VERIFIED: one bridge for all agents, per-request `claude`, env stripping (code lines above).
- VERIFIED: `claude auth login` prints the link and waits for a pasted code without a terminal; `claude setup-token`
  does not (run on this box, throwaway home).
- GUESS: Cheng signed in as `winuser` in his own terminal (fits every fact; not asked).
- NOT VERIFIED: that a real pasted code through stdin finishes the login (19); Windows SYSTEM output lines (20); what
  Welcome showed on 17 Dec (7). cs1's live check covers 19 and 20.
