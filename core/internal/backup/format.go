// The backup manifest that backup.go writes and restore.go reads (specs/013-fleet-safety-tail/tasks.md 'Backup format').
package backup

// ManifestFile is one file of a backup.
type ManifestFile struct {
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

// RealmKey describes the sealed realm key.
type RealmKey struct {
	Alg   string `json:"alg"` // "x25519-hkdf-sha256-aes256gcm"
	KeyFP string `json:"key_fp"`
	File  string `json:"file"` // "core/realm.key.enc"
}

// Manifest is manifest.json of <target>/trellis-backup-<UTC yyyymmddThhmmssZ>/.
type Manifest struct {
	V           int            `json:"v"`
	BackupID    string         `json:"backup_id"`
	CreatedAt   string         `json:"created_at"`
	NodeID      string         `json:"node_id"`
	RealmID     string         `json:"realm_id"`
	Epoch       int64          `json:"epoch"`
	CoreVersion string         `json:"core_version"`
	Files       []ManifestFile `json:"files"`
	RealmKey    RealmKey       `json:"realm_key"`
}
