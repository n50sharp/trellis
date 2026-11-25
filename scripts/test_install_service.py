"""T143 (spec 011 design decision 8): install.ps1 registers the TrellisBoot service. Structural text checks only."""
import re
import unittest
from pathlib import Path

PS1 = Path(__file__).resolve().parent.parent / "packaging" / "get" / "install.ps1"


class InstallServiceText(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.text = PS1.read_text(encoding="utf-8")

    def func_body(self, name):
        m = re.search(r"^function %s\b.*?^}" % re.escape(name), self.text, re.S | re.M)
        self.assertIsNotNone(m, name)
        return m.group(0)

    def test_install_line_and_start(self):
        self.assertRegex(self.text, r"& \$boot install --bin-dir \$Bin --state-dir \$State")
        self.assertIn("Start-Service -Name $ServiceName", self.text)
        self.assertIn("Get-BootServiceState", self.text)  # the exit-7 message carries the service state
        self.assertIn("Get-BootLogTail", self.text)

    def test_fixed_bin_path(self):
        self.assertIn("$Bin = Join-TrellisPath $TrellisPF 'bin'", self.text)
        self.assertIn("$TrellisPF = Join-TrellisPath $ProgramFilesDir 'Trellis'", self.text)
        self.assertNotRegex(self.text, r"Rename-Item")
        self.assertNotRegex(self.text, r"(Move|Rename)-Item[^\n]*\.exe")

    def test_upgrade_stops_service_before_copy(self):
        i = self.text.index("Stop-BootService\n        Get-Process")
        self.assertLess(i, self.text.index("[System.IO.File]::Copy($src, $dst, $true)"))

    def test_migration_branch(self):
        body = self.func_body("Remove-OldBootTask")
        self.assertIn("Unregister-ScheduledTask", body)
        self.assertIn("Stop-ScheduledTask", body)
        self.assertIn("Remove-OldBootTask\n        Stop-BootService", self.text)

    def test_uninstall_branch(self):
        body = self.func_body("Uninstall-Trellis")
        self.assertIn("$bootExe uninstall", body)
        self.assertIn("Remove-OldBootTask", body)

    def test_check_reports_service_and_task(self):
        body = self.func_body("Test-TrellisClean")
        self.assertIn("leftover service: $ServiceName", body)
        self.assertIn("leftover service: scheduled task", body)

    def test_no_register_scheduled_task(self):
        self.assertNotIn("Register-ScheduledTask", self.text)
        self.assertNotIn("New-ScheduledTask", self.text)
        self.assertNotIn("Start-ScheduledTask", self.text)

    def test_upgrade_deletes_existing_service_before_install(self):
        i = self.text.index("& $boot uninstall")
        j = self.text.index("& $boot install")
        self.assertLess(i, j)

    def test_start_failure_reports_state_and_log(self):
        k = self.text.index("Start-Service -Name $ServiceName")
        tail = self.text[k:k + 400]
        self.assertIn("Fail 7", tail)
        self.assertIn("Get-BootServiceState", tail)
        self.assertIn("Get-BootLogTail", tail)


if __name__ == "__main__":
    unittest.main()
