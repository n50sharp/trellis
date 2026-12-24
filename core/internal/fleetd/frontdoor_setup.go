// Overlord front door /setup/claim and /ops/setup (specs/010-ops-setup/tasks.md "HTTP shapes", design decision 2).
package fleetd

import (
	"bytes"
	"cmp"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
)

const setupClaimFile = "setup-claim"

// SetupStatus is the JSON body of GET /ops/setup and `trellisd setup --status`.
type SetupStatus struct {
	OwnerLogin     string `json:"owner_login"`
	AuthKeyPresent bool   `json:"authkey_present"`
	GetDirOK       bool   `json:"get_dir_ok"`
	OverlordHost   string `json:"overlord_host"`
}

// localSetupStatus is what GET /ops/setup says in a local group, for the Team page (D4 of
// docs/v1.5.0/ax20-tailscale-optional.md, card ax26). A Tailscale group answers with SetupStatus alone.
type localSetupStatus struct {
	SetupStatus
	Network         string         `json:"network"`
	Name            string         `json:"name"`
	LocalName       string         `json:"local_name,omitempty"`
	Addr            string         `json:"addr"`
	Subnets         []netip.Prefix `json:"subnets"`
	PageFingerprint string         `json:"page_fingerprint"`
	CertNotAfter    time.Time      `json:"cert_not_after"`
	AddrChangedFrom string         `json:"addr_changed_from,omitempty"`
	AddrChangedAt   time.Time      `json:"addr_changed_at,omitzero"`
}

type setupClaimRecord struct {
	TokenHash string `json:"token_hash"`
	ExpiresAt string `json:"expires_at"`
}

var setupClaimMu sync.Mutex

// MintSetupClaim generates a 32-byte one-time claim token and stores its SHA-256 hash in <stateDir>/setup-claim.
func MintSetupClaim(stateDir string, ttl time.Duration) (string, time.Time, error) {
	if strings.TrimSpace(stateDir) == "" || ttl <= 0 {
		return "", time.Time{}, errs.New(errs.E_BAD_REQUEST, "setup: state dir and positive ttl are required")
	}
	tok, exp := newToken(), time.Now().UTC().Add(ttl)
	raw, _ := json.Marshal(setupClaimRecord{TokenHash: tokenHashHex(tok), ExpiresAt: exp.Format(time.RFC3339Nano)})
	if err := os.MkdirAll(stateDir, 0o755); err != nil {
		return "", time.Time{}, err
	}
	if err := writePrivateFile(filepath.Join(stateDir, setupClaimFile), raw); err != nil {
		return "", time.Time{}, err
	}
	return tok, exp, nil
}

// newToken is 32 random bytes as text. rand.Read never returns an error: it ends the program instead.
func newToken() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// InspectSetup reports the current first-run setup state without returning secrets.
func InspectSetup(ownerLogin, configPath, getDir, releaseRoot, stateDir, host string) SetupStatus {
	akOK := false
	akPath := PendingAuthKeyPath(configPath)
	if info, err := os.Stat(akPath); err == nil && info.Mode().IsRegular() && (runtime.GOOS == "windows" || info.Mode().Perm()&0o077 == 0) {
		if b, err := os.ReadFile(akPath); err == nil && len(bytes.TrimSpace(b)) > 0 {
			akOK = true
		}
	}
	resolvedGet := ResolveGetDir(getDir, releaseRoot, stateDir)
	info, err := os.Stat(resolvedGet)
	return SetupStatus{
		OwnerLogin:     ownerLogin,
		AuthKeyPresent: akOK,
		GetDirOK:       resolvedGet != "" && err == nil && info.IsDir(),
		OverlordHost:   cmp.Or(host, Hostname(realm.RoleOverlord, "")),
	}
}

func (r *Runtime) setupRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /setup/claim", r.handleSetupClaim)
	mux.HandleFunc("GET /ops/setup", r.handleSetupStatus)
	mux.HandleFunc("POST /ops/setup/authkey", r.handleSetupAuthKey)
	mux.HandleFunc("POST /ops/setup/install-line", r.handleSetupInstallLine)
	mux.HandleFunc("POST /ops/setup/approve/{node_id}", r.handleSetupApprove)
	mux.HandleFunc("POST /ops/setup/provider", r.handleSetupProvider)
	mux.HandleFunc("GET /ops/setup/provider", r.handleSetupProviderGet)
	r.nousRoutes(mux) // frontdoor_nous.go: POST start, GET status, POST signout under /ops/setup/nous/
}

