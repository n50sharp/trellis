// Kheira's own copy of Claude Code (v1.5.0 ax2, docs/v1.5.0/README.md). On a Windows system install Claude Code is
// started only from <Program Files>\Trellis\claude, a folder only the system account and administrators can open. The core makes
// the copy itself: it finds the installed Claude Code, copies it in under a temporary name, checks the signature of
// the copy and renames it to claude-<version>.exe. The newest version there is the one that runs, so a claude that is
// running is never touched and an older version never takes over. A user-level install and Linux have no own copy.
//
// The Welcome page (auxiliary/packages/mission/src/welcome/api.ts, ownClaude) picks the program and the PATH by the
// same rule. Change both together.
package claudebridge

import (
	"cmp"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ownSigner is the only signer whose Claude Code Kheira copies.
const ownSigner = "Anthropic, PBC"

// ownCheckEvery is how often Kheira looks for a newer Claude Code once it has a copy.
const ownCheckEvery = 24 * time.Hour

// ownRetryAfter is how long an installed file that was not taken is left alone, unless it changes.
const ownRetryAfter = time.Hour

// ErrNotUsable: Claude Code is installed, but Kheira could not make its own copy of it.
var ErrNotUsable = errors.New("claude: Kheira cannot use the Claude Code on this machine")

type version [3]int

func (v version) String() string { return fmt.Sprintf("%d.%d.%d", v[0], v[1], v[2]) }

func (v version) compare(w version) int { return slices.Compare(v[:], w[:]) }

// own is the folder with Kheira's own copies. The func fields are what differs per system (own_windows.go).
type own struct {
	dir      string
	path     string                             // the PATH claude gets
	find     func() (string, error)             // the installed Claude Code
	version  func(file string) (version, error) // read from the file, never by running it
	signedBy func(file string) (string, error)  // the signer of a valid signature, else an error
	closeDir func(dir string) error             // makes dir, for the system account and administrators only
	log      func(line string)

	mu      sync.Mutex // one check at a time
	refused struct {   // the installed file that was not taken, so it is not copied again for every request
		file string
		at   time.Time
		err  error
	}
}

// ownDir is the folder of the own copies.
func ownDir(programFiles string) string {
	return cmp.Or(programFiles, `C:\Program Files`) + `\Trellis\claude`
}

// ownPath is the PATH claude gets with an own copy: Windows' own folders, which a normal user cannot change.
func ownPath(systemRoot string) string {
	root := cmp.Or(systemRoot, `C:\Windows`)
	return strings.Join([]string{root + `\System32`, root, root + `\System32\Wbem`,
		root + `\System32\WindowsPowerShell\v1.0`, root + `\System32\OpenSSH`}, ";")
}

// nativeProgram is the program behind an installed claude: npm puts a claude.cmd on PATH that starts the claude.exe of
// its package. Any other file is the program itself.
func nativeProgram(found string) string {
	switch strings.ToLower(filepath.Ext(found)) {
	case ".cmd", ".bat":
		exe := filepath.Join(filepath.Dir(found), "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe")
		if _, err := os.Stat(exe); err == nil {
			return exe
		}
	}
	return found
}

var ownName = regexp.MustCompile(`^claude-(\d{1,9})\.(\d{1,9})\.(\d{1,9})\.exe$`)

func (o *own) file(v version) string { return filepath.Join(o.dir, "claude-"+v.String()+".exe") }

// copies lists the versions Kheira has, oldest first.
func (o *own) copies() []version {
	entries, _ := os.ReadDir(o.dir) // no folder yet: no copies
	var have []version
	for _, e := range entries {
		if m := ownName.FindStringSubmatch(e.Name()); m != nil && e.Type().IsRegular() {
			var v version
			for i := range v {
				v[i], _ = strconv.Atoi(m[i+1])
			}
			have = append(have, v)
		}
	}
	slices.SortFunc(have, version.compare)
	return have
}

// command is the claude to start: the newest own copy. When there is none yet it is made now.
func (o *own) command() (string, error) {
	if have := o.copies(); len(have) > 0 {
		return o.file(have[len(have)-1]), nil
	}
	err := o.refresh(time.Now())
	if have := o.copies(); len(have) > 0 {
		return o.file(have[len(have)-1]), nil
	}
	return "", err
}

// refresh takes over the installed Claude Code when it is newer than the newest own copy. Its error says why nothing
// could be taken over; a copy that is there stays in use then.
func (o *own) refresh(now time.Time) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	found, err := o.find()
	if err != nil {
		return fmt.Errorf("%w: %v", ErrNotInstalled, err)
	}
	id := found
	if info, err := os.Stat(found); err == nil {
		id = fmt.Sprint(found, "|", info.Size(), "|", info.ModTime().UnixNano())
	}
	if id == o.refused.file && now.Sub(o.refused.at) < ownRetryAfter {
		return o.refused.err
	}
	took, err := o.take(found)
	if err != nil {
		stays := "Kheira has no copy to use"
		if have := o.copies(); len(have) > 0 {
			stays = "Kheira keeps using its copy of version " + have[len(have)-1].String()
		}
		o.log(fmt.Sprintf("Claude Code at %s was not taken over: %v. %s.", found, err, stays))
		o.refused.file, o.refused.at, o.refused.err = id, now, fmt.Errorf("%w: %v", ErrNotUsable, err)
		return o.refused.err
	}
	if took != (version{}) {
		o.log("Kheira now runs its own copy of Claude Code " + took.String())
	}
	return nil
}

