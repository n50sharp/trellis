package priv

import (
	"context"
	"errors"
	"io"
	"strings"
	"testing"
)

func newSrv(t *testing.T) (*Server, *fakeOps, *[]string) {
	t.Helper()
	f := &fakeOps{}
	var audit []string
	return &Server{Root: "/home/u/.local/share/trellis", OwnerID: "1000", Ops: f,
		Audit: func(peer string, r Request, resp Response) {
			audit = append(audit, peer+" "+r.Op+" "+resp.Code)
		}}, f, &audit
}

func TestValidateNames(t *testing.T) {
	root := "/r"
	bad := []string{"", "root", "trellis-a-", "trellis-a-UPPER", "trellis-a-x y", "trellis-a-x;rm", "trellis-a-" + strings.Repeat("a", 33), "trellis-a-../x", "other-trellis-a-x"}
	for _, n := range bad {
		for _, op := range []string{OpAccountCreate, OpAccountDelete} {
			if err := (Request{Op: op, Name: n}).Validate(root); err == nil {
				t.Errorf("%s %q should be refused", op, n)
			}
		}
	}
	for _, n := range []string{"trellis-a-coder", "trellis-a-a", "trellis-a-" + strings.Repeat("a", 32), "trellis-a-x-1"} {
		if err := (Request{Op: OpAccountCreate, Name: n}).Validate(root); err != nil {
			t.Errorf("%q: %v", n, err)
		}
	}
}

func TestValidateACLPaths(t *testing.T) {
	root := "/home/u/.local/share/trellis"
	ok := func(p string) error {
		return Request{Op: OpACLApply, Path: p, Account: "trellis-a-x", Rights: RightRead}.Validate(root)
	}
	for _, p := range []string{root, root + "/agents/x", root + "/ws/x/deep", root + "/core/agent-x.sock"} { // core/ = serve_proc CoreDir in isolation
		if err := ok(p); err != nil {
			t.Errorf("%s: %v", p, err)
		}
	}
	for _, p := range []string{"/etc", "/", "/home/u", root + "/../.ssh", root + "/agents/../../x", root + "x", "relative/path", ""} {
		if err := ok(p); err == nil {
			t.Errorf("%q should be refused", p)
		}
	}
	if err := (Request{Op: OpACLApply, Path: root, Account: "root", Rights: RightRead}).Validate(root); err == nil {
		t.Error("account root must be refused")
	}
	if err := (Request{Op: OpACLApply, Path: root, Account: "trellis-a-x", Rights: "full"}).Validate(root); err == nil {
		t.Error("rights full must be refused")
	}
}

func TestUnknownOpsAndFieldsRefused(t *testing.T) {
	srv, f, _ := newSrv(t)
	c := pipeServer(srv, "1000")
	for _, op := range []string{"exec", "shell", "chmod", ""} {
		if _, err := c.Call(context.Background(), Request{Op: op}); err == nil {
			t.Errorf("op %q accepted", op)
		}
	}
	if _, err := ParseRequest([]byte(`{"op":"hello","cmd":"id"}`)); err == nil {
		t.Error("unknown field accepted")
	}
	if _, err := ParseRequest([]byte(`{"op":"hello"} {"op":"x"}`)); err == nil {
		t.Error("trailing data accepted")
	}
	if f.count() != 0 {
		t.Fatalf("ops ran for refused requests: %v", f.calls)
	}
}

func TestWrongPeerRefusedBeforeAnything(t *testing.T) {
	for _, peer := range []string{"1001", "0", ""} {
		srv, f, audit := newSrv(t)
		c := pipeServer(srv, peer)
		_, err := c.Call(context.Background(), Request{Op: OpAccountCreate, Name: "trellis-a-x"})
		var re *RefusedError
		if !errors.As(err, &re) || re.Code != CodeRefused {
			t.Fatalf("peer %q: err = %v", peer, err)
		}
		if f.count() != 0 {
			t.Fatalf("peer %q reached ops", peer)
		}
		if len(*audit) != 1 {
			t.Fatalf("refusal not audited: %v", *audit)
		}
	}
}

