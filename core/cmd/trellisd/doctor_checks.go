// Doctor host/environment checks (specs/010-ops-setup/spec.md scenario 7, design decision 9).
package main

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/tailnet"
)

const (
	minDiskFreeBytes uint64 = 2 << 30
	maxClockSkew            = 5 * time.Minute
	win10013FixFmt          = "Windows blocked Trellis from opening a local port (error 10013): add an antivirus exclusion for %s, or check `netsh int ipv4 show excludedportrange protocol=tcp`"
	plainLoopbackFix        = "Ensure the loopback interface (127.0.0.1) is up and no local firewall or port reservation blocks ephemeral TCP binds."
)

type doctorCheck struct {
	Name   string `json:"name"`
	OK     bool   `json:"ok"`
	Detail string `json:"detail"`
	Fix    string `json:"fix,omitempty"`
}

type checkDeps struct {
	diskFree       func(string) (uint64, error)
	listenLoopback func() error
	exePath        func() string
	now            func() time.Time
	fleetStatus    func(sock, pipe string) (bool, fleetd.Status, error)
	frontDoorDate  func(ctx context.Context, addr string) (time.Time, error)
}

func runDoctorChecks(ctx context.Context, stateDir, adminSock, adminPipe, goos string, deps checkDeps) []doctorCheck {
	return []doctorCheck{
		checkDisk(stateDir, deps.diskFree),
		checkLoopback(goos, deps),
		checkClock(ctx, stateDir, adminSock, adminPipe, deps),
	}
}

func checkDisk(stateDir string, diskFree func(string) (uint64, error)) doctorCheck {
	if diskFree == nil {
		diskFree = func(p string) (uint64, error) { return diskFreeOS(existingParent(p)) }
	}
	free, err := diskFree(stateDir)
	if err != nil {
		return doctorCheck{Name: "disk", Detail: fmt.Sprintf("stat %s: %v", stateDir, err), Fix: fmt.Sprintf("Ensure %s is accessible and has at least 2 GiB free.", stateDir)}
	}
	gib := float64(free) / float64(1<<30)
	if free < minDiskFreeBytes {
		return doctorCheck{Name: "disk", Detail: fmt.Sprintf("%.2f GiB free under %s (minimum 2.00 GiB)", gib, stateDir), Fix: fmt.Sprintf("Free disk space on the volume holding %s so at least 2 GiB is available.", stateDir)}
	}
	return doctorCheck{Name: "disk", OK: true, Detail: fmt.Sprintf("%.2f GiB free under %s", gib, stateDir)}
}

func checkLoopback(goos string, deps checkDeps) doctorCheck {
	if deps.listenLoopback == nil {
		deps.listenLoopback = func() error {
			ln, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				return err
			}
			return ln.Close()
		}
	}
	if err := deps.listenLoopback(); err != nil {
		var exe string
		if deps.exePath != nil {
			exe = deps.exePath()
		} else {
			exe, _ = os.Executable()
		}
		exe = cmp.Or(exe, map[bool]string{true: "trellisd.exe", false: "trellisd"}[goos == "windows"])
		return doctorCheck{Name: "loopback", Detail: fmt.Sprintf("listen 127.0.0.1:0: %v", err), Fix: loopbackFix(goos, err, exe)}
	}
	return doctorCheck{Name: "loopback", OK: true, Detail: "127.0.0.1:0 bind ok"}
}

func loopbackFix(goos string, err error, exePath string) string {
	if goos != runtime.GOOS {
		var errno syscall.Errno
		if goos == "windows" && errors.As(err, &errno) && errno == 10013 {
			return fmt.Sprintf(win10013FixFmt, exePath)
		}
		return plainLoopbackFix
	}
	return loopbackFixOS(err, exePath)
}

func checkClock(ctx context.Context, stateDir, adminSock, adminPipe string, deps checkDeps) doctorCheck {
	skip := func(why string) doctorCheck { return doctorCheck{Name: "clock", OK: true, Detail: "skipped: " + why} }
	ps, err := realm.OpenPinStore(stateDir)
	if err != nil {
		var e *errs.Error
		if errors.As(err, &e) && e.Code == errs.ENotFound {
			return skip("no overlord pinned")
		}
		return skip(err.Error())
	}
	if deps.fleetStatus == nil {
		deps.fleetStatus = func(sock, pipe string) (bool, fleetd.Status, error) {
			var st fleetd.Status
			up, err := (&fleetCmd{admin: adminFlags{socket: &sock, pipe: &pipe}}).rpc("fleet.status", &st)
			return up, st, err
		}
	}
	if up, _, err := deps.fleetStatus(adminSock, adminPipe); err != nil {
		return skip("fleet.status: " + err.Error())
	} else if !up {
		return skip("trellisd serve is not running")
	}
	addr := frontDoorAddr(stateDir, ps.Pin())
	if addr == "" {
		return skip("pinned overlord address unknown")
	}
	if deps.frontDoorDate == nil {
		deps.frontDoorDate = fetchFrontDoorDate
	}
	serverTime, err := deps.frontDoorDate(ctx, addr)
	if err != nil {
		return skip("front door unreachable: " + err.Error())
	}
	now := time.Now
	if deps.now != nil {
		now = deps.now
	}
	skew := now().Sub(serverTime).Abs()
	if skew > maxClockSkew {
		return doctorCheck{Name: "clock", Detail: fmt.Sprintf("clock skew %s exceeds 5m0s (overlord %s)", skew.Round(time.Second), addr), Fix: "Sync the system clock (NTP on Linux, `w32tm /resync` on Windows) within 5 minutes of the overlord."}
	}
	return doctorCheck{Name: "clock", OK: true, Detail: fmt.Sprintf("clock skew %s within 5m0s (overlord %s)", skew.Round(time.Second), addr)}
}

func frontDoorAddr(stateDir string, pin realm.Pin) string {
	host := stripPort(pin.OverlordAddr)
	if host == "" {
		if cache, err := tailnet.NewOverlordCache(stateDir); err == nil {
			if c, ok, err := cache.Load(); err == nil && ok {
				host = cmp.Or(stripPort(c.LastAddr), strings.TrimSpace(c.Host))
			}
		}
	}
	if host = cmp.Or(host, strings.TrimSpace(pin.OverlordHost)); host == "" {
		return ""
	}
	return net.JoinHostPort(host, fleetd.PortFrontDoor)
}

func stripPort(addr string) string {
	addr = strings.TrimSpace(addr)
	if h, _, err := net.SplitHostPort(addr); err == nil {
		return h
	}
	return addr
}

func fetchFrontDoorDate(ctx context.Context, addr string) (time.Time, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, "http://"+addr+"/v1/realm", nil)
	if err != nil {
		return time.Time{}, err
	}
	resp, err := (&http.Client{}).Do(req)
	if err != nil {
		return time.Time{}, err
	}
	_ = resp.Body.Close()
	if d := resp.Header.Get("Date"); d != "" {
		return http.ParseTime(d)
	}
	return time.Time{}, errors.New("missing Date header")
}

func existingParent(path string) string {
	for p := filepath.Clean(path); ; p = filepath.Dir(p) {
		if _, err := os.Stat(p); err == nil || filepath.Dir(p) == p {
			return p
		}
	}
}
