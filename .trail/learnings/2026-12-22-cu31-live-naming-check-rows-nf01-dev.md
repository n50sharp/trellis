---
title: "cu31: live naming-check rows nf01-nf34 + Paint live in driver.py NAMING_ROWS, not requests_apps.tsv"
author: dev
date: 2026-12-22
branch: main
id: l-8dae82a2
scope: repo
status: active
src: agent
touches:
  - "scripts/regress-desktop/driver.py#NAMING_ROWS"
---

Decided: the cu31 naming checks (nf01-nf34 of docs/v1.4.0/cu28-open-app-names-diagnose.md '## Live checklist', plus 3 Paint rows) live in scripts/regress-desktop/driver.py NAMING_ROWS (L85) and run through the new 'driver.py naming <base> <out-dir> [--only ...]' verb (L748), because the cu31 owns list covers only driver.py, README.md and .trail/learnings - requests_apps.tsv and run.sh (where --set apps picks its TSV and label list) are outside owns and stay unchanged. Each row calls POST /mission/api/missions/_none/open-app with its exact typed text, judges the Expected column with naming_check (L713) terms (status/reply/noreply/process/title/pane/noprocess) and force-closes the row's app before and after via naming_forceclose (L687).
Ruled out: putting rows in requests_apps.tsv or wiring them into run.sh --set apps (outside owns); relying on remote.sh forceclose for Blender - it knows only notepad calculator excel earth paint, so driver.py ends blender/blender-launcher over ssh itself (_ssh_ps L655, same Ryzen-only BatchMode guard, effibit refused).
Watch out: run.sh --set apps builds its label list from requests_apps.tsv, so the nf rows are reached only with 'driver.py naming' (README.md 'Naming checks') and 'driver.py run' given an nf id STOPs and points there; the expect terms can be checked offline against the saved cu28 raw replies in docs/v1.4.0/cu28/raw before any Ryzen run.
