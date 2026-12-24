// Tests for local-network HTTPS authority and leaf certificate lifecycle.
// Spec: docs/v1.5.0/ax20-tailscale-optional.md section D5 ("Tests of ax23").
package lannet

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"io"
	"math/big"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

type fakeClock struct {
	t time.Time
}

func (f *fakeClock) now() time.Time {
	return f.t
}

func (f *fakeClock) advance(d time.Duration) {
	f.t = f.t.Add(d)
}

func certFingerprintSHA256(der []byte) string {
	sum := sha256.Sum256(der)
	return formatGroupedHex(sum[:])
}

func certFingerprintSHA1(der []byte) string {
	sum := sha1.Sum(der)
	return formatGroupedHex(sum[:])
}

func mustPrefixes(t *testing.T, raw ...string) []netip.Prefix {
	t.Helper()
	out := make([]netip.Prefix, 0, len(raw))
	for _, s := range raw {
		p, err := netip.ParsePrefix(s)
		if err != nil {
			t.Fatalf("parse prefix %q: %v", s, err)
		}
		out = append(out, p)
	}
	return out
}

func mustAddrs(t *testing.T, raw ...string) []netip.Addr {
	t.Helper()
	out := make([]netip.Addr, 0, len(raw))
	for _, s := range raw {
		a, err := netip.ParseAddr(s)
		if err != nil {
			t.Fatalf("parse addr %q: %v", s, err)
		}
		out = append(out, a)
	}
	return out
}

func loadCA(t *testing.T, stateDir string) (*x509.Certificate, *ecdsa.PrivateKey, *x509.CertPool) {
	t.Helper()
	lanDir := filepath.Join(stateDir, "lan")

	crtBytes, err := os.ReadFile(filepath.Join(lanDir, "ca.crt"))
	if err != nil {
		t.Fatalf("read ca.crt: %v", err)
	}
	crtBlock, _ := pem.Decode(crtBytes)
	if crtBlock == nil || crtBlock.Type != "CERTIFICATE" {
		t.Fatalf("ca.crt: expected CERTIFICATE PEM block, got %v", crtBlock)
	}
	caCert, err := x509.ParseCertificate(crtBlock.Bytes)
	if err != nil {
		t.Fatalf("parse ca.crt: %v", err)
	}

	keyBytes, err := os.ReadFile(filepath.Join(lanDir, "ca.key"))
	if err != nil {
		t.Fatalf("read ca.key: %v", err)
	}
	keyBlock, _ := pem.Decode(keyBytes)
	if keyBlock == nil {
		t.Fatalf("ca.key: expected PEM block")
	}

	var parsedKey any
	switch keyBlock.Type {
	case "EC PRIVATE KEY":
		parsedKey, err = x509.ParseECPrivateKey(keyBlock.Bytes)
	case "PRIVATE KEY":
		parsedKey, err = x509.ParsePKCS8PrivateKey(keyBlock.Bytes)
	default:
		t.Fatalf("ca.key: unexpected PEM type %q", keyBlock.Type)
	}
	if err != nil {
		t.Fatalf("parse ca.key (%s): %v", keyBlock.Type, err)
	}
	ecKey, ok := parsedKey.(*ecdsa.PrivateKey)
	if !ok {
		t.Fatalf("ca.key: expected *ecdsa.PrivateKey, got %T", parsedKey)
	}

	pool := x509.NewCertPool()
	pool.AddCert(caCert)
	return caCert, ecKey, pool
}

func randomSerial(t *testing.T) *big.Int {
	t.Helper()
	limit := new(big.Int).Lsh(big.NewInt(1), 127)
	s, err := rand.Int(rand.Reader, limit)
	if err != nil {
		t.Fatalf("rand serial: %v", err)
	}
	return s.Add(s, big.NewInt(1))
}

