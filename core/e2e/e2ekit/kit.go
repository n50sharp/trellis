//go:build e2e

// Package e2ekit is the one shared harness of the privileged e2e suites core/e2e/e2e005 to e2e009 (v1.2.0 R207,
// research/v1.2/01-housekeeping.md section 2 group 1: the suites used to re-copy these helpers per spec). It holds
// the e2e009 versions of the generic helpers (specs/009-missions/spec.md "Environment"): polling, ledger payloads,
// repo/release/LXD image discovery, join-argument parsing, raw tailnet nodes, the aux SDK type stripper, the canvas
// stream parser, the LXD box (lxd_linux.go, Windows stubs in lxd_windows.go), the scripted fake model upstream
// (upstream.go) and the Windows lane helpers (winlane.go). Each spec keeps its scenario files and binds these names
// in its kit_test.go; a spec keeps its own copy only where its behaviour differs (TestUnit_NoCopiedHarness lists
// those with the reason).
package e2ekit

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
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"tailscale.com/tsnet"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/tailnet"
)

// WaitUntil polls pred every 250 ms until it holds or timeout passes (e2e008/e2e009 interval).
func WaitUntil(t *testing.T, timeout time.Duration, desc string, pred func() bool) {
	t.Helper()
	WaitUntilEvery(t, timeout, 250*time.Millisecond, desc, pred)
}

// WaitUntilEvery is WaitUntil with the poll interval of the older suites (e2e005 100 ms, e2e006/e2e007 200 ms).
func WaitUntilEvery(t *testing.T, timeout, every time.Duration, desc string, pred func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		if pred() {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out after %s waiting for: %s", timeout, desc)
		}
		time.Sleep(every)
	}
}

func PayloadOf(ev api.EventRecord) map[string]any {
	m := map[string]any{}
	_ = json.Unmarshal(ev.Payload, &m)
	return m
}

func OfKind(evs []api.EventRecord, kind string) []api.EventRecord {
	var out []api.EventRecord
	for _, ev := range evs {
		if ev.Kind == kind {
			out = append(out, ev)
		}
	}
	return out
}

func MustGenKey(t *testing.T) ed25519.PrivateKey {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return priv
}

func RandHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func FindRepoRoot(t *testing.T) string {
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

func RequireNonEmptyFile(t *testing.T, name, path string) {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%s (%s): %v", name, path, err)
	}
	if len(strings.TrimSpace(string(b))) == 0 {
		t.Fatalf("%s (%s) is empty", name, path)
	}
}

func ReadGoTags(t *testing.T, repoRoot string) string {
	t.Helper()
	out, err := exec.Command("bash", filepath.Join(repoRoot, "scripts", "go-tags.sh")).Output()
	if err != nil {
		return "ts_omit_peerapiserver"
	}
	return strings.TrimSpace(string(out))
}

func ResolveLXDImages() []string {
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
	return DefaultLXDImages()
}

