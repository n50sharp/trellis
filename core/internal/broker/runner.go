package broker

// ExecRunner: the privileged helper's own copy of the four typed escalation ops (T043; architecture K5;
// specs/005-m1-agent-works-unattended/plan.md design decision 4; stories E05-S06, E05-S07 runner side).
//
// The runner trusts nothing it is handed: it parses the typed args again, re-resolves the binary from its own
// command table, recomputes the action digest, re-verifies the grant against its trust store (and consumes it
// in its own used-grants table when one is set), then runs argv only (no shell) with a fixed environment, a
// timeout and capped output. The per-OS command table is platformCommands (runner_unix.go; the Windows table is
// runner_windows.go).

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"trellis.dev/core/internal/errs"
)

// Runner limits.
const (
	DefaultRunTimeout = 60 * time.Second
	MaxOutputBytes    = 64 << 10 // stdout and stderr cap, each
	// TruncatedMarker is appended to a stream that hit MaxOutputBytes.
	TruncatedMarker = "\n[trellis: output truncated at 65536 bytes]\n"
)

// Command is how the runner performs one op on this OS.
type Command struct {
	// Path is the fixed binary of a typed op. Empty: fs.write_outside is a builtin of the runner and
	// exec.raw runs argv[0] of its args (absolute, no PATH search).
	Path string
	// Argv builds the arguments after the binary from the typed args (fixed flags only). nil for builtins
	// and exec.raw. An error means the op is not available (for example a platform stub).
	Argv func(args any) ([]string, error)
	// Env is added to the fixed environment (platformEnv) for this op only.
	Env []string
	// Timeout caps the run (0 = DefaultRunTimeout).
	Timeout time.Duration
}

// Commands is the per-OS command table of the runner.
type Commands map[Op]Command

// PlatformCommands returns this OS's command table (the one the helper uses).
func PlatformCommands() Commands { return platformCommands() }

// newPlatformRunner returns the Runner used by the privileged helper on this OS.
func newPlatformRunner(trust *TrustStore, nodeID string, deny []string, used *UsedGrants) Runner {
	return platformRunner(trust, nodeID, deny, used)
}

// ExecRunner implements Runner by running the action in this process (the helper).
type ExecRunner struct {
	Trust  *TrustStore
	NodeID string
	// Used, when set, is the runner's own durable single-use table: a replayed grant is refused here too.
	Used *UsedGrants
	// Commands is the command table (nil = PlatformCommands()). Tests inject fakes.
	Commands Commands
	// Env is the fixed environment (nil = platformEnv()). Nothing is inherited from the caller.
	Env []string
	// DenyRoots are directories fs.write_outside refuses to write under (the agents' workspaces and homes:
	// writing there is not an escalation).
	DenyRoots []string
	// Now is the clock (nil = time.Now).
	Now func() time.Time
}

func (r *ExecRunner) now() time.Time {
	if r.Now != nil {
		return r.Now()
	}
	return time.Now()
}

func (r *ExecRunner) commands() Commands {
	if r.Commands != nil {
		return r.Commands
	}
	return platformCommands()
}

// resolve returns the binary and hash the runner would execute for op.
func (c Command) resolve(op Op, typed any) (string, string, error) {
	var bin string
	switch {
	case op == OpExecRaw:
		bin = typed.(ExecRawArgs).Argv[0]
	case c.Path != "" && op != OpFSWriteOutside:
		bin = c.Path
	default:
		return "builtin:" + string(op), "", nil
	}
	sha, err := HashFile(bin)
	return bin, sha, err
}