func signTestCert(t *testing.T, parent *x509.Certificate, parentKey *ecdsa.PrivateKey, tmpl *x509.Certificate) (*x509.Certificate, *ecdsa.PrivateKey) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate test key: %v", err)
	}
	if tmpl.SerialNumber == nil {
		tmpl.SerialNumber = randomSerial(t)
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, parent, &priv.PublicKey, parentKey)
	if err != nil {
		t.Fatalf("create test cert: %v", err)
	}
	parsed, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatalf("parse test cert: %v", err)
	}
	return parsed, priv
}

func assertNoLoopbackOrLocalhost(t *testing.T, label string, cert *x509.Certificate) {
	t.Helper()
	for _, dns := range cert.DNSNames {
		if strings.EqualFold(dns, "localhost") {
			t.Errorf("%s: DNSNames contains %q", label, dns)
		}
	}
	for _, dns := range cert.PermittedDNSDomains {
		if strings.EqualFold(dns, "localhost") {
			t.Errorf("%s: PermittedDNSDomains contains %q", label, dns)
		}
	}
	for _, ip := range cert.IPAddresses {
		if ip.IsLoopback() {
			t.Errorf("%s: IPAddresses contains loopback %s", label, ip)
		}
	}
	loopbackV4 := net.ParseIP("127.0.0.1")
	loopbackV6 := net.ParseIP("::1")
	for _, ipNet := range cert.PermittedIPRanges {
		if ipNet.Contains(loopbackV4) || ipNet.Contains(loopbackV6) {
			t.Errorf("%s: PermittedIPRanges %s covers loopback", label, ipNet)
		}
	}
}

func assertServerAuthOnly(t *testing.T, label string, ekus []x509.ExtKeyUsage) {
	t.Helper()
	if len(ekus) != 1 || ekus[0] != x509.ExtKeyUsageServerAuth {
		t.Errorf("%s: ExtKeyUsage = %v, want [ExtKeyUsageServerAuth]", label, ekus)
	}
}

func assertECDSAP256(t *testing.T, label string, cert *x509.Certificate) {
	t.Helper()
	pub, ok := cert.PublicKey.(*ecdsa.PublicKey)
	if !ok {
		t.Fatalf("%s: expected *ecdsa.PublicKey, got %T", label, cert.PublicKey)
	}
	if pub.Curve != elliptic.P256() {
		t.Errorf("%s: curve = %v, want P-256", label, pub.Curve.Params().Name)
	}
}

