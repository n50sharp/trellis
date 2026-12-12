//go:build e2e && privileged

// Privileged end-to-end acceptance suite for spec 009 (sprint 10, mission core): scenarios 1 to 6.
// Implements specs/009-missions/spec.md ("Environment", "Scenarios" 1-6, "Design decisions" 1-11) on the topology
// of e2e008 (docs/e2e008.md): one LXD overlord, two LXD minions, and the host's own tailnet identity as the owner.
//
// Topology comes from environment variables (e2e008 plus spec-009 additions):
//   - TRELLIS_E2E_AUTHKEY_FILE           pending tailnet auth key file (both minions)
//   - TRELLIS_E2E_OVERLORD_AUTHKEY_FILE  overlord-tagged tailnet auth key file (overlord)
//   - TRELLIS_E2E_RELEASE_DIR            output of scripts/release.sh (with linux .deb and get/)
//   - TRELLIS_E2E_IMAGES                 comma-separated LXD images (default: Ubuntu LTS and Debian stable)
//   - TRELLIS_E2E_LXD                    "1" when lxc present (set "0" to disable LXD checks)
//   - TRELLIS_E2E_CHROME_DIR             directory containing pinned chrome-headless-shell linux64 binary + libs
//   - TRELLIS_E2E_APP_ORIGIN             origin of the web test app (set by the orchestrator; the suite names no app)
//   - TRELLIS_E2E_APP_CMD                optional desktop launch command (E16-S08 virtual desktop source)
//   - TRELLIS_E2E_MISSION_FILE           optional mission text + criteria JSON (default testdata/mission.json)
//   - TRELLIS_E2E_OWNER_LOGIN            owner tailnet login for [fleet] owner_login (default: host `tailscale status --json`)
//
// Every container and tailnet node uses the "trellis-test-" hostname prefix and cleans up on teardown.
package e2e009_test

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/release"
)

const (
	e9HostPrefix   = "trellis-test-"
	e9ModelPrimary = "e9-claude"
	e9MinionAgent  = "missioner"
	e9PlannerAgent = "overlord"
	e9CoreAdminEP  = "/run/trellis/core/admin.sock"
	e9CoreAuxEP    = "/run/trellis/core/aux.sock"
	e9AuxEP        = "/run/trellis/aux/aux.sock"
	e9CanvasSock   = "/run/trellis/aux/canvas.sock"
	e9AuxSlotDir   = "/var/lib/trellis/aux/a"
	e9AuxRoot      = "/var/lib/trellis"
	e9StateDir     = "/var/lib/trellis/core"
	e9ChromeDir    = "/opt/trellis/chrome-headless-shell"
	e9ChromeBin    = "/opt/trellis/chrome-headless-shell/chrome-headless-shell"
	e9AuxLog       = "/var/log/trellis/aux.log"
)

type e9Env struct {
	repoRoot        string
	policyDir       string
	auxDir          string
	trellisdExe     string
	bootExe         string
	nodeExe         string
	minionAuthFile  string
	overlordKeyFile string
	releaseDir      string
	images          []string
	chromeDir       string
	chromeBin       string
	chromeSHA256    string
	ownerLogin      string
	appOrigin       string
	appCmd          string
	missionFile     string
}

