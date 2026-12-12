//go:build e2e

// Unit tests of the shared e2e harness (v1.2.0 R207, research/v1.2/01-housekeeping.md section 2 group 1). They run
// in each lane's dry check (`go test -tags e2e,privileged -run '^TestUnit_'`): no root, no LXD, no network.
package e2ekit

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
)

// keptCopies are the spec-local helpers that keep a name of this kit on purpose: their behaviour differs from the
// e2e009 version, so binding them to the kit would change what that suite does. Key: "<spec>.<name>".
var keptCopies = map[string]string{
	"e2e005.findRepoRoot":         "looks for aux/package.json, not schema/v1/core-api.json, and has no TRELLIS_E2E_REPO_ROOT",
	"e2e005.requirePrivileged":    "root only (no TRELLIS_E2E_NONROOT); on Windows checks elevation",
	"e2e006.requirePrivileged":    "root only (no TRELLIS_E2E_NONROOT); on Windows checks elevation",
	"e2e007.requirePrivileged":    "root only (no TRELLIS_E2E_NONROOT); on Windows checks elevation",
	"e2e005.makeTempRoot":         "Windows: under ProgramData with a protected SDDL (the Linux one is the kit's)",
	"e2e006.makeTempRoot":         "Windows: under ProgramData with a protected SDDL (the Linux one is the kit's)",
	"e2e007.makeTempRoot":         "Windows: under ProgramData with a protected SDDL (the Linux one is the kit's)",
	"e2e006.lxdEnabled":           "LXD is opt-in (TRELLIS_E2E_LXD=1), the kit's is opt-out",
	"e2e006.lxdBox":               "pushFile takes a file mode and launchLXDBox reads TRELLIS_E2E_LXD_IMAGE (11 call sites)",
	"e2e006.launchLXDBox":         "one image from TRELLIS_E2E_LXD_IMAGE, 45 s start wait, no network wait",
	"e2e007.launchLXDBox":         "no nesting flag, 60 s start wait, no network wait",
	"e2e007.logoutContainerTSNet": "pulls the tailnet state with pullFile (fails the test when the pull fails)",
	// e2e005 and e2e007 share an older OpenAI+Anthropic fake upstream (format argument, usage numbers, split tool
	// JSON); e2e008/e2e009 use the kit's.
	"e2e005.fakeUpstream": "older format-aware fake upstream", "e2e007.fakeUpstream": "older format-aware fake upstream",
	"e2e005.startFakeUpstream": "older format-aware fake upstream", "e2e007.startFakeUpstream": "older format-aware fake upstream",
	"e2e005.upstreamRequest": "older format-aware fake upstream", "e2e007.upstreamRequest": "older format-aware fake upstream",
	"e2e005.upstreamReply": "older format-aware fake upstream", "e2e007.upstreamReply": "older format-aware fake upstream",
	"e2e005.scriptFunc": "older format-aware fake upstream", "e2e007.scriptFunc": "older format-aware fake upstream",
	"e2e005.writeOpenAISSE": "older format-aware fake upstream", "e2e007.writeOpenAISSE": "older format-aware fake upstream",
	"e2e005.writeAnthropicSSE": "older format-aware fake upstream", "e2e007.writeAnthropicSSE": "older format-aware fake upstream",
}

var specDirs = []string{"e2e005", "e2e006", "e2e007", "e2e008", "e2e009"}

// winprivCopies are the Windows account helpers that live once in internal/testutil/winpriv.
var winprivCopies = []string{"copyTestBinary", "prepareUserAccessibleDir", "generateTestPassword", "createThrowawayUser",
	"deleteThrowawayUser", "privNetUserDel", "privUserInAdministrators", "privOpenLSAPolicy", "privAddAccountRights",
	"privRemoveAllAccountRights", "privLsaStatusErr"}

type declInfo struct {
	name, recv string // recv: receiver type name for a method
	lines      int
	src        string
}