func TestLeafChainsToAuthority(t *testing.T) {
	clk := &fakeClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	stateDir := t.TempDir()
	name := "ngom-pc"
	subnets := mustPrefixes(t, "192.168.1.0/24")

	c, err := NewCert(stateDir, name, subnets, clk.now)
	if err != nil {
		t.Fatalf("NewCert: %v", err)
	}

	changed, err := c.Ensure(mustAddrs(t, "192.168.1.10", "10.0.0.5", "127.0.0.1", "::1"), clk.now())
	if err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	if !changed {
		t.Fatalf("first Ensure returned changed=false, want true")
	}

	ca, _, pool := loadCA(t, stateDir)
	if wantCN := "Kheira (" + name + ")"; ca.Subject.CommonName != wantCN {
		t.Errorf("CA Subject.CommonName = %q, want %q", ca.Subject.CommonName, wantCN)
	}
	assertECDSAP256(t, "CA", ca)
	if !ca.IsCA {
		t.Errorf("CA IsCA = false, want true")
	}
	if ca.MaxPathLen != 0 || !ca.MaxPathLenZero {
		t.Errorf("CA MaxPathLen=%d MaxPathLenZero=%v, want 0 and true", ca.MaxPathLen, ca.MaxPathLenZero)
	}
	if !ca.PermittedDNSDomainsCritical {
		t.Errorf("CA PermittedDNSDomainsCritical = false, want true")
	}
	assertServerAuthOnly(t, "CA", ca.ExtKeyUsage)
	caDays := ca.NotAfter.Sub(ca.NotBefore).Hours() / 24
	if caDays < 3649 || caDays > 3655 {
		t.Errorf("CA validity = %.1f days, want ~10 years", caDays)
	}
	assertNoLoopbackOrLocalhost(t, "CA", ca)

	tlsCert, err := c.GetCertificate(nil)
	if err != nil {
		t.Fatalf("GetCertificate: %v", err)
	}
	if tlsCert == nil || len(tlsCert.Certificate) == 0 {
		t.Fatalf("GetCertificate returned empty cert")
	}
	leaf, err := x509.ParseCertificate(tlsCert.Certificate[0])
	if err != nil {
		t.Fatalf("parse leaf: %v", err)
	}
	if leaf.IsCA {
		t.Errorf("leaf IsCA = true, want false")
	}
	assertECDSAP256(t, "leaf", leaf)
	assertServerAuthOnly(t, "leaf", leaf.ExtKeyUsage)
	assertNoLoopbackOrLocalhost(t, "leaf", leaf)

	// Leaf must contain the in-subnet IP and skip out-of-subnet and loopback IPs.
	foundInSubnet := false
	for _, ip := range leaf.IPAddresses {
		if ip.Equal(net.ParseIP("192.168.1.10")) {
			foundInSubnet = true
		}
		if ip.Equal(net.ParseIP("10.0.0.5")) {
			t.Errorf("leaf unexpectedly includes out-of-subnet IP 10.0.0.5")
		}
	}
	if !foundInSubnet {
		t.Errorf("leaf missing in-subnet IP 192.168.1.10; got %v", leaf.IPAddresses)
	}

	verifyAt := clk.now().Add(time.Hour)
	for _, target := range []string{"192.168.1.10", name, name + ".local"} {
		if _, err := leaf.Verify(x509.VerifyOptions{
			Roots:       pool,
			CurrentTime: verifyAt,
			DNSName:     target,
		}); err != nil {
			t.Errorf("leaf.Verify(%q) failed: %v", target, err)
		}
	}

	if _, err := leaf.Verify(x509.VerifyOptions{
		Roots:       pool,
		CurrentTime: verifyAt,
		DNSName:     "10.0.0.5",
	}); err == nil {
		t.Errorf("leaf.Verify(10.0.0.5) succeeded, want error")
	}
}

func TestNameLimits(t *testing.T) {
	clk := &fakeClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	stateDir := t.TempDir()
	name := "ngom-pc"
	subnets := mustPrefixes(t, "192.168.1.0/24")

	if _, err := NewCert(stateDir, name, subnets, clk.now); err != nil {
		t.Fatalf("NewCert: %v", err)
	}
	ca, caKey, pool := loadCA(t, stateDir)
	now := clk.now()

	cases := []struct {
		label  string
		target string
		dns    []string
		ips    []net.IP
	}{
		{label: "example.com", target: "example.com", dns: []string{"example.com"}},
		{label: "8.8.8.8", target: "8.8.8.8", ips: []net.IP{net.ParseIP("8.8.8.8")}},
		{label: "localhost", target: "localhost", dns: []string{"localhost"}},
	}

	for _, tc := range cases {
		t.Run(tc.label, func(t *testing.T) {
			tmpl := &x509.Certificate{
				Subject:     pkix.Name{CommonName: tc.label},
				NotBefore:   now.Add(-time.Minute),
				NotAfter:    now.Add(30 * 24 * time.Hour),
				KeyUsage:    x509.KeyUsageDigitalSignature,
				ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
				DNSNames:    tc.dns,
				IPAddresses: tc.ips,
			}
			leaf, _ := signTestCert(t, ca, caKey, tmpl)
			if _, err := leaf.Verify(x509.VerifyOptions{
				Roots:       pool,
				CurrentTime: now,
				DNSName:     tc.target,
			}); err == nil {
				t.Errorf("leaf for %s unexpectedly verified against CA", tc.target)
			}
		})
	}
}

