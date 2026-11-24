//go:build e2e && privileged

// Windows lane for e2e008 (spec 010 sprint 11, T133; spec 010 Environment and scenario 9). When
// TRELLIS_E2E_MINION_OS=windows the minion is the Windows host running this test binary and the overlord is a
// Linux coordinator (scripts/e2e008-win.sh starts it as root in a throwaway LXD container). The Linux scenarios
// are unchanged; Linux-only assertions (bwrap, cgroup, ss) are skipped on the Windows minion with the reason.
// Prototype scope: coordinator reachability, Defender status, staged binaries. Pane scenarios hook in later.
package e2e008_test

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func winLaneOn() bool { return os.Getenv("TRELLIS_E2E_MINION_OS") == "windows" }

func winLaneToken(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile(os.Getenv("TRELLIS_E2E_COORD_TOKEN_FILE"))
	if err != nil {
		t.Fatalf("coord token: %v", err)
	}
	return strings.TrimSpace(string(b))
}

func winLaneGet(url, tok string) (int, error) {
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	return resp.StatusCode, nil
}

// TestWinLane_Coordinator runs on the Linux side: serves /healthz and waits for the minion's /done.
func TestWinLane_Coordinator(t *testing.T) {
	if os.Getenv("TRELLIS_E2E_COORDINATOR") != "1" {
		t.Skip("coordinator role only (TRELLIS_E2E_COORDINATOR=1)")
	}
	tok := winLaneToken(t)
	done := make(chan struct{})
	mux := http.NewServeMux()
	auth := func(h http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "Bearer "+tok {
				http.Error(w, "no", http.StatusUnauthorized)
				return
			}
			h(w, r)
		}
	}
	mux.HandleFunc("/healthz", auth(func(w http.ResponseWriter, _ *http.Request) { fmt.Fprintln(w, "ok") }))
	mux.HandleFunc("/done", auth(func(w http.ResponseWriter, _ *http.Request) { close(done); fmt.Fprintln(w, "ok") }))
	srv := &http.Server{Addr: os.Getenv("TRELLIS_E2E_COORD_LISTEN"), Handler: mux}
	go func() { _ = srv.ListenAndServe() }()
	defer srv.Shutdown(context.Background())
	select {
	case <-done:
	case <-time.After(40 * time.Minute):
		t.Fatal("minion never reported done")
	}
}

// TestWinLane_Defender requires live antivirus on the minion: Windows Defender real-time protection, or (when a
// third-party product such as Trend Micro or Bitdefender owns protection and Defender is passive) an active product
// registered in Windows Security Center (productState bit 0x1000 = on). The lane must pass with real AV scanning.
func TestWinLane_Defender(t *testing.T) {
	if !winLaneOn() {
		t.Skip("TRELLIS_E2E_MINION_OS != windows")
	}
	out, err := exec.Command("powershell", "-NoProfile", "-Command",
		"(Get-MpComputerStatus).RealTimeProtectionEnabled").CombinedOutput()
	got := strings.TrimSpace(string(out))
	t.Logf("Defender RealTimeProtectionEnabled=%q", got)
	if err == nil && strings.EqualFold(got, "true") {
		return
	}
	av, err := exec.Command("powershell", "-NoProfile", "-Command",
		"Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct | "+
			"Where-Object { ($_.productState -band 0x1000) -ne 0 } | ForEach-Object { $_.displayName }").CombinedOutput()
	active := strings.TrimSpace(string(av))
	t.Logf("active antivirus (Security Center): %q", active)
	if err != nil || active == "" {
		t.Fatalf("no live antivirus: Defender real-time off and no active Security Center product: %v %q", err, active)
	}
}

// TestWinLane_Minion checks the staged Windows binary and the coordinator, then tells it we are done.
func TestWinLane_Minion(t *testing.T) {
	if !winLaneOn() {
		t.Skip("TRELLIS_E2E_MINION_OS != windows")
	}
	t.Log("skipped on Windows minion (Linux-only assertions): bwrap sandbox, cgroup limits, ss listener scan")
	if st, err := os.Stat(os.Getenv("TRELLIS_E2E_TRELLISD")); err != nil || st.Size() == 0 {
		t.Fatalf("staged trellisd.exe missing: %v", err)
	}
	base, tok := os.Getenv("TRELLIS_E2E_COORD_URL"), winLaneToken(t)
	if code, err := winLaneGet(base+"/healthz", tok); err != nil || code != 200 {
		t.Fatalf("coordinator %s/healthz: %d %v", base, code, err)
	}
	if code, err := winLaneGet(base+"/done", tok); err != nil || code != 200 {
		t.Fatalf("coordinator done: %d %v", code, err)
	}
}
