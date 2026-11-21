package broker

// Binary resolution for the action digest (architecture K5: resolved binary path + binary hash).

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"runtime"

	"trellis.dev/core/internal/errs"
)

// Resolver maps a validated op and its typed args to the binary that would run and that binary's SHA-256
// ("sha256:<hex>"). Ops the helper performs itself (fs.write_outside) resolve to "builtin:<op>" and "".
type Resolver interface {
	Resolve(op Op, args any) (binary, sha string, err error)
}

// FileResolver resolves typed ops to fixed command paths (Commands) and exec.raw to argv[0], and hashes
// the file. Ops missing from Commands (and fs.write_outside) are builtins of the helper.
type FileResolver struct {
	Commands map[Op]string
}

// DefaultCommands returns the fixed command for each typed op on this OS (plan decision 4). The runner
// (T043) maps the same ops to the same commands; winget lives per user, so pkg.install on Windows is a
// builtin of the helper.
func DefaultCommands() map[Op]string {
	if runtime.GOOS == "windows" {
		return map[Op]string{OpServiceRestart: `C:\Windows\System32\sc.exe`}
	}
	return map[Op]string{OpServiceRestart: "/usr/bin/systemctl", OpPkgInstall: "/usr/bin/apt-get"}
}

// Resolve implements Resolver.
func (r FileResolver) Resolve(op Op, args any) (string, string, error) {
	var bin string
	if a, ok := args.(ExecRawArgs); ok && op == OpExecRaw {
		bin = a.Argv[0]
	} else if c := r.Commands[op]; c != "" && op != OpFSWriteOutside {
		bin = c
	} else {
		return "builtin:" + string(op), "", nil
	}
	sha, err := HashFile(bin)
	if err != nil {
		return "", "", err
	}
	return bin, sha, nil
}

// HashFile returns "sha256:<hex>" of a regular file's content.
func HashFile(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", errs.New(errs.ENotFound, fmt.Sprintf("broker: resolve binary %s: %v", path, err))
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		return "", errs.New(errs.EBadRequest, "broker: binary "+path+" is not a regular file")
	}
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", errs.New(errs.EInternal, fmt.Sprintf("broker: hash %s: %v", path, err))
	}
	return "sha256:" + hex.EncodeToString(h.Sum(nil)), nil
}
