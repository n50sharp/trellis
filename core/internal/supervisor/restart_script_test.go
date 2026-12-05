package supervisor

import (
	"strings"
	"testing"
)

// R113i (F5): a restart of everything ends aux first, then stops core, then starts both, so aux never
// sits ~10 s with a dead core socket logging "read EPIPE" for every failed call. The script text is built
// by a platform-neutral function so this order is tested on every OS.
func TestWindowsRestartAllScriptEndsAuxBeforeCore(t *testing.T) {
	script := windowsRestartAllScript("TrellisBoot", "TrellisAux", true)
	idx := func(s string) int { return strings.Index(script, s) }
	endAux := idx("schtasks.exe /End /TN TrellisAux")
	stopCore := idx("sc.exe stop TrellisBoot")
	startCore := idx("sc.exe start TrellisBoot")
	runAux := idx("schtasks.exe /Run /TN TrellisAux")
	for name, i := range map[string]int{"end aux": endAux, "stop core": stopCore, "start core": startCore, "run aux": runAux} {
		if i < 0 {
			t.Fatalf("%s missing from script: %s", name, script)
		}
	}
	if !(endAux < stopCore && stopCore < startCore && startCore < runAux) {
		t.Fatalf("want end aux < stop core < start core < run aux, got %d %d %d %d in: %s", endAux, stopCore, startCore, runAux, script)
	}
}

// With the aux kept by core (AuxKeeper), core's own stop ends aux, so the script touches only the service.
func TestWindowsRestartAllScriptWithoutAuxTask(t *testing.T) {
	script := windowsRestartAllScript("TrellisBoot", "TrellisAux", false)
	if strings.Contains(script, "schtasks") {
		t.Fatalf("script must not touch the aux task when core keeps aux: %s", script)
	}
	if !strings.Contains(script, "sc.exe stop TrellisBoot") || !strings.Contains(script, "sc.exe start TrellisBoot") {
		t.Fatalf("script must stop and start core: %s", script)
	}
}
