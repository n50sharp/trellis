// Package pane builds the pinned headless Chromium configuration, fixed argv,
// per-origin profile directories, and binary hash verification for App Canvas panes.
//
// Implements specs/008-app-control-slice/spec.md (design decisions 1, 2; scenarios 1, 8),
// specs/010-ops-setup/spec.md (design decision 5, scenario 6),
// docs/spec/03-architecture.md (ADR-007 part 1), and specs/008-app-control-slice/spike-o8a.md.
package pane

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/errs"
)

// Config holds the [pane] core.toml settings (spec 008 decision A).
type Config struct {
	ChromiumPath   string `json:"chromium_path"`
	ChromiumSHA256 string `json:"chromium_sha256"`
	Enabled        bool   `json:"enabled"`
}

// Viewport is the pane viewport size in CSS pixels.
type Viewport struct {
	W int `json:"w"`
	H int `json:"h"`
}

// ValidateOrigin requires an http or https origin without path, query, fragment, or userinfo.
func ValidateOrigin(raw string) (string, *errs.Error) {
	if raw == "" || strings.TrimSpace(raw) != raw || strings.HasPrefix(raw, "-") ||
		strings.ContainsAny(raw, " \t\r\n\x00?#,;\\") {
		return "", errs.New(errs.E_BAD_REQUEST, "pane: invalid app_origin")
	}
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Path != "" || u.RawPath != "" || u.RawQuery != "" || u.Fragment != "" {
		return "", errs.New(errs.E_BAD_REQUEST, "pane: app_origin must be an origin without path, query or userinfo")
	}
	scheme := strings.ToLower(u.Scheme)
	if (scheme != "http" && scheme != "https") || u.Host == "" || u.Hostname() == "" {
		return "", errs.New(errs.E_BAD_REQUEST, "pane: app_origin must have http or https scheme and host")
	}
	if port := u.Port(); port != "" {
		p, err := strconv.Atoi(port)
		if err != nil || p < 1 || p > 65535 {
			return "", errs.New(errs.E_BAD_REQUEST, "pane: app_origin port out of range")
		}
	}
	return scheme + "://" + strings.ToLower(u.Host), nil
}

// Slug returns a filesystem-safe, collision-resistant directory name for origin.
func Slug(origin string) string {
	if canon, err := ValidateOrigin(origin); err == nil {
		origin = canon
	}
	var b strings.Builder
	prevDash := false
	for i := 0; i < len(origin) && b.Len() < 40; i++ {
		c := origin[i]
		ok := (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.'
		if ok {
			b.WriteByte(c)
			prevDash = false
		} else if !prevDash && b.Len() > 0 {
			b.WriteByte('-')
			prevDash = true
		}
	}
	prefix := strings.Trim(b.String(), "-.")
	if prefix == "" {
		prefix = "app"
	}
	sum := sha256.Sum256([]byte(origin))
	return prefix + "-" + hex.EncodeToString(sum[:4])
}

// ProfileDir returns <agent home>/panes/<slug(origin)>.
func ProfileDir(agent accounts.Agent, origin string) (string, *errs.Error) {
	canon, e := ValidateOrigin(origin)
	if e != nil {
		return "", e
	}
	home := strings.TrimSpace(agent.Home)
	if home == "" || !filepath.IsAbs(home) {
		return "", errs.New(errs.E_BAD_REQUEST, "pane: agent home must be an absolute path")
	}
	return filepath.Join(filepath.Clean(home), "panes", Slug(canon)), nil
}

// EnsureProfileDir creates <agent home>/panes/<slug(origin)> with mode 0700 owned by agent.
func EnsureProfileDir(agent accounts.Agent, origin string) (string, *errs.Error) {
	dir, e := ProfileDir(agent, origin)
	if e != nil {
		return "", e
	}
	for _, d := range []string{filepath.Dir(dir), dir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return "", errs.New(errs.E_INTERNAL, fmt.Sprintf("pane: mkdir %s: %v", d, err))
		}
		if err := os.Chmod(d, 0o700); err != nil {
			return "", errs.New(errs.E_INTERNAL, fmt.Sprintf("pane: chmod %s: %v", d, err))
		}
		if os.Geteuid() == 0 && (agent.UID > 0 || agent.GID > 0) {
			if err := os.Chown(d, agent.UID, agent.GID); err != nil {
				return "", errs.New(errs.E_INTERNAL, fmt.Sprintf("pane: chown %s: %v", d, err))
			}
		}
	}
	return dir, nil
}

