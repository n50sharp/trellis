//go:build windows

package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/windows"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "child" {
		if err := runChildCommand(os.Args[2:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}

	report := runSpike()
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(report)
	if !report.OK {
		os.Exit(1)
	}
}

func runChildCommand(args []string) error {
	var outFile string
	var positional []string
	for i := 0; i < len(args); i++ {
		if args[i] == "--out" && i+1 < len(args) {
			outFile = args[i+1]
			i++
			continue
		}
		positional = append(positional, args[i])
	}

	if len(positional) >= 2 && positional[0] == "pipe" {
		res := runChildPipe(positional[1])
		return emitChildJSON(outFile, res, res.OK)
	}

	checkV6 := false
	for _, a := range positional {
		if a == "--v6" {
			checkV6 = true
		}
	}
	targets := []string{
		"1.1.1.1:443",
		"127.0.0.1:20001",
		"127.0.0.1:30001",
	}
	if checkV6 {
		targets = append(targets, "[::1]:20001", "[::1]:30001")
	}

	res := ChildNetResult{PID: os.Getpid()}
	for _, target := range targets {
		res.Checks = append(res.Checks, probeTCP(target, 4*time.Second))
	}
	return emitChildJSON(outFile, res, true)
}

func runChildPipe(pipePath string) PipeChildResult {
	res := PipeChildResult{
		PID:  os.Getpid(),
		Pipe: pipePath,
	}
	p16, err := windows.UTF16PtrFromString(pipePath)
	if err != nil {
		res.Error = err.Error()
		return res
	}
	h, err := windows.CreateFile(
		p16,
		windows.GENERIC_READ|windows.GENERIC_WRITE,
		0,
		nil,
		windows.OPEN_EXISTING,
		0,
		0,
	)
	if err != nil {
		res.Error = fmt.Sprintf("CreateFile(%s): %v", pipePath, err)
		return res
	}
	f := os.NewFile(uintptr(h), pipePath)
	defer f.Close()

	if _, err := f.WriteString("ping\n"); err != nil {
		res.Error = fmt.Sprintf("write ping: %v", err)
		return res
	}
	buf := make([]byte, 64)
	n, err := f.Read(buf)
	if err != nil && n == 0 {
		res.Error = fmt.Sprintf("read pong: %v", err)
		return res
	}
	res.Reply = strings.TrimSpace(string(buf[:n]))
	res.OK = res.Reply == "pong"
	if !res.OK {
		res.Error = fmt.Sprintf("unexpected reply %q", res.Reply)
	}
	return res
}

func emitChildJSON(outFile string, v any, ok bool) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if outFile != "" {
		if writeErr := os.WriteFile(outFile, raw, 0o600); writeErr != nil {
			return writeErr
		}
	}
	fmt.Println(string(raw))
	if !ok {
		return fmt.Errorf("child check failed: %s", string(raw))
	}
	return nil
}

