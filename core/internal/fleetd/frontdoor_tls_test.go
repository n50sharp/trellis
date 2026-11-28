// R35/R36: front door https with a fake certificate source, the http->https redirect, and https links.
package fleetd

import (
	"context"
	"crypto/tls"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/tailnet"
)

const testDNS = "trellis-overlord-o.tail1234.ts.net"

func httpsClient(from *tailnet.FakeNode, hostport string, cfg *tls.Config) *http.Client {
	return &http.Client{Timeout: 5 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{DisableKeepAlives: true, TLSClientConfig: cfg,
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) { return from.Dial(ctx, "tcp", hostport) }}}
}

func TestFrontDoorHTTPS(t *testing.T) {
	fn := tailnet.NewFakeNet()
	ov := newSide(t, fn, "trellis-overlord-o", tailnet.TagOverlord)
	pool, err := ov.node.EnableHTTPS(testDNS)
	if err != nil {
		t.Fatal(err)
	}
	if err := ov.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}
	client := fn.AddNode(tailnet.Peer{Host: "laptop", Online: true})
	addr, _ := ov.node.Self().Addr()

	for _, port := range []string{"4443", "443"} {
		hp := net.JoinHostPort(addr.String(), port)
		resp, err := httpsClient(client, hp, &tls.Config{RootCAs: pool, ServerName: testDNS}).Get("https://" + testDNS + "/v1/realm")
		if err != nil {
			t.Fatalf("https on :%s: %v", port, err)
		}
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != 200 || !strings.Contains(string(b), "realm") {
			t.Fatalf("https :%s = %d %s", port, resp.StatusCode, b)
		}
		// A browser page request over plain http goes to https.
		req, _ := http.NewRequest("GET", "http://"+hp+"/mission/?x=1", nil)
		req.Header.Set("Accept", "text/html,application/xhtml+xml")
		resp, err = httpsClient(client, hp, nil).Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusPermanentRedirect || resp.Header.Get("Location") != "https://"+testDNS+"/mission/?x=1" {
			t.Fatalf("plain page on :%s = %d Location=%q, want redirect to https://%s/mission/?x=1", port, resp.StatusCode, resp.Header.Get("Location"), testDNS)
		}
		// An API call over plain http (an old paired extension, curl) still answers.
		resp, err = httpsClient(client, hp, nil).Get("http://" + hp + "/v1/realm")
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != 200 {
			t.Fatalf("plain API on :%s = %d, want 200", port, resp.StatusCode)
		}
	}

	if got := ov.rt.RealmStatus().FrontURL; got != "https://"+testDNS {
		t.Fatalf("FrontURL = %q", got)
	}
	if got := getBase(ov.rt.RealmStatus()); got != "https://"+testDNS+"/get" {
		t.Fatalf("install line base = %q, want the https name", got)
	}
}

func TestFrontDoorHTTPSOffKeepsHTTPWithNote(t *testing.T) {
	fn := tailnet.NewFakeNet()
	ov := newSide(t, fn, "trellis-overlord-o", tailnet.TagOverlord)
	if err := ov.start(t, realm.RoleOverlord, nil); err != nil {
		t.Fatal(err)
	}
	st := ov.rt.RealmStatus()
	if st.FrontURL != "" || !strings.Contains(st.HTTPSNote, "HTTPS Certificates") {
		t.Fatalf("status = %+v, want no front url and the enable-HTTPS note", st)
	}
	if got := getBase(st); !strings.HasPrefix(got, "http://trellis-overlord-o:4443/get") {
		t.Fatalf("fallback base = %q", got)
	}
	client := fn.AddNode(tailnet.Peer{Host: "laptop", Online: true})
	addr, _ := ov.node.Self().Addr()
	hp := net.JoinHostPort(addr.String(), "4443")
	resp, err := httpsClient(client, hp, nil).Get("http://" + hp + "/v1/realm")
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("plain front door = %v %v", resp, err)
	}
	resp.Body.Close()
}
