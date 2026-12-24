---
title: "v1.5.0 ax4: auxiliary hardline, winname.Reserved, accounts.Create refusal"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_c60c16ad
id: l-1e87bd39
scope: repo
status: active
src: agent
touches:
  - core/internal/policy/builtin/hardline.cedar
  - core/internal/policy/policy.go
  - core/internal/winname/winname.go
  - core/internal/accounts/accounts.go
  - core/internal/accounts/accounts_test.go
  - core/internal/accounts/testdata/outside_paths.json
---

Decided:
- Added /var/lib/trellis/auxiliary and *:/programdata/trellis/auxiliary (and /*) to hl-harness-paths in core/internal/policy/builtin/hardline.cedar:63,69 while keeping the old /aux lines for un-upgraded machines. No pinned policy hash exists in core/internal/policy tests.
- Moved isReservedDeviceSegment from core/internal/policy/policy.go to core/internal/winname/winname.go:12 as winname.Reserved(name string) bool (con, prn, aux, nul, com0-9, lpt0-9, superscript digits 1-3, conin$, conout$, clock$; case-insensitive; part before first dot; trailing dots/spaces ignored). policy.go:791,803 call winname.Reserved and the old helper is deleted.
- Refused winname.Reserved(name) in accounts.Create (core/internal/accounts/accounts.go:261) on every OS with E_BAD_REQUEST and exact text '"<name>" cannot be used as a name: Windows keeps it for itself. Choose another.'
- Added the /var/lib/trellis/auxiliary/a/trellis-probe and C:\ProgramData\Trellis\auxiliary\a\trellis-probe row to core/internal/accounts/testdata/outside_paths.json:58-60 (21 entries total) and updated TestOutsidePathsTestdata in core/internal/accounts/accounts_test.go:268 from 20 to 21.

Ruled out:
- Putting the reserved-name check in accounts.ValidateName (core/internal/accounts/accounts.go:140), because ValidateName also runs on list, launch and remove (accounts.go:191,313,436; proc.go:311), which would hide or break already-existing agents with reserved names.

Watch out / NOT done (outside owns):
- Three build-tagged test files outside ax4's owns list still assert len(entries) != 20 on core/internal/accounts/testdata/outside_paths.json and will fail when run with -tags privileged or -tags e2e,privileged:
  - core/internal/accounts/accounts_privileged_windows_test.go:397 (//go:build privileged && windows)
  - core/internal/accounts/accounts_privileged_linux_test.go:239 (//go:build privileged && linux)
  - core/e2e/e2e_test.go:753 (//go:build e2e && privileged)
  They were not edited and were not run by kheira-accept --filter @trellis/go test (which runs ./internal/... ./cmd/... without those tags).
- Comment on LoadOutsidePaths (accounts.go:241) still says '20-path boundary test table'.
- Note: adding the two new golden files (77_hardline_write_new_slots_dir_linux_forbid.json and 78_hardline_write_new_slots_dir_windows_forbid.json) turns golden count from 81 to 83; before the hardline change they also fail policy.TestCheckCleanDraftPasses, api.TestPolicyCheckAndVersionsOverAPI, fleetd.TestPolicyApplyRefusesOldAndForged, and fleetd.TestPolicyPublishReachesMinion.
