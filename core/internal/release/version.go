package release

import (
	"fmt"
	"strconv"
	"strings"
)

type semver struct {
	major int
	minor int
	patch int
	pre   []string
}

func parseVersion(raw string) (semver, error) {
	s := strings.TrimSpace(raw)
	if s == "" || s != raw {
		return semver{}, fmt.Errorf("invalid version %q", raw)
	}
	s = strings.TrimPrefix(s, "v")
	if s == "" {
		return semver{}, fmt.Errorf("invalid version %q", raw)
	}

	if idx := strings.IndexByte(s, '+'); idx >= 0 {
		if idx == len(s)-1 {
			return semver{}, fmt.Errorf("invalid version %q: empty build metadata", raw)
		}
		s = s[:idx]
	}

	var preParts []string
	if idx := strings.IndexByte(s, '-'); idx >= 0 {
		pre := s[idx+1:]
		s = s[:idx]
		if pre == "" {
			return semver{}, fmt.Errorf("invalid version %q: empty prerelease", raw)
		}
		preParts = strings.Split(pre, ".")
		for _, p := range preParts {
			if p == "" {
				return semver{}, fmt.Errorf("invalid version %q: empty prerelease identifier", raw)
			}
		}
	}

	core := strings.Split(s, ".")
	if len(core) != 3 {
		return semver{}, fmt.Errorf("invalid version %q: expected MAJOR.MINOR.PATCH", raw)
	}
	maj, err := parseUintPart(core[0])
	if err != nil {
		return semver{}, fmt.Errorf("invalid version %q: %w", raw, err)
	}
	min, err := parseUintPart(core[1])
	if err != nil {
		return semver{}, fmt.Errorf("invalid version %q: %w", raw, err)
	}
	pat, err := parseUintPart(core[2])
	if err != nil {
		return semver{}, fmt.Errorf("invalid version %q: %w", raw, err)
	}

	return semver{
		major: maj,
		minor: min,
		patch: pat,
		pre:   preParts,
	}, nil
}

func parseUintPart(s string) (int, error) {
	if s == "" {
		return 0, fmt.Errorf("empty numeric component")
	}
	if len(s) > 1 && s[0] == '0' {
		return 0, fmt.Errorf("leading zero in %q", s)
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0, fmt.Errorf("non-digit in %q", s)
		}
	}
	v, err := strconv.Atoi(s)
	if err != nil || v < 0 {
		return 0, fmt.Errorf("invalid integer %q", s)
	}
	return v, nil
}

// CompareVersions compares two SemVer 2.0.0 strings, returning -1 if a < b, 0 if a == b, and 1 if a > b.
func CompareVersions(a, b string) (int, error) {
	va, err := parseVersion(a)
	if err != nil {
		return 0, err
	}
	vb, err := parseVersion(b)
	if err != nil {
		return 0, err
	}

	if va.major != vb.major {
		if va.major < vb.major {
			return -1, nil
		}
		return 1, nil
	}
	if va.minor != vb.minor {
		if va.minor < vb.minor {
			return -1, nil
		}
		return 1, nil
	}
	if va.patch != vb.patch {
		if va.patch < vb.patch {
			return -1, nil
		}
		return 1, nil
	}

	if len(va.pre) == 0 && len(vb.pre) == 0 {
		return 0, nil
	}
	if len(va.pre) == 0 {
		return 1, nil
	}
	if len(vb.pre) == 0 {
		return -1, nil
	}

	limit := len(va.pre)
	if len(vb.pre) < limit {
		limit = len(vb.pre)
	}
	for i := 0; i < limit; i++ {
		pa, pb := va.pre[i], vb.pre[i]
		if pa == pb {
			continue
		}
		na, erra := strconv.Atoi(pa)
		nb, errb := strconv.Atoi(pb)
		aNum := erra == nil && isDigits(pa)
		bNum := errb == nil && isDigits(pb)
		switch {
		case aNum && bNum:
			if na < nb {
				return -1, nil
			}
			return 1, nil
		case aNum != bNum:
			if aNum {
				return -1, nil
			}
			return 1, nil
		default:
			if pa < pb {
				return -1, nil
			}
			return 1, nil
		}
	}
	if len(va.pre) < len(vb.pre) {
		return -1, nil
	}
	if len(va.pre) > len(vb.pre) {
		return 1, nil
	}
	return 0, nil
}

func isDigits(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}
