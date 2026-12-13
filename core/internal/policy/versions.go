// Spec 013 (tasks.md 'Version store'): every published bundle version under <state>/policy/versions/<n>/.
package policy

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"trellis.dev/core/internal/errs"
)

// Store keeps published versions; version 0 is the packaged bundle (PackagedDir) and is never written.
type Store struct{ root, packaged string }

// SaveInput is one publish.
type SaveInput struct {
	Schema, Policies []byte
	Golden           []GoldenCase
	By, Note         string
	RollbackOf       string
	Sig              []byte // bundle.sig.json, when signed
}

// OpenStore opens (without creating) the store under stateDir.
func OpenStore(stateDir string) *Store {
	return &Store{root: filepath.Join(stateDir, "policy"), packaged: PackagedDir}
}

func (s *Store) vdir(v string) string { return filepath.Join(s.root, "versions", v) }

func (s *Store) packagedInfo() (VersionInfo, error) {
	b, err := LoadBundleFromDir(s.packaged)
	return VersionInfo{Version: "0", Hash: BundleHash(b)}, err
}

func (s *Store) info(v string) (VersionInfo, error) {
	if v == "0" {
		return s.packagedInfo()
	}
	var vi VersionInfo
	data, err := os.ReadFile(filepath.Join(s.vdir(v), "meta.json"))
	if err == nil {
		err = json.Unmarshal(data, &vi)
	}
	if errors.Is(err, os.ErrNotExist) {
		return vi, errs.New(errs.E_NOT_FOUND, "policy version "+v+" not found")
	}
	return vi, err
}

// Save writes the next version (highest + 1) and returns its meta. It does not make it current.
func (s *Store) Save(in SaveInput) (VersionInfo, error) {
	list, err := s.List()
	if err != nil {
		return VersionInfo{}, err
	}
	n, _ := strconv.Atoi(list[len(list)-1].Version) // list always holds version 0
	n++
	vi := VersionInfo{Version: strconv.Itoa(n), Hash: BundleHash(Bundle{Schema: in.Schema, Policies: in.Policies}),
		Parent: s.Current().Version, By: in.By, At: time.Now().UTC().Format(time.RFC3339), Note: in.Note, RollbackOf: in.RollbackOf}
	d := s.vdir(vi.Version)
	if err := os.MkdirAll(filepath.Join(d, "golden"), 0o700); err != nil {
		return vi, err
	}
	files := map[string][]byte{"schema.cedarschema": in.Schema, "policies.cedar": in.Policies}
	meta, _ := json.Marshal(vi)
	files["meta.json"] = meta
	if in.Sig != nil {
		files["bundle.sig.json"] = in.Sig
	}
	for i, c := range in.Golden {
		b, _ := json.Marshal(c)
		files[fmt.Sprintf("golden/%03d.json", i)] = b
	}
	for name, b := range files {
		if err := os.WriteFile(filepath.Join(d, name), b, 0o600); err != nil {
			return vi, err
		}
	}
	return vi, nil
}

// List returns version 0 and every saved version, ascending.
func (s *Store) List() ([]VersionInfo, error) {
	zero, err := s.packagedInfo()
	if err != nil {
		return nil, err
	}
	out := []VersionInfo{zero}
	ents, _ := os.ReadDir(filepath.Join(s.root, "versions"))
	var ns []int
	for _, e := range ents {
		if n, err := strconv.Atoi(e.Name()); err == nil && n > 0 {
			ns = append(ns, n)
		}
	}
	slices.Sort(ns)
	for _, n := range ns {
		vi, err := s.info(strconv.Itoa(n))
		if err != nil {
			return nil, err
		}
		out = append(out, vi)
	}
	return out, nil
}

// Get returns a version's meta and files (schema, policies, golden = JSON array of cases).
func (s *Store) Get(v string) (VersionInfo, map[string]string, error) {
	vi, err := s.info(v)
	if err != nil {
		return vi, nil, err
	}
	dir, pol := s.vdir(v), "policies.cedar"
	if v == "0" {
		dir, pol = s.packaged, "default.cedar"
	}
	files := map[string]string{}
	for k, name := range map[string]string{"schema": "schema.cedarschema", "policies": pol} {
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			return vi, nil, err
		}
		files[k] = string(b)
	}
	cases, err := LoadGolden(filepath.Join(dir, "golden"))
	if err != nil {
		return vi, nil, err
	}
	g, _ := json.Marshal(cases)
	files["golden"] = strings.TrimSpace(string(g))
	if cases == nil {
		files["golden"] = "[]"
	}
	return vi, files, nil
}

// Current is the active version (the `current` file; 0 when absent).
func (s *Store) Current() VersionInfo {
	v := "0"
	if b, err := os.ReadFile(filepath.Join(s.root, "current")); err == nil && strings.TrimSpace(string(b)) != "" {
		v = strings.TrimSpace(string(b))
	}
	vi, err := s.info(v)
	if err != nil {
		vi, _ = s.packagedInfo()
	}
	return vi
}

// SetCurrent makes v the active version.
func (s *Store) SetCurrent(v string) error {
	if _, err := s.info(v); err != nil {
		return err
	}
	if err := os.MkdirAll(s.root, 0o700); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(s.root, "current"), []byte(v), 0o600)
}

// Versions answers policy.versions; version "" lists, otherwise Files holds that version's files.
func Versions(stateDir, version string) (VersionsResult, error) {
	s := OpenStore(stateDir)
	list, err := s.List()
	if err != nil {
		return VersionsResult{}, err
	}
	res := VersionsResult{Current: s.Current(), Versions: list}
	if version != "" {
		_, res.Files, err = s.Get(version)
	}
	return res, err
}
