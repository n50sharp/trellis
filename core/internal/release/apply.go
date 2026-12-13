// release.apply, owner-signed aux and core artifacts.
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
	// Parts is set when the artifact is bigger than one fleet object (64 MiB by default): the blobs it was cut into,
	// in order. Ref stays the hash of the whole, which the joined parts must match.
	Parts []string `json:"parts,omitempty"`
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
				return res, errs.New(errs.E_UNAVAILABLE, "release.apply: no aux release manager on this node")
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
			return res, errs.New(errs.E_BAD_REQUEST, "release.apply: unknown kind "+t.Kind)
		}
	}
	return res, nil
}

func readTarget(blobs *blob.Store, t ApplyTarget) (art, sig []byte, err error) {
	read := func(ref string) ([]byte, error) {
		h, e := blob.ParseHash(ref)
		if e != nil {
			return nil, errs.New(errs.E_BAD_REQUEST, "release.apply: bad blob ref "+ref)
		}
		rc, e := blobs.Get(h)
		if e != nil {
			return nil, errs.New(errs.E_BAD_REQUEST, "release.apply: blob not delivered: "+ref)
		}
		defer rc.Close()
		return io.ReadAll(rc)
	}
	if len(t.Parts) > 0 {
		whole, e := blob.ParseHash(t.Ref)
		if e != nil {
			return nil, nil, errs.New(errs.E_BAD_REQUEST, "release.apply: bad blob ref "+t.Ref)
		}
		for _, p := range t.Parts {
			b, e := read(p)
			if e != nil {
				return nil, nil, e
			}
			art = append(art, b...)
		}
		if blob.Sum256(art) != whole {
			return nil, nil, errs.New(errs.E_BAD_REQUEST, "release.apply: the parts do not join to "+t.Ref)
		}
	} else if art, err = read(t.Ref); err != nil {
		return nil, nil, err
	}
	if sig, err = read(t.SigRef); err != nil {
		return nil, nil, err
	}
	return art, sig, nil
}

// verifyCore checks the owner signature, kind core, this platform's name, and a version newer than the running core.
func verifyCore(art, sig []byte, owner []ed25519.PublicKey) (envelope.ArtifactSig, error) {
	var head envelope.ArtifactSig
	if err := json.Unmarshal(sig, &head); err != nil || len(head.Signers) == 0 {
		return head, errs.New(errs.E_BAD_SIGNATURE, "release.apply: unsigned core artifact")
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
		return meta, errs.New(errs.E_BAD_SIGNATURE, "release.apply: "+err.Error())
	}
	if want := "trellisd-" + runtime.GOOS + "-" + runtime.GOARCH; meta.Kind != "core" || meta.Name != want {
		return meta, errs.New(errs.E_BAD_REQUEST, "release.apply: not a core artifact for "+want)
	}
	if c, err := CompareVersions(meta.Version, version.Version); err != nil || c <= 0 {
		return meta, errs.New(errs.E_BAD_REQUEST, "release.apply: version "+meta.Version+" is not newer than "+version.Version)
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
			return errs.New(errs.E_BAD_REQUEST, "release.apply: bad tar: "+err.Error())
		}
		if h.Typeflag != tar.TypeReg {
			continue
		}
		rel := filepath.FromSlash(h.Name)
		if filepath.IsAbs(rel) || strings.HasPrefix(filepath.Clean(rel), "..") {
			return errs.New(errs.E_BAD_REQUEST, "release.apply: bad tar path "+h.Name)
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