func resolveE9Env(t *testing.T) e9Env {
	t.Helper()
	repoRoot := findRepoRoot(t)
	archDir := "amd64"
	if runtime.GOARCH == "arm64" {
		archDir = "arm64"
	}
	platDir := runtime.GOOS + "-" + archDir

	var trellisdExe, bootExe string
	var candidates []string
	if v := strings.TrimSpace(os.Getenv("TRELLIS_E2E_BIN_DIR")); v != "" {
		candidates = append(candidates, v)
	}
	candidates = append(candidates, filepath.Join(repoRoot, "bin", platDir))
	for _, dir := range candidates {
		td := filepath.Join(dir, "trellisd"+exeSuffix())
		bt := filepath.Join(dir, "trellis-boot"+exeSuffix())
		if _, err := os.Stat(td); err == nil {
			trellisdExe = td
			if _, berr := os.Stat(bt); berr == nil {
				bootExe = bt
			}
			break
		}
	}
	if trellisdExe == "" {
		coreDir := filepath.Join(repoRoot, "core")
		buildDir := makeTempRoot(t, "trellis-test-e9-bin-")
		trellisdExe = filepath.Join(buildDir, "trellisd"+exeSuffix())
		bootExe = filepath.Join(buildDir, "trellis-boot"+exeSuffix())
		tags := readGoTags(t, repoRoot)
		for _, tgt := range []struct{ out, pkg string }{
			{trellisdExe, "./cmd/trellisd"},
			{bootExe, "./cmd/trellis-boot"},
		} {
			cmd := exec.Command("go", "build", "-tags", tags, "-o", tgt.out, tgt.pkg)
			cmd.Dir = coreDir
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("go build %s: %v\n%s", tgt.pkg, err, string(out))
			}
		}
	}

	nodeExe, err := exec.LookPath("node")
	if err != nil {
		t.Fatalf("node not found in PATH: %v", err)
	}
	if resolved, err := filepath.EvalSymlinks(nodeExe); err == nil {
		nodeExe = resolved
	}

	auxDir := strings.TrimSpace(os.Getenv("TRELLIS_E2E_AUX_DIR"))
	if auxDir == "" {
		auxDir = filepath.Join(repoRoot, "aux")
	}

	minionKey := strings.TrimSpace(os.Getenv("TRELLIS_E2E_AUTHKEY_FILE"))
	overlordKey := strings.TrimSpace(os.Getenv("TRELLIS_E2E_OVERLORD_AUTHKEY_FILE"))
	if minionKey == "" {
		t.Fatalf("TRELLIS_E2E_AUTHKEY_FILE must be set")
	}
	requireNonEmptyFile(t, "TRELLIS_E2E_AUTHKEY_FILE", minionKey)
	if overlordKey == "" {
		t.Fatalf("TRELLIS_E2E_OVERLORD_AUTHKEY_FILE must be set")
	}
	requireNonEmptyFile(t, "TRELLIS_E2E_OVERLORD_AUTHKEY_FILE", overlordKey)

	relDir := strings.TrimSpace(os.Getenv("TRELLIS_E2E_RELEASE_DIR"))
	if relDir == "" {
		t.Fatalf("TRELLIS_E2E_RELEASE_DIR must be set (output of scripts/release.sh)")
	}

	rawChrome := strings.TrimSpace(os.Getenv("TRELLIS_E2E_CHROME_DIR"))
	if rawChrome == "" {
		t.Fatalf("TRELLIS_E2E_CHROME_DIR must be set to the pinned chrome-headless-shell linux64 directory")
	}
	chromeDir, chromeBin, chromeSHA := resolveChromeDir(t, rawChrome)

	appOrigin, err := normalizeOrigin(os.Getenv("TRELLIS_E2E_APP_ORIGIN"))
	if err != nil {
		t.Fatalf("TRELLIS_E2E_APP_ORIGIN: %v", err)
	}

	missionFile := strings.TrimSpace(os.Getenv("TRELLIS_E2E_MISSION_FILE"))
	if missionFile == "" {
		missionFile = filepath.Join(repoRoot, "core", "e2e", "e2e009", "testdata", "mission.json")
	}

	ownerLogin := strings.TrimSpace(os.Getenv("TRELLIS_E2E_OWNER_LOGIN"))
	if ownerLogin == "" {
		ownerLogin = detectHostTailnetLogin(t)
	}

	return e9Env{
		repoRoot:        repoRoot,
		policyDir:       filepath.Join(repoRoot, "policy"),
		auxDir:          auxDir,
		trellisdExe:     trellisdExe,
		bootExe:         bootExe,
		nodeExe:         nodeExe,
		minionAuthFile:  minionKey,
		overlordKeyFile: overlordKey,
		releaseDir:      relDir,
		images:          resolveLXDImages(),
		chromeDir:       chromeDir,
		chromeBin:       chromeBin,
		chromeSHA256:    chromeSHA,
		ownerLogin:      ownerLogin,
		appOrigin:       appOrigin,
		appCmd:          strings.TrimSpace(os.Getenv("TRELLIS_E2E_APP_CMD")),
		missionFile:     missionFile,
	}
}

