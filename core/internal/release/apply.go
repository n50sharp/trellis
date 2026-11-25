// Spec 013: release.apply, owner-signed aux and core artifacts.
package release

import (
	"archive/tar"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/version"
)

// BinDir is where trellisd.next lands (next to the running core); tests override it.
var BinDir = func() string {
	exe, _ := os.Executable()
	return filepath.Dir(exe)
}

// ApplyTarget is one artifact of a release.apply request.
type ApplyTarget struct {
	Name   string `json:"name"`
	Kind   string `json:"kind"` // "core" | "aux"
	Ref    string `json:"ref"`
	SigRef string `json:"sig_ref"`
}

// ApplyResult is the release.apply answer; Restart true = the core exits cleanly after the reply.
type ApplyResult struct {
	OK      bool           `json:"ok"`
	Staged  []StagedTarget `json:"staged"`
	Restart bool           `json:"restart"`
}

// StagedTarget is one staged artifact.
type StagedTarget struct {
	Name    string `json:"name"`
	Kind    string `json:"kind"`
	Version string `json:"version"`
}

// Apply stages each owner-signed target: aux through the A/B slots, core as trellisd.next (Restart true).
// Spec 013 design decision 6. Anything that fails verification is refused before anything is written.
func Apply(m *Manager, blobs *blob.Store, owner []ed25519.PublicKey, targets []ApplyTarget) (ApplyResult, error) {
	res := ApplyResult{OK: true}
	for _, t := range targets {
		art, sig, err := readTarget(blobs, t)
		if err != nil {
			return res, err
		}
		switch t.Kind {
		case BundleKindAux:
			if m == nil {
				return res, errs.New(errs.EUnavailable, "release.apply: no aux release manager on this node")
			}
			dir, err := os.MkdirTemp("", "trellis-aux-")
			if err != nil {
				return res, err
			}
			err = untar(art, dir)
			if err == nil {
				if err = m.Stage(dir, sig); err == nil {
					err = m.Activate()
				}
			}
			_ = os.RemoveAll(dir)
			if err != nil {
				return res, err
			}
			var h envelope.ArtifactSig
			_ = json.Unmarshal(sig, &h)
			res.Staged = append(res.Staged, StagedTarget{Name: t.Name, Kind: t.Kind, Version: h.Version})
		case "core":
			meta, err := verifyCore(art, sig, owner)
			if err != nil {
				return res, err
			}
			bin := BinDir()
			if err = atomicWriteFile(filepath.Join(bin, "trellisd.next"), art, 0o755); err == nil {
				err = atomicWriteFile(filepath.Join(bin, "trellisd.next.sig.json"), sig, 0o600)
			}
			if err != nil {
				return res, err
			}
			res.Staged, res.Restart = append(res.Staged, StagedTarget{Name: t.Name, Kind: t.Kind, Version: meta.Version}), true
		default:
			return res, errs.New(errs.EBadRequest, "release.apply: unknown kind "+t.Kind)
		}
	}
	return res, nil
}

func readTarget(blobs *blob.Store, t ApplyTarget) (art, sig []byte, err error) {
	for i, ref := range []string{t.Ref, t.SigRef} {
		h, e := blob.ParseHash(ref)
		if e != nil {
			return nil, nil, errs.New(errs.EBadRequest, "release.apply: bad blob ref "+ref)
		}
		rc, e := blobs.Get(h)
		if e != nil {
			return nil, nil, errs.New(errs.EBadRequest, "release.apply: blob not delivered: "+ref)
		}
		b, e := io.ReadAll(rc)
		_ = rc.Close()
		if e != nil {
			return nil, nil, e
		}
		if i == 0 {
			art = b
		} else {
			sig = b
		}
	}
	return art, sig, nil
}

// verifyCore checks the owner signature, kind core, this platform's name, and a version newer than the running core.
func verifyCore(art, sig []byte, owner []ed25519.PublicKey) (envelope.ArtifactSig, error) {
	var head envelope.ArtifactSig
	if err := json.Unmarshal(sig, &head); err != nil || len(head.Signers) == 0 {
		return head, errs.New(errs.EBadSignature, "release.apply: unsigned core artifact")
	}
	id := head.Signers[0].KeyID
	var meta envelope.ArtifactSig
	var err error = errors.New("no owner keys")
	for _, k := range owner {
		trust := envelope.ArtifactTrust{Keys: map[string]ed25519.PublicKey{id: k}, AllowedSigners: map[string][]string{"core": {id}}}
		if meta, err = envelope.VerifyArtifact(sig, art, trust, time.Now()); err == nil {
			break
		}
	}
	if err != nil {
		return meta, errs.New(errs.EBadSignature, "release.apply: "+err.Error())
	}
	if want := "trellisd-" + runtime.GOOS + "-" + runtime.GOARCH; meta.Kind != "core" || meta.Name != want {
		return meta, errs.New(errs.EBadRequest, "release.apply: not a core artifact for "+want)
	}
	if c, err := CompareVersions(meta.Version, version.Version); err != nil || c <= 0 {
		return meta, errs.New(errs.EBadRequest, "release.apply: version "+meta.Version+" is not newer than "+version.Version)
	}
	return meta, nil
}

func untar(b []byte, dir string) error {
	tr := tar.NewReader(strings.NewReader(string(b)))
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return nil
		} else if err != nil {
			return errs.New(errs.EBadRequest, "release.apply: bad tar: "+err.Error())
		}
		if h.Typeflag != tar.TypeReg {
			continue
		}
		rel := filepath.FromSlash(h.Name)
		if filepath.IsAbs(rel) || strings.HasPrefix(filepath.Clean(rel), "..") {
			return errs.New(errs.EBadRequest, "release.apply: bad tar path "+h.Name)
		}
		dst := filepath.Join(dir, rel)
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			return err
		}
		f, err := os.Create(dst)
		if err != nil {
			return err
		}
		_, err = io.Copy(f, tr)
		if cerr := f.Close(); err == nil {
			err = cerr
		}
		if err != nil {
			return err
		}
	}
}