// take copies the program at found into the folder, checks the copy and gives it its name. It returns the zero version
// when what is installed is not newer than the newest copy.
func (o *own) take(found string) (version, error) {
	var none, newest version
	have := o.copies()
	if len(have) > 0 {
		newest = have[len(have)-1]
	}
	if v, err := o.version(found); err == nil && v.compare(newest) <= 0 {
		return none, nil
	}
	if err := o.closeDir(o.dir); err != nil {
		return none, fmt.Errorf("the folder %s could not be prepared: %w", o.dir, err)
	}
	left, _ := filepath.Glob(filepath.Join(o.dir, "new-*.exe")) // a copy that was cut off, by a power cut for example
	for _, f := range left {
		_ = os.Remove(f)
	}
	fresh, err := copyIn(o.dir, found)
	if err != nil {
		return none, fmt.Errorf("it could not be copied: %w", err)
	}
	defer os.Remove(fresh) // nothing is there any more once it has its name
	signer, err := o.signedBy(fresh)
	if err != nil {
		return none, fmt.Errorf("it has no valid signature by %s (%w)", ownSigner, err)
	}
	if signer != ownSigner {
		return none, fmt.Errorf("it is signed by %q, not by %s", signer, ownSigner)
	}
	v, err := o.version(fresh) // of the checked copy: the installed file may have changed since
	if err != nil {
		return none, fmt.Errorf("its version could not be read: %w", err)
	}
	if v.compare(newest) <= 0 {
		return none, nil
	}
	if err := os.Rename(fresh, o.file(v)); err != nil {
		return none, err
	}
	// The version before this one stays: a claude may be about to start from it. Windows refuses to delete a running one.
	for _, old := range have[:max(0, len(have)-1)] {
		_ = os.Remove(o.file(old))
	}
	return v, nil
}

// copyIn copies the plain file at from into dir under a temporary name, written through to the disk.
func copyIn(dir, from string) (name string, err error) {
	in, err := os.Open(from)
	if err != nil {
		return "", err
	}
	defer in.Close()
	if info, err := in.Stat(); err != nil || !info.Mode().IsRegular() {
		return "", errors.Join(err, errors.New("it is not a plain file"))
	}
	out, err := os.CreateTemp(dir, "new-*.exe")
	if err != nil {
		return "", err
	}
	_, err = io.Copy(out, in)
	if err = errors.Join(err, out.Chmod(0o700), out.Sync(), out.Close()); err != nil {
		os.Remove(out.Name())
		return "", err
	}
	return out.Name(), nil
}

// keep checks at once, then on a tick once a day, or on every tick while there is no copy yet. It ends with ticks.
func (o *own) keep(now time.Time, ticks <-chan time.Time) {
	_ = o.refresh(now) // it logs what it did not take
	checked := now
	for now := range ticks {
		if now.Sub(checked) < ownCheckEvery && len(o.copies()) > 0 {
			continue
		}
		checked = now
		_ = o.refresh(now)
	}
}