func (r *Runtime) handleSetupClaim(w http.ResponseWriter, q *http.Request) {
	st := r.canvas()
	if r.cfg.Local && st.mux != nil && r.canvasOwnHost(q.Host) {
		r.claimLocal(w, q, st) // owner_local.go
		return
	}
	ln, lok := r.node.(LoginWhoIs)
	if st.mux == nil || !lok || !r.canvasOwnHost(q.Host) {
		st.denied.Add(1)
		canvasErr(w, errs.New(errs.E_FORBIDDEN, "setup: not configured"))
		return
	}
	p, login, err := ln.WhoIsLogin(q.Context(), q.RemoteAddr)
	if err != nil || len(p.Tags) > 0 || strings.TrimSpace(login) == "" {
		st.denied.Add(1)
		canvasErr(w, errs.New(errs.E_FORBIDDEN, "setup: untagged tailnet device required"))
		return
	}
	tok := q.URL.Query().Get("t")
	setupClaimMu.Lock()
	defer setupClaimMu.Unlock()
	if tok == "" || r.cfg.StateDir == "" {
		st.denied.Add(1)
		canvasErr(w, errs.New(errs.E_FORBIDDEN, "setup: invalid claim token"))
		return
	}
	if err := consumeSetupClaim(r.cfg.StateDir, tok); err != nil {
		st.denied.Add(1)
		canvasErr(w, err)
		return
	}
	if err := writeOwnerLogin(st.ConfigPath, login); err != nil {
		canvasErr(w, err)
		return
	}
	c := st.Canvas
	c.OwnerLogin = login
	r.SetCanvas(c)
	http.Redirect(w, q, "/mission/static/welcome.html", http.StatusFound)
}

func (r *Runtime) handleSetupStatus(w http.ResponseWriter, q *http.Request) {
	login, ok := r.missionOwner(w, q)
	if !ok {
		return
	}
	st, rs := r.canvas(), r.RealmStatus()
	base := InspectSetup(login, st.ConfigPath, st.GetDir, "", r.cfg.StateDir, rs.Host)
	if !r.cfg.Local {
		writeJSON(w, http.StatusOK, base)
		return
	}
	fc, err := budget.LoadFleetConfig(st.ConfigPath)
	if err != nil {
		r.cfg.Logf("fleetd: setup status: %v", err)
	}
	from, at := r.cfg.PageCert.LastChange()
	writeJSON(w, http.StatusOK, localSetupStatus{SetupStatus: base, Network: rs.Network, Name: rs.Host, LocalName: rs.LocalName,
		Addr: rs.Addr, Subnets: slices.DeleteFunc(fc.LocalSubnets[:], func(p netip.Prefix) bool { return !p.IsValid() }),
		PageFingerprint: rs.PageFingerprint, CertNotAfter: r.cfg.PageCert.NotAfter(), AddrChangedFrom: from, AddrChangedAt: at})
}

func (r *Runtime) handleSetupAuthKey(w http.ResponseWriter, q *http.Request) {
	if _, ok := r.missionOwner(w, q); !ok {
		return
	}
	var in struct {
		AuthKey string `json:"authkey"`
	}
	if !decodeCanvas(w, q, 4<<10, &in) {
		return
	}
	key := strings.TrimSpace(in.AuthKey)
	if key == "" {
		canvasErr(w, errs.New(errs.E_BAD_REQUEST, "setup: authkey is required"))
		return
	}
	akPath := PendingAuthKeyPath(r.canvas().ConfigPath)
	if err := os.MkdirAll(filepath.Dir(akPath), 0o755); err != nil {
		canvasErr(w, err)
		return
	}
	f, err := os.OpenFile(akPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		if os.IsExist(err) {
			err = errs.New(errs.E_CONFLICT, "setup: authkey already present")
		}
		canvasErr(w, err)
		return
	}
	_, werr := f.WriteString(key + "\n")
	if err = cmp.Or(werr, f.Close()); err != nil {
		_ = os.Remove(akPath)
		canvasErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (r *Runtime) handleSetupInstallLine(w http.ResponseWriter, q *http.Request) {
	if _, ok := r.missionOwner(w, q); !ok {
		return
	}
	var in struct {
		OS    string `json:"os"`
		Label string `json:"label"`
	}
	if !decodeCanvas(w, q, 4<<10, &in) {
		return
	}
	targetOS := cmp.Or(strings.TrimSpace(in.OS), "linux")
	st := r.canvas()
	line, exp, err := BuildInstallLine(InviteInput{
		Ctx: q.Context(), OS: targetOS, GetDir: ResolveGetDir(st.GetDir, "", r.cfg.StateDir),
		Realm: r.RealmStatus(), AuthKeyFile: PendingAuthKeyPath(st.ConfigPath), TTL: 24 * time.Hour, Registry: r.reg, Label: in.Label,
	})
	if err != nil {
		canvasErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"os": targetOS, "line": line, "expires_at": exp.UTC().Format(time.RFC3339)})
}

func (r *Runtime) handleSetupApprove(w http.ResponseWriter, q *http.Request) {
	login, ok := r.missionOwner(w, q)
	if !ok {
		return
	}
	id := strings.TrimSpace(q.PathValue("node_id"))
	if id == "" {
		canvasErr(w, errs.New(errs.E_BAD_REQUEST, "setup: node_id is required"))
		return
	}
	if err := r.Approve(q.Context(), id, "human:"+login); err != nil {
		canvasErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "node_id": id, "state": registry.StateActive})
}

