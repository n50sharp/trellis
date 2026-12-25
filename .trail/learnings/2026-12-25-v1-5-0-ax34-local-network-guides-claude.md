---
title: "v1.5.0 ax34: the local-network guides, and what a rename or a new range does to the certificate"
author: claude
date: 2026-12-25
branch: sf/trellis-harness/t_461a48c2
cost: { minutes: 45 }
id: l-2529b883
scope: repo
status: active
src: agent
touches:
  - docs/INSTALL-WINDOWS.md
  - docs/v1.5.0/local-network-test-checklist.md
  - core/internal/lannet/cert.go
  - packaging/get/install.ps1
---

Decided. The owner text for a local group is docs/INSTALL-WINDOWS.md part 8. It quotes the question and the stops from
packaging/get/install.ps1 (Read-GroupKind, Get-LocalNetworkPlan) and the closing block from core/cmd/trellisd/setup.go
(printLocalSetup): change them together. INSTALL.md has one pointer only, because install.sh has no --network.

Watch out:
(1) The authority is made once (core/internal/lannet/cert.go:194 loadOrCreateCA, :218 createCA), with name limits for
the name and ranges of that day. Nothing remakes it. A throwaway test of NewCert and Ensure (not committed) showed: after
a rename the new name is refused; after a new range a page certificate with the new address is refused by the old
authority, by name too; deleting only ca.key and ca.crt is not enough, because loadPage keeps the old page certificate
until the address changes. Delete ca.key, ca.crt, page.key and page.crt, never link.key (core/internal/lannet/lannet.go).
(2) The guide's steps for it (8.11) were never run on a computer. After a rename, -Uninstall looks for
"Kheira (<new name>)" only (install.ps1 Get-LocalRemovalPlan), so the old trusted certificate stays.
(3) install.ps1 does not put trellisd on PATH, but the sign-in and Join pages say `trellisd setup` and
`trellisd realm set-address`. The guide gives the full path; the pages are unchanged.
(4) `-Uninstall` from a normal window runs the one-user uninstall (install.ps1 $Mode default) and leaves the system
service, the firewall rules and the certificate.

Ruled out: naming a later version for what a local group lacks (1.5.1 is a cleanup version).

Not done: nothing was run on a real local network; every row of the test list is empty. The browser and phone steps
are as the sign-in page words them, not tried.