func parseDecls(t *testing.T, files []string) []declInfo {
	t.Helper()
	fset := token.NewFileSet()
	var out []declInfo
	for _, path := range files {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		f, err := parser.ParseFile(fset, path, raw, parser.SkipObjectResolution)
		if err != nil {
			t.Fatal(err)
		}
		span := func(n ast.Node) (int, string) {
			a, b := fset.Position(n.Pos()), fset.Position(n.End())
			return b.Line - a.Line + 1, string(raw[a.Offset:b.Offset])
		}
		for _, d := range f.Decls {
			switch x := d.(type) {
			case *ast.FuncDecl:
				di := declInfo{name: x.Name.Name}
				if x.Recv != nil && len(x.Recv.List) > 0 {
					rt := x.Recv.List[0].Type
					if s, ok := rt.(*ast.StarExpr); ok {
						rt = s.X
					}
					if id, ok := rt.(*ast.Ident); ok {
						di.recv = id.Name
					}
				}
				di.lines, di.src = span(x)
				out = append(out, di)
			case *ast.GenDecl:
				for _, sp := range x.Specs {
					if ts, ok := sp.(*ast.TypeSpec); ok {
						di := declInfo{name: ts.Name.Name}
						di.lines, di.src = span(ts)
						out = append(out, di)
					}
				}
			}
		}
	}
	return out
}

func goFiles(t *testing.T, dir string, tests bool) []string {
	t.Helper()
	all, err := filepath.Glob(filepath.Join(dir, "*.go"))
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, f := range all {
		if strings.HasSuffix(f, "_test.go") == tests {
			out = append(out, f)
		}
	}
	return out
}

// TestUnit_NoCopiedHarness fails while a spec package still declares its own copy of a kit helper (a top-level
// func or type with a kit name, or a method of a kit type, whose body does not call into e2ekit) or while the
// fence/supervisor privileged Windows tests still carry the account helpers of internal/testutil/winpriv.
func TestUnit_NoCopiedHarness(t *testing.T) {
	kit := map[string]bool{} // lower-cased kit names (funcs, types) and "type.method"
	for _, d := range parseDecls(t, goFiles(t, ".", false)) {
		if !ast.IsExported(d.name) {
			continue
		}
		if d.recv != "" {
			kit[strings.ToLower(d.recv+"."+d.name)] = true
			continue
		}
		kit[strings.ToLower(d.name)] = true
	}
	if len(kit) < 40 {
		t.Fatalf("kit exports %d names, want the e2e009 harness (>= 40)", len(kit))
	}
	var copies []string
	copiedLines := 0
	for _, spec := range specDirs {
		files := goFiles(t, filepath.Join("..", spec), true)
		if len(files) == 0 {
			t.Fatalf("no test files in ../%s", spec)
		}
		for _, d := range parseDecls(t, files) {
			owner := d.name
			key := strings.ToLower(d.name)
			if d.recv != "" {
				owner = d.recv
				key = strings.ToLower(d.recv + "." + d.name)
			}
			if !kit[key] || strings.Contains(d.src, "e2ekit.") {
				continue
			}
			if _, ok := keptCopies[spec+"."+owner]; ok {
				continue
			}
			copies = append(copies, spec+"."+key)
			copiedLines += d.lines
		}
	}
	for _, f := range []string{
		filepath.Join("..", "..", "internal", "fence", "fence_privileged_windows_test.go"),
		filepath.Join("..", "..", "internal", "supervisor", "launch_privileged_windows_test.go"),
	} {
		for _, d := range parseDecls(t, []string{f}) {
			for _, n := range winprivCopies {
				if d.recv == "" && d.name == n {
					copies = append(copies, filepath.Base(f)+"."+n)
					copiedLines += d.lines
				}
			}
		}
	}
	sort.Strings(copies)
	if len(copies) > 0 {
		t.Fatalf("%d copied harness declarations (%d lines) still in the specs; bind them to e2ekit (or winpriv), or list the reason in keptCopies:\n  %s",
			len(copies), copiedLines, strings.Join(copies, "\n  "))
	}
	for k := range keptCopies {
		spec, _, _ := strings.Cut(k, ".")
		found := false
		for _, s := range specDirs {
			found = found || s == spec
		}
		if !found {
			t.Errorf("keptCopies names unknown spec %q", k)
		}
	}
}

