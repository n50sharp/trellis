//go:build e2e && privileged

// Privileged end-to-end acceptance suite for spec 008 (sprint 8, app control slice): scenarios 1 to 8.
// Implements specs/008-app-control-slice/spec.md ("Environment", "Scenarios" 1-8, "Design decisions" 1-11)
// and docs/spec/05-design.md (sections 10.1-10.7).
//
// Topology comes from environment variables (same as e2e007 plus spec-008 additions):
//   - TRELLIS_E2E_AUTHKEY_FILE           pending tailnet auth key file (minion)
//   - TRELLIS_E2E_OVERLORD_AUTHKEY_FILE  overlord-tagged tailnet auth key file (overlord)
//   - TRELLIS_E2E_RELEASE_DIR            output of scripts/release.sh (with linux .deb and get/)
//   - TRELLIS_E2E_IMAGES                 comma-separated LXD images (default: Ubuntu LTS and Debian stable)
//   - TRELLIS_E2E_LXD                    "1" when lxc present (set "0" to disable LXD checks)
//   - TRELLIS_E2E_CHROME_DIR             directory containing pinned chrome-headless-shell linux64 binary + libs
//   - TRELLIS_E2E_APP_IMAGE              LXD image for the shop test app container (default: first image in TRELLIS_E2E_IMAGES)
//   - TRELLIS_E2E_OWNER_LOGIN            owner tailnet login for [fleet] owner_login (default: host `tailscale status --json`)
//
// Every container and tailnet node uses the "trellis-test-" hostname prefix and cleans up on teardown.
package e2e008_test

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/release"
	"trellis.dev/core/internal/tailnet"
)

const (
	e8HostPrefix   = "trellis-test-"
	e8ModelPrimary = "e8-claude"
	e8AgentName    = "shopper"
	e8CoreAdminEP  = "/run/trellis/core/admin.sock"
	e8CoreAuxEP    = "/run/trellis/core/aux.sock"
	e8AuxEP        = "/run/trellis/aux/aux.sock"
	e8CanvasSock   = "/run/trellis/aux/canvas.sock"
	e8AuxSlotDir   = "/var/lib/trellis/aux/a"
	e8AuxRoot      = "/var/lib/trellis"
	e8StateDir     = "/var/lib/trellis/core"
	e8ChromeDir    = "/opt/trellis/chrome-headless-shell"
	e8ChromeBin    = "/opt/trellis/chrome-headless-shell/chrome-headless-shell"
	e8ShopDir      = "/opt/trellis/shop"
	e8ShopLogA     = "/var/log/trellis-shop/app-a.jsonl"
	e8ShopLogB     = "/var/log/trellis-shop/app-b.jsonl"
	e8AuxLog       = "/var/log/trellis/aux.log"
)

type e8Env struct {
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
	appImage        string
	chromeDir       string
	chromeBin       string
	chromeSHA256    string
	ownerLogin      string
}

func resolveE8Env(t *testing.T) e8Env {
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
		buildDir := makeTempRoot(t, "trellis-test-e8-bin-")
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

	images := resolveLXDImages()
	appImg := strings.TrimSpace(os.Getenv("TRELLIS_E2E_APP_IMAGE"))
	if appImg == "" && len(images) > 0 {
		appImg = images[0]
	}

	rawChrome := strings.TrimSpace(os.Getenv("TRELLIS_E2E_CHROME_DIR"))
	if rawChrome == "" {
		t.Fatalf("TRELLIS_E2E_CHROME_DIR must be set to the pinned chrome-headless-shell linux64 directory")
	}
	chromeDir, chromeBin, chromeSHA := resolveChromeDir(t, rawChrome)

	ownerLogin := strings.TrimSpace(os.Getenv("TRELLIS_E2E_OWNER_LOGIN"))
	if ownerLogin == "" {
		ownerLogin = detectHostTailnetLogin(t)
	}

	return e8Env{
		repoRoot:        repoRoot,
		policyDir:       filepath.Join(repoRoot, "policy"),
		auxDir:          auxDir,
		trellisdExe:     trellisdExe,
		bootExe:         bootExe,
		nodeExe:         nodeExe,
		minionAuthFile:  minionKey,
		overlordKeyFile: overlordKey,
		releaseDir:      relDir,
		images:          images,
		appImage:        appImg,
		chromeDir:       chromeDir,
		chromeBin:       chromeBin,
		chromeSHA256:    chromeSHA,
		ownerLogin:      ownerLogin,
	}
}

func resolveChromeDir(t *testing.T, dir string) (resolvedDir, binPath, sha string) {
	t.Helper()
	candidates := []string{
		dir,
		filepath.Join(dir, "chrome-headless-shell-linux64"),
	}
	for _, c := range candidates {
		b := filepath.Join(c, "chrome-headless-shell")
		if fi, err := os.Stat(b); err == nil && fi.Mode().IsRegular() {
			sum, err := sha256FileHex(b)
			if err != nil {
				t.Fatalf("hash %s: %v", b, err)
			}
			return c, b, sum
		}
	}
	t.Fatalf("chrome-headless-shell binary not found in %s", dir)
	return "", "", ""
}

func sha256FileHex(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func detectHostTailnetLogin(t *testing.T) string {
	t.Helper()
	out, err := exec.Command("tailscale", "status", "--json").Output()
	if err != nil {
		t.Fatalf("tailscale status --json failed (set TRELLIS_E2E_OWNER_LOGIN): %v", err)
	}
	var st struct {
		Self *struct {
			UserID json.Number `json:"UserID"`
		} `json:"Self"`
		User map[string]struct {
			LoginName string `json:"LoginName"`
		} `json:"User"`
	}
	if err := json.Unmarshal(out, &st); err != nil || st.Self == nil {
		t.Fatalf("parse tailscale status --json: %v", err)
	}
	u := st.User[st.Self.UserID.String()]
	if strings.TrimSpace(u.LoginName) == "" {
		t.Fatalf("host tailscale status has empty Self login (set TRELLIS_E2E_OWNER_LOGIN)")
	}
	return strings.TrimSpace(u.LoginName)
}

func readGoTags(t *testing.T, repoRoot string) string {
	t.Helper()
	out, err := exec.Command("bash", filepath.Join(repoRoot, "scripts", "go-tags.sh")).Output()
	if err != nil {
		return "ts_omit_peerapiserver"
	}
	return strings.TrimSpace(string(out))
}

func resolveLXDImages() []string {
	if raw := strings.TrimSpace(os.Getenv("TRELLIS_E2E_IMAGES")); raw != "" {
		var out []string
		for _, p := range strings.Split(raw, ",") {
			if s := strings.TrimSpace(p); s != "" {
				out = append(out, s)
			}
		}
		if len(out) > 0 {
			return out
		}
	}
	return defaultLXDImages()
}

func requireNonEmptyFile(t *testing.T, name, path string) {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%s (%s): %v", name, path, err)
	}
	if len(strings.TrimSpace(string(b))) == 0 {
		t.Fatalf("%s (%s) is empty", name, path)
	}
}