func TestCannotSignPrograms(t *testing.T) {
	clk := &fakeClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	stateDir := t.TempDir()
	name := "ngom-pc"
	subnets := mustPrefixes(t, "192.168.1.0/24")

	if _, err := NewCert(stateDir, name, subnets, clk.now); err != nil {
		t.Fatalf("NewCert: %v", err)
	}
	ca, caKey, pool := loadCA(t, stateDir)
	now := clk.now()

	codeSignLeaf, _ := signTestCert(t, ca, caKey, &x509.Certificate{
		Subject:     pkix.Name{CommonName: name},
		NotBefore:   now.Add(-time.Minute),
		NotAfter:    now.Add(30 * 24 * time.Hour),
		KeyUsage:    x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageCodeSigning},
		DNSNames:    []string{name},
		IPAddresses: []net.IP{net.ParseIP("192.168.1.10")},
	})

	if _, err := codeSignLeaf.Verify(x509.VerifyOptions{
		Roots:       pool,
		CurrentTime: now,
		DNSName:     name,
		KeyUsages:   []x509.ExtKeyUsage{x509.ExtKeyUsageCodeSigning},
	}); err == nil {
		t.Errorf("code-signing leaf verified with ExtKeyUsageCodeSigning, want error")
	}

	if _, err := codeSignLeaf.Verify(x509.VerifyOptions{
		Roots:       pool,
		CurrentTime: now,
		DNSName:     name,
	}); err == nil {
		t.Errorf("code-signing leaf verified with default ServerAuth, want error")
	}

	// MaxPathLen: 0 must prevent an intermediate CA signed by the authority from chaining another leaf.
	interCA, interKey := signTestCert(t, ca, caKey, &x509.Certificate{
		Subject:               pkix.Name{CommonName: "Intermediate"},
		NotBefore:             now.Add(-time.Minute),
		NotAfter:              now.Add(365 * 24 * time.Hour),
		BasicConstraintsValid: true,
		IsCA:                  true,
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	})
	subLeaf, _ := signTestCert(t, interCA, interKey, &x509.Certificate{
		Subject:     pkix.Name{CommonName: name},
		NotBefore:   now.Add(-time.Minute),
		NotAfter:    now.Add(30 * 24 * time.Hour),
		KeyUsage:    x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames:    []string{name},
		IPAddresses: []net.IP{net.ParseIP("192.168.1.10")},
	})
	intermediates := x509.NewCertPool()
	intermediates.AddCert(interCA)
	if _, err := subLeaf.Verify(x509.VerifyOptions{
		Roots:         pool,
		Intermediates: intermediates,
		CurrentTime:   now,
		DNSName:       name,
	}); err == nil {
		t.Errorf("leaf chained through intermediate CA unexpectedly verified with MaxPathLen=0")
	}
}

func TestRenewsBelow30Days(t *testing.T) {
	base := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	clk := &fakeClock{t: base}
	stateDir := t.TempDir()
	addrs := mustAddrs(t, "192.168.1.10")

	c, err := NewCert(stateDir, "ngom-pc", mustPrefixes(t, "192.168.1.0/24"), clk.now)
	if err != nil {
		t.Fatalf("NewCert: %v", err)
	}
	changed, err := c.Ensure(addrs, clk.now())
	if err != nil {
		t.Fatalf("initial Ensure: %v", err)
	}
	if !changed {
		t.Fatalf("initial Ensure changed=false, want true")
	}
	fp1 := c.PageFingerprint()
	exp1 := c.NotAfter()

	// 366 days elapsed => 31 days left (> 30): must NOT renew.
	clk.advance(366 * 24 * time.Hour)
	changed, err = c.Ensure(addrs, clk.now())
	if err != nil {
		t.Fatalf("Ensure at 366d: %v", err)
	}
	if changed {
		t.Errorf("Ensure at 366d (31d remaining) changed=true, want false")
	}
	if got := c.PageFingerprint(); got != fp1 {
		t.Errorf("fingerprint changed at 366d: got %q, want %q", got, fp1)
	}
	if got := c.NotAfter(); !got.Equal(exp1) {
		t.Errorf("NotAfter changed at 366d: got %v, want %v", got, exp1)
	}

	// 368 days elapsed => 29 days left (<= 30): MUST renew.
	clk.t = base.Add(368 * 24 * time.Hour)
	changed, err = c.Ensure(addrs, clk.now())
	if err != nil {
		t.Fatalf("Ensure at 368d: %v", err)
	}
	if !changed {
		t.Fatalf("Ensure at 368d (29d remaining) changed=false, want true")
	}
	if got := c.PageFingerprint(); got == fp1 {
		t.Errorf("fingerprint did not change on renewal")
	}
	wantExp := clk.now().Add(397 * 24 * time.Hour).Truncate(time.Second)
	if got := c.NotAfter().Truncate(time.Second); !got.Equal(wantExp) {
		t.Errorf("new NotAfter = %v, want %v", got, wantExp)
	}
}