// VerifyBinary checks that panes are enabled, cfg.ChromiumPath is a regular file, and its SHA-256 matches cfg.ChromiumSHA256.
func VerifyBinary(cfg Config) *errs.Error {
	if !cfg.Enabled {
		return errs.New(errs.E_UNAVAILABLE, "pane: panes are disabled in config")
	}
	path := strings.TrimSpace(cfg.ChromiumPath)
	if path == "" || !filepath.IsAbs(path) {
		return errs.New(errs.E_UNAVAILABLE, "pane: chromium_path must be an absolute path")
	}
	want := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(cfg.ChromiumSHA256)), "sha256:")
	if raw, err := hex.DecodeString(want); err != nil || len(raw) != sha256.Size {
		return errs.New(errs.E_UNAVAILABLE, "pane: invalid chromium_sha256")
	}
	f, err := os.Open(path)
	if err != nil {
		return errs.New(errs.E_UNAVAILABLE, fmt.Sprintf("pane: open chromium binary %q: %v", path, err))
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		return errs.New(errs.E_UNAVAILABLE, fmt.Sprintf("pane: %q is not a regular file", path))
	}
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("pane: hash chromium binary: %v", err))
	}
	got := hex.EncodeToString(h.Sum(nil))
	if got != want {
		return errs.New(errs.E_BAD_SIGNATURE, fmt.Sprintf("pane: chromium binary sha256 mismatch: got %s, want %s", got, want))
	}
	return nil
}

// BuildArgv constructs the fixed headless Chromium command line (spec 008 decision 2 and B;
// spec 010 decision 5 for Windows --remote-debugging-io-pipes). No caller-supplied flag ever reaches argv.
func BuildArgv(cfg Config, agent accounts.Agent, origin string, viewport Viewport, proxyPort int) ([]string, *errs.Error) {
	return buildArgvForOS(runtime.GOOS, cfg, agent, origin, viewport, proxyPort)
}

func buildArgvForOS(goos string, cfg Config, agent accounts.Agent, origin string, viewport Viewport, proxyPort int) ([]string, *errs.Error) {
	if strings.TrimSpace(cfg.ChromiumPath) == "" {
		return nil, errs.New(errs.E_UNAVAILABLE, "pane: chromium_path is not configured")
	}
	if viewport.W < 1 || viewport.W > 7680 || viewport.H < 1 || viewport.H > 4320 {
		return nil, errs.New(errs.E_BAD_REQUEST, "pane: viewport out of range")
	}
	if proxyPort < 1 || proxyPort > 65535 {
		return nil, errs.New(errs.E_BAD_REQUEST, "pane: proxy_port out of range")
	}
	profileDir, e := ProfileDir(agent, origin)
	if e != nil {
		return nil, e
	}
	cdpFlag := "--remote-debugging-pipe"
	if goos == "windows" {
		// io-pipes never answered under the agent account; see bridge.go.
		cdpFlag = "--remote-debugging-port=0"
	}
	argv := []string{
		filepath.Clean(cfg.ChromiumPath),
		"--headless",
		"--no-sandbox",
		cdpFlag,
		"--user-data-dir=" + profileDir,
		"--window-size=" + strconv.Itoa(viewport.W) + "," + strconv.Itoa(viewport.H),
		"--proxy-server=http://127.0.0.1:" + strconv.Itoa(proxyPort),
		"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
		"--no-first-run",
		"--disable-extensions",
		"--disable-sync",
		"--disable-default-apps",
		"--disable-background-networking",
		"--disable-gpu",
		// v1.0.12: software WebGL. With --disable-gpu and no GPU, Chromium gives a WebGL page (God's Eye View's Cesium map)
		// no GL context, so the map never loads and ignores clicks. SwiftShader renders it on the CPU; recent Chromium needs
		// --enable-unsafe-swiftshader for that fallback. Same flags as bench/explore-score/run-explore.mjs.
		"--use-angle=swiftshader",
		"--enable-unsafe-swiftshader",
		"--ignore-gpu-blocklist",
		"--hide-scrollbars",
		"--mute-audio",
	}
	if goos == "windows" {
		argv = slices.Insert(argv, 4, "--remote-debugging-address=127.0.0.1")
	}
	return argv, nil
}
