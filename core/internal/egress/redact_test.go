package egress

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"net/url"
	"strings"
	"testing"
)

// secretFormats is the E19-S04 test set: 20 common credential shapes.
var secretFormats = []string{
	"sk-ant-api03-AbCdEf0123456789_xyz-QQ",               // Anthropic
	"sk-proj-0123456789abcdefABCDEF0123456789",           // OpenAI project key
	"sk-0123456789abcdefghijABCDEFGHIJ0123456789ab",      // OpenAI legacy
	"ghp_0123456789abcdefghijABCDEFGHIJ012345",           // GitHub PAT
	"github_pat_11ABCDEFG0123456789_abcdefghijklmnop",    // GitHub fine-grained
	"AKIAIOSFODNN7EXAMPLE",                               // AWS access key id
	"wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",           // AWS secret (slash)
	"xoxb-1234567890-0987654321-AbCdEfGhIjKlMnOp",        // Slack bot
	"AIzaSyA-0123456789abcdefghijklmnopqrstu",            // Google API key
	"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",  // JWT
	"glpat-0123456789abcdefghij",                         // GitLab
	"sk_live_0123456789abcdefghijklmn",                   // Stripe
	"SG.0123456789abcdefghij.ABCDEFGHIJ0123456789abcdef", // SendGrid
	"hf_0123456789abcdefghijABCDEFGHIJabcd",              // Hugging Face
	"npm_0123456789abcdefghijABCDEFGHIJ012345",           // npm
	"pa$$w0rd with spaces & symbols=+/?#",                // password with URL-special bytes
	"0123456789abcdef0123456789abcdef",                   // hex token
	"dGhpcyBpcyBhIGJhc2U2NCBzZWNyZXQ=",                   // base64-looking token
	"Bearer-ish.token~with_unreserved-chars",             // unreserved punctuation
	"pässwört-ünïcode-秘密",                                // non-ASCII
}

func TestRedactFormats(t *testing.T) {
	named := map[string][]byte{}
	for i, s := range secretFormats {
		named[fmt.Sprintf("s%02d", i)] = []byte(s)
	}
	var r Redactor
	r.Set(named)
	for i, s := range secretFormats {
		name := fmt.Sprintf("[redacted:s%02d]", i)
		for _, form := range []string{s, base64.StdEncoding.EncodeToString([]byte(s)), base64.URLEncoding.EncodeToString([]byte(s)),
			url.QueryEscape(s), url.PathEscape(s)} {
			in := "before " + form + " after"
			out := string(r.Redact([]byte(in)))
			if strings.Contains(out, s) || !strings.Contains(out, name) || !strings.HasPrefix(out, "before ") {
				t.Errorf("%q -> %q", in, out)
			}
		}
	}
}

func TestRedactNoMatchReturnsInput(t *testing.T) {
	var r Redactor
	r.Set(map[string][]byte{"k": []byte("secret-value-1"), "short": []byte("abc")})
	in := []byte("nothing here abc")
	if out := r.Redact(in); &out[0] != &in[0] {
		t.Fatal("unchanged input was copied")
	}
	var zero Redactor
	if string(zero.Redact([]byte("x"))) != "x" {
		t.Fatal("zero redactor changed input")
	}
}

// Every split of a body into two chunks gives the same output as redacting it whole.
func TestStreamSplitAtEveryOffset(t *testing.T) {
	var r Redactor
	r.Set(map[string][]byte{"a": []byte("sk-SECRET-123"), "b": []byte("SECRET-123-tail-long")})
	body := []byte("x sk-SECRET-123 y SECRET-123-tail-long z sk-SECRET-12 sk-SECRET-123")
	want := r.Redact(body)
	for cut := 0; cut <= len(body); cut++ {
		for cut2 := cut; cut2 <= len(body); cut2 += 3 {
			s := stream{rules: r.snapshot()}
			var got bytes.Buffer
			got.Write(s.push(body[:cut]))
			got.Write(s.push(body[cut:cut2]))
			got.Write(s.push(body[cut2:]))
			got.Write(s.end())
			if !bytes.Equal(got.Bytes(), want) {
				t.Fatalf("cuts %d,%d: got %q want %q", cut, cut2, got.Bytes(), want)
			}
		}
	}
	// Text that cannot start a secret is not held back.
	s := stream{rules: r.snapshot()}
	if out := s.push([]byte("hello world\n\n")); string(out) != "hello world\n\n" {
		t.Fatalf("held back plain text: %q", out)
	}
}

func TestPackageRedactFollowsRefresh(t *testing.T) {
	h := &Handler{}
	h.Refresh()
	if string(Redact([]byte("tok-123456"))) != "tok-123456" {
		t.Fatal("empty set redacted")
	}
	std.Set(map[string][]byte{"t": []byte("tok-123456")})
	defer std.Set(nil)
	if string(Redact([]byte("a tok-123456 b"))) != "a [redacted:t] b" {
		t.Fatal("package Redact did not use the process-wide set")
	}
}