// normalizeOrigin checks an http(s) origin (scheme://host[:port], no path) and returns it without a trailing slash.
func normalizeOrigin(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", errors.New("must be set to the test app origin (http(s)://host[:port])")
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", err
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("%q is not an http(s) origin", raw)
	}
	if p := strings.TrimRight(u.Path, "/"); p != "" || u.RawQuery != "" {
		return "", fmt.Errorf("%q has a path or query; give the origin only", raw)
	}
	return u.Scheme + "://" + u.Host, nil
}

// originHostPort splits an origin into host and port (default 80/443 by scheme).
func originHostPort(origin string) (string, string) {
	u, err := url.Parse(origin)
	if err != nil {
		return "", ""
	}
	port := u.Port()
	if port == "" {
		port = "80"
		if u.Scheme == "https" {
			port = "443"
		}
	}
	return u.Hostname(), port
}

func testHostname(tag string) string {
	return e9HostPrefix + tag + "-" + randHex(3)
}

// ---------------------------------------------------------------------------------------------------------
// Join argument parsing & redaction

// ---------------------------------------------------------------------------------------------------------
// Aux bundle staging for e2e009 (includes pane, canvas + static/, tools, aux-node, agent-runtime, cli)

func stageAuxBundle009Base(t *testing.T, auxDir, dst, version string, priv ed25519.PrivateKey, nodeExe string) (string, []byte) {
	t.Helper()
	if err := os.MkdirAll(dst, 0o755); err != nil {
		t.Fatal(err)
	}
	auxReal, err := filepath.EvalSymlinks(auxDir)
	if err != nil {
		t.Fatal(err)
	}
	c := &e9DepCopier{t: t, root: dst, packagesDir: filepath.Join(auxReal, "packages"), placed: map[string]string{}, nodeExe: nodeExe}
	for _, pkg := range []string{"aux-node", "agent-runtime", "cli", "scheduler", "checkpoints", "aux-sdk", "fleet", "mission", "pane", "canvas", "tools", "skills", "memory", "context"} {
		src := filepath.Join(auxReal, "packages", pkg)
		dstPkg := filepath.Join(dst, "packages", pkg)
		e9CopyTree(t, filepath.Join(src, "src"), filepath.Join(dstPkg, "src"))
		e9CopyFile(t, filepath.Join(src, "package.json"), filepath.Join(dstPkg, "package.json"), 0o644)
		// Web packages (canvas, mission pages) serve their static/ dir: stage it for any package that has one.
		staticSrc := filepath.Join(src, "static")
		if fi, serr := os.Stat(staticSrc); serr == nil && fi.IsDir() {
			e9CopyTree(t, staticSrc, filepath.Join(dstPkg, "static"))
		}
		c.placeDeps(src, dstPkg)
	}
	// Ensure @trellis/pane, @trellis/canvas, and @trellis/tools are resolvable via node_modules/@trellis/*.
	for _, wsPkg := range []string{"pane", "canvas", "tools", "skills", "memory", "context"} {
		realPkg := filepath.Join(auxReal, "packages", wsPkg)
		loc := filepath.Join(dst, "node_modules", "@trellis", wsPkg)
		if _, ok := c.placed[loc]; !ok {
			c.placed[loc] = realPkg
			e9CopyTree(t, filepath.Join(realPkg, "src"), filepath.Join(loc, "src"))
			e9CopyFile(t, filepath.Join(realPkg, "package.json"), filepath.Join(loc, "package.json"), 0o644)
			if wsPkg == "canvas" {
				staticSrc := filepath.Join(realPkg, "static")
				if fi, serr := os.Stat(staticSrc); serr == nil && fi.IsDir() {
					e9CopyTree(t, staticSrc, filepath.Join(loc, "static"))
				}
			}
			c.workspace = append(c.workspace, loc)
			c.placeDeps(realPkg, loc)
		}
	}
	sort.Strings(c.workspace)
	for _, d := range c.workspace {
		stripSDKTypes(t, d, nodeExe)
	}

	var files []release.ManifestFile
	err = filepath.WalkDir(dst, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() || filepath.Base(p) == release.ManifestFileName {
			return nil
		}
		rel, _ := filepath.Rel(dst, p)
		b, rerr := os.ReadFile(p)
		if rerr != nil {
			return rerr
		}
		sum := sha256.Sum256(b)
		files = append(files, release.ManifestFile{
			Path:   filepath.ToSlash(rel),
			SHA256: "sha256:" + hex.EncodeToString(sum[:]),
			Size:   int64(len(b)),
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
	mBytes, _ := json.MarshalIndent(release.Manifest{V: 1, Kind: release.BundleKindAux, Version: version, Files: files}, "", "  ")
	if err := os.WriteFile(filepath.Join(dst, release.ManifestFileName), mBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	sig, err := envelope.SignArtifact(envelope.ArtifactSig{
		V: envelope.CurrentVersion, Kind: release.BundleKindAux, Name: "trellis-aux",
		Version: version, Expires: time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339),
	}, mBytes, "k1", priv)
	if err != nil {
		t.Fatal(err)
	}
	sigBytes, _ := json.Marshal(sig)
	return dst, sigBytes
}

type e9DepCopier struct {
	t           *testing.T
	root        string
	packagesDir string
	nodeExe     string
	placed      map[string]string
	workspace   []string
}

func (c *e9DepCopier) placeDeps(srcReal, dstPkg string) {
	raw, err := os.ReadFile(filepath.Join(srcReal, "package.json"))
	if err != nil {
		c.t.Fatalf("read %s/package.json: %v", srcReal, err)
	}
	var pj struct {
		Dependencies         map[string]string `json:"dependencies"`
		OptionalDependencies map[string]string `json:"optionalDependencies"`
		PeerDependencies     map[string]string `json:"peerDependencies"`
	}
	_ = json.Unmarshal(raw, &pj)
	type dep struct {
		name     string
		required bool
	}
	var deps []dep
	for n := range pj.Dependencies {
		deps = append(deps, dep{n, true})
	}
	for n := range pj.OptionalDependencies {
		if _, dup := pj.Dependencies[n]; !dup {
			deps = append(deps, dep{n, false})
		}
	}
	for n := range pj.PeerDependencies {
		if _, dup := pj.Dependencies[n]; !dup {
			deps = append(deps, dep{n, false})
		}
	}
	sort.Slice(deps, func(i, j int) bool { return deps[i].name < deps[j].name })
	for _, d := range deps {
		real, ok := resolveNodeModuleFrom(srcReal, d.name)
		if !ok {
			if d.required {
				c.t.Fatalf("dependency %s of %s not installed (run pnpm install)", d.name, srcReal)
			}
			continue
		}
		c.place(d.name, real, dstPkg)
	}
}

func (c *e9DepCopier) place(name, real, fromDst string) {
	loc := ""
	for dir := fromDst; ; dir = filepath.Dir(dir) {
		if filepath.Base(dir) != "node_modules" {
			cand := filepath.Join(dir, "node_modules", filepath.FromSlash(name))
			if r, ok := c.placed[cand]; ok {
				if r == real {
					return
				}
				loc = filepath.Join(fromDst, "node_modules", filepath.FromSlash(name))
				break
			}
		}
		if dir == c.root || filepath.Dir(dir) == dir {
			break
		}
	}
	if loc == "" {
		loc = filepath.Join(c.root, "node_modules", filepath.FromSlash(name))
	}
	c.placed[loc] = real
	if rel, err := filepath.Rel(c.packagesDir, real); err == nil && !strings.HasPrefix(rel, "..") {
		e9CopyTree(c.t, filepath.Join(real, "src"), filepath.Join(loc, "src"))
		e9CopyFile(c.t, filepath.Join(real, "package.json"), filepath.Join(loc, "package.json"), 0o644)
		if filepath.Base(real) == "canvas" {
			staticSrc := filepath.Join(real, "static")
			if fi, serr := os.Stat(staticSrc); serr == nil && fi.IsDir() {
				e9CopyTree(c.t, staticSrc, filepath.Join(loc, "static"))
			}
		}
		c.workspace = append(c.workspace, loc)
	} else {
		_ = filepath.WalkDir(real, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() {
				if p != real && (d.Name() == "node_modules" || d.Name() == ".bin") {
					return filepath.SkipDir
				}
				return nil
			}
			if strings.HasSuffix(d.Name(), ".ts") || strings.HasSuffix(d.Name(), ".mts") || strings.HasSuffix(d.Name(), ".map") {
				return nil
			}
			if fi, serr := os.Stat(p); serr != nil || !fi.Mode().IsRegular() {
				return nil
			}
			rel, _ := filepath.Rel(real, p)
			e9CopyFile(c.t, p, filepath.Join(loc, rel), 0o644)
			return nil
		})
	}
	c.placeDeps(real, loc)
}

func e9CopyTree(t *testing.T, src, dst string) {
	t.Helper()
	err := filepath.WalkDir(src, func(p string, d fs.DirEntry, werr error) error {
		if werr != nil {
			return werr
		}
		rel, _ := filepath.Rel(src, p)
		target := filepath.Join(dst, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		fi, serr := os.Stat(p)
		if serr != nil || !fi.Mode().IsRegular() {
			return nil
		}
		e9CopyFile(t, p, target, 0o644)
		return nil
	})
	if err != nil {
		t.Fatalf("copy tree %s -> %s: %v", src, dst, err)
	}
}

func e9CopyFile(t *testing.T, src, dst string, mode fs.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		t.Fatal(err)
	}
	in, err := os.Open(src)
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		t.Fatal(err)
	}
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
}

// ---------------------------------------------------------------------------------------------------------
// Binary frame stream parser ([u32 BE headerLen][JSON header][body]) for /canvas/<node>/<pane>/stream

func (r *e9Rig) boxLedgerAll(t *testing.T, box *lxdBox) []api.EventRecord {
	t.Helper()
	var out []api.EventRecord
	from := int64(1)
	for {
		raw, err := callBoxRPC(box, e9CoreAdminEP, true, "ledger.read", map[string]any{"from_seq": from, "limit": 500})
		if err != nil {
			t.Fatalf("%s ledger.read: %v", box.Name, err)
		}
		var res api.LedgerReadResult
		if err := json.Unmarshal(raw, &res); err != nil {
			t.Fatalf("decode ledger.read: %v", err)
		}
		out = append(out, res.Events...)
		if len(res.Events) < 500 {
			return out
		}
		from = res.Events[len(res.Events)-1].Seq + 1
	}
}

// boxLedgerImported reads every event a box imported by replication (filter.imported, from_seq = import_seq).
// Since the replication change ledger.read returns a node's own events only; minion events reach the
// overlord as imported events (specs/012-trust-modes/plan.md D6, ledger/import.go).
func (r *e9Rig) boxLedgerImported(t *testing.T, box *lxdBox) []api.EventRecord {
	t.Helper()
	var out []api.EventRecord
	from := int64(1)
	for {
		raw, err := callBoxRPC(box, e9CoreAdminEP, true, "ledger.read", map[string]any{"from_seq": from, "limit": 500, "filter": map[string]any{"imported": true}})
		if err != nil {
			t.Fatalf("%s ledger.read imported: %v", box.Name, err)
		}
		var res api.LedgerReadResult
		if err := json.Unmarshal(raw, &res); err != nil {
			t.Fatalf("decode ledger.read imported: %v", err)
		}
		out = append(out, res.Events...)
		if len(res.Events) < 500 || res.Events[len(res.Events)-1].ImportSeq == 0 {
			return out
		}
		from = res.Events[len(res.Events)-1].ImportSeq + 1
	}
}

func (r *e9Rig) canvasURL(path string) string {
	return "http://" + net.JoinHostPort(r.ovAddr, fleetd.PortFrontDoor) + path
}
