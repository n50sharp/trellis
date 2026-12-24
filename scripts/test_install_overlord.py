#!/usr/bin/env python3
"""Structural checks of install.ps1 -Overlord (spec 013 decision 7, T181). No pwsh needed."""
import pathlib, re, unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
TEXT = (ROOT / "packaging/get/install.ps1").read_text()


class OverlordInstall(unittest.TestCase):
    def test_switch_and_no_join_argument(self):
        self.assertIn("[switch]$Overlord", TEXT)
        self.assertIn("[string]$AuthKeyFile", TEXT)
        self.assertIn("-Overlord takes no join argument", TEXT)
        self.assertRegex(TEXT, r"if \(\$Overlord\) \{\s+if \(\$JoinArg -ne ''\)")

    def test_role_before_setup(self):
        role = TEXT.index("role set overlord")
        setup = TEXT.index("Invoke-Trellisd setup")
        self.assertLess(role, setup)

    def test_get_dir_filled_from_from(self):
        self.assertIn("get_dir = ", TEXT)
        self.assertRegex(TEXT, r"Copy-Item -Path \(Join-TrellisPath \$From '\*'\) -Destination \$GetDir")

    def test_aux_staged_by_shared_t178_block_before_start(self):
        # one staging site, shared with the minion path, run before Start-Service with --activate and --owner-keys
        self.assertEqual(len(re.findall(r"Invoke-Trellisd ctl stage ", TEXT)), 1)
        stage = TEXT.index("Invoke-Trellisd ctl stage ")
        self.assertEqual(len(re.findall(r"Install-AgentPart -Plan ", TEXT)), 1)
        body = TEXT[TEXT.index("function Install-Trellis {"):]
        start = body.index("try { Start-Service -Name $ServiceName }")
        self.assertLess(body.index("Install-AgentPart -Plan "), start)
        self.assertLess(start, body.index("Invoke-Trellisd setup"))
        line = TEXT[stage:TEXT.index("\n", stage)]
        for want in ("--activate", "--state-dir", "--owner-keys"):
            self.assertIn(want, line)
        self.assertIn("aux-windows-amd64.sig.json", TEXT)

    def test_owner_keys_installed_where_serve_reads_them(self):
        # live defect 26 Nov: serve ends probation with the SYSTEM owner keys; the installer used to pass --owner-keys only
        # as a temp path, so "probation check: read owner keys: ... no such file" and the slot stayed in probation forever
        stage = TEXT.index("Invoke-Trellisd ctl stage ")
        self.assertLess(TEXT.index("function Install-AgentPart"), stage)
        tail = TEXT[stage:TEXT.index("function Install-Trellis {")]
        self.assertRegex(tail, r"File\]::Copy\([^\n]*\(Join-TrellisPath \$ConfigDir 'owner-keys\.json'\)")
        sh = (ROOT / "packaging/get/install.sh").read_text()
        self.assertIn('cp "$WORK/owner-keys.json" "$ETC/owner-keys.json"', sh)
        self.assertLess(sh.index("ctl stage"), sh.index('"$ETC/owner-keys.json"'))

    def test_service_shared_with_minion(self):
        # one registration site: the minion path's `trellis-boot.exe install`
        self.assertEqual(len(re.findall(r"& \$boot install ", TEXT)), 1)
        self.assertLess(TEXT.index("& $boot install "), TEXT.index("Invoke-Trellisd setup"))

    def test_network_and_address_switches(self):
        for want in ("[string]$Network", "[string]$Address"):
            self.assertIn(want, TEXT[:TEXT.index("$ErrorActionPreference")])
        for want in ("-Network", "-Address"):   # the usage at the top of the script
            self.assertIn(want, TEXT[:TEXT.index("#>")])

    def test_the_link_line_is_for_tailscale_only(self):
        self.assertEqual(TEXT.count("overlord installed; open the link above to finish setup"), 1)
        body = TEXT[TEXT.index("function Install-Trellis {"):]
        three = body.index("main machine installed. Connection: local network") if "main machine installed. Connection: local network" in body else -1
        self.assertLess(three, body.index("Invoke-Trellisd setup"))
        self.assertIn("main machine installed. Connection: local network", TEXT)

    def test_a_local_group_has_no_key_file(self):
        self.assertRegex(TEXT, r'network = \S*"local')
        self.assertIn("local_subnets = ", TEXT)

    def test_uninstall_unchanged(self):
        self.assertIn("function Uninstall-Trellis", TEXT)
        self.assertIn("-Overlord is an install switch", TEXT)


if __name__ == "__main__":
    unittest.main()