func TestRenewsWhenAddressChanges(t *testing.T) {
	base := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	clk := &fakeClock{t: base}
	stateDir := t.TempDir()

	c, err := NewCert(stateDir, "ngom-pc", mustPrefixes(t, "192.168.1.0/24"), clk.now)
	if err != nil {
		t.Fatalf("NewCert: %v", err)
	}
	if changed, err := c.Ensure(mustAddrs(t, "192.168.1.10"), clk.now()); err != nil || !changed {
		t.Fatalf("initial Ensure: changed=%v err=%v", changed, err)
	}

	moved := base.Add(2 * time.Hour)
	clk.t = moved
	changed, err := c.Ensure(mustAddrs(t, "192.168.1.20"), clk.now())
	if err != nil {
		t.Fatalf("Ensure with new address: %v", err)
	}
	if !changed {
		t.Fatalf("Ensure with new address changed=false, want true")
	}
	from, at := c.LastChange()
	if from != "192.168.1.10" {
		t.Errorf("LastChange from = %q, want %q", from, "192.168.1.10")
	}
	if !at.Equal(moved) {
		t.Errorf("LastChange at = %v, want %v", at, moved)
	}

	// Same address again must not re-issue or overwrite LastChange.
	clk.t = moved.Add(time.Hour)
	changed, err = c.Ensure(mustAddrs(t, "192.168.1.20"), clk.now())
	if err != nil {
		t.Fatalf("Ensure with same address: %v", err)
	}
	if changed {
		t.Errorf("Ensure with same address changed=true, want false")
	}
	from2, at2 := c.LastChange()
	if from2 != "192.168.1.10" || !at2.Equal(moved) {
		t.Errorf("LastChange overwritten: got (%q, %v), want (%q, %v)", from2, at2, "192.168.1.10", moved)
	}
}

func TestPageFingerprintIsTheLeafs(t *testing.T) {
	clk := &fakeClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	stateDir := t.TempDir()

	c, err := NewCert(stateDir, "ngom-pc", mustPrefixes(t, "192.168.1.0/24"), clk.now)
	if err != nil {
		t.Fatalf("NewCert: %v", err)
	}
	if _, err := c.Ensure(mustAddrs(t, "192.168.1.10"), clk.now()); err != nil {
		t.Fatalf("Ensure: %v", err)
	}

	tlsCert, err := c.GetCertificate(nil)
	if err != nil {
		t.Fatalf("GetCertificate: %v", err)
	}
	wantLeaf := certFingerprintSHA256(tlsCert.Certificate[0])
	pageFP := c.PageFingerprint()
	if pageFP != wantLeaf {
		t.Errorf("PageFingerprint() = %q, want %q", pageFP, wantLeaf)
	}

	ca, _, _ := loadCA(t, stateDir)
	caSHA256, caSHA1 := c.AuthorityFingerprints()
	if caSHA256 == "" || caSHA1 == "" {
		t.Fatalf("AuthorityFingerprints returned empty value: sha256=%q sha1=%q", caSHA256, caSHA1)
	}
	if pageFP == caSHA256 {
		t.Errorf("PageFingerprint() equals authority SHA-256 (%q); must be the leaf's", pageFP)
	}
	if wantCA256 := certFingerprintSHA256(ca.Raw); caSHA256 != wantCA256 {
		t.Errorf("AuthorityFingerprints sha256 = %q, want %q", caSHA256, wantCA256)
	}
	if wantCA1 := certFingerprintSHA1(ca.Raw); caSHA1 != wantCA1 {
		t.Errorf("AuthorityFingerprints sha1 = %q, want %q", caSHA1, wantCA1)
	}
}

