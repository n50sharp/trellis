# Kheira rename, step 2: assessment (inside names, file names, documents)

Asked by Cheng, 3 Dec 2026: "Next step is to change all the filenames and documents written as Trellis to Kheira, do an assessment, how extensive this effort going to be."
Status: assessment only, nothing changed. Kheira v1.0.0 already renamed everything a user sees (R104).

## Size today (repo n50sharp/trellis, 2,708 tracked files)
- "Trellis" appears 11,160 times in 1,678 files.
- 91 file or folder names contain "trellis" (79 of them under core/cmd/trellisd, trellis-boot, trellis-priv).
- Documents: 103 project documents with 1,540 mentions (docs/, specs/, README, CHANGELOG, AGENTS).
- 435 builder learnings mention Trellis. They are history and by rule are never edited; leave them.
- Code: 1,082 code files. Largest groups: settings names TRELLIS_* (1,428), program name trellisd (1,171),
  dotted names trellis.* (1,548), package names @trellis/* (586), Go module trellis.dev/core,
  data folders C:\ProgramData\Trellis and /var/lib/trellis (546), service names TrellisBoot/TrellisAux (479),
  login header Trellis-Login (137), machine names trellis-overlord-* / trellis-minion-* (198), CSS names (35).

## Outside the repo (ours, no product risk)
163 install/test scripts in ~/trellis-demo, 11 helper scripts, 187 wiki pages, 48 skills, 9 code-map notes,
the GitHub repo name, the factory board and workspace folder names.

## Tiers, from safe to risky
1. Documents (103 files): plain text change. 1 card, about half a day. No risk.
2. Code names that never leave the program (package names, Go module, CSS, comments, test names, the 79 Go folders):
   large but mechanical; needs the lock files and go.mod regenerated, which builders are not allowed to touch,
   so the orchestrator does that part. 3-4 cards, about 1-2 days. Low risk; tests catch mistakes.
3. Names the installed machines depend on: data folders, Windows services, the trellisd/trellis-boot programs,
   TRELLIS_* settings, the Trellis-Login header, saved browser keys, policy rules that protect trellisd.
   Changing these needs a one-time move on every machine (copy data, re-register services, accept old and new names
   for one release), or the machines lose their data, pairing and sign-in. 3-4 cards plus a careful install test
   on all 3 machines. About 2-3 days. Medium-high risk.
4. Machine names on the private network (trellis-overlord-ryzen etc.) and the GitHub repo name: renaming breaks
   saved links, pairing and bookmarks; best done last, after tier 3 has run cleanly. Half a day plus re-pairing.
5. Our own tooling outside the repo (scripts, wiki, skills, board): gradual, no effect on the product.

## Total
About 1 week of factory work across roughly 10 cards and 1-2 releases, with the risky part (tier 3) being an
install that moves data on each machine. Tiers 1-2 can ship in the next batch with no risk.