func findRepoRoot(t *testing.T) string {
	t.Helper()
	if r := strings.TrimSpace(os.Getenv("TRELLIS_E2E_REPO_ROOT")); r != "" {
		return r
	}
	dir, err := os.Getwd()
	if err != nil {
		t.Fatalf("Getwd: %v", err)
	}
	for i := 0; i < 8; i++ {
		if _, err := os.Stat(filepath.Join(dir, "policy", "default.cedar")); err == nil {
			if _, err := os.Stat(filepath.Join(dir, "schema", "v1", "core-api.json")); err == nil {
				return dir
			}
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	t.Fatalf("could not find repo root from cwd")
	return ""
}

func randHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func testHostname(tag string) string {
	return e8HostPrefix + tag + "-" + randHex(3)
}

// ---------------------------------------------------------------------------------------------------------
// Join argument parsing & redaction

type parsedJoinArg struct {
	V               int    `json:"v"`
	GetURL          string `json:"get_url"`
	OverlordHost    string `json:"overlord_host"`
	OverlordNodeKey string `json:"overlord_node_key"`
	RealmID         string `json:"realm_id"`
	RealmPub        string `json:"realm_pub"`
	Epoch           int64  `json:"epoch"`
	SumsSHA256      string `json:"sums_sha256"`
	Invite          string `json:"invite"`
	AuthKey         string `json:"authkey"`
	OS              string `json:"os"`
}

var joinArgTokenRE = regexp.MustCompile(`t7\.[A-Za-z0-9_-]+`)

func extractJoinArg(line string) (string, parsedJoinArg, error) {
	m := joinArgTokenRE.FindString(line)
	if m == "" {
		return "", parsedJoinArg{}, fmt.Errorf("no t7.<base64url> join argument found")
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(m, "t7."))
	if err != nil {
		return "", parsedJoinArg{}, fmt.Errorf("decode join arg: %w", err)
	}
	var j parsedJoinArg
	if err := json.Unmarshal(raw, &j); err != nil {
		return "", parsedJoinArg{}, fmt.Errorf("unmarshal join arg: %w", err)
	}
	return m, j, nil
}

func redactInstallLine(line string) string {
	return joinArgTokenRE.ReplaceAllString(line, "t7.<REDACTED>")
}

func parseGetURLHostPort(getURL string) (host, port string, err error) {
	u, err := url.Parse(strings.TrimSpace(getURL))
	if err != nil {
		return "", "", err
	}
	host = u.Hostname()
	port = u.Port()
	if port == "" {
		if u.Scheme == "https" {
			port = "443"
		} else {
			port = fleetd.PortFrontDoor
		}
	}
	if host == "" {
		return "", "", fmt.Errorf("empty host in get_url %q", getURL)
	}
	return host, port, nil
}

// ---------------------------------------------------------------------------------------------------------
// Aux bundle staging for e2e008 (includes pane, canvas + static/, tools, aux-node, agent-runtime, cli)

func stageAuxBundle008(t *testing.T, auxDir, dst, version string, priv ed25519.PrivateKey, nodeExe string) (string, []byte) {
	t.Helper()
	if err := os.MkdirAll(dst, 0o755); err != nil {
		t.Fatal(err)
	}
	auxReal, err := filepath.EvalSymlinks(auxDir)
	if err != nil {
		t.Fatal(err)
	}
	c := &e8DepCopier{t: t, root: dst, packagesDir: filepath.Join(auxReal, "packages"), placed: map[string]string{}, nodeExe: nodeExe}
	for _, pkg := range []string{"aux-node", "agent-runtime", "cli", "scheduler", "checkpoints", "aux-sdk", "fleet", "mission", "pane", "canvas", "tools", "skills", "memory", "context"} {
		src := filepath.Join(auxReal, "packages", pkg)
		dstPkg := filepath.Join(dst, "packages", pkg)
		e8CopyTree(t, filepath.Join(src, "src"), filepath.Join(dstPkg, "src"))
		e8CopyFile(t, filepath.Join(src, "package.json"), filepath.Join(dstPkg, "package.json"), 0o644)
		// Web packages (canvas, mission pages) serve their static/ dir: stage it for any package that has one.
		staticSrc := filepath.Join(src, "static")
		if fi, serr := os.Stat(staticSrc); serr == nil && fi.IsDir() {
			e8CopyTree(t, staticSrc, filepath.Join(dstPkg, "static"))
		}
		c.placeDeps(src, dstPkg)
	}
	// Ensure @trellis/pane, @trellis/canvas, and @trellis/tools are resolvable via node_modules/@trellis/*.
	for _, wsPkg := range []string{"pane", "canvas", "tools", "skills", "memory", "context"} {
		realPkg := filepath.Join(auxReal, "packages", wsPkg)
		loc := filepath.Join(dst, "node_modules", "@trellis", wsPkg)
		if _, ok := c.placed[loc]; !ok {
			c.placed[loc] = realPkg
			e8CopyTree(t, filepath.Join(realPkg, "src"), filepath.Join(loc, "src"))
			e8CopyFile(t, filepath.Join(realPkg, "package.json"), filepath.Join(loc, "package.json"), 0o644)
			if wsPkg == "canvas" {
				staticSrc := filepath.Join(realPkg, "static")
				if fi, serr := os.Stat(staticSrc); serr == nil && fi.IsDir() {
					e8CopyTree(t, staticSrc, filepath.Join(loc, "static"))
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

type e8DepCopier struct {
	t           *testing.T
	root        string
	packagesDir string
	nodeExe     string
	placed      map[string]string
	workspace   []string
}

func resolveNodeModuleFrom(dir, name string) (string, bool) {
	for {
		if filepath.Base(dir) != "node_modules" {
			cand := filepath.Join(dir, "node_modules", filepath.FromSlash(name))
			if fi, err := os.Stat(cand); err == nil && fi.IsDir() {
				if real, err := filepath.EvalSymlinks(cand); err == nil {
					return real, true
				}
			}
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", false
		}
		dir = parent
	}
}

func (c *e8DepCopier) placeDeps(srcReal, dstPkg string) {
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

func (c *e8DepCopier) place(name, real, fromDst string) {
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
		e8CopyTree(c.t, filepath.Join(real, "src"), filepath.Join(loc, "src"))
		e8CopyFile(c.t, filepath.Join(real, "package.json"), filepath.Join(loc, "package.json"), 0o644)
		if filepath.Base(real) == "canvas" {
			staticSrc := filepath.Join(real, "static")
			if fi, serr := os.Stat(staticSrc); serr == nil && fi.IsDir() {
				e8CopyTree(c.t, staticSrc, filepath.Join(loc, "static"))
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
			e8CopyFile(c.t, p, filepath.Join(loc, rel), 0o644)
			return nil
		})
	}
	c.placeDeps(real, loc)
}

func e8CopyTree(t *testing.T, src, dst string) {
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
		e8CopyFile(t, p, target, 0o644)
		return nil
	})
	if err != nil {
		t.Fatalf("copy tree %s -> %s: %v", src, dst, err)
	}
}

func e8CopyFile(t *testing.T, src, dst string, mode fs.FileMode) {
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

func stripSDKTypes(t *testing.T, sdkDir, nodeExe string) {
	t.Helper()
	script := `
const fs = require("node:fs"), path = require("node:path"), { stripTypeScriptTypes } = require("node:module");
const dir = process.argv[1];
const re = /((?:from|import)\s*\(?\s*["'])(\.{1,2}\/[^"']+)\.ts(["'])/g;
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!e.name.endsWith(".ts")) continue;
    if (e.name.endsWith(".test.ts") || e.name.endsWith(".d.ts")) { fs.rmSync(p); continue; }
    const js = stripTypeScriptTypes(fs.readFileSync(p, "utf8"), { mode: "strip" }).replace(re, "$1$2.js$3");
    fs.writeFileSync(p.slice(0, -3) + ".js", js);
    fs.rmSync(p);
  }
};
walk(path.join(dir, "src"));
const pj = path.join(dir, "package.json");
fs.writeFileSync(pj, fs.readFileSync(pj, "utf8").replace(/(\.\/src\/[^"']*?)\.ts(["'])/g, "$1.js$2"));
`
	if out, err := exec.Command(nodeExe, "-e", script, sdkDir).CombinedOutput(); err != nil {
		t.Fatalf("stripSDKTypes: %v\n%s", err, out)
	}
}

// ---------------------------------------------------------------------------------------------------------
// Binary frame stream parser ([u32 BE headerLen][JSON header][body]) for /canvas/<node>/<pane>/stream

type canvasStreamItem struct {
	Header     map[string]any
	Body       []byte
	ReceivedAt time.Time
}

type canvasStreamReader struct {
	br  *bufio.Reader
	buf bytes.Buffer
}

func newCanvasStreamReader(r io.Reader) *canvasStreamReader {
	return &canvasStreamReader{br: bufio.NewReaderSize(r, 128*1024)}
}

func (sr *canvasStreamReader) next() (canvasStreamItem, error) {
	var lenBuf [4]byte
	if _, err := io.ReadFull(sr.br, lenBuf[:]); err != nil {
		return canvasStreamItem{}, err
	}
	hdrLen := binary.BigEndian.Uint32(lenBuf[:])
	if hdrLen == 0 || hdrLen > 64*1024 {
		return canvasStreamItem{}, fmt.Errorf("invalid stream header length %d", hdrLen)
	}
	hdrBytes := make([]byte, hdrLen)
	if _, err := io.ReadFull(sr.br, hdrBytes); err != nil {
		return canvasStreamItem{}, err
	}
	var hdr map[string]any
	if err := json.Unmarshal(hdrBytes, &hdr); err != nil {
		return canvasStreamItem{}, fmt.Errorf("unmarshal stream header: %w", err)
	}
	var bodyLen int
	if bl, ok := hdr["body_len"].(float64); ok && bl > 0 {
		bodyLen = int(bl)
	}
	if bodyLen > 512*1024 {
		return canvasStreamItem{}, fmt.Errorf("stream body_len %d exceeds 512 KiB", bodyLen)
	}
	body := make([]byte, bodyLen)
	if bodyLen > 0 {
		if _, err := io.ReadFull(sr.br, body); err != nil {
			return canvasStreamItem{}, err
		}
	}
	return canvasStreamItem{Header: hdr, Body: body, ReceivedAt: time.Now().UTC()}, nil
}

// ---------------------------------------------------------------------------------------------------------
// Scenario 4 FPS + frame age metrics & docs/e2e008-linux.txt writer

type streamPerfStats struct {
	Frames      int
	Duration    time.Duration
	OverallFPS  float64
	MedianFPS   float64
	MedianAgeMS float64
	P95AgeMS    float64
	MaxAgeMS    float64
}

func computeStreamPerfStats(received []time.Time, agesMS []float64, totalDur time.Duration) streamPerfStats {
	st := streamPerfStats{
		Frames:   len(received),
		Duration: totalDur,
	}
	if totalDur > 0 {
		st.OverallFPS = float64(len(received)) / totalDur.Seconds()
	}
	if len(received) > 0 && totalDur >= time.Second {
		start := received[0]
		nBuckets := int(totalDur / time.Second)
		if nBuckets < 1 {
			nBuckets = 1
		}
		buckets := make([]float64, nBuckets)
		for _, rt := range received {
			idx := int(rt.Sub(start) / time.Second)
			if idx >= 0 && idx < nBuckets {
				buckets[idx]++
			}
		}
		st.MedianFPS = medianFloat64(buckets)
	} else {
		st.MedianFPS = st.OverallFPS
	}
	if len(agesMS) > 0 {
		sorted := append([]float64(nil), agesMS...)
		sort.Float64s(sorted)
		st.MedianAgeMS = medianFloat64(sorted)
		p95Idx := (len(sorted) * 95) / 100
		if p95Idx >= len(sorted) {
			p95Idx = len(sorted) - 1
		}
		st.P95AgeMS = sorted[p95Idx]
		st.MaxAgeMS = sorted[len(sorted)-1]
	}
	return st
}

func medianFloat64(vals []float64) float64 {
	if len(vals) == 0 {
		return 0
	}
	cp := append([]float64(nil), vals...)
	sort.Float64s(cp)
	mid := len(cp) / 2
	if len(cp)%2 == 1 {
		return cp[mid]
	}
	return (cp[mid-1] + cp[mid]) / 2
}

func appendScenario4Metrics(path string, st streamPerfStats) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	line := fmt.Sprintf("scenario4: frames=%d duration_s=%.2f median_fps=%.2f overall_fps=%.2f median_age_ms=%.1f p95_age_ms=%.1f max_age_ms=%.1f\n",
		st.Frames, st.Duration.Seconds(), st.MedianFPS, st.OverallFPS, st.MedianAgeMS, st.P95AgeMS, st.MaxAgeMS)
	_, err = f.WriteString(line)
	return err
}

// ---------------------------------------------------------------------------------------------------------
// LXD topology rig for Scenarios 1-8

type e8Rig struct {
	t           *testing.T
	env         e8Env
	root        string
	ov          *lxdBox
	mn          *lxdBox
	app         *lxdBox
	ovNodeID    string
	ovAddr      string
	ovHost      string
	mnNodeID    string
	mnHost      string
	appIP       string
	appOriginA  string
	appOriginB  string
	bridgeIP    string
	upstream    *fakeUpstream
	ownerClient *http.Client
	agent       string
}

func setupE8Rig(t *testing.T) *e8Rig {
	t.Helper()
	requirePrivileged(t)
	if !lxdEnabled() {
		t.Skip("e2e008 requires LXD (lxc)")
	}
	env := resolveE8Env(t)
	if len(env.images) == 0 {
		t.Fatal("no LXD images configured in TRELLIS_E2E_IMAGES")
	}
	root := makeTempRoot(t, "trellis-test-e8-")
	bridgeIP := lxdBridgeIPv4(t)
	upstream := startFakeUpstream(t, bridgeIP, func(_ *upstreamRequest, _ int) upstreamReply {
		return upstreamReply{Text: []string{"ok"}}
	})

	// Stage release dir + aux bundle once on the host.
	auxStage := filepath.Join(root, "aux-stage")
	priv := mustGenKey(t)
	pub := priv.Public().(ed25519.PublicKey)
	bundleDir, sig := stageAuxBundle008(t, env.auxDir, auxStage, "8.0.0", priv, env.nodeExe)
	relRoot := filepath.Join(root, "rel-stage")
	if err := os.MkdirAll(filepath.Join(relRoot, "core"), 0o755); err != nil {
		t.Fatal(err)
	}
	// The release manager writes every stage/activate decision to the ledger (same as e2e005).
	hostLedger, err := ledger.Open(filepath.Join(root, "host-ledger.db"), "host-e8")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	t.Cleanup(func() { _ = hostLedger.Close() })
	rmgr, err := release.NewManager(release.Config{
		Root: relRoot, Ledger: hostLedger, Principal: "admin",
		PinnedKey: pub, PinnedKeyID: "k1", ProbationDuration: time.Millisecond,
	})
	if err != nil {
		t.Fatalf("release.NewManager: %v", err)
	}
	if err := rmgr.Stage(bundleDir, sig); err != nil {
		t.Fatalf("release.Stage: %v", err)
	}
	if err := rmgr.Activate(); err != nil {
		t.Fatalf("release.Activate: %v", err)
	}
	time.Sleep(5 * time.Millisecond)
	_ = rmgr.Healthy()
	auxSlotLocal, err := rmgr.SlotDir(release.SlotA)
	if err != nil {
		t.Fatal(err)
	}
	auxStateJSON, err := os.ReadFile(filepath.Join(relRoot, "aux", "state.json"))
	if err != nil {
		t.Fatal(err)
	}

	ovName := testHostname("e8-ov")
	mnName := testHostname("e8-mn")
	appName := testHostname("e8-app")

	// Launch all three LXD containers concurrently.
	var (
		ov, mn, app *lxdBox
		wg          sync.WaitGroup
	)
	wg.Add(3)
	go func() { defer wg.Done(); ov = launchLXDBox(t, env.images[0], ovName, false) }()
	go func() { defer wg.Done(); mn = launchLXDBox(t, env.images[0], mnName, true) }()
	go func() { defer wg.Done(); app = launchLXDBox(t, env.appImage, appName, false) }()
	wg.Wait()

	rig := &e8Rig{
		t:           t,
		env:         env,
		root:        root,
		ov:          ov,
		mn:          mn,
		app:         app,
		ovHost:      ovName,
		mnHost:      mnName,
		bridgeIP:    bridgeIP,
		upstream:    upstream,
		ownerClient: &http.Client{Timeout: 30 * time.Second},
		agent:       e8AgentName,
	}

	// Setup shop app container and overlord + minion prerequisites concurrently.
	var prepWg sync.WaitGroup
	prepWg.Add(3)
	go func() {
		defer prepWg.Done()
		rig.setupShopApp(t)
	}()
	go func() {
		defer prepWg.Done()
		rig.setupOverlord(t, auxSlotLocal, auxStateJSON)
	}()
	go func() {
		defer prepWg.Done()
		rig.prepareMinionBase(t, auxSlotLocal, auxStateJSON)
	}()
	prepWg.Wait()

	// Join minion to overlord via sprint-7 pasted install line and start minion aux + agent.
	rig.joinAndStartMinion(t)

	t.Cleanup(func() {
		logoutContainerTSNet(t, mn, root, e8StateDir, mnName)
		logoutContainerTSNet(t, ov, root, e8StateDir, ovName)
	})
	// Registered last so it runs first: on a failed scenario keep the nodes' logs and process table in
	// docs/e2e008-diag/ (the containers are deleted afterwards, and the test output alone did not show causes).
	t.Cleanup(func() { rig.dumpDiag(t) })

	return rig
}

func (r *e8Rig) dumpDiag(t *testing.T) {
	if !t.Failed() {
		return
	}
	dir := filepath.Join(r.env.repoRoot, "docs", "e2e008-diag")
	_ = os.MkdirAll(dir, 0o755)
	script := "journalctl -u trellis-boot.service -u 'trellis-aux*' --no-pager -o short-precise 2>&1 | tail -n 600; " +
		"echo; echo '== /var/log/trellis'; for f in /var/log/trellis/*; do echo \"-- $f\"; tail -n 80 \"$f\"; done 2>&1 | cut -c1-400; " +
		"echo; echo '== ps'; ps -eo user:32,pid,ppid,stat,comm,args --forest 2>&1 | grep -v ' \\[' | head -n 200; " +
		"echo; echo '== trellis-agents cgroups'; find /sys/fs/cgroup/trellis-agents.slice -maxdepth 2 -name cgroup.procs " +
		`-exec sh -c 'printf "%s: " "$1"; tr "\n" " " < "$1"; echo' _ {} \; 2>&1 | head -n 50`
	for _, b := range []struct {
		name string
		box  *lxdBox
	}{{"overlord", r.ov}, {"minion", r.mn}} {
		if b.box == nil {
			continue
		}
		out, _ := b.box.exec("sh", "-c", script)
		_ = os.WriteFile(filepath.Join(dir, t.Name()+"-"+b.name+".txt"), []byte(out), 0o644)
	}
	t.Logf("diagnostics kept in %s", dir)
	// TRELLIS_E2E_HOLD=<file>: keep the failed rig up for probing until that file is removed (max 30 min).
	if hold := os.Getenv("TRELLIS_E2E_HOLD"); hold != "" {
		_ = os.WriteFile(hold, []byte(fmt.Sprintf("ov=%s mn=%s\n", r.ov.name, r.mn.name)), 0o644)
		t.Logf("holding rig (ov=%s mn=%s) until %s is removed", r.ov.name, r.mn.name, hold)
		for i := 0; i < 900; i++ {
			if _, err := os.Stat(hold); err != nil {
				break
			}
			time.Sleep(2 * time.Second)
		}
	}
}

func (r *e8Rig) setupShopApp(t *testing.T) {
	t.Helper()
	// The bundled node binary is dynamically linked: the minimal images need libatomic (and friends).
	r.app.installNodeLibs(t)
	r.app.pushFile(t, r.env.nodeExe, "/opt/trellis/bin/node")
	r.app.mustExec(t, "chmod", "0755", "/opt/trellis/bin/node")
	r.app.pushDir(t, filepath.Join(r.env.repoRoot, "testdata", "apps", "shop"), e8ShopDir)
	r.app.mustExec(t, "mkdir", "-p", "/var/log/trellis-shop")

	unitTpl := `[Unit]
Description=Trellis E2E Shop App (%s)
After=network.target

[Service]
Type=simple
ExecStart=/opt/trellis/bin/node %s/recorder.mjs --host 0.0.0.0 --port %d --log %s --cookie-name shop_session --cookie-value %s
Restart=always

[Install]
WantedBy=multi-user.target
`
	r.app.writeFile(t, "/etc/systemd/system/trellis-shop-a.service", []byte(fmt.Sprintf(unitTpl, "A", e8ShopDir, 8080, e8ShopLogA, "app-a-"+randHex(4))), 0o644)
	r.app.writeFile(t, "/etc/systemd/system/trellis-shop-b.service", []byte(fmt.Sprintf(unitTpl, "B", e8ShopDir, 8081, e8ShopLogB, "app-b-"+randHex(4))), 0o644)
	r.app.mustExec(t, "systemctl", "daemon-reload")
	r.app.mustExec(t, "systemctl", "enable", "--now", "trellis-shop-a.service", "trellis-shop-b.service")

	r.appIP = r.app.ipv4(t)
	r.appOriginA = fmt.Sprintf("http://%s:8080", r.appIP)
	r.appOriginB = fmt.Sprintf("http://%s:8081", r.appIP)

	waitUntil(t, 20*time.Second, "shop app A and B healthz", func() bool {
		for _, u := range []string{r.appOriginA + "/healthz", r.appOriginB + "/healthz"} {
			resp, err := http.Get(u)
			if err != nil {
				return false
			}
			_ = resp.Body.Close()
			if resp.StatusCode != http.StatusOK {
				return false
			}
		}
		return true
	})
}

func (r *e8Rig) setupOverlord(t *testing.T, auxSlotLocal string, auxStateJSON []byte) {
	t.Helper()
	deb := findLinuxDeb(t, r.env.releaseDir)
	r.ov.pushFile(t, deb, "/tmp/trellis.deb")
	r.ov.mustExec(t, "dpkg", "-i", "/tmp/trellis.deb")
	r.ov.mustExec(t, "rm", "-f", "/tmp/trellis.deb")

	r.ov.installNodeLibs(t)
	r.ov.pushFile(t, r.env.nodeExe, "/opt/trellis/bin/node")
	r.ov.mustExec(t, "chmod", "0755", "/opt/trellis/bin/node")
	r.ov.pushDir(t, auxSlotLocal, e8AuxSlotDir)
	r.ov.writeFile(t, "/var/lib/trellis/aux/state.json", auxStateJSON, 0o644)
	r.ov.mustExec(t, "chmod", "-R", "a+rX", "/var/lib/trellis/aux")

	getStage := filepath.Join(r.root, "ov-get")
	if err := stageGetDir(r.env.releaseDir, r.env.repoRoot, getStage); err != nil {
		t.Fatalf("stageGetDir: %v", err)
	}
	r.ov.pushDir(t, getStage, "/var/lib/trellis/get")

	ovKeyRaw, err := os.ReadFile(r.env.overlordKeyFile)
	if err != nil {
		t.Fatal(err)
	}
	r.ov.writeFile(t, filepath.Join(e8StateDir, "fleetd", "authkey"), ovKeyRaw, 0o600)
	r.ov.mustExec(t, "mkdir", "-p", "/etc/trellis/aux", "/var/lib/trellis/aux-state", "/var/log/trellis")
	r.ov.writeFile(t, "/etc/trellis/aux/aux.toml", []byte("schema_version = 1\n[canvas]\nsocket = \""+e8CanvasSock+"\"\n"), 0o644)
	r.ov.writeFile(t, "/etc/trellis/aux/models.toml", []byte(""), 0o644)
	r.ov.writeFile(t, "/etc/trellis/aux/context.toml", []byte("schema_version = 1\n"), 0o644)

	coreToml := fmt.Sprintf(`[fleet]
enabled = true
hostname = %q
authkey_file = "%s/fleetd/authkey"
get_dir = "/var/lib/trellis/get"
owner_login = %q
heartbeat_s = 2
lease_s = 10
cred_ttl_s = 120
require_cred = true
`, r.ovHost, e8StateDir, r.env.ownerLogin)
	r.ov.writeFile(t, "/etc/trellis/core.toml", []byte(coreToml), 0o600)
	r.ov.mustExec(t, "/opt/trellis/bin/trellisd", "role", "set", "overlord", "--state-dir", e8StateDir, "--ledger", e8StateDir+"/ledger.db")

	r.ov.mustExec(t, "systemctl", "daemon-reload")
	r.ov.mustExec(t, "systemctl", "enable", "--now", "trellis-boot.service")

	waitUntil(t, 45*time.Second, "overlord realm active", func() bool {
		out, err := r.ov.exec("/opt/trellis/bin/trellisd", "realm", "status", "--state-dir", e8StateDir)
		if err != nil {
			return false
		}
		var st fleetd.RealmStatus
		if json.Unmarshal([]byte(out), &st) != nil {
			return false
		}
		if st.State == "active" && st.Addr != "" {
			r.ovAddr = st.Addr
			return true
		}
		return false
	})
	stOut := r.ovCallAdmin(t, "fleet.status", nil)
	var fst fleetd.Status
	_ = json.Unmarshal(stOut, &fst)
	r.ovNodeID = fst.NodeID

	// Start trellis-aux on overlord (runs @trellis/canvas on /run/trellis/aux/canvas.sock).
	startContainerAuxService(t, r.ov)
}

func (r *e8Rig) prepareMinionBase(t *testing.T, auxSlotLocal string, auxStateJSON []byte) {
	t.Helper()
	// Install bubblewrap, fonts, ss/pgrep, curl, and Chromium runtime libs inside the minion container.
	r.mn.mustExec(t, "sh", "-c",
		"export DEBIAN_FRONTEND=noninteractive && "+
			"apt-get update -qq && "+
			"apt-get install -y -qq curl ca-certificates bubblewrap fonts-dejavu-core iproute2 procps "+
			"libnss3 libnspr4 libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 "+
			"libgbm1 libpango-1.0-0 libcairo2 libxshmfence1 libdbus-1-3 libexpat1 libxcb1 libx11-6 libxext6 libglib2.0-0 && "+
			"(apt-get install -y -qq libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libasound2t64 || "+
			"apt-get install -y -qq libatk1.0-0 libatk-bridge2.0-0 libcups2 libasound2)")

	r.mn.installNodeLibs(t)
	r.mn.pushFile(t, r.env.nodeExe, "/opt/trellis/bin/node")
	r.mn.mustExec(t, "chmod", "0755", "/opt/trellis/bin/node")
	r.mn.pushDir(t, r.env.chromeDir, e8ChromeDir)
	r.mn.mustExec(t, "chmod", "-R", "a+rX", e8ChromeDir)
	r.mn.mustExec(t, "chmod", "0755", e8ChromeBin)
	r.mn.mustExec(t, e8ChromeBin, "--version")

	r.mn.pushDir(t, auxSlotLocal, e8AuxSlotDir)
	r.mn.writeFile(t, "/var/lib/trellis/aux/state.json", auxStateJSON, 0o644)
	r.mn.mustExec(t, "chmod", "-R", "a+rX", "/var/lib/trellis/aux")
}

func (r *e8Rig) joinAndStartMinion(t *testing.T) {
	t.Helper()
	// Mint invite on overlord (never log raw key).
	mnKeyRaw, err := os.ReadFile(r.env.minionAuthFile)
	if err != nil {
		t.Fatal(err)
	}
	r.ov.writeFile(t, "/tmp/e8-mn-authkey", mnKeyRaw, 0o600)
	line := strings.TrimSpace(r.ov.mustExec(t, "/opt/trellis/bin/trellisd", "node", "invite", "--os", "linux",
		"--state-dir", e8StateDir, "--ledger", e8StateDir+"/ledger.db", "--admin-socket", e8CoreAdminEP,
		"--authkey-file", "/tmp/e8-mn-authkey"))
	r.ov.mustExec(t, "rm", "-f", "/tmp/e8-mn-authkey")

	_, jarg, err := extractJoinArg(line)
	if err != nil {
		t.Fatalf("parse invite line (%s): %v", redactInstallLine(line), err)
	}
	getHost, getPort, err := parseGetURLHostPort(jarg.GetURL)
	if err != nil {
		t.Fatalf("parse get_url: %v", err)
	}

	// Pre-populate [pane] in /etc/trellis/core.toml; install.sh preserves non-[fleet] tables.
	paneToml := fmt.Sprintf(`[pane]
enabled = true
chromium_path = %q
chromium_sha256 = %q
`, e8ChromeBin, r.env.chromeSHA256)
	r.mn.writeFile(t, "/etc/trellis/core.toml", []byte(paneToml), 0o600)

	// Reach overlord :4443 from pre-tailnet minion via an LXD proxy device.
	proxyDev := "trellis-get"
	r.mn.addProxyDevice(t, proxyDev, "127.0.0.1:"+getPort, net.JoinHostPort(r.ovAddr, getPort))
	shortHost := strings.Split(getHost, ".")[0]
	hostsLine := fmt.Sprintf("127.0.0.1 %s %s # trellis-e8-tmp", getHost, shortHost)
	r.mn.mustExec(t, "sh", "-c", fmt.Sprintf("cp /etc/hosts /etc/hosts.e8bak && printf '%%s\\n' %q >> /etc/hosts", hostsLine))
	cleanupProxy := func() {
		_, _ = r.mn.exec("sh", "-c", "if [ -f /etc/hosts.e8bak ]; then mv /etc/hosts.e8bak /etc/hosts; fi")
		r.mn.removeDevice(proxyDev)
	}
	t.Cleanup(cleanupProxy)

	pasteCmd := strings.ReplaceAll(line, "&& sudo sh ", "&& sh ")
	start := time.Now()
	out, err := r.mn.exec("sh", "-c", pasteCmd)
	elapsed := time.Since(start)
	if err != nil {
		t.Fatalf("pasted Linux install line failed (%v, %s):\n%s", err, elapsed, redactInstallLine(out))
	}
	if elapsed > 60*time.Second {
		t.Fatalf("Linux install line took %s (> 60s)", elapsed)
	}
	cleanupProxy()

	// The installer must leave its paths usable by the agent user; belt and braces for the test image.
	r.mn.mustExec(t, "sh", "-c", "chmod -R a+rX /opt/trellis 2>/dev/null || true")

	r.mnNodeID = strings.TrimSpace(r.mn.mustExec(t, "cat", e8StateDir+"/fleetd/node_id"))
	if r.mnNodeID == "" {
		t.Fatal("minion missing fleetd/node_id after join")
	}

	// Grant work scope on overlord.
	r.ov.mustExec(t, "/opt/trellis/bin/trellisd", "node", "scope", r.mnNodeID, "add", "work",
		"--state-dir", e8StateDir, "--ledger", e8StateDir+"/ledger.db", "--admin-socket", e8CoreAdminEP)

	// Configure minion policy, egress, sandbox, agent, and restart trellis-boot.service.
	r.mn.mustExec(t, "systemctl", "stop", "trellis-boot.service")
	r.mn.mustExec(t, "/opt/trellis/bin/trellisd", "ctl", "agent", "create", "--state-dir", e8StateDir, "--ledger", e8StateDir+"/ledger.db", r.agent)
	r.mn.mustExec(t, "sh", "-c", fmt.Sprintf("printf 'e8-secret-key\\n' | /opt/trellis/bin/trellisd ctl secret put anthropic --scope node --state-dir %s", e8StateDir))

	basePolicy, err := os.ReadFile(filepath.Join(r.env.policyDir, "default.cedar"))
	if err != nil {
		t.Fatal(err)
	}
	extraPolicy := fmt.Sprintf(`
@id("e2e008-permit-model-upstream")
permit (
	principal == Agent::"%s",
	action == Action::"net.request",
	resource is Resource
)
when {
	!(resource has scheme && resource.scheme == "tunnel") &&
	resource.host == "%s" &&
	context.risk >= 1 &&
	context.risk <= 3
};

@id("e2e008-permit-shop-tunnel")
permit (
	principal == Agent::"%s",
	action == Action::"net.request",
	resource is Resource
)
when {
	resource has scheme &&
	resource.scheme == "tunnel" &&
	resource.host == "%s" &&
	(! (resource has port) || resource.port == "8080" || resource.port == "8081") &&
	context.risk >= 1 &&
	context.risk <= 3
};
`, r.agent, r.bridgeIP, r.agent, r.appIP)
	r.mn.writeFile(t, "/etc/trellis/policy/default.cedar", append(basePolicy, []byte(extraPolicy)...), 0o644)

	egressToml := fmt.Sprintf(`[profile.anthropic]
base_url = "http://%s:%d"
secret = "anthropic"
header = "x-api-key"
model = true
provider = "anthropic"
timeout_s = 60
agents = [%q]
`, r.bridgeIP, r.upstream.port(), r.agent)
	r.mn.writeFile(t, "/etc/trellis/egress.toml", []byte(egressToml), 0o644)
	r.mn.writeFile(t, "/etc/trellis/sandbox.toml", []byte("schema_version = 1\n\n[linux]\nmode = \"auto\"\n"), 0o644)

	r.mn.mustExec(t, "mkdir", "-p", "/etc/trellis/aux/agents", "/var/lib/trellis/aux-state", "/var/log/trellis")
	modelsToml := fmt.Sprintf(`[model.%q]
provider = "anthropic"
api = "anthropic-messages"
egress_profile = "anthropic"
context_window = 200000
max_output = 4096
cost_input = 3.0
cost_output = 15.0
capabilities = ["text", "tools"]
`, e8ModelPrimary)
	r.mn.writeFile(t, "/etc/trellis/aux/models.toml", []byte(modelsToml), 0o644)
	agentToml := fmt.Sprintf(`persona = "You are the trellis spec-008 e2e test agent."
role = "tester"
model = %q
toolsets = ["files", "terminal", "web", "memory", "history", "escalation", "pane"]

[caps]
turns = 16
tool_calls = 40
input_tokens = 5000000
wall_s = 180
`, e8ModelPrimary)
	r.mn.writeFile(t, "/etc/trellis/aux/agents/"+r.agent+".toml", []byte(agentToml), 0o644)
	r.mn.writeFile(t, "/etc/trellis/aux/context.toml", []byte("schema_version = 1\n[handover]\ndaily = \"03:00\"\n"), 0o644)

	r.mn.mustExec(t, "systemctl", "start", "trellis-boot.service")
	waitUntil(t, 45*time.Second, "minion link up", func() bool {
		raw, err := r.mnCallAdminErr("fleet.status", nil)
		if err != nil {
			return false
		}
		var st fleetd.Status
		return json.Unmarshal(raw, &st) == nil && st.Link == "up"
	})

	startContainerAuxService(t, r.mn)
}

func startContainerAuxService(t *testing.T, box *lxdBox) {
	t.Helper()
	unit := fmt.Sprintf(`[Unit]
Description=Trellis Aux Service
After=trellis-boot.service
Requires=trellis-boot.service

[Service]
Type=simple
ExecStart=/opt/trellis/bin/node %s/packages/aux-node/src/main.ts --socket %s --aux-socket %s --aux-config /etc/trellis/aux --aux-state /var/lib/trellis/aux-state --interval-ms 1000
StandardOutput=append:%s
StandardError=append:%s
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
`, e8AuxSlotDir, e8CoreAuxEP, e8AuxEP, e8AuxLog, e8AuxLog)
	box.writeFile(t, "/etc/systemd/system/trellis-aux.service", []byte(unit), 0o644)
	box.mustExec(t, "systemctl", "daemon-reload")
	box.mustExec(t, "systemctl", "enable", "--now", "trellis-aux.service")
	// On a slow start, show the aux log: a startup crash otherwise reads as a bare 30 s timeout.
	deadline := time.Now().Add(30 * time.Second)
	for {
		if _, err := box.exec("test", "-S", e8AuxEP); err == nil {
			return
		}
		if time.Now().After(deadline) {
			logTail, _ := box.exec("sh", "-c", "tail -n 40 "+e8AuxLog+" 2>&1; systemctl status trellis-aux.service --no-pager 2>&1 | tail -n 8")
			t.Fatalf("timed out after 30s waiting for: %s aux.v1 socket ready\n--- aux log ---\n%s", box.name, logTail)
		}
		time.Sleep(500 * time.Millisecond)
	}
}

func (r *e8Rig) chat(t *testing.T, sessionID, prompt string) (string, string) {
	t.Helper()
	args := []string{
		"env", "NO_COLOR=1", "TRELLIS_ADMIN_SOCKET=" + e8CoreAdminEP, "TRELLIS_AUX_SOCKET=" + e8AuxEP,
		"/opt/trellis/bin/node", filepath.Join(e8AuxSlotDir, "packages/cli/src/main.ts"),
		"chat", r.agent, prompt, "--json",
	}
	if sessionID != "" {
		args = append(args, "--session", sessionID)
	}
	out, err := r.mn.exec(args...)
	if err != nil {
		t.Fatalf("trellis chat %q failed: %v\n%s", prompt, err, out)
	}
	var gotSID string
	for _, line := range strings.Split(out, "\n") {
		var m map[string]any
		if json.Unmarshal([]byte(strings.TrimSpace(line)), &m) == nil {
			if s, ok := m["session_id"].(string); ok && s != "" {
				gotSID = s
				break
			}
		}
	}
	return gotSID, out
}

func (r *e8Rig) mnCallAdminErr(method string, params any) (json.RawMessage, error) {
	return callBoxRPC(r.mn, e8CoreAdminEP, true, method, params)
}

func (r *e8Rig) ovCallAdmin(t *testing.T, method string, params any) json.RawMessage {
	t.Helper()
	res, err := callBoxRPC(r.ov, e8CoreAdminEP, true, method, params)
	if err != nil {
		t.Fatalf("ov %s: %v", method, err)
	}
	return res
}

func (r *e8Rig) mnCallAdmin(t *testing.T, method string, params any) json.RawMessage {
	t.Helper()
	res, err := callBoxRPC(r.mn, e8CoreAdminEP, true, method, params)
	if err != nil {
		t.Fatalf("mn %s: %v", method, err)
	}
	return res
}

func (r *e8Rig) mnCallAux(t *testing.T, method string, params any) (json.RawMessage, error) {
	t.Helper()
	return callBoxRPC(r.mn, e8CoreAuxEP, true, method, params)
}

func callBoxRPC(box *lxdBox, ep string, sendHello bool, method string, params any) (json.RawMessage, error) {
	pJSON, _ := json.Marshal(params)
	script := `
const net = require("node:net");
const [ep, hello, method, pRaw] = process.argv.slice(1);
const s = net.createConnection({ path: ep });
let buf = "", id = 1, stage = hello === "1" ? 0 : 1;
const send = (m, p) => s.write(JSON.stringify({ jsonrpc: "2.0", id: id++, method: m, params: p }) + "\n");
s.on("connect", () => {
  if (stage === 0) send("core.hello", { client_version: "0.1.0", api: ["core.v1"] });
  else send(method, JSON.parse(pRaw || "null"));
});
s.on("data", (d) => {
  buf += d.toString("utf8");
  let idx;
  while ((idx = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (stage === 0) {
      if (msg.error) { console.error(JSON.stringify(msg.error)); process.exit(1); }
      stage = 1;
      send(method, JSON.parse(pRaw || "null"));
      continue;
    }
    if (msg.error) { console.error(JSON.stringify(msg.error)); process.exit(1); }
    // Exit only after stdout drains: on a pipe a large write is async, and process.exit() right after it cut
    // ledger.read pages over ~64 KiB (truncated JSON once the S05 ledger grew).
    s.end();
    process.stdout.write(JSON.stringify(msg.result ?? null), () => process.exit(0));
    return;
  }
});
s.on("error", (e) => { console.error(e.message); process.exit(1); });
setTimeout(() => { console.error("rpc timeout"); process.exit(1); }, 15000);
`
	hFlag := "0"
	if sendHello {
		hFlag = "1"
	}
	out, err := box.exec("/opt/trellis/bin/node", "-e", script, ep, hFlag, method, string(pJSON))
	if err != nil {
		return nil, fmt.Errorf("%s: %w (%s)", method, err, strings.TrimSpace(out))
	}
	return json.RawMessage(strings.TrimSpace(out)), nil
}

func (r *e8Rig) boxLedgerAll(t *testing.T, box *lxdBox) []api.EventRecord {
	t.Helper()
	var out []api.EventRecord
	from := int64(1)
	for {
		// The rig polls the ledger many times a second through lxc exec; under load an exec now and then returns
		// no output. Retry a few times before failing the scenario on a harness read.
		var res api.LedgerReadResult
		var rerr error
		for attempt := 0; attempt < 4; attempt++ {
			if attempt > 0 {
				time.Sleep(time.Duration(attempt) * 250 * time.Millisecond)
			}
			raw, err := callBoxRPC(box, e8CoreAdminEP, true, "ledger.read", map[string]any{"from_seq": from, "limit": 500})
			if err != nil {
				rerr = fmt.Errorf("%s ledger.read: %v", box.name, err)
				continue
			}
			res = api.LedgerReadResult{}
			if err := json.Unmarshal(raw, &res); err != nil {
				rerr = fmt.Errorf("decode ledger.read: %v", err)
				continue
			}
			rerr = nil
			break
		}
		if rerr != nil {
			t.Fatal(rerr)
		}
		out = append(out, res.Events...)
		if len(res.Events) < 500 {
			return out
		}
		from = res.Events[len(res.Events)-1].Seq + 1
	}
}

func (r *e8Rig) canvasURL(path string) string {
	return "http://" + net.JoinHostPort(r.ovAddr, fleetd.PortFrontDoor) + path
}

func (r *e8Rig) ownerJSON(t *testing.T, method, path string, body any) (int, []byte) {
	t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, r.canvasURL(path), rd)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := r.ownerClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

func (r *e8Rig) openCanvasStream(t *testing.T, ctx context.Context, paneID string) (*http.Response, *canvasStreamReader) {
	t.Helper()
	u := r.canvasURL(fmt.Sprintf("/canvas/%s/%s/stream?profile=full", url.PathEscape(r.mnNodeID), url.PathEscape(paneID)))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		t.Fatal(err)
	}
	// Streaming client has no overall timeout; ctx controls lifetime.
	cl := &http.Client{}
	resp, err := cl.Do(req)
	if err != nil {
		t.Fatalf("open stream %s: %v", u, err)
	}
	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
		t.Fatalf("GET %s status=%d body=%s", u, resp.StatusCode, string(b))
	}
	return resp, newCanvasStreamReader(resp.Body)
}

func findLinuxDeb(t *testing.T, releaseDir string) string {
	t.Helper()
	matches, _ := filepath.Glob(filepath.Join(releaseDir, "trellis_*_*.deb"))
	arch := "amd64"
	if runtime.GOARCH == "arm64" {
		arch = "arm64"
	}
	for _, m := range matches {
		if strings.Contains(filepath.Base(m), "_"+arch+".deb") {
			return m
		}
	}
	if len(matches) > 0 {
		return matches[0]
	}
	t.Fatalf("no trellis_*.deb found in %s", releaseDir)
	return ""
}

func stageGetDir(releaseDir, repoRoot, dstDir string) error {
	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		return err
	}
	if releaseDir != "" {
		if err := copyTree(releaseDir, dstDir); err != nil {
			return err
		}
		getSub := filepath.Join(releaseDir, "get")
		if info, err := os.Stat(getSub); err == nil && info.IsDir() {
			if err := copyTree(getSub, dstDir); err != nil {
				return err
			}
		}
	}
	if repoRoot != "" {
		pkgGet := filepath.Join(repoRoot, "packaging", "get")
		for _, name := range []string{"install.sh", "install.ps1"} {
			dst := filepath.Join(dstDir, name)
			if _, err := os.Stat(dst); errors.Is(err, os.ErrNotExist) {
				if b, err := os.ReadFile(filepath.Join(pkgGet, name)); err == nil {
					if err := os.WriteFile(dst, b, 0o644); err != nil {
						return err
					}
				}
			}
		}
	}
	return nil
}

func copyTree(src, dst string) error {
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel, err := filepath.Rel(src, p)
		if err != nil {
			return err
		}
		if rel == "." {
			return nil
		}
		target := filepath.Join(dst, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		mode := info.Mode().Perm()
		if mode == 0 {
			mode = 0o644
		}
		return os.WriteFile(target, b, mode)
	})
}

func startRawTSNet(t *testing.T, stateDir, hostname, authKeyFile string) *tailnet.TSNetNode {
	t.Helper()
	n, err := tailnet.NewTSNet(tailnet.Config{
		StateDir: stateDir, Hostname: hostname, AuthKey: authKeyFile, Ephemeral: true,
	})
	if err != nil {
		t.Fatalf("tailnet.NewTSNet(%s): %v", hostname, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	if err := n.Start(ctx); err != nil {
		_ = n.Close()
		t.Fatalf("TSNetNode.Start(%s): %v", hostname, err)
	}
	t.Cleanup(func() {
		_ = n.Close()
		logoutTailnetState(stateDir, hostname)
	})
	return n
}

func waitUntil(t *testing.T, timeout time.Duration, desc string, pred func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		if pred() {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out after %s waiting for: %s", timeout, desc)
		}
		time.Sleep(250 * time.Millisecond)
	}
}

func payloadOf(ev api.EventRecord) map[string]any {
	m := map[string]any{}
	_ = json.Unmarshal(ev.Payload, &m)
	return m
}

func ofKind(evs []api.EventRecord, kind string) []api.EventRecord {
	var out []api.EventRecord
	for _, ev := range evs {
		if ev.Kind == kind {
			out = append(out, ev)
		}
	}
	return out
}

func mustGenKey(t *testing.T) ed25519.PrivateKey {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return priv
}

type shopReqRecord struct {
	TS        string `json:"ts"`
	Method    string `json:"method"`
	Path      string `json:"path"`
	Status    int    `json:"status"`
	CookieSet bool   `json:"cookie_set"`
}

func readShopRecorderLog(t *testing.T, box *lxdBox, logPath string) []shopReqRecord {
	t.Helper()
	out, err := box.exec("cat", logPath)
	if err != nil {
		return nil
	}
	var recs []shopReqRecord
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var rec shopReqRecord
		if json.Unmarshal([]byte(line), &rec) == nil {
			recs = append(recs, rec)
		}
	}
	return recs
}

// assertStringAbsentOnContainers greps every ledger, blob/manifest, and log on both overlord and minion containers
// for forbidden (e.g. human typed string "hello-takeover" in Scenario 6).
func assertStringAbsentOnContainers(t *testing.T, ov, mn *lxdBox, forbidden string) {
	t.Helper()
	for _, box := range []*lxdBox{ov, mn} {
		// 1. Grep via ledger.read RPC across all events.
		raw, err := callBoxRPC(box, e8CoreAdminEP, true, "ledger.read", map[string]any{"from_seq": 1, "limit": 5000})
		if err != nil {
			t.Fatalf("%s ledger.read for grep: %v", box.name, err)
		}
		if strings.Contains(string(raw), forbidden) {
			t.Fatalf("%s ledger.read unexpectedly contains %q", box.name, forbidden)
		}
		// 2. Grep raw SQLite ledger.db (binary: -a, plus a text dump through sqlite3 when available),
		//    blobs/manifests/objects, and logs on disk.
		cmd := fmt.Sprintf(
			"for p in %s/blobs %s/objects %s /var/log/trellis; do "+
				"if [ -e \"$p\" ]; then grep -rnaF -- %q \"$p\" && exit 42 || true; fi; "+
				"done; "+
				"if [ -e %s/ledger.db ]; then grep -aF -- %q %s/ledger.db && exit 44 || true; "+
				"if command -v sqlite3 >/dev/null 2>&1; then sqlite3 %s/ledger.db .dump | grep -aF -- %q && exit 45 || true; fi; fi; "+
				"if command -v journalctl >/dev/null 2>&1; then "+
				"(journalctl -u trellis-boot.service -u trellis-aux.service --no-pager 2>/dev/null || true) | grep -aF -- %q && exit 43 || true; "+
				"fi",
			e8StateDir, e8StateDir, e8AuxLog, forbidden,
			e8StateDir, forbidden, e8StateDir,
			e8StateDir, forbidden,
			forbidden,
		)
		out, err := box.exec("sh", "-c", cmd)
		if err != nil {
			t.Fatalf("typed string %q found in %s ledger/manifests/logs:\n%s\n(%v)", forbidden, box.name, out, err)
		}
	}
}

func stringVal(v any) string {
	s, _ := v.(string)
	return s
}

func intVal(v any) int {
	switch n := v.(type) {
	case float64:
		return int(n)
	case int:
		return n
	case int64:
		return int(n)
	default:
		s, _ := v.(string)
		i, _ := strconv.Atoi(s)
		return i
	}
}
