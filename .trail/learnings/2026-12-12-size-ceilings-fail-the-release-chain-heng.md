---
title: Size ceilings fail the release chain unless CHANGELOG gives a size reason
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_c5f917b7
cost: { minutes: 5, tokens: 73182 }
id: l-85f0a6d7
scope: repo
status: active
src: agent
touches:
  - scripts/codebase_size.py
  - docs/codebase-size.md
  - CHANGELOG.md
---

Decided: scripts/codebase_size.py now has a Plan lines column (scripts/*_cards.py and *_card.py, top-level scripts/ only, checked before TEST in measure()) so factory card scripts are not product code; Total lines still includes it. Ceilings live in scripts/codebase_size_budget.json (product_lines, test_lines, total_lines, release_mb), first values = the newest row (1.1.2, the file has no 1.2.0 row yet) + 2 percent. check() reads docs/codebase-size.md, takes the newest row (or --check <version>), and reports one plain line per column over its ceiling unless CHANGELOG.md has a line starting '| size |' that names that exact version (1.2.1 does not match 1.2.10). write_row() runs the same check after writing the row and main() returns 1, so the existing chain call 'codebase_size.py <ver> <ref>' fails by itself; the row is still recorded. Old 12-column files are upgraded on the next write (upgrade(), '-' for old rows); check() reads both layouts by header name. Ruled out: a separate chain-script hook (not in this repo, not owned). Watch out: the chain script must not swallow the exit code; a release MB of '-' is skipped, not failed; when a ceiling is raised, write the new reason in the budget file _reason. Tests build throwaway git repos and pass --repo/--size-file/--budget/--changelog, never touch docs/codebase-size.md (an early test run did write there and had to be reverted).
