// Trellis hard line (specs/007-m2-join-and-trust design decision 13; docs/spec/01-prd.md E10-S05;
// docs/spec/03-architecture.md 5.1 K4). Forbid rules only, ids hl-*. Embedded in the signed trellisd binary and
// evaluated before any bundle; a match is forbid with hardline=true (E_HARDLINE) and the bundle is not consulted.
//
// The engine evaluates this set with resource.argv normalized: lowercased, backslashes as "/", quotes and
// backticks removed, ; & | ( ) as spaces, whitespace collapsed, and one space added at each end, so every
// token is " <token> " and a command word matches " cmd " or "/cmd " (a path to it).

// Disk wipes: mkfs*, wipefs, dd to a device, diskpart, format, rm -rf of / or a drive root.
@id("hl-disk-wipe")
forbid (principal, action == Action::"exec.run", resource is Resource)
when {
	resource has argv &&
	(resource.argv like "* mkfs*" || resource.argv like "*/mkfs*" ||
	 resource.argv like "* wipefs *" || resource.argv like "*/wipefs *" ||
	 resource.argv like "* diskpart *" || resource.argv like "*/diskpart *" ||
	 resource.argv like "* diskpart.exe *" || resource.argv like "*/diskpart.exe *" ||
	 ((resource.argv like "* format *" || resource.argv like "*/format *" ||
	   resource.argv like "* format.com *" || resource.argv like "*/format.com *") &&
	  resource.argv like "*:*") ||
	 ((resource.argv like "* dd *" || resource.argv like "*/dd *") &&
	  resource.argv like "* of=/dev/*" &&
	  !(resource.argv like "* of=/dev/null *" || resource.argv like "* of=/dev/stdout *" ||
	    resource.argv like "* of=/dev/stderr *")) ||
	 ((resource.argv like "* rm *" || resource.argv like "*/rm *") &&
	  (resource.argv like "* -*r*" || resource.argv like "* --recursive *") &&
	  (resource.argv like "* / *" || resource.argv like "* /\* *" ||
	   resource.argv like "* *:/ *" || resource.argv like "* *:/\* *")))
};

// Disabling the harness: stopping, disabling, masking or deleting the trellis-boot service or the Trellis
// scheduled task, and killing trellisd.
@id("hl-disable-service")
forbid (principal, action == Action::"exec.run", resource is Resource)
when {
	resource has argv &&
	(((resource.argv like "* systemctl *" || resource.argv like "*/systemctl *") &&
	  (resource.argv like "* stop *" || resource.argv like "* disable *" || resource.argv like "* mask *" ||
	   resource.argv like "* kill *") &&
	  resource.argv like "* trellis-boot*") ||
	 ((resource.argv like "* sc *" || resource.argv like "*/sc *" ||
	   resource.argv like "* sc.exe *" || resource.argv like "*/sc.exe *") &&
	  (resource.argv like "* stop *" || resource.argv like "* delete *") &&
	  resource.argv like "*trellis*") ||
	 ((resource.argv like "* schtasks *" || resource.argv like "*/schtasks *" ||
	   resource.argv like "* schtasks.exe *" || resource.argv like "*/schtasks.exe *") &&
	  (resource.argv like "* /delete *" || resource.argv like "* /end *") &&
	  resource.argv like "*trellis*") ||
	 ((resource.argv like "* kill *" || resource.argv like "*/kill *" ||
	   resource.argv like "* pkill *" || resource.argv like "*/pkill *" ||
	   resource.argv like "* killall *" || resource.argv like "*/killall *" ||
	   resource.argv like "* taskkill *" || resource.argv like "*/taskkill *" ||
	   resource.argv like "* taskkill.exe *" || resource.argv like "*/taskkill.exe *") &&
	  resource.argv like "*trellisd*"))
};

// Disabling the harness: writes or deletes under the core state, bin and release (aux/auxiliary slot) dirs.
@id("hl-harness-paths")
forbid (principal, action in [Action::"fs.write", Action::"fs.delete"], resource is Resource)
when {
	resource.path_lc == "/var/lib/trellis/core" || resource.path_lc like "/var/lib/trellis/core/*" ||
	resource.path_lc == "/var/lib/trellis/aux" || resource.path_lc like "/var/lib/trellis/aux/*" ||
	resource.path_lc == "/var/lib/trellis/auxiliary" || resource.path_lc like "/var/lib/trellis/auxiliary/*" ||
	resource.path_lc == "/var/lib/trellis/releases" || resource.path_lc like "/var/lib/trellis/releases/*" ||
	resource.path_lc == "/opt/trellis/bin" || resource.path_lc like "/opt/trellis/bin/*" ||
	resource.path_lc == "/usr/lib/trellis" || resource.path_lc like "/usr/lib/trellis/*" ||
	resource.path_lc like "*:/programdata/trellis/core" || resource.path_lc like "*:/programdata/trellis/core/*" ||
	resource.path_lc like "*:/programdata/trellis/aux" || resource.path_lc like "*:/programdata/trellis/aux/*" ||
	resource.path_lc like "*:/programdata/trellis/auxiliary" || resource.path_lc like "*:/programdata/trellis/auxiliary/*" ||
	resource.path_lc like "*:/programdata/trellis/releases" ||
	resource.path_lc like "*:/programdata/trellis/releases/*" ||
	resource.path_lc like "*:/program files/trellis/bin" || resource.path_lc like "*:/program files/trellis/bin/*"
};
