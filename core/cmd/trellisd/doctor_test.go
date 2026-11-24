// Tests for trellisd doctor and sandbox-exec dispatch (docs/spec/01-prd.md E05-S05, docs/spec/03-architecture.md section 3.3).
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/fence"
	"trellis.dev/core/internal/sandbox"
)

func TestDoctorCommand(t *testing.T) {
	t.Run("sandbox ok and no agents", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		deps := doctorDeps{
			goos: "linux",
			probeSandbox: func(sandbox.Mode) sandbox.Mechanism {
				return sandbox.Mechanism{Name: sandbox.ModeBwrap, Reason: "bwrap usable"}
			},
			checkFence: func([]fence.UserRange, int, bool) (fence.Status, error) {
				return fence.Status{TablePresent: false, Drift: false}, nil
			},
			listAgents: func(context.Context) ([]accounts.Agent, error) {
				return nil, nil
			},
		}
		code := runDoctorWithDeps(context.Background(), nil, &stdout, &stderr, deps)
		if code != 0 {
			t.Fatalf("code = %d, want 0 (stderr=%q)", code, stderr.String())
		}
		var rep DoctorReport
		if err := json.Unmarshal(stdout.Bytes(), &rep); err != nil {
			t.Fatalf("unmarshal(%q): %v", stdout.String(), err)
		}
		if rep.Sandbox.Mechanism != "bwrap" || rep.Sandbox.Reason != "bwrap usable" {
			t.Fatalf("unexpected sandbox report: %+v", rep.Sandbox)
		}
		if rep.Fence.TablePresent || rep.Fence.Drift {
			t.Fatalf("unexpected fence report: %+v", rep.Fence)
		}
		if len(rep.Checks) != 3 {
			t.Fatalf("expected 3 doctor checks in JSON report, got %+v", rep.Checks)
		}
	})

	t.Run("no sandbox mechanism exits 1", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		deps := doctorDeps{
			goos: "linux",
			probeSandbox: func(sandbox.Mode) sandbox.Mechanism {
				return sandbox.Mechanism{Name: sandbox.ModeNone, Reason: "no bwrap and no landlock"}
			},
			checkFence: func([]fence.UserRange, int, bool) (fence.Status, error) {
				return fence.Status{TablePresent: true, Drift: false}, nil
			},
			listAgents: func(context.Context) ([]accounts.Agent, error) {
				return nil, nil
			},
		}
		code := runDoctorWithDeps(context.Background(), nil, &stdout, &stderr, deps)
		if code != 1 {
			t.Fatalf("code = %d, want 1", code)
		}
		var rep DoctorReport
		if err := json.Unmarshal(stdout.Bytes(), &rep); err != nil {
			t.Fatalf("unmarshal(%q): %v", stdout.String(), err)
		}
		if rep.Sandbox.Mechanism != "none" {
			t.Fatalf("mechanism = %q, want none", rep.Sandbox.Mechanism)
		}
	})

	t.Run("agents exist and fence missing exits 1", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		deps := doctorDeps{
			goos: "linux",
			probeSandbox: func(sandbox.Mode) sandbox.Mechanism {
				return sandbox.Mechanism{Name: sandbox.ModeLandlock, Reason: "landlock ABI v4 active; bwrap blocked"}
			},
			checkFence: func([]fence.UserRange, int, bool) (fence.Status, error) {
				return fence.Status{TablePresent: false, Drift: false}, nil
			},
			listAgents: func(context.Context) ([]accounts.Agent, error) {
				return []accounts.Agent{{Name: "coder", UID: 1001}}, nil
			},
		}
		code := runDoctorWithDeps(context.Background(), nil, &stdout, &stderr, deps)
		if code != 1 {
			t.Fatalf("code = %d, want 1", code)
		}
		var rep DoctorReport
		if err := json.Unmarshal(stdout.Bytes(), &rep); err != nil {
			t.Fatalf("unmarshal(%q): %v", stdout.String(), err)
		}
		if rep.Fence.TablePresent {
			t.Fatalf("expected TablePresent=false")
		}
	})

	t.Run("agents exist and fence present exits 0", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		deps := doctorDeps{
			goos: "linux",
			probeSandbox: func(sandbox.Mode) sandbox.Mechanism {
				return sandbox.Mechanism{Name: sandbox.ModeBwrap, Reason: "bwrap ok"}
			},
			checkFence: func(users []fence.UserRange, base int, hasUsers bool) (fence.Status, error) {
				if !hasUsers || len(users) != 1 || users[0].UID != 1001 || base != 22000 {
					t.Fatalf("unexpected checkFence args: users=%+v base=%d hasUsers=%v", users, base, hasUsers)
				}
				return fence.Status{TablePresent: true, Drift: false}, nil
			},
			listAgents: func(context.Context) ([]accounts.Agent, error) {
				return []accounts.Agent{{Name: "coder", UID: 1001}}, nil
			},
		}
		cfgPath := filepath.Join(t.TempDir(), "sandbox.toml")
		if err := os.WriteFile(cfgPath, []byte("schema_version = 1\n[linux]\nmode = \"auto\"\nloopback_port_base = 22000\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		code := runDoctorWithDeps(context.Background(), []string{"--config", cfgPath}, &stdout, &stderr, deps)
		if code != 0 {
			t.Fatalf("code = %d, want 0 (stderr=%q)", code, stderr.String())
		}
	})

	t.Run("fence check error with agents exits 1", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		deps := doctorDeps{
			goos: "linux",
			probeSandbox: func(sandbox.Mode) sandbox.Mechanism {
				return sandbox.Mechanism{Name: sandbox.ModeBwrap, Reason: "bwrap ok"}
			},
			checkFence: func([]fence.UserRange, int, bool) (fence.Status, error) {
				return fence.Status{}, errors.New("nft failed")
			},
			listAgents: func(context.Context) ([]accounts.Agent, error) {
				return []accounts.Agent{{Name: "coder", UID: 1001}}, nil
			},
		}
		code := runDoctorWithDeps(context.Background(), nil, &stdout, &stderr, deps)
		if code != 1 {
			t.Fatalf("code = %d, want 1", code)
		}
	})

	t.Run("windows sandbox reports honest state and checks WFP with looked-up SIDs", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		deps := doctorDeps{
			goos: "windows",
			listAgents: func(context.Context) ([]accounts.Agent, error) {
				return []accounts.Agent{
					{Name: "writer", OSUser: "trellis-a-writer"},
					{Name: "coder", OSUser: "trellis-a-coder"},
				}, nil
			},
			lookupSID: func(osUser string) (string, error) {
				switch osUser {
				case "trellis-a-coder":
					return "S-1-5-21-1-2-3-1001", nil
				case "trellis-a-writer":
					return "S-1-5-21-1-2-3-1002", nil
				default:
					return "", errors.New("not found")
				}
			},
			checkFence: func(users []fence.UserRange, base int, hasUsers bool) (fence.Status, error) {
				if !hasUsers || len(users) != 2 {
					t.Fatalf("checkFence users=%+v hasUsers=%v", users, hasUsers)
				}
				if users[0].Name != "coder" || users[0].SID != "S-1-5-21-1-2-3-1001" || users[0].Slot != 0 {
					t.Fatalf("users[0] = %+v, want coder slot 0", users[0])
				}
				if users[1].Name != "writer" || users[1].SID != "S-1-5-21-1-2-3-1002" || users[1].Slot != 1 {
					t.Fatalf("users[1] = %+v, want writer slot 1", users[1])
				}
				return fence.Status{TablePresent: true, Drift: false}, nil
			},
		}
		code := runDoctorWithDeps(context.Background(), nil, &stdout, &stderr, deps)
		if code != 0 {
			t.Fatalf("code = %d, want 0 (stderr=%q)", code, stderr.String())
		}
		var rep DoctorReport
		if err := json.Unmarshal(stdout.Bytes(), &rep); err != nil {
			t.Fatalf("unmarshal(%q): %v", stdout.String(), err)
		}
		if !strings.Contains(strings.ToLower(rep.Sandbox.Reason), "wfp") ||
			!strings.Contains(strings.ToLower(rep.Sandbox.Reason), "job") ||
			!strings.Contains(strings.ToLower(rep.Sandbox.Reason), "acl") {
			t.Fatalf("windows sandbox reason %q should mention ACL, Job Object, and WFP", rep.Sandbox.Reason)
		}
		if !rep.Fence.TablePresent || rep.Fence.Drift {
			t.Fatalf("unexpected fence report: %+v", rep.Fence)
		}
	})

	t.Run("windows SID lookup failure exits 1 and never skips user", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		deps := doctorDeps{
			goos: "windows",
			listAgents: func(context.Context) ([]accounts.Agent, error) {
				return []accounts.Agent{{Name: "coder", OSUser: "trellis-a-coder"}}, nil
			},
			lookupSID: func(string) (string, error) {
				return "", errors.New("LookupSID failed")
			},
			checkFence: func([]fence.UserRange, int, bool) (fence.Status, error) {
				t.Fatal("checkFence should not be called when SID lookup fails")
				return fence.Status{}, nil
			},
		}
		code := runDoctorWithDeps(context.Background(), nil, &stdout, &stderr, deps)
		if code != 1 {
			t.Fatalf("code = %d, want 1", code)
		}
		var rep DoctorReport
		if err := json.Unmarshal(stdout.Bytes(), &rep); err != nil {
			t.Fatalf("unmarshal(%q): %v", stdout.String(), err)
		}
		if !strings.Contains(rep.Fence.Reason, "LookupSID failed") {
			t.Fatalf("expected LookupSID failure in Fence.Reason, got %q", rep.Fence.Reason)
		}
	})
}

func TestDoctorCLIRejectsExtraArgs(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := run([]string{"doctor", "extra"}, &stdout, &stderr)
	if code != 2 {
		t.Fatalf("code = %d, want 2", code)
	}
}

func TestSandboxExecCLIValidation(t *testing.T) {
	var stdout, stderr bytes.Buffer
	if code := run([]string{"sandbox-exec"}, &stdout, &stderr); code != 1 {
		t.Fatalf("sandbox-exec without --landlock: code = %d, want 1", code)
	}
}