// Verify re-checks a against the runner's own view: typed args, command table, resolved binary and hash,
// recomputed digest and the grant. It returns the parsed args and the command to run.
func (r *ExecRunner) Verify(g Grant, a Action) (any, Command, error) {
	if r.Trust == nil || r.NodeID == "" {
		return nil, Command{}, errs.New(errs.EUnavailable, "broker runner: no trust store or node id configured")
	}
	typed, err := ParseArgs(a.Op, a.Args)
	if err != nil {
		return nil, Command{}, err
	}
	if err := CheckCwd(a.Cwd); err != nil {
		return nil, Command{}, err
	}
	cmd, ok := r.commands()[a.Op]
	if !ok {
		return nil, Command{}, errs.New(errs.EUnavailable, fmt.Sprintf("broker runner: op %s is not available on %s", a.Op, runtime.GOOS))
	}
	bin, sha, err := cmd.resolve(a.Op, typed)
	if err != nil {
		return nil, Command{}, err
	}
	if bin != a.Binary || sha != a.BinarySHA256 {
		return nil, Command{}, errs.New(errs.EConflict, fmt.Sprintf("broker runner: binary %s (%s) is not the approved %s (%s)", bin, sha, a.Binary, a.BinarySHA256))
	}
	digest, err := Action{Op: a.Op, Binary: bin, BinarySHA256: sha, Args: a.Args, Cwd: a.Cwd}.Digest()
	if err != nil {
		return nil, Command{}, err
	}
	if err := r.Trust.Verify(g, r.NodeID, digest, r.now()); err != nil {
		return nil, Command{}, err
	}
	return typed, cmd, nil
}

