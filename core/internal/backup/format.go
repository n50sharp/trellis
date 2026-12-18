// The backup manifest that backup.go writes and restore.go reads (specs/013-fleet-safety-tail/tasks.md 'Backup format';
// v1.3.2 bk1a, docs/v1.3.2/bk0-backup-all-machines.md option A: v stays 1, a new role field, missing = overlord).
package backup

import "trellis.dev/core/internal/realm"

// ManifestFile is one file of a backup.
type ManifestFile struct {
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

// Sealed describes one file sealed to the owner key (crypt.go Seal).
type Sealed struct {
	Alg   string `json:"alg"` // "x25519-hkdf-sha256-aes256gcm"
	KeyFP string `json:"key_fp"`
	File  string `json:"file"` // "core/realm.key.enc", "core/vault.enc"
}

// Manifest is manifest.json of <target>/trellis-backup-<UTC yyyymmddThhmmssZ>/.
type Manifest struct {
	V        int    `json:"v"`
	BackupID string `json:"backup_id"`
	// Role is the realm role of the machine backed up: "overlord" or "minion". Backups made before v1.3.2 have none and
	// are an overlord's (only an overlord could back up then).
	Role      string `json:"role,omitempty"`
	CreatedAt string `json:"created_at"`
	NodeID    string `json:"node_id"`
	RealmID   string `json:"realm_id"`
	// Epoch is the overlord's epoch; on a minion the highest epoch it has seen.
	Epoch       int64          `json:"epoch"`
	CoreVersion string         `json:"core_version"`
	Files       []ManifestFile `json:"files"`
	RealmKey    *Sealed        `json:"realm_key,omitempty"` // overlord only
	// Vault holds every live vault secret (scope, name, agents, value) sealed to the owner key; nil in backups made
	// before v1.3.2, whose restore leaves the vault as it is.
	Vault *Sealed `json:"vault,omitempty"`
}

// role is the manifest role; a backup without one is an overlord's.
func (m Manifest) role() realm.Role {
	if m.Role == "" {
		return realm.RoleOverlord
	}
	return realm.Role(m.Role)
}

const sealAlg = "x25519-hkdf-sha256-aes256gcm"
