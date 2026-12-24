// Local-network HTTPS certificate authority and auto-renewed page certificate.
// Spec: docs/v1.5.0/ax20-tailscale-optional.md section D5.
// Uses only the Go standard library and stands alone without lannet.go.
package lannet

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	caKeyFile, caCertFile     = "ca.key", "ca.crt"
	pageKeyFile, pageCertFile = "page.key", "page.crt"
	pageStateFile             = "page.json"
	caValidityYears           = 10
	pageValidity, renewBefore = 397 * 24 * time.Hour, 30 * 24 * time.Hour
)

var (
	loopbackV4 = netip.AddrFrom4([4]byte{127, 0, 0, 1})
	loopbackV6 = netip.IPv6Loopback()
)

type pageState struct {
	From string    `json:"addr_changed_from,omitempty"`
	At   time.Time `json:"addr_changed_at,omitempty"`
}

// Cert manages Kheira's local-network certificate authority and auto-renewed page certificate.
type Cert struct {
	dir     string
	name    string
	subnets []netip.Prefix
	now     func() time.Time

	caCert *x509.Certificate
	caKey  *ecdsa.PrivateKey
	caPEM  []byte

	mu        sync.RWMutex
	leaf      *tls.Certificate
	leafAddrs []netip.Addr
	lastFrom  string
	lastAt    time.Time
}

// NewCert loads or creates the local-network authority under <stateDir>/lan.
// A nil clock defaults to time.Now.
func NewCert(stateDir, name string, subnets []netip.Prefix, now func() time.Time) (*Cert, error) {
	if now == nil {
		now = time.Now
	}
	cleanName, err := validateName(name)
	if err != nil {
		return nil, err
	}
	cleanSubnets, err := validateSubnets(subnets)
	if err != nil {
		return nil, err
	}
	dir := filepath.Join(stateDir, "lan")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("lannet: create %s: %w", dir, err)
	}
	c := &Cert{dir: dir, name: cleanName, subnets: cleanSubnets, now: now}
	if err := c.loadOrCreateCA(); err != nil {
		return nil, err
	}
	c.loadPage()
	return c, nil
}

// Ensure issues a new page certificate when none exists, when 30 days or fewer remain,
// or when the filtered addresses inside the group's networks changed.
func (c *Cert) Ensure(addresses []netip.Addr, now time.Time) (bool, error) {
	if now.IsZero() {
		now = c.now()
	}
	addrs := c.filterAddresses(addresses)

	c.mu.Lock()
	defer c.mu.Unlock()

	hadLeaf := c.leaf != nil
	addrChanged := hadLeaf && !slices.Equal(c.leafAddrs, addrs)
	expiring := hadLeaf && !now.Add(renewBefore).Before(c.leaf.Leaf.NotAfter)
	if hadLeaf && !addrChanged && !expiring {
		return false, nil
	}

	prevAddrs := c.leafAddrs
	tlsCert, err := c.issueLeaf(addrs, now)
	if err != nil {
		return false, err
	}
	c.leaf, c.leafAddrs = tlsCert, addrs

	if addrChanged {
		if from := firstRemovedAddr(prevAddrs, addrs); from != "" {
			c.lastFrom, c.lastAt = from, now
			data, err := json.Marshal(pageState{From: from, At: now})
			if err != nil {
				return false, err
			}
			if err := writeFileAtomic(filepath.Join(c.dir, pageStateFile), data, 0o600); err != nil {
				return false, err
			}
		}
	}
	return true, nil
}

// GetCertificate satisfies tls.Config.GetCertificate so renewals apply to the next connection.
func (c *Cert) GetCertificate(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if c.leaf == nil {
		return nil, errors.New("lannet: page certificate is not ready")
	}
	return c.leaf, nil
}

// LastChange returns the previous address and timestamp from the most recent address change.
func (c *Cert) LastChange() (string, time.Time) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.lastFrom, c.lastAt
}

// PageFingerprint returns the SHA-256 of the served page certificate, uppercase in groups of four.
func (c *Cert) PageFingerprint() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if c.leaf == nil || len(c.leaf.Certificate) == 0 {
		return ""
	}
	sum := sha256.Sum256(c.leaf.Certificate[0])
	return formatGroupedHex(sum[:])
}

// AuthorityFingerprints returns the SHA-256 and SHA-1 of the authority certificate.
func (c *Cert) AuthorityFingerprints() (string, string) {
	s256, s1 := sha256.Sum256(c.caCert.Raw), sha1.Sum(c.caCert.Raw)
	return formatGroupedHex(s256[:]), formatGroupedHex(s1[:])
}

// CertFile writes the authority certificate (never the key) to <stateDir>/lan/ca.crt and returns it.
func (c *Cert) CertFile() ([]byte, error) {
	path := filepath.Join(c.dir, caCertFile)
	if err := writeFileAtomic(path, c.caPEM, 0o644); err != nil {
		return nil, fmt.Errorf("lannet: write %s: %w", path, err)
	}
	return slices.Clone(c.caPEM), nil
}

