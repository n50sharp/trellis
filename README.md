# Kheira beta

**One orchestrator. Many agents. For operations rooms.**

Kheira runs AI agents that operate the software your operation already uses: web systems, Windows programs and
custom-built applications. Your team gives the order from one page, and the agents do the work on the screens of the
computers you choose.

It is made for business operations, such as control centres for ports, airports and factory floors. It is not a personal
assistant.

**Current version: 1.4.7** (24 December 2026, beta).

## What it does for an operations team

- **Uses the software you have.** Agents read the screen, click and type, in browser tabs you share and in Windows
  programs, so the software does not need a special connection to Kheira.
- **Works on several computers.** One page directs the agents on every machine that joined.
- **Follows a plan you approve.** You state the objective, Kheira writes the plan, and nothing in the mission starts until
  you approve it. You choose how much it asks after that, and you can stop it at any time.
- **Learns your procedures.** Show it a task once, review what it learned, and it can repeat the task.
- **Keeps a record.** The audit list shows what was done, by whom and when, and can be exported.

## Examples of use

These show the kind of work Kheira is meant for. They are not customer references: this beta has not yet been tested on
live port, airport or factory software.

| Operation | An order you might give |
|---|---|
| Port | "Ship 22 is three hours early. Find a free berth in the berth planner and move it there." |
| Airport | "Flight 318 has no free gate. Assign one on the gate board and update the baggage belt." |
| Factory | "Line 3 has stopped. Check the part is in stock and send the repair order." |

## Giving Kheira access

Kheira works with the access you give it. Before it uses an operational system, the system's owner should agree to it and
decide what the account may see and change.

- **Web systems:** sign in yourself and share that tab through the browser add-on. Other tabs stay private.
- **Windows programs:** they run on a joined computer that is signed in and unlocked.
- **Limits:** give the account only the rights the job needs, and try each new job on a test or training system first.

## Know before you use it

- **In Windows programs, Kheira does not ask before it saves, sends, buys or deletes, in any mode.** Say clearly what it
  must not touch, and limit the account's rights.
- Stop halts the work. It does not undo what was already done.
- Kheira operates software. It is not a safety system and must not be the only control over machinery, vessels or aircraft.
- Alerts appear on Kheira's page only. There are no e-mail or phone messages yet.
- It cannot work in programs that run as administrator, and some programs that draw their own graphics appear blank to it.
  See the [known limits](docs/MANUAL.md#18-known-limits).

## How it is set up

One computer is the main machine (the **overlord**): it holds the page, the chat, the plans and the record of what was
done. The other computers (the **minions**) join it and do work on their own screens. They talk over your private
Tailscale network.

## Start here

| I want to | Read |
|---|---|
| learn the basics in ten minutes | [Quick guide](docs/QUICK-GUIDE.md) |
| install Kheira on Windows | [Installing on Windows](docs/INSTALL-WINDOWS.md) |
| install on Linux, or upgrade, back up and remove Kheira | [Installation](docs/INSTALL.md) |
| look up a screen, a chat command or a setting | [Manual](docs/MANUAL.md) |
| see what was asked for and what changed | [Changelog](CHANGELOG.md) (detailed up to 1.2) and the [releases](https://github.com/n50sharp/trellis/releases) |

## What it runs on

| | Main machine | Other machines |
|---|---|---|
| Windows 11, 64-bit Intel/AMD | yes | yes |
| Ubuntu or Debian, 64-bit Intel/AMD | meant to work, not in daily use | yes |

You also need a Tailscale account, and either a key for an AI provider (Nous, Anthropic, OpenAI, Google, OpenRouter) or
a Claude subscription. Controlling desktop programs works on Windows only.

## The two names

The product is called **Kheira**. Its programs, folders and services still carry the earlier name, **Trellis**
(`trellisd`, `C:\ProgramData\Trellis`, `trellis-boot`). They are the same thing.

## For developers

- `core/`: the Go core (identity, vault, policy, audit record, updates). `auxiliary/`: the TypeScript agent part (agents,
  missions, pages, browser add-on).
- Specs are in `docs/spec/`, build plans in `specs/`. Lessons from past work are in `.trail/learnings/`.
- Full check: `bash scripts/ci.sh`. Release build: `bash scripts/release.sh <version> --out <dir>`.
- Third-party notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
