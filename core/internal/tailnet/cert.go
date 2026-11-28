// R35/R36 (CHANGELOG): the front door serves https with the node's real MagicDNS certificate.
// CertSource is an optional capability of a Node: tsnet gets it from LocalClient.GetCertificate, the fake from a
// self-signed test certificate, so the front door TLS code is tested without a tailnet.
package tailnet

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"math/big"
	"strings"
	"time"
)

// ErrHTTPSDisabled means the tailnet has HTTPS certificates turned off (no cert domains for this node).
var ErrHTTPSDisabled = errors.New("tailnet: HTTPS certificates are not enabled for this tailnet")

// HTTPSNote is the one plain line shown to the owner when certificates are off.
const HTTPSNote = "HTTPS is off: enable HTTPS Certificates for your tailnet at https://login.tailscale.com/admin/dns, then restart trellisd."

// CertSource is implemented by nodes that can serve a certificate for their <name>.<tailnet>.ts.net name.
type CertSource interface {
	// CertSource returns the node's FQDN (no trailing dot) and a tls.Config.GetCertificate func,
	// or ErrHTTPSDisabled when the tailnet has no certificates.
	CertSource(ctx context.Context) (dns string, get func(*tls.ClientHelloInfo) (*tls.Certificate, error), err error)
}

// CertSource implements CertSource through the tsnet LocalClient.
func (n *TSNetNode) CertSource(ctx context.Context) (string, func(*tls.ClientHelloInfo) (*tls.Certificate, error), error) {
	lc, err := n.localClient()
	if err != nil {
		return "", nil, err
	}
	st, err := lc.Status(ctx)
	if err != nil {
		return "", nil, err
	}
	if len(st.CertDomains) == 0 {
		return "", nil, ErrHTTPSDisabled
	}
	return strings.TrimSuffix(st.CertDomains[0], "."), lc.GetCertificate, nil
}

// EnableHTTPS makes the fake node a CertSource for dns with a fresh self-signed certificate (tests).
func (n *FakeNode) EnableHTTPS(dns string) (*x509.CertPool, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	tpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: dns}, DNSNames: []string{dns},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(24 * time.Hour),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, IsCA: true, BasicConstraintsValid: true}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		return nil, err
	}
	leaf, _ := x509.ParseCertificate(der)
	pool := x509.NewCertPool()
	pool.AddCert(leaf)
	n.net.mu.Lock()
	n.certDNS, n.cert = dns, &tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key, Leaf: leaf}
	n.net.mu.Unlock()
	return pool, nil
}

// CertSource implements CertSource; ErrHTTPSDisabled until EnableHTTPS is called.
func (n *FakeNode) CertSource(context.Context) (string, func(*tls.ClientHelloInfo) (*tls.Certificate, error), error) {
	n.net.mu.Lock()
	dns, c := n.certDNS, n.cert
	n.net.mu.Unlock()
	if c == nil {
		return "", nil, ErrHTTPSDisabled
	}
	return dns, func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return c, nil }, nil
}