func TestUnit_WaitUntil(t *testing.T) {
	n := 0
	start := time.Now()
	WaitUntilEvery(t, 5*time.Second, 10*time.Millisecond, "third poll", func() bool { n++; return n >= 3 })
	if n != 3 || time.Since(start) > 2*time.Second {
		t.Fatalf("polls=%d after %s, want 3 quickly", n, time.Since(start))
	}
	WaitUntil(t, time.Second, "already true", func() bool { return true })
}

func TestUnit_JoinArgAndURL(t *testing.T) {
	js, _ := json.Marshal(ParsedJoinArg{V: 1, GetURL: "http://100.64.0.1:8443/get", RealmID: "r1", OS: "linux"})
	tok := "t7." + base64.RawURLEncoding.EncodeToString(js)
	line := "curl -fsSL http://x/get/install.sh | sh -s -- " + tok
	m, j, err := ExtractJoinArg(line)
	if err != nil || m != tok || j.RealmID != "r1" || j.V != 1 || j.OS != "linux" {
		t.Fatalf("ExtractJoinArg = %q %+v %v", m, j, err)
	}
	if got := RedactInstallLine(line); strings.Contains(got, tok) || !strings.Contains(got, "t7.<REDACTED>") {
		t.Fatalf("RedactInstallLine = %q", got)
	}
	if _, _, err := ExtractJoinArg("no token here"); err == nil {
		t.Fatal("ExtractJoinArg without a token: want an error")
	}
	for in, want := range map[string]string{
		"http://100.64.0.1:8443/get": "100.64.0.1:8443",
		"https://ov.example/get":     "ov.example:443",
	} {
		h, p, err := ParseGetURLHostPort(in)
		if err != nil || h+":"+p != want {
			t.Fatalf("ParseGetURLHostPort(%q) = %s:%s %v, want %s", in, h, p, err, want)
		}
	}
	if _, _, err := ParseGetURLHostPort("http:///get"); err == nil {
		t.Fatal("ParseGetURLHostPort with no host: want an error")
	}
}

func TestUnit_ValuesAndEvents(t *testing.T) {
	if IntVal(float64(7)) != 7 || IntVal("12") != 12 || IntVal(int64(3)) != 3 || IntVal(nil) != 0 {
		t.Fatal("IntVal")
	}
	if StringVal("a") != "a" || StringVal(5) != "" {
		t.Fatal("StringVal")
	}
	evs := []api.EventRecord{{Kind: "a", Payload: json.RawMessage(`{"x":1}`)}, {Kind: "b"}, {Kind: "a"}}
	if got := OfKind(evs, "a"); len(got) != 2 {
		t.Fatalf("OfKind = %d events, want 2", len(got))
	}
	if p := PayloadOf(evs[0]); IntVal(p["x"]) != 1 {
		t.Fatalf("PayloadOf = %v", p)
	}
	if len(RandHex(3)) != 6 {
		t.Fatal("RandHex(3) length")
	}
}

func TestUnit_CanvasStreamReader(t *testing.T) {
	var buf bytes.Buffer
	frame := func(hdr map[string]any, body []byte) {
		h, _ := json.Marshal(hdr)
		_ = binary.Write(&buf, binary.BigEndian, uint32(len(h)))
		buf.Write(h)
		buf.Write(body)
	}
	frame(map[string]any{"type": "frame", "body_len": 3}, []byte("abc"))
	frame(map[string]any{"type": "ping"}, nil)
	sr := NewCanvasStreamReader(&buf)
	it, err := sr.Next()
	if err != nil || string(it.Body) != "abc" || it.Header["type"] != "frame" {
		t.Fatalf("first item = %+v %v", it, err)
	}
	if it, err = sr.Next(); err != nil || len(it.Body) != 0 || it.Header["type"] != "ping" {
		t.Fatalf("second item = %+v %v", it, err)
	}
	if _, err = sr.Next(); err != io.EOF {
		t.Fatalf("end of stream = %v, want EOF", err)
	}
}

