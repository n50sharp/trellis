// Spec 013 sprint 14 (T178): `trellisd ctl stage <tar> <sig.json> [--activate]` stages the signed aux bundle that
// the install lines fetch, through release.Manager.Stage and Activate (same manager as runCtlRelease).
package main

import (
	"archive/tar"
	"context"
	"crypto/ed25519"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/install"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/release"
)

// runCtlStage untars <tar> into a temp dir, stages it with <sig.json> and, with --activate, activates it.
func runCtlStage(_ context.Context, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("ctl stage", flag.ContinueOnError)
	fs.SetOutput(stderr)
	defState := accounts.DefaultConfig().StateDir
	var releaseRoot, stateDir, ledgerPath, nodeID, ownerSpec string
	var activate bool
	fs.StringVar(&releaseRoot, "release-root", defaultReleaseRoot(), "aux release root directory")
	fs.StringVar(&stateDir, "state-dir", defState, "core state directory")
	fs.StringVar(&ledgerPath, "ledger", filepath.Join(defState, "ledger.db"), "path to SQLite ledger.db")
	fs.StringVar(&nodeID, "node-id", "n-local", "local node identifier")
	fs.StringVar(&ownerSpec, "owner-keys", "", "owner release keys JSON or path (default the system owner-keys.json)")
	fs.BoolVar(&activate, "activate", false, "activate the staged bundle")
	// flags may follow the two positionals (install lines write `ctl stage a.tar a.sig.json --activate`).
	var pos []string
	for rest := args; ; {
		if err := fs.Parse(rest); err != nil {
			return 2
		}
		if fs.NArg() == 0 {
			break
		}
		pos = append(pos, fs.Arg(0))
		rest = fs.Args()[1:]
	}
	if len(pos) != 2 {
		fmt.Fprintln(stderr, ctlUsageText)
		return 2
	}
	if !flagVisited(fs, "ledger") && flagVisited(fs, "state-dir") {
		ledgerPath = filepath.Join(filepath.Clean(stateDir), "ledger.db")
	}
	if !flagVisited(fs, "release-root") && flagVisited(fs, "state-dir") {
		releaseRoot = filepath.Dir(filepath.Clean(stateDir))
	}
	fail := func(err error) int {
		fmt.Fprintf(stderr, "trellisd ctl stage: %v\n", err)
		return 1
	}
	keys, err := stageOwnerKeys(ownerSpec)
	if err != nil {
		return fail(err)
	}
	ids := make([]string, 0, len(keys))
	for id := range keys {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	sig, err := os.ReadFile(pos[1])
	if err != nil {
		return fail(err)
	}
	tmp, err := os.MkdirTemp("", "trellis-aux-stage-*")
	if err != nil {
		return fail(err)
	}
	defer os.RemoveAll(tmp)
	if err := untarBundle(pos[0], tmp); err != nil {
		return fail(err)
	}
	// One ledger writer only: a second writer beside a running serve reuses serve's next seq and breaks every later
	// serve append (ledger.Writer caches its head). The install lines stage before the core starts; on a running
	// node openCtlLedger refuses with "held by a running trellisd serve; stop trellisd serve before running ctl".
	w, lock, err := openCtlLedger(ledgerPath, nodeID, flagVisited(fs, "node-id"))
	if err != nil {
		return fail(err)
	}
	if lock != nil {
		defer lock.Close()
	}
	if w != nil {
		defer w.Close()
	}
	mgr, err := release.NewManager(release.Config{
		Root: releaseRoot, Ledger: w, Principal: "admin",
		Trust: &envelope.ArtifactTrust{Keys: keys, AllowedSigners: map[string][]string{release.BundleKindAux: ids}},
	})
	if err != nil {
		return fail(err)
	}
	if err := mgr.Stage(tmp, sig); err != nil {
		return fail(err)
	}
	if activate {
		if err := mgr.Activate(); err != nil {
			return fail(err)
		}
	}
	return writeJSONOut(stdout, stderr, "ctl stage", mgr.Status())
}

func stageOwnerKeys(spec string) (map[string]ed25519.PublicKey, error) {
	if spec == "" {
		spec = "/etc/trellis/owner-keys.json"
		if runtime.GOOS == "windows" {
			spec = filepath.Join(os.Getenv("ProgramData"), "Trellis", "config", "owner-keys.json")
		}
		// R33 user mode: no system install, so the installer wrote the keys under the user's config dir.
		if _, err := os.Stat(spec); err != nil {
			e := install.Env{GOOS: runtime.GOOS, LocalAppData: os.Getenv("LOCALAPPDATA"), XDGDataHome: os.Getenv("XDG_DATA_HOME"),
				XDGConfigHome: os.Getenv("XDG_CONFIG_HOME"), XDGRuntimeDir: os.Getenv("XDG_RUNTIME_DIR")}
			e.Home, _ = os.UserHomeDir()
			if l, lerr := install.LayoutFor(install.ModeUser, e); lerr == nil {
				if _, serr := os.Stat(l.OwnerKeysPath); serr == nil {
					spec = l.OwnerKeysPath
				}
			}
		}
	}
	b := []byte(spec)
	if !strings.HasPrefix(strings.TrimSpace(spec), "{") {
		var err error
		if b, err = os.ReadFile(spec); err != nil {
			return nil, fmt.Errorf("read owner keys: %w", err)
		}
	}
	return envelope.ParseOwnerKeys(b)
}

// untarBundle extracts regular files and directories of the tar at src under dst.
func untarBundle(src, dst string) error {
	f, err := os.Open(src)
	if err != nil {
		return err
	}
	defer f.Close()
	tr := tar.NewReader(f)
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		name := filepath.Join(dst, filepath.FromSlash(h.Name))
		if name != filepath.Clean(dst) && !strings.HasPrefix(name, filepath.Clean(dst)+string(filepath.Separator)) {
			return fmt.Errorf("tar entry %q escapes the bundle", h.Name)
		}
		switch h.Typeflag {
		case tar.TypeDir:
			err = os.MkdirAll(name, 0o755)
		case tar.TypeReg:
			if err = os.MkdirAll(filepath.Dir(name), 0o755); err == nil {
				err = writeTarFile(name, tr, h.FileInfo().Mode().Perm()|0o400)
			}
		}
		if err != nil {
			return err
		}
	}
}

func writeTarFile(name string, r io.Reader, mode os.FileMode) error {
	out, err := os.OpenFile(name, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, r)
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	return err
}

// serveReleaseManager is what release.apply needs on a serving node: the aux slots next to the state dir (the parent,
// as ctl stage does with --state-dir) trusting the system owner keys. Built on the first update, not at start.
func serveReleaseManager(stateDir string, w *ledger.Writer) (*release.Manager, []ed25519.PublicKey, error) {
	keys, err := stageOwnerKeys("")
	if err != nil {
		return nil, nil, err
	}
	ids := make([]string, 0, len(keys))
	pubs := make([]ed25519.PublicKey, 0, len(keys))
	for id, k := range keys {
		ids = append(ids, id)
		pubs = append(pubs, k)
	}
	sort.Strings(ids)
	mgr, err := release.NewManager(release.Config{
		Root: filepath.Dir(filepath.Clean(stateDir)), Ledger: w, Principal: "core",
		Trust: &envelope.ArtifactTrust{Keys: keys, AllowedSigners: map[string][]string{release.BundleKindAux: ids}},
	})
	return mgr, pubs, err
}
