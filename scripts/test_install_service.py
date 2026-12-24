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
        m = re.search(r"^function %s(?![\w-])(?:[^\n]*}$|.*?^})" % re.escape(name), self.text, re.S | re.M)
        self.assertIsNotNone(m, name)
        return m.group(0)

    def func_code(self, name):
        """The function without its comment lines, so that order checks see calls and not words."""
        return "\n".join(x for x in self.func_body(name).splitlines() if not x.lstrip().startswith("#"))

    def first_call(self, body, name, last=False):
        """Where the code of a function first (or last) comes to a name: in its own text, or by calling a function that does."""
        code = {m.group(1): self.func_code(m.group(1)) for m in re.finditer(r"^function ([\w-]+)", self.text, re.M) if m.group(1) != "Install-Trellis"}
        names = {name}
        while True:
            more = {f for f, text in code.items() if f not in names and any(self.calls(text, n) for n in names)}
            if not more:
                break
            names |= more
        found = [i for n in names for i in self.calls(body, n)]
        self.assertTrue(found, name)
        return max(found) if last else min(found)

    @staticmethod
    def calls(text, name):
        return [m.start() for m in re.finditer(r"(?<![\w$-])(?<!function )%s(?![\w-])" % re.escape(name), text)]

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

    def test_only_the_agent_part_is_a_scheduled_task(self):
        """TrellisBoot is a service and never a task again; the one task the installer registers is TrellisAux. After an error
        it may also start the logon task of a user install again (trellis-boot registered that one)."""
        code = "\n".join(x for x in self.text.splitlines() if not x.lstrip().startswith("#"))
        self.assertTrue(re.search(r"(?m)^\$AuxTaskName = 'TrellisAux'", code), "$AuxTaskName is not TrellisAux")
        for verb, times, names in (("Register", 1, (" -TaskName $AuxTaskName",)),
                                   ("Start", None, (" -TaskName $AuxTaskName", " -TaskName $UserTaskName"))):
            calls = re.findall(r"(?<![A-Za-z])%s-ScheduledTask\b(.*)" % verb, code)
            self.assertTrue(calls, verb)
            self.assertTrue(all(c.startswith(names) for c in calls), calls)
            if times:
                self.assertEqual(len(calls), times)
        body = self.func_code("Register-AgentTask")
        self.assertEqual(code.count("New-ScheduledTask"), body.count("New-ScheduledTask"))
        for want in ("Register-ScheduledTask", "cmd.exe", "-AtStartup", "SYSTEM", "-ExecutionTimeLimit", "-RestartCount"):
            self.assertIn(want, body)

    def test_agent_task_is_stopped_first_and_started_last(self):
        body = self.func_code("Install-Trellis")
        order = [body.index(x) for x in ("Stop-AgentTask", "Stop-BootService", "Install-AgentPart -Plan ",
                                         "try { Start-Service -Name $ServiceName }", "Start-AgentPart", "Invoke-Trellisd setup",
                                         "waiting up to ${WaitS}s for the link")]
        self.assertEqual(order, sorted(order))
        for name in ("Stop-AgentTask", "Install-AgentPart", "Start-AgentPart"):
            self.assertEqual(len(re.findall(r"\b%s\b" % name, body)), 1, name)
            # only an install with the agent part: a core-only install leaves the task alone
            self.assertRegex(body, r"if \([^\n]*\) \{\s*%s\b" % name)

    def test_what_runs_is_read_before_the_stop_and_started_again_after_an_error(self):
        body = self.func_code("Install-Trellis")
        for name in ("Get-StoppedParts", "Restart-Stopped"):
            self.assertEqual(len(re.findall(r"\b%s\b" % name, body)), 1, name)
        order = [body.index(x) for x in ("ShouldProcess", "$had = Get-StoppedParts ($agentSteps.Count -gt 0)", "Stop-UserTask", "Stop-AgentTask",
                                         "Stop-BootService", "} catch {\n        $failure = $_", "Restart-Stopped $had", "throw $failure")]
        self.assertEqual(order, sorted(order))
        self.assertIn("if ($null -ne $had) { Restart-Stopped $had }", body)  # an error before the stop starts nothing
        restart = self.func_code("Restart-Stopped")
        self.assertLess(restart.index("Start-Service -Name $ServiceName"), restart.index("Start-ScheduledTask -TaskName $AuxTaskName"))
        self.assertNotRegex(self.func_code("Install-AgentPart"), r"Start-(Service|ScheduledTask)")

    def test_uninstall_removes_the_agent_task_before_the_service(self):
        body = self.func_code("Uninstall-Trellis")
        self.assertLess(body.index("ShouldProcess"), body.index("Remove-AgentTask"))
        self.assertLess(body.index("Remove-AgentTask"), body.index("Stop-BootService"))

    def test_upgrade_deletes_existing_service_before_install(self):
        i = self.text.index("& $boot uninstall")
        j = self.text.index("& $boot install")
        self.assertLess(i, j)

    def test_start_failure_reports_state_and_log(self):
        body = self.func_body("Install-Trellis")   # Restart-Stopped also starts the service, after a failure
        k = body.index("try { Start-Service -Name $ServiceName }")
        tail = body[k:k + 400]
        self.assertIn("Fail 7", tail)
        self.assertIn("Get-BootServiceState", tail)
        self.assertIn("Get-BootLogTail", tail)

    def test_the_data_folder_rights_are_set_before_anything_is_written(self):
        """v1.5.0 ax36: a system install sets them after the stop, before a settings file, the service, a starter or the task."""
        body = self.func_code("Install-Trellis")
        order = [body.index(x) for x in ("Stop-BootService", "Protect-DataFolder", "Set-VaultAcl $State", "Write-TrellisFile $ConfigFile",
                                         "Register-BootService $boot", "Install-AgentPart -Plan ", "try { Start-Service -Name $ServiceName }")]
        self.assertEqual(order, sorted(order))
        self.assertRegex(body, r"if \(\$Mode -eq 'system'\) \{\s*Protect-DataFolder\b")
        self.assertRegex(body, r"\$Mode -eq 'system'[^\n]*Assert-NoUserLinks")
        self.assertLess(body.index("Assert-NoUserLinks"), body.index("ShouldProcess"))

    def test_uninstall_removes_the_owner_keys_copy(self):
        self.assertIn("owner-keys.json", self.func_code("Uninstall-Trellis"))

    def test_local_group_rules_and_certificate_in_order(self):
        """v1.5.0 ax31: the rules after the rights of the data folder and before the service starts; the certificate, which the core
        writes when it starts, after that and before trellisd setup prints the link."""
        body = self.func_code("Install-Trellis")
        start = body.index("try { Start-Service -Name $ServiceName }")
        self.assertLess(body.index("Protect-DataFolder"), self.first_call(body, "New-NetFirewallRule"))
        self.assertLess(self.first_call(body, "New-NetFirewallRule"), start)
        self.assertLess(start, self.first_call(body, "Open-RootStore", last=True))
        self.assertLess(self.first_call(body, "Open-RootStore", last=True), body.index("Invoke-Trellisd setup"))

    def test_one_place_for_the_firewall_and_for_the_trusted_roots(self):
        """The tests fake these by name, so nothing else may reach them; and Kheira never changes what Windows calls a network."""
        code = "\n".join(x for x in self.text.splitlines() if not x.lstrip().startswith("#"))
        self.assertEqual(len(self.calls(code, "New-NetFirewallRule")), 1)
        store = self.func_code("Open-RootStore")
        self.assertIn("X509Store", store)
        self.assertEqual(code.count("X509Store"), store.count("X509Store"))
        for never in ("Set-NetConnectionProfile", "Set-NetFirewallRule", "Import-Certificate", "certutil", "netsh"):
            self.assertNotIn(never, code)

    def test_uninstall_and_check_walk_the_removal_plan(self):
        for name in ("Uninstall-Trellis", "Test-TrellisClean"):
            self.assertGreaterEqual(self.first_call(self.func_code(name), "Get-LocalRemovalPlan"), 0)
        body = self.func_code("Uninstall-Trellis")
        self.assertLess(body.index("ShouldProcess"), self.first_call(body, "Remove-NetFirewallRule"))


if __name__ == "__main__":
    unittest.main()