func anthropicBody(prompts ...string) []byte {
	var msgs []map[string]any
	for _, p := range prompts {
		msgs = append(msgs, map[string]any{"role": "user", "content": p}, map[string]any{"role": "assistant", "content": "ok"})
	}
	b, _ := json.Marshal(map[string]any{"model": "m1", "messages": msgs})
	return b
}

func TestUnit_ParseAnthropicRequestMarkerRules(t *testing.T) {
	re := regexp.MustCompile(`EX\[([a-z0-9_-]+)\]`)
	body := anthropicBody("first EX[s1] turn", "second EX[s2] turn")
	if r := ParseAnthropicRequest(body, MarkerRule{RE: re}); r.Marker != "s1" || r.Model != "m1" || r.LastUserText != "second EX[s2] turn" {
		t.Fatalf("first-match rule: %+v", r)
	}
	if r := ParseAnthropicRequest(body, MarkerRule{RE: re, LatestTurn: true}); r.Marker != "s2" {
		t.Fatalf("latest-turn rule: marker %q, want s2", r.Marker)
	}
	if r := ParseAnthropicRequest(body, MarkerRule{}); r.Marker != "" {
		t.Fatalf("no rule: marker %q, want none", r.Marker)
	}
}

func TestUnit_FakeUpstream(t *testing.T) {
	re := regexp.MustCompile(`EX\[([a-z0-9_-]+)\]`)
	u := StartFakeUpstream(t, "127.0.0.1", MarkerRule{RE: re}, func(req *UpstreamRequest, nth int) UpstreamReply {
		return UpstreamReply{Text: []string{"hi " + req.Marker}, Calls: []UpstreamCall{{ID: "c1", Name: "tool", Args: map[string]any{"a": 1}}}}
	})
	base := "http://127.0.0.1:" + itoa(u.Port())
	post := func(path string) string {
		resp, err := http.Post(base+path, "application/json", bytes.NewReader(anthropicBody("go EX[s7]")))
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return string(b)
	}
	if out := post("/v1/messages"); !strings.Contains(out, "event: message_stop") || !strings.Contains(out, `"stop_reason":"tool_use"`) || !strings.Contains(out, "hi s7") {
		t.Fatalf("anthropic stream:\n%s", out)
	}
	if out := post("/v1/chat/completions"); !strings.Contains(out, "data: [DONE]") || !strings.Contains(out, `"finish_reason":"tool_calls"`) {
		t.Fatalf("openai stream:\n%s", out)
	}
	if got := u.ByMarker("s7"); len(got) != 2 {
		t.Fatalf("ByMarker(s7) = %d requests, want 2", len(got))
	}
	if tail := u.Tail(1); len(tail) != 1 || !strings.Contains(tail[0], `marker="s7"`) {
		t.Fatalf("Tail = %q", tail)
	}
	u.SetScript(func(*UpstreamRequest, int) UpstreamReply { return UpstreamReply{Status: 529, Body: `{"error":"busy"}`} })
	resp, err := http.Post(base+"/v1/messages", "application/json", bytes.NewReader(anthropicBody("x")))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 529 {
		t.Fatalf("scripted status = %d, want 529", resp.StatusCode)
	}
	if ExtractPaneID("opened p-abc_1 now") != "p-abc_1" || ExtractSnapshotRef("[e12] button Buy\n[e13] link", "buy") != "e12" {
		t.Fatal("ExtractPaneID / ExtractSnapshotRef")
	}
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}