// NotAfter returns the expiry time of the served page certificate, or zero if none exists.
func (c *Cert) NotAfter() time.Time {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if c.leaf == nil || c.leaf.Leaf == nil {
		return time.Time{}
	}
	return c.leaf.Leaf.NotAfter
}

func (c *Cert) dnsNames() []string {
	if strings.HasSuffix(c.name, ".local") {
		return []string{c.name}
	}
	return []string{c.name, c.name + ".local"}
}

func (c *Cert) loadOrCreateCA() error {
	keyPath, crtPath := filepath.Join(c.dir, caKeyFile), filepath.Join(c.dir, caCertFile)
	keyBytes, keyErr := os.ReadFile(keyPath)
	crtBytes, crtErr := os.ReadFile(crtPath)
	if errors.Is(keyErr, os.ErrNotExist) && errors.Is(crtErr, os.ErrNotExist) {
		return c.createCA(keyPath, crtPath)
	}
	if keyErr != nil {
		return fmt.Errorf("lannet: read %s: %w", keyPath, keyErr)
	}
	if crtErr != nil {
		return fmt.Errorf("lannet: read %s: %w", crtPath, crtErr)
	}
	caKey, caCert, err := parseKeyPair(keyBytes, crtBytes)
	if err != nil {
		return fmt.Errorf("lannet: load ca: %w", err)
	}
	if !caCert.IsCA {
		return errors.New("lannet: stored ca.crt is not a certificate authority")
	}
	c.caKey, c.caCert, c.caPEM = caKey, caCert, crtBytes
	return nil
}

func (c *Cert) createCA(keyPath, crtPath string) error {
	ipRanges := make([]*net.IPNet, 0, len(c.subnets))
	for _, p := range c.subnets {
		ipRanges = append(ipRanges, prefixToIPNet(p))
	}
	now := c.now()
	tmpl := &x509.Certificate{
		Subject:   pkix.Name{CommonName: "Kheira (" + c.name + ")"},
		NotBefore: now.Add(-time.Hour), NotAfter: now.AddDate(caValidityYears, 0, 0),
		KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageCRLSign, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true, IsCA: true, MaxPathLen: 0, MaxPathLenZero: true,
		PermittedDNSDomainsCritical: true, PermittedDNSDomains: c.dnsNames(), PermittedIPRanges: ipRanges,
	}
	key, cert, keyPEM, certPEM, err := signKeyPair(tmpl, nil, nil)
	if err != nil {
		return fmt.Errorf("lannet: create ca: %w", err)
	}
	if err := writeFileAtomic(keyPath, keyPEM, 0o600); err != nil {
		return fmt.Errorf("lannet: write %s: %w", keyPath, err)
	}
	if err := writeFileAtomic(crtPath, certPEM, 0o644); err != nil {
		return fmt.Errorf("lannet: write %s: %w", crtPath, err)
	}
	c.caKey, c.caCert, c.caPEM = key, cert, certPEM
	return nil
}

func (c *Cert) issueLeaf(addrs []netip.Addr, now time.Time) (*tls.Certificate, error) {
	ips := make([]net.IP, 0, len(addrs))
	for _, a := range addrs {
		ips = append(ips, net.IP(a.AsSlice()))
	}
	names := c.dnsNames()
	tmpl := &x509.Certificate{
		Subject:   pkix.Name{CommonName: names[len(names)-1]},
		NotBefore: now.Add(-time.Hour), NotAfter: now.Add(pageValidity),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true, DNSNames: names, IPAddresses: ips,
	}
	key, leaf, keyPEM, certPEM, err := signKeyPair(tmpl, c.caCert, c.caKey)
	if err != nil {
		return nil, fmt.Errorf("lannet: create page cert: %w", err)
	}
	if err := writeFileAtomic(filepath.Join(c.dir, pageKeyFile), keyPEM, 0o600); err != nil {
		return nil, fmt.Errorf("lannet: write %s: %w", pageKeyFile, err)
	}
	if err := writeFileAtomic(filepath.Join(c.dir, pageCertFile), certPEM, 0o644); err != nil {
		return nil, fmt.Errorf("lannet: write %s: %w", pageCertFile, err)
	}
	return &tls.Certificate{Certificate: [][]byte{leaf.Raw}, PrivateKey: key, Leaf: leaf}, nil
}

func (c *Cert) loadPage() {
	if data, err := os.ReadFile(filepath.Join(c.dir, pageStateFile)); err == nil {
		var st pageState
		if json.Unmarshal(data, &st) == nil {
			c.lastFrom, c.lastAt = st.From, st.At
		}
	}
	keyBytes, err := os.ReadFile(filepath.Join(c.dir, pageKeyFile))
	if err != nil {
		return
	}
	crtBytes, err := os.ReadFile(filepath.Join(c.dir, pageCertFile))
	if err != nil {
		return
	}
	key, leaf, err := parseKeyPair(keyBytes, crtBytes)
	if err != nil || leaf.IsCA {
		return
	}
	addrs := make([]netip.Addr, 0, len(leaf.IPAddresses))
	for _, ip := range leaf.IPAddresses {
		if a, ok := netip.AddrFromSlice(ip); ok {
			addrs = append(addrs, a.Unmap())
		}
	}
	slices.SortFunc(addrs, netip.Addr.Compare)
	c.leaf = &tls.Certificate{Certificate: [][]byte{leaf.Raw}, PrivateKey: key, Leaf: leaf}
	c.leafAddrs = slices.Compact(addrs)
}

