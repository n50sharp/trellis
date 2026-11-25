---
title: "install.ps1 -Overlord upgrade keeps [fleet] keys"
author: Heng
date: 2026-11-25
branch: demo-ui-upgrade
id: l-d2c542d0
scope: repo
status: active
src: agent
touches:
  - packaging/get/install.ps1
---

decided: Set-TomlTable got -KeepOther and the -Overlord path of Install-Trellis uses it, so an in-place overlord upgrade keeps hostname, owner_login, heartbeat_s, lease_s that the table already holds and only replaces enabled/authkey_file/get_dir. Found upgrading the real ryzen overlord: the old code replaced the whole [fleet] table, which drops owner_login (owner locked out of the front door) and hostname (new tailnet node). Minion installs (install.sh and the minion path of install.ps1) still replace the whole table on purpose (test_config_keeps_other_tables). watch out: any new [fleet] key the overlord installer sets must be listed in the body lines, else an old value wins.
