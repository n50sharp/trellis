//go:build linux

// Linux nftables implementation for package fence (docs/spec/01-prd.md E05-S05,
// docs/spec/03-architecture.md section 3.3).
package fence

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"strings"

	"trellis.dev/core/internal/errs"
)

func lookupNFTBin() (string, error) {
	if p, err := exec.LookPath("nft"); err == nil {
		return p, nil
	}
	for _, candidate := range []string{"/usr/sbin/nft", "/sbin/nft", "/usr/bin/nft"} {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate, nil
		}
	}
	return "", errs.New(errs.E_UNAVAILABLE, "fence: nft binary not found")
}

func applyOS(users []UserRange, base int) error {
	nftBin, err := lookupNFTBin()
	if err != nil {
		return err
	}
	script := Render(users, base)
	cmd := exec.Command(nftBin, "-f", "-")
	cmd.Stdin = strings.NewReader(script)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("fence: nft -f -: %w (%s)", err, msg)
	}
	return nil
}

func checkOS(expectedUsers []UserRange, base int, checkUsers bool) (Status, error) {
	nftBin, err := lookupNFTBin()
	if err != nil {
		return Status{TablePresent: false, Reason: err.Error()}, err
	}
	cmd := exec.Command(nftBin, "-j", "list", "table", TableFamily, TableName)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if isNFTNotFound(msg) {
			return Status{
				TablePresent: false,
				Drift:        false,
				Reason:       "table inet trellis not present",
			}, nil
		}
		if msg == "" {
			msg = err.Error()
		}
		return Status{TablePresent: false, Reason: msg}, fmt.Errorf("fence: nft -j list table %s %s: %w (%s)", TableFamily, TableName, err, msg)
	}
	return EvaluateNFTJSON(stdout.Bytes(), expectedUsers, base, checkUsers)
}

func removeOS() error {
	nftBin, err := lookupNFTBin()
	if err != nil {
		return err
	}
	cmd := exec.Command(nftBin, "delete", "table", TableFamily, TableName)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if isNFTNotFound(msg) {
			return nil
		}
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("fence: nft delete table %s %s: %w (%s)", TableFamily, TableName, err, msg)
	}
	return nil
}

func isNFTNotFound(stderr string) bool {
	lower := strings.ToLower(stderr)
	return strings.Contains(lower, "no such file or directory") ||
		strings.Contains(lower, "does not exist")
}

func lookupUserSIDOS(_ string) (string, error) {
	return "", errs.New(errs.E_UNAVAILABLE, "fence: Windows SID lookup is only available on Windows")
}