func SHA256FileHex(path string) (string, error) {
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

func DetectHostTailnetLogin(t *testing.T) string {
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

func ResolveChromeDir(t *testing.T, dir string) (resolvedDir, binPath, sha string) {
	t.Helper()
	candidates := []string{
		dir,
		filepath.Join(dir, "chrome-headless-shell-linux64"),
	}
	for _, c := range candidates {
		b := filepath.Join(c, "chrome-headless-shell")
		if fi, err := os.Stat(b); err == nil && fi.Mode().IsRegular() {
			sum, err := SHA256FileHex(b)
			if err != nil {
				t.Fatalf("hash %s: %v", b, err)
			}
			return c, b, sum
		}
	}
	t.Fatalf("chrome-headless-shell binary not found in %s", dir)
	return "", "", ""
}

type ParsedJoinArg struct {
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

func ExtractJoinArg(line string) (string, ParsedJoinArg, error) {
	m := joinArgTokenRE.FindString(line)
	if m == "" {
		return "", ParsedJoinArg{}, fmt.Errorf("no t7.<base64url> join argument found")
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(m, "t7."))
	if err != nil {
		return "", ParsedJoinArg{}, fmt.Errorf("decode join arg: %w", err)
	}
	var j ParsedJoinArg
	if err := json.Unmarshal(raw, &j); err != nil {
		return "", ParsedJoinArg{}, fmt.Errorf("unmarshal join arg: %w", err)
	}
	return m, j, nil
}

func RedactInstallLine(line string) string {
	return joinArgTokenRE.ReplaceAllString(line, "t7.<REDACTED>")
}

func ParseGetURLHostPort(getURL string) (host, port string, err error) {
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

func FindLinuxDeb(t *testing.T, releaseDir string) string {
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

func StageGetDir(releaseDir, repoRoot, dstDir string) error {
	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		return err
	}
	if releaseDir != "" {
		if err := CopyTree(releaseDir, dstDir); err != nil {
			return err
		}
		getSub := filepath.Join(releaseDir, "get")
		if info, err := os.Stat(getSub); err == nil && info.IsDir() {
			if err := CopyTree(getSub, dstDir); err != nil {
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

func CopyTree(src, dst string) error {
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

func StartRawTSNet(t *testing.T, stateDir, hostname, authKeyFile string) *tailnet.TSNetNode {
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
		LogoutTailnetState(stateDir, hostname)
	})
	return n
}

func StringVal(v any) string {
	s, _ := v.(string)
	return s
}

func IntVal(v any) int {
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

func StripSDKTypes(t *testing.T, sdkDir, nodeExe string) {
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
		t.Fatalf("StripSDKTypes: %v\n%s", err, out)
	}
}

func ResolveNodeModuleFrom(dir, name string) (string, bool) {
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

type CanvasStreamItem struct {
	Header     map[string]any
	Body       []byte
	ReceivedAt time.Time
}

type CanvasStreamReader struct {
	br  *bufio.Reader
	buf bytes.Buffer
}

func NewCanvasStreamReader(r io.Reader) *CanvasStreamReader {
	return &CanvasStreamReader{br: bufio.NewReaderSize(r, 128*1024)}
}

func (sr *CanvasStreamReader) Next() (CanvasStreamItem, error) {
	var lenBuf [4]byte
	if _, err := io.ReadFull(sr.br, lenBuf[:]); err != nil {
		return CanvasStreamItem{}, err
	}
	hdrLen := binary.BigEndian.Uint32(lenBuf[:])
	if hdrLen == 0 || hdrLen > 64*1024 {
		return CanvasStreamItem{}, fmt.Errorf("invalid stream header length %d", hdrLen)
	}
	hdrBytes := make([]byte, hdrLen)
	if _, err := io.ReadFull(sr.br, hdrBytes); err != nil {
		return CanvasStreamItem{}, err
	}
	var hdr map[string]any
	if err := json.Unmarshal(hdrBytes, &hdr); err != nil {
		return CanvasStreamItem{}, fmt.Errorf("unmarshal stream header: %w", err)
	}
	var bodyLen int
	if bl, ok := hdr["body_len"].(float64); ok && bl > 0 {
		bodyLen = int(bl)
	}
	if bodyLen > 512*1024 {
		return CanvasStreamItem{}, fmt.Errorf("stream body_len %d exceeds 512 KiB", bodyLen)
	}
	body := make([]byte, bodyLen)
	if bodyLen > 0 {
		if _, err := io.ReadFull(sr.br, body); err != nil {
			return CanvasStreamItem{}, err
		}
	}
	return CanvasStreamItem{Header: hdr, Body: body, ReceivedAt: time.Now().UTC()}, nil
}

func CallBoxRPC(box *LXDBox, ep string, sendHello bool, method string, params any) (json.RawMessage, error) {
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
	out, err := box.Exec("/opt/trellis/bin/node", "-e", script, ep, hFlag, method, string(pJSON))
	if err != nil {
		return nil, fmt.Errorf("%s: %w (%s)", method, err, strings.TrimSpace(out))
	}
	return json.RawMessage(strings.TrimSpace(out)), nil
}

func LogoutTailnetState(stateDir, hostname string) {
	tsDir := filepath.Join(stateDir, "tailnet")
	if _, err := os.Stat(filepath.Join(tsDir, "tailscaled.state")); err != nil {
		return
	}
	srv := &tsnet.Server{
		Dir:      tsDir,
		Hostname: hostname,
		Logf:     func(string, ...any) {},
		UserLogf: func(string, ...any) {},
	}
	defer func() { _ = srv.Close() }()
	if err := srv.Start(); err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	lc, err := srv.LocalClient()
	if err != nil {
		return
	}
	st, err := lc.StatusWithoutPeers(ctx)
	if err != nil || st.BackendState != "Running" {
		return
	}
	_ = lc.Logout(ctx)
}