// Run implements Runner.
func (r *ExecRunner) Run(ctx context.Context, g Grant, a Action) (Transcript, error) {
	typed, cmd, err := r.Verify(g, a)
	if err != nil {
		return Transcript{ExitCode: -1}, err
	}
	var argv []string
	switch a.Op {
	case OpFSWriteOutside:
		// builtin, no argv
	case OpExecRaw:
		argv = typed.(ExecRawArgs).Argv[1:]
	default:
		if cmd.Argv == nil {
			return Transcript{ExitCode: -1}, errs.New(errs.EUnavailable, "broker runner: no argv for op "+string(a.Op))
		}
		if argv, err = cmd.Argv(typed); err != nil {
			return Transcript{ExitCode: -1}, err
		}
	}
	if r.Used != nil {
		if err := r.Used.Consume(g, r.now()); err != nil {
			return Transcript{ExitCode: -1}, err
		}
	}
	timeout := cmd.Timeout
	if timeout <= 0 {
		timeout = DefaultRunTimeout
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if a.Op == OpFSWriteOutside {
		return r.writeOutside(typed.(FSWriteArgs))
	}
	return r.exec(ctx, a.Binary, argv, a.Cwd, cmd.Env)
}

func osUser() string {
	if u, err := user.Current(); err == nil && u.Username != "" {
		return u.Username
	}
	return fmt.Sprintf("uid:%d", os.Getuid())
}

// capped keeps the first limit (0 = MaxOutputBytes) bytes written and remembers whether more came.
type capped struct {
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func (c *capped) Write(p []byte) (int, error) {
	limit := c.limit
	if limit <= 0 {
		limit = MaxOutputBytes
	}
	if room := limit - c.buf.Len(); room < len(p) {
		c.truncated = true
		if room > 0 {
			c.buf.Write(p[:room])
		}
		return len(p), nil
	}
	return c.buf.Write(p)
}

func (c *capped) bytes() []byte {
	b := append([]byte{}, c.buf.Bytes()...)
	if c.truncated {
		b = append(b, TruncatedMarker...)
	}
	return b
}

// exec runs bin with argv (no shell) and the fixed environment.
func (r *ExecRunner) exec(ctx context.Context, bin string, argv []string, cwd string, extraEnv []string) (Transcript, error) {
	env := r.Env
	if env == nil {
		env = platformEnv()
	}
	c := exec.CommandContext(ctx, bin, argv...)
	c.Env = append(append([]string{}, env...), extraEnv...)
	c.Dir = cwd
	c.Stdin = nil
	var stdout, stderr capped
	c.Stdout, c.Stderr = &stdout, &stderr
	c.WaitDelay = 2 * time.Second
	tr := Transcript{OSUser: osUser(), Exe: bin, ExitCode: -1, Started: time.Now().UTC()}
	err := c.Start()
	if err == nil {
		tr.PID = c.Process.Pid
		err = c.Wait()
	}
	tr.Finished = time.Now().UTC()
	tr.Stdout, tr.Stderr = stdout.bytes(), stderr.bytes()
	if c.ProcessState != nil {
		tr.ExitCode = c.ProcessState.ExitCode()
	}
	if ctx.Err() != nil {
		return tr, errs.New(errs.ETimeout, fmt.Sprintf("broker runner: %s did not finish in time: %v", bin, ctx.Err()))
	}
	var ee *exec.ExitError
	if err != nil && !errors.As(err, &ee) {
		return tr, errs.New(errs.EInternal, fmt.Sprintf("broker runner: run %s: %v", bin, err))
	}
	return tr, nil // a non-zero exit is a result, not a runner error
}

func samePath(a, b string) bool {
	if runtime.GOOS == "windows" {
		return strings.EqualFold(a, b)
	}
	return a == b
}

// under reports whether p is root or inside root (both clean and absolute).
func under(p, root string) bool {
	if samePath(p, root) {
		return true
	}
	rel, err := filepath.Rel(root, p)
	return err == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

// checkNoSymlinks refuses a path any of whose existing components is a symlink (or other reparse point).
func checkNoSymlinks(p string) error {
	cur := p
	for {
		if fi, err := os.Lstat(cur); err == nil && fi.Mode()&os.ModeSymlink != 0 {
			return errs.New(errs.EForbidden, "broker runner: "+cur+" is a symlink; refusing to write through it")
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return nil
		}
		cur = parent
	}
}

// writeOutside is the fs.write_outside builtin: temp file in the target directory (created exclusively,
// mode 0600), fsync, atomic rename over the path.
func (r *ExecRunner) writeOutside(a FSWriteArgs) (Transcript, error) {
	tr := Transcript{OSUser: osUser(), PID: os.Getpid(), Exe: "builtin:" + string(OpFSWriteOutside), ExitCode: -1, Started: time.Now().UTC()}
	fail := func(err error) (Transcript, error) {
		tr.Finished = time.Now().UTC()
		tr.Stderr = []byte(err.Error() + "\n")
		return tr, err
	}
	for _, root := range r.DenyRoots {
		if root != "" && under(a.Path, filepath.Clean(root)) {
			return fail(errs.New(errs.EForbidden, "broker runner: "+a.Path+" is inside an agent workspace or home ("+root+"); that is not an escalation"))
		}
	}
	if err := checkNoSymlinks(a.Path); err != nil {
		return fail(err)
	}
	if fi, err := os.Lstat(a.Path); err == nil && !fi.Mode().IsRegular() {
		return fail(errs.New(errs.EForbidden, "broker runner: "+a.Path+" exists and is not a regular file"))
	}
	dir := filepath.Dir(a.Path)
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(a.Path)+".trellis-*")
	if err != nil {
		return fail(errs.New(errs.EInternal, fmt.Sprintf("broker runner: create temp in %s: %v", dir, err)))
	}
	name := tmp.Name()
	werr := tmp.Chmod(0o600)
	if runtime.GOOS == "windows" {
		werr = nil // Windows ignores the mode; the directory DACL applies
	}
	if werr == nil {
		_, werr = tmp.WriteString(a.Content)
	}
	if werr == nil {
		werr = tmp.Sync()
	}
	if cerr := tmp.Close(); werr == nil {
		werr = cerr
	}
	if werr == nil {
		werr = os.Rename(name, a.Path)
	}
	if werr != nil {
		os.Remove(name)
		return fail(errs.New(errs.EInternal, fmt.Sprintf("broker runner: write %s: %v", a.Path, werr)))
	}
	tr.ExitCode = 0
	tr.Finished = time.Now().UTC()
	tr.Stdout = []byte(fmt.Sprintf("wrote %d bytes to %s\n", len(a.Content), a.Path))
	tr.Stderr = []byte{}
	return tr, nil
}