func (c *Cert) filterAddresses(addresses []netip.Addr) []netip.Addr {
	out := make([]netip.Addr, 0, len(addresses))
	for _, a := range addresses {
		if a = a.Unmap(); !a.IsValid() || a.IsLoopback() {
			continue
		}
		if slices.ContainsFunc(c.subnets, func(p netip.Prefix) bool { return p.Contains(a) }) {
			out = append(out, a)
		}
	}
	slices.SortFunc(out, netip.Addr.Compare)
	return slices.Compact(out)
}

func firstRemovedAddr(prev, next []netip.Addr) string {
	for _, old := range prev {
		if !slices.Contains(next, old) {
			return old.String()
		}
	}
	return ""
}

func validateName(name string) (string, error) {
	n := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(name), "."))
	if n == "" || n == "localhost" || strings.HasSuffix(n, ".localhost") || strings.ContainsAny(n, "/\\ \t\r\n") {
		return "", fmt.Errorf("lannet: machine name %q is not allowed", name)
	}
	if _, err := netip.ParseAddr(n); err == nil {
		return "", fmt.Errorf("lannet: machine name %q must not be an IP address", name)
	}
	return n, nil
}

func validateSubnets(subnets []netip.Prefix) ([]netip.Prefix, error) {
	if len(subnets) == 0 {
		return nil, errors.New("lannet: at least one local network is required")
	}
	out := make([]netip.Prefix, 0, len(subnets))
	for _, p := range subnets {
		if !p.IsValid() {
			return nil, fmt.Errorf("lannet: invalid network %q", p)
		}
		if p.Addr().Is4In6() && p.Bits() >= 96 {
			p = netip.PrefixFrom(p.Addr().Unmap(), p.Bits()-96)
		}
		if p = p.Masked(); p.Contains(loopbackV4) || p.Contains(loopbackV6) {
			return nil, fmt.Errorf("lannet: network %s must not cover loopback", p)
		}
		out = append(out, p)
	}
	return out, nil
}

func prefixToIPNet(p netip.Prefix) *net.IPNet {
	p = p.Masked()
	if a := p.Addr(); a.Is4() {
		ip := a.As4()
		return &net.IPNet{IP: net.IP(ip[:]), Mask: net.CIDRMask(p.Bits(), 32)}
	}
	ip := p.Addr().As16()
	return &net.IPNet{IP: net.IP(ip[:]), Mask: net.CIDRMask(p.Bits(), 128)}
}

func signKeyPair(tmpl, parent *x509.Certificate, parentKey *ecdsa.PrivateKey) (*ecdsa.PrivateKey, *x509.Certificate, []byte, []byte, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 127))
	if err != nil {
		return nil, nil, nil, nil, err
	}
	tmpl.SerialNumber = serial.Add(serial, big.NewInt(1))
	if parent == nil {
		parent, parentKey = tmpl, key
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, parent, &key.PublicKey, parentKey)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	return key, cert, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER}), pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), nil
}

func parseKeyPair(keyBytes, crtBytes []byte) (*ecdsa.PrivateKey, *x509.Certificate, error) {
	kb, _ := pem.Decode(keyBytes)
	cb, _ := pem.Decode(crtBytes)
	if kb == nil || cb == nil || cb.Type != "CERTIFICATE" {
		return nil, nil, errors.New("missing PEM block")
	}
	var parsed any
	var err error
	switch kb.Type {
	case "PRIVATE KEY":
		parsed, err = x509.ParsePKCS8PrivateKey(kb.Bytes)
	case "EC PRIVATE KEY":
		parsed, err = x509.ParseECPrivateKey(kb.Bytes)
	default:
		return nil, nil, fmt.Errorf("unexpected key PEM type %q", kb.Type)
	}
	if err != nil {
		return nil, nil, err
	}
	key, ok := parsed.(*ecdsa.PrivateKey)
	if !ok {
		return nil, nil, fmt.Errorf("expected ECDSA key, got %T", parsed)
	}
	cert, err := x509.ParseCertificate(cb.Bytes)
	if err != nil {
		return nil, nil, err
	}
	if pub, ok := cert.PublicKey.(*ecdsa.PublicKey); !ok || !pub.Equal(&key.PublicKey) {
		return nil, nil, errors.New("private key does not match certificate")
	}
	return key, cert, nil
}

func formatGroupedHex(sum []byte) string {
	upper := strings.ToUpper(hex.EncodeToString(sum))
	var b strings.Builder
	for i := 0; i < len(upper); i++ {
		if i > 0 && i%4 == 0 {
			b.WriteByte(' ')
		}
		b.WriteByte(upper[i])
	}
	return b.String()
}

func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	if err := tmp.Chmod(perm); err != nil && runtime.GOOS != "windows" {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}
