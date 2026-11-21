//go:build windows

package broker

// Windows command table of the runner: a stub. T043b replaces this file with sc.exe / winget / the
// fs.write_outside builtin under LocalSystem. Until then the table is empty, so ExecRunner answers every op
// with E_UNAVAILABLE ("op ... is not available on windows") before anything runs.

func platformCommands() Commands { return Commands{} }

func platformEnv() []string {
	return []string{`PATH=C:\Windows\System32;C:\Windows`, "LANG=C", `SystemRoot=C:\Windows`}
}