func runSpike() (report Report) {
	report = NewReport()

	var (
		userSID    *windows.SID
		fence      *wfpFence
		userToken  windows.Token
		stagingDir string
	)

	defer func() {
		var errs []string
		if userToken != 0 {
			_ = userToken.Close()
		}
		if fence != nil {
			if err := fence.Close(); err != nil {
				errs = append(errs, "wfp: "+err.Error())
			}
		}
		if userSID != nil || stagingDir != "" {
			if err := deleteRestrictedUser(testUserName, userSID); err != nil {
				errs = append(errs, "user: "+err.Error())
			}
		}
		if stagingDir != "" {
			if err := os.RemoveAll(stagingDir); err != nil {
				errs = append(errs, "staging: "+err.Error())
			}
		}
		// Verify pipe does not linger.
		if p16, pErr := windows.UTF16PtrFromString(testPipePath); pErr == nil {
			if h, cErr := windows.CreateFile(p16, windows.GENERIC_READ, 0, nil, windows.OPEN_EXISTING, 0, 0); cErr == nil {
				_ = windows.CloseHandle(h)
				errs = append(errs, "pipe still exists after cleanup")
			}
		}

		if len(errs) > 0 {
			report.AddStep("6_cleanup", false, strings.Join(errs, "; "))
		} else {
			report.AddStep("6_cleanup", true, "removed WFP filters, sublayer, provider, user "+testUserName+", pipe "+testPipePath+", job, staging dir")
		}
	}()

	// Step (1): Create local user trellis-test-w1 with 32-byte random password and logon restrictions.
	pw, err := generatePassword(32)
	if err != nil {
		report.AddStep("1_create_user", false, fmt.Sprintf("generatePassword: %v", err))
		return report
	}
	userSID, err = createRestrictedUser(testUserName, pw)
	if err != nil {
		report.AddStep("1_create_user", false, err.Error())
		return report
	}
	sidStr := userSID.String()
	report.AddStep("1_create_user", true, fmt.Sprintf("user=%s sid=%s password_bytes=%d not_admin=true rights=SeServiceLogonRight+SeDenyInteractiveLogonRight+SeDenyRemoteInteractiveLogonRight",
		testUserName, sidStr, len(pw)))

	// Step (2): Add WFP filters (own sublayer, provider 'Trellis', ALE_AUTH_CONNECT v4+v6).
	fence, err = installWFPFence(sidStr)
	if err != nil {
		report.AddStep("2_wfp_filters", false, err.Error())
		return report
	}
	report.AddStep("2_wfp_filters", true, fmt.Sprintf("provider=Trellis sublayer=TrellisW1Fence filters=4 (v4+v6 block user %s except 127.0.0.1/::1 ports 20000-20099)", sidStr))

	// Step (3): Start child as trellis-test-w1 inside a fresh Job Object and check TCP probes.
	userToken, err = logonServiceUser(testUserName, pw)
	if err != nil {
		report.AddStep("3_child_job_and_net", false, err.Error())
		return report
	}
	stagingDir, err = prepareStagingDir(userSID)
	if err != nil {
		report.AddStep("3_child_job_and_net", false, err.Error())
		return report
	}

	exePath, err := os.Executable()
	if err != nil {
		report.AddStep("3_child_job_and_net", false, fmt.Sprintf("os.Executable: %v", err))
		return report
	}

	_, stop20001, err := startLoopbackListener("127.0.0.1:20001")
	if err != nil {
		report.AddStep("3_child_job_and_net", false, fmt.Sprintf("listen 127.0.0.1:20001: %v", err))
		return report
	}
	defer stop20001()

	_, stop30001, err := startLoopbackListener("127.0.0.1:30001")
	if err != nil {
		report.AddStep("3_child_job_and_net", false, fmt.Sprintf("listen 127.0.0.1:30001: %v", err))
		return report
	}
	defer stop30001()

	hasV6 := false
	if _, stopV6_20001, v6Err1 := startLoopbackListener("[::1]:20001"); v6Err1 == nil {
		defer stopV6_20001()
		if _, stopV6_30001, v6Err2 := startLoopbackListener("[::1]:30001"); v6Err2 == nil {
			defer stopV6_30001()
			hasV6 = true
		}
	}

	netOutFile := filepath.Join(stagingDir, "child-net.json")
	childArgs := []string{"child"}
	if hasV6 {
		childArgs = append(childArgs, "--v6")
	}
	childArgs = append(childArgs, "--out", netOutFile)

	childProc, err := startChildInJob(userToken, exePath, stagingDir, childArgs)
	if err != nil {
		report.AddStep("3_child_job_and_net", false, err.Error())
		return report
	}
	exitCode, waitErr := childProc.waitAndClose(30000)
	if waitErr != nil || exitCode != 0 {
		report.AddStep("3_child_job_and_net", false, fmt.Sprintf("child exit=%d err=%v", exitCode, waitErr))
		return report
	}
	rawChild, err := os.ReadFile(netOutFile)
	if err != nil {
		report.AddStep("3_child_job_and_net", false, fmt.Sprintf("read child output: %v", err))
		return report
	}
	var childNet ChildNetResult
	if err := json.Unmarshal(rawChild, &childNet); err != nil {
		report.AddStep("3_child_job_and_net", false, fmt.Sprintf("parse child output %q: %v", string(rawChild), err))
		return report
	}
	if err := evaluateChildNet(childNet, hasV6); err != nil {
		report.AddStep("3_child_job_and_net", false, fmt.Sprintf("%s; raw=%s", err, string(rawChild)))
	} else {
		report.AddStep("3_child_job_and_net", true, fmt.Sprintf("method=%s %s v6_loopback=%v checks=%s",
			childProc.launchMethod, childProc.jobSummary, hasV6, string(rawChild)))
	}

	// Step (4): Parent connects to 1.1.1.1:443 (must succeed).
	parentProbe := probeTCP("1.1.1.1:443", 5*time.Second)
	if !parentProbe.Allowed {
		report.AddStep("4_parent_egress", false, fmt.Sprintf("parent TCP to 1.1.1.1:443 failed: %s", parentProbe.Error))
	} else {
		report.AddStep("4_parent_egress", true, "parent TCP to 1.1.1.1:443 succeeded")
	}

	// Step (5): Pipe DACL + GetNamedPipeClientProcessId + client token SID.
	pipeOutFile := filepath.Join(stagingDir, "child-pipe.json")
	var spawnedPipeChild *childLaunch
	pipeDetail, pipeErr := runPipeDACLCheck(testPipePath, sidStr, func(pipePath string) (uint32, error) {
		c, cErr := startChildInJob(userToken, exePath, stagingDir, []string{"child", "pipe", pipePath, "--out", pipeOutFile})
		if cErr != nil {
			return 0, cErr
		}
		spawnedPipeChild = c
		return c.pid, nil
	})
	if spawnedPipeChild != nil {
		cCode, cWaitErr := spawnedPipeChild.waitAndClose(10000)
		if pipeErr == nil && (cWaitErr != nil || cCode != 0) {
			pipeErr = fmt.Errorf("pipe child exit=%d err=%v", cCode, cWaitErr)
		}
	}
	if pipeErr != nil {
		report.AddStep("5_pipe_dacl", false, pipeErr.Error())
	} else {
		if spawnedPipeChild != nil {
			pipeDetail = fmt.Sprintf("%s method=%s %s", pipeDetail, spawnedPipeChild.launchMethod, spawnedPipeChild.jobSummary)
		}
		report.AddStep("5_pipe_dacl", true, pipeDetail)
	}

	return report
}
