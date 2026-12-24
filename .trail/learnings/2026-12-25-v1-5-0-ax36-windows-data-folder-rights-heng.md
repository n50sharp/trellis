---
title: "v1.5.0 ax36: a Windows system install closes C:\\ProgramData\\Trellis to ordinary users"
author: Heng
date: 2026-12-25
branch: sf/trellis-harness/t_61300103
cost: { minutes: 75 }
id: l-a36d7f10
scope: repo
status: active
src: agent
touches:
  - packaging/get/install.ps1
  - packaging/get/test-install.ps1
  - scripts/test_install_service.py
---

Decided (packaging/get/install.ps1, Protect-DataFolder). A system install sets rights after the stop and before anything is written below the data folder. It walks folders top down and changes only a folder that an untrusted account can write to: a protected DACL with SYSTEM and Administrators full, Users read and run, plus the read entries that were there (Get-WantedRights, a pure function). A folder that is already tighter keeps its DACL. The children inherit the new rights from the data folder, so auxconf, auxstate, logs, policy, get, auxiliary and uiatmp need no list of names. A folder that an untrusted account owns is given to the Administrators, because an owner can always give himself rights again. Of agents, ws and uiatmp only the folder itself is looked at. In uiatmp the desktop user keeps his entry.

Ruled out: icacls /reset /T over the tree (it would remove tighter rights); Get-Acl (Windows PowerShell started from pwsh cannot load it); deleting or taking over foreign files (the card says name them only). A named file's owner can still change it, and the warning says so.

Watch out:
(1) The full Install-Trellis tests must fake Protect-DataFolder (Invoke-Faked): the real one locks the temp folder against the user who runs the test. The real-folder tests fake only Set-FolderOwner, because icacls /setowner returns 5 without Administrator, also for your own file.
(2) Do not define a function in test-install.ps1 with the name of an installer function: the test dot-sources install.ps1 and would replace it.
(3) pwsh 7 has no DirectoryInfo.GetAccessControl method, 5.1 has no FileSystemAclExtensions: see Get-PathSecurity. GetAccessControl on a junction answers with the junction's own rights, not the target's.
(4) Under 5.1, reading the rights of a \\?\ path whose folder has gone throws InvalidOperationException (Step-DataTree).
(5) A test folder under a drive other than C: inherits Authenticated Users: Modify, so -Check calls a fresh test data folder open.

Not done, not shown: never run as Administrator, so the real /setowner, the DACL of SYSTEM-owned folders and the owner of files an elevated installer makes are unverified. uiatmp is still TEMP of the agent part, which runs as SYSTEM, and the desktop user has Modify there (inherited by new files): that account can change SYSTEM's temporary files; Users can still read in uiatmp, as before. A link an Administrator made below the data folder is not followed and its target is not checked. The guides (ax11) do not yet say that an Administrator editor is needed.