func TestOwnerCallsReachOpsAndAreAudited(t *testing.T) {
	srv, f, audit := newSrv(t)
	c := pipeServer(srv, "1000")
	ctx := context.Background()
	if err := c.Detect(ctx); err != nil {
		t.Fatal(err)
	}
	resp, err := c.CreateAccount(ctx, "trellis-a-coder")
	if err != nil || resp.UID != 1234 {
		t.Fatalf("create: %+v %v", resp, err)
	}
	if err := c.ApplyACL(ctx, srv.Root+"/agents/coder", "trellis-a-coder", RightWrite); err != nil {
		t.Fatal(err)
	}
	if err := c.DeleteAccount(ctx, "trellis-a-coder"); err != nil {
		t.Fatal(err)
	}
	want := []call{{"create", "trellis-a-coder", "", ""}, {"acl", srv.Root + "/agents/coder", "trellis-a-coder", "write"}, {"delete", "trellis-a-coder", "", ""}}
	if len(f.calls) != 3 || f.calls[0] != want[0] || f.calls[1] != want[1] || f.calls[2] != want[2] {
		t.Fatalf("calls = %v", f.calls)
	}
	if len(*audit) != 4 {
		t.Fatalf("audit = %v", *audit)
	}
}

func TestACLOutsideRootNeverReachesOps(t *testing.T) {
	srv, f, _ := newSrv(t)
	c := pipeServer(srv, "1000")
	if err := c.ApplyACL(context.Background(), "/etc/shadow", "trellis-a-x", RightRead); err == nil {
		t.Fatal("outside path accepted")
	}
	if f.count() != 0 {
		t.Fatal("ops reached")
	}
}

func TestLaunchAsWithoutProcsNotImplemented(t *testing.T) {
	srv, f, _ := newSrv(t)
	c := pipeServer(srv, "1000")
	_, err := c.LaunchAs(context.Background(), "trellis-a-x", nil, nil, "")
	var re *RefusedError
	if !errors.As(err, &re) || re.Code != CodeNotYet || f.count() != 0 {
		t.Fatalf("err = %v calls=%v", err, f.calls)
	}
}

type bufConn struct {
	in  *strings.Reader
	out strings.Builder
}

func (b *bufConn) Read(p []byte) (int, error)  { return b.in.Read(p) }
func (b *bufConn) Write(p []byte) (int, error) { return b.out.Write(p) }
func (b *bufConn) Close() error                { return nil }

func TestOversizeRequestRefused(t *testing.T) {
	srv, f, _ := newSrv(t)
	srv.PeerOf = func(io.ReadWriteCloser) (string, error) { return "1000", nil }
	big := `{"op":"acl.apply","path":"/` + strings.Repeat("a", 5000) + `","account":"trellis-a-x","rights":"read"}` + "\n"
	c := &bufConn{in: strings.NewReader(big)}
	srv.Handle(context.Background(), c)
	if !strings.Contains(c.out.String(), "too large") || f.count() != 0 {
		t.Fatalf("answer = %s", c.out.String())
	}
}

func TestOpsFailureIsAnswered(t *testing.T) {
	srv, f, _ := newSrv(t)
	f.fail = errors.New("useradd exploded")
	c := pipeServer(srv, "1000")
	_, err := c.CreateAccount(context.Background(), "trellis-a-x")
	var re *RefusedError
	if !errors.As(err, &re) || re.Code != CodeFailed {
		t.Fatalf("err = %v", err)
	}
}

func itoa(i int) string { return fmtInt(i) }
func fmtInt(i int) string {
	if i == 0 {
		return "0"
	}
	s := ""
	for ; i > 0; i /= 10 {
		s = string(rune('0'+i%10)) + s
	}
	return s
}