func TestKeptAcrossRestart(t *testing.T) {
	clk := &fakeClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	stateDir := t.TempDir()
	name := "ngom-pc"
	subnets := mustPrefixes(t, "192.168.1.0/24")
	addrs := mustAddrs(t, "192.168.1.10")

	c1, err := NewCert(stateDir, name, subnets, clk.now)
	if err != nil {
		t.Fatalf("first NewCert: %v", err)
	}
	if _, err := c1.Ensure(addrs, clk.now()); err != nil {
		t.Fatalf("first Ensure: %v", err)
	}
	ca256_1, ca1_1 := c1.AuthorityFingerprints()
	pageFP1 := c1.PageFingerprint()

	c2, err := NewCert(stateDir, name, subnets, clk.now)
	if err != nil {
		t.Fatalf("second NewCert: %v", err)
	}
	ca256_2, ca1_2 := c2.AuthorityFingerprints()
	if ca256_2 != ca256_1 || ca1_2 != ca1_1 {
		t.Errorf("authority fingerprints changed across restart: got (%q, %q), want (%q, %q)", ca256_2, ca1_2, ca256_1, ca1_1)
	}
	changed, err := c2.Ensure(addrs, clk.now())
	if err != nil {
		t.Fatalf("second Ensure: %v", err)
	}
	if changed {
		t.Errorf("second Ensure after restart changed=true, want false")
	}
	if pageFP2 := c2.PageFingerprint(); pageFP2 != pageFP1 {
		t.Errorf("page fingerprint changed across restart: got %q, want %q", pageFP2, pageFP1)
	}
}

func TestKeyFileIsPrivate(t *testing.T) {
	clk := &fakeClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	stateDir := t.TempDir()

	if _, err := NewCert(stateDir, "ngom-pc", mustPrefixes(t, "192.168.1.0/24"), clk.now); err != nil {
		t.Fatalf("NewCert: %v", err)
	}

	info, err := os.Stat(filepath.Join(stateDir, "lan", "ca.key"))
	if err != nil {
		t.Fatalf("stat ca.key: %v", err)
	}
	if !info.Mode().IsRegular() {
		t.Fatalf("ca.key is not a regular file: %v", info.Mode())
	}
	if runtime.GOOS != "windows" {
		if perm := info.Mode().Perm(); perm != 0o600 {
			t.Errorf("ca.key perm = %#o, want 0600", perm)
		}
	}
}

func TestCertFileIsWritten(t *testing.T) {
	clk := &fakeClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	stateDir := t.TempDir()

	c, err := NewCert(stateDir, "ngom-pc", mustPrefixes(t, "192.168.1.0/24"), clk.now)
	if err != nil {
		t.Fatalf("NewCert: %v", err)
	}

	got, err := c.CertFile()
	if err != nil {
		t.Fatalf("CertFile: %v", err)
	}
	onDisk, err := os.ReadFile(filepath.Join(stateDir, "lan", "ca.crt"))
	if err != nil {
		t.Fatalf("read ca.crt: %v", err)
	}
	if !bytes.Equal(got, onDisk) {
		t.Errorf("CertFile bytes differ from ca.crt on disk")
	}
	if bytes.Contains(got, []byte("PRIVATE KEY")) {
		t.Errorf("CertFile contains PRIVATE KEY material")
	}

	block, rest := pem.Decode(got)
	if block == nil || block.Type != "CERTIFICATE" {
		t.Fatalf("CertFile: expected CERTIFICATE PEM block, got %v", block)
	}
	if len(bytes.TrimSpace(rest)) != 0 {
		t.Errorf("CertFile: expected single PEM block, found trailing data")
	}
	parsed, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		t.Fatalf("parse CertFile cert: %v", err)
	}
	ca, _, _ := loadCA(t, stateDir)
	if !parsed.Equal(ca) {
		t.Errorf("CertFile cert does not match CA")
	}
}

