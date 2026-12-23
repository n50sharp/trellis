# Kheira beta

Kheira runs AI agents on your own computers and lets you direct them from one page in your browser.

One computer is the main machine (the **overlord**): it holds the page, the chat, the plans and the record of what was
done. Your other computers (the **minions**) join it and do work on their own screens. They talk over your private
Tailscale network. The agents work in web pages, in the browser tabs you share with them, and in Windows programs.

**Current version: 1.4.6** (23 December 2026, beta).

## Start here

| I want to | Read |
|---|---|
| learn the basics in ten minutes | [Quick guide](docs/QUICK-GUIDE.md) |
| install, upgrade, back up or remove Kheira | [Installation](docs/INSTALL.md) |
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

- `core/`: the Go core (identity, vault, policy, audit record, updates). `aux/`: the TypeScript agent part (agents,
  missions, pages, browser add-on).
- Specs are in `docs/spec/`, build plans in `specs/`. Lessons from past work are in `.trail/learnings/`.
- Full check: `bash scripts/ci.sh`. Release build: `bash scripts/release.sh <version> --out <dir>`.
- Third-party notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
