// Tests for trellisd doctor and sandbox-exec dispatch (docs/spec/01-prd.md E05-S05, docs/spec/03-architecture.md section 3.3).
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/fence"
	"trellis.dev/core/internal/sandbox"
)

func TestDoctorCommand(t *testing.T) {
	t.Run("sandbox ok and no agents", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		deps := doctorDeps{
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
	})

	t.Run("no sandbox mechanism exits 1", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		deps := doctorDeps{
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