func consumeSetupClaim(stateDir, tok string) error {
	path := filepath.Join(stateDir, setupClaimFile)
	raw, err := os.ReadFile(path)
	if err != nil {
		return errs.New(errs.E_FORBIDDEN, "setup: invalid or used claim token")
	}
	var rec setupClaimRecord
	if err := json.Unmarshal(raw, &rec); err != nil {
		return errs.New(errs.E_FORBIDDEN, "setup: invalid claim token")
	}
	exp, err := time.Parse(time.RFC3339Nano, rec.ExpiresAt)
	if err != nil || !time.Now().UTC().Before(exp) {
		return errs.New(errs.E_FORBIDDEN, "setup: claim token expired")
	}
	got := tokenHashHex(tok)
	if len(got) != len(rec.TokenHash) || subtle.ConstantTimeCompare([]byte(got), []byte(rec.TokenHash)) != 1 {
		return errs.New(errs.E_FORBIDDEN, "setup: invalid claim token")
	}
	if err := os.Remove(path); err != nil {
		return errs.New(errs.E_FORBIDDEN, "setup: claim token already used")
	}
	return nil
}

func tokenHashHex(tok string) string {
	sum := sha256.Sum256([]byte(tok))
	return hex.EncodeToString(sum[:])
}

func writeOwnerLogin(cfgPath, login string) error {
	if strings.TrimSpace(cfgPath) == "" {
		return errs.New(errs.E_CONFLICT, "setup: core config path is not set")
	}
	data, err := os.ReadFile(cfgPath)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	var lines []string
	if text := strings.ReplaceAll(string(data), "\r\n", "\n"); text != "" {
		lines = strings.Split(strings.TrimSuffix(text, "\n"), "\n")
	}
	section, fleetIdx, ownerIdx := "", -1, -1
	for i, raw := range lines {
		inQ := false
		for j := 0; j < len(raw); j++ {
			if raw[j] == '"' {
				inQ = !inQ
			} else if raw[j] == '#' && !inQ {
				raw = raw[:j]
				break
			}
		}
		line := strings.TrimSpace(raw)
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			section = strings.TrimSpace(line[1 : len(line)-1])
			if section == "fleet" && fleetIdx < 0 {
				fleetIdx = i
			}
		} else if section == "fleet" {
			if k, _, ok := strings.Cut(line, "="); ok && strings.TrimSpace(k) == "owner_login" {
				ownerIdx = i
				break
			}
		}
	}
	outLine := "owner_login = " + strconv.Quote(login)
	switch {
	case ownerIdx >= 0:
		lines[ownerIdx] = outLine
	case fleetIdx >= 0:
		lines = slices.Insert(lines, fleetIdx+1, outLine)
	default:
		if len(lines) > 0 && lines[len(lines)-1] != "" {
			lines = append(lines, "")
		}
		lines = append(lines, "[fleet]", outLine)
	}
	if err := os.MkdirAll(filepath.Dir(cfgPath), 0o755); err != nil {
		return err
	}
	return writePrivateFile(cfgPath, []byte(strings.Join(lines, "\n")+"\n"))
}

func writePrivateFile(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	_, werr := f.Write(data)
	if err = cmp.Or(werr, f.Close(), os.Rename(tmp, path)); err != nil {
		_ = f.Close()
		_ = os.Remove(tmp)
	}
	return err
}