func TestTLSRoundTripOnLoopback(t *testing.T) {
	clk := &fakeClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	stateDir := t.TempDir()
	name := "ngom-pc"

	c, err := NewCert(stateDir, name, mustPrefixes(t, "192.168.1.0/24"), clk.now)
	if err != nil {
		t.Fatalf("NewCert: %v", err)
	}
	if _, err := c.Ensure(mustAddrs(t, "192.168.1.10"), clk.now()); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	_, _, pool := loadCA(t, stateDir)

	rawLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen: %v", err)
	}
	tlsLn := tls.NewListener(rawLn, &tls.Config{
		GetCertificate: c.GetCertificate,
		MinVersion:     tls.VersionTLS13,
	})
	t.Cleanup(func() { _ = tlsLn.Close() })

	go func() {
		for {
			conn, err := tlsLn.Accept()
			if err != nil {
				return
			}
			go func(nc net.Conn) {
				defer nc.Close()
				_, _ = io.WriteString(nc, "ok")
			}(conn)
		}
	}()

	dialAndCheck := func(serverName, wantFP string) {
		t.Helper()
		conn, err := tls.Dial("tcp", tlsLn.Addr().String(), &tls.Config{
			RootCAs:    pool,
			ServerName: serverName,
			MinVersion: tls.VersionTLS13,
			Time:       clk.now,
		})
		if err != nil {
			t.Fatalf("tls.Dial(%q): %v", serverName, err)
		}
		defer conn.Close()

		state := conn.ConnectionState()
		if len(state.PeerCertificates) == 0 {
			t.Fatalf("tls.Dial(%q): no peer certs", serverName)
		}
		if gotFP := certFingerprintSHA256(state.PeerCertificates[0].Raw); gotFP != wantFP {
			t.Errorf("tls.Dial(%q) peer fingerprint = %q, want %q", serverName, gotFP, wantFP)
		}
		body, err := io.ReadAll(conn)
		if err != nil {
			t.Fatalf("read(%q): %v", serverName, err)
		}
		if string(body) != "ok" {
			t.Errorf("body(%q) = %q, want %q", serverName, body, "ok")
		}
	}

	oldFP := c.PageFingerprint()
	dialAndCheck(name, oldFP)
	dialAndCheck(name+".local", oldFP)

	// Renew certificate with a new address; next handshake on the same listener must serve it.
	clk.advance(time.Hour)
	changed, err := c.Ensure(mustAddrs(t, "192.168.1.25"), clk.now())
	if err != nil {
		t.Fatalf("Ensure renewal: %v", err)
	}
	if !changed {
		t.Fatalf("Ensure renewal changed=false, want true")
	}
	newFP := c.PageFingerprint()
	if newFP == oldFP {
		t.Fatalf("fingerprint did not change after renewal")
	}

	dialAndCheck(name, newFP)
}

func TestRejectsLocalhostAndLoopback(t *testing.T) {
	clk := &fakeClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	cases := []struct {
		label   string
		name    string
		subnets []netip.Prefix
	}{
		{label: "name=localhost", name: "localhost", subnets: mustPrefixes(t, "192.168.1.0/24")},
		{label: "name=127.0.0.1", name: "127.0.0.1", subnets: mustPrefixes(t, "192.168.1.0/24")},
		{label: "name=empty", name: "", subnets: mustPrefixes(t, "192.168.1.0/24")},
		{label: "subnet=127.0.0.0/8", name: "ngom-pc", subnets: mustPrefixes(t, "127.0.0.0/8")},
		{label: "subnet=::1/128", name: "ngom-pc", subnets: mustPrefixes(t, "::1/128")},
	}

	for _, tc := range cases {
		t.Run(tc.label, func(t *testing.T) {
			if _, err := NewCert(t.TempDir(), tc.name, tc.subnets, clk.now); err == nil {
				t.Errorf("NewCert(%q, %v) succeeded, want error", tc.name, tc.subnets)
			}
		})
	}
}
