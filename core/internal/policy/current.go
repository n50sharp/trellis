// Spec 013 (T179): the active bundle directory (<state>/policy/current names the version).
package policy

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
)

// ResolveDir returns the bundle directory serve loads: the current stored version's dir when it is newer than
// the packaged bundle (version 0), else packagedDir, so a restarted node keeps the published rules.
func ResolveDir(stateDir, packagedDir string) string {
	s := OpenStore(stateDir)
	if n, _ := strconv.Atoi(s.Current().Version); n > 0 {
		d := s.vdir(s.Current().Version)
		if b, err := os.ReadFile(filepath.Join(d, "policies.cedar")); err == nil {
			// LoadBundleFromDir reads default.cedar; a stored version names its rules policies.cedar.
			if os.WriteFile(filepath.Join(d, "default.cedar"), b, 0o600) == nil {
				return d
			}
		}
	}
	return packagedDir
}

// SaveAs is Save under a given version number (a minion keeps the overlord's numbering). The number must be
// above every stored version.
func (s *Store) SaveAs(version string, in SaveInput) (VersionInfo, error) {
	vi, err := s.Save(in)
	if err != nil || vi.Version == version {
		return vi, err
	}
	if err = os.Rename(s.vdir(vi.Version), s.vdir(version)); err != nil {
		return vi, err
	}
	vi.Version = version
	meta, _ := json.Marshal(vi)
	return vi, os.WriteFile(filepath.Join(s.vdir(version), "meta.json"), meta, 0o600)
}
