package realm

// Realm identity, created once on an overlord (spec 006 scenario 4, story E11-S01, architecture K12):
// realm id, Ed25519 realm key and epoch 1 on first start only; later starts load the same values.

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
)

// File names inside <state>/realm on an overlord.
const (
	RealmIDFile  = "realm_id"
	RealmKeyFile = "realm.key"
	EpochFile    = "epoch"
)

// Identity is the overlord's realm identity. Methods are safe for concurrent use.
type Identity struct {
	dir     string
	realmID string
	key     ed25519.PrivateKey

	mu    sync.Mutex
	epoch int64
}

// CreateOnce returns the realm identity in stateDir, creating realm id ("r_" + ULID), realm key and epoch 1
// if they do not exist yet. Files are created exclusively, so concurrent or repeated calls converge on the
// same values; only the call that creates the realm id appends realm_created {realm_id, epoch, pubkey_fp,
// node_id}.
func CreateOnce(ctx context.Context, stateDir, nodeID string, l Appender) (*Identity, error) {
	dir, err := prepareDir(stateDir)
	if err != nil {
		return nil, err
	}
	keyPath := filepath.Join(dir, RealmKeyFile)
	if _, err := os.Stat(keyPath); isNotExist(err) {
		seed := make([]byte, ed25519.SeedSize)
		if _, err := rand.Read(seed); err != nil {
			return nil, errs.New(errs.EInternal, "realm: generate realm key")
		}
		err := createExclusive(keyPath, []byte(hex.EncodeToString(seed)))
		clear(seed)
		if err != nil && !errors.Is(err, os.ErrExist) {
			return nil, errs.New(errs.EInternal, fmt.Sprintf("realm: write realm key: %v", err))
		}
	}
	if err := createExclusive(filepath.Join(dir, EpochFile), []byte("1\n")); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, errs.New(errs.EInternal, fmt.Sprintf("realm: write epoch: %v", err))
	}
	created := false
	rid := "r_" + envelope.NewULID()
	switch err := createExclusive(filepath.Join(dir, RealmIDFile), []byte(rid+"\n")); {
	case err == nil:
		created = true
	case !errors.Is(err, os.ErrExist):
		return nil, errs.New(errs.EInternal, fmt.Sprintf("realm: write realm id: %v", err))
	}
	id, err := loadIdentity(dir)
	if err != nil {
		return nil, err
	}
	if created {
		ev, err := newEvent(events.KindRealmCreated, Principal, map[string]any{
			"realm_id": id.realmID, "epoch": id.Epoch(), "pubkey_fp": id.Fingerprint(), "node_id": nodeID,
		})
		if err != nil {
			return nil, err
		}
		if err := appendEvent(ctx, l, ev); err != nil {
			return nil, err
		}
	}
	return id, nil
}

// LoadIdentity loads an existing realm identity; E_NOT_FOUND when the realm was never created here.
func LoadIdentity(stateDir string) (*Identity, error) {
	dir, err := realmDir(stateDir)
	if err != nil {
		return nil, err
	}
	if _, err := os.Stat(filepath.Join(dir, RealmIDFile)); isNotExist(err) {
		return nil, errs.New(errs.ENotFound, "realm: no realm identity in this state dir")
	}
	return loadIdentity(dir)
}

func loadIdentity(dir string) (*Identity, error) {
	rid, err := readCreated(filepath.Join(dir, RealmIDFile), validRealmID)
	if err != nil {
		return nil, errs.New(errs.EInternal, fmt.Sprintf("realm: read realm id: %v", err))
	}
	seedHex, err := readCreated(filepath.Join(dir, RealmKeyFile), func(s string) bool { return len(s) == 2*ed25519.SeedSize })
	if err != nil {
		return nil, errs.New(errs.EInternal, fmt.Sprintf("realm: read realm key: %v", err))
	}
	seed, err := hex.DecodeString(seedHex)
	if err != nil || len(seed) != ed25519.SeedSize {
		return nil, errs.New(errs.EInternal, "realm: realm key file is corrupt")
	}
	key := ed25519.NewKeyFromSeed(seed)
	clear(seed)
	id := &Identity{dir: dir, realmID: rid, key: key}
	if id.epoch, err = readEpoch(filepath.Join(dir, EpochFile)); err != nil {
		return nil, err
	}
	return id, nil
}

// readCreated reads a file another process may be creating right now, waiting briefly while its content is
// not yet complete.
func readCreated(path string, valid func(string) bool) (string, error) {
	var last string
	for i := 0; i < 100; i++ {
		s, err := readTrim(path)
		if err != nil {
			return "", err
		}
		if valid(s) {
			return s, nil
		}
		last = s
		time.Sleep(10 * time.Millisecond)
	}
	return "", fmt.Errorf("file %s holds invalid content (%d bytes)", filepath.Base(path), len(last))
}

func readEpoch(path string) (int64, error) {
	s, err := readCreated(path, func(s string) bool { return s != "" })
	if err != nil {
		return 0, errs.New(errs.EInternal, fmt.Sprintf("realm: read epoch: %v", err))
	}
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil || n < 1 {
		return 0, errs.New(errs.EInternal, fmt.Sprintf("realm: epoch file holds %q", s))
	}
	return n, nil
}

func validRealmID(s string) bool {
	return strings.HasPrefix(s, "r_") && len(s) > 2
}

// RealmID returns the realm id.
func (i *Identity) RealmID() string { return i.realmID }

// PublicKey returns the realm public key.
func (i *Identity) PublicKey() ed25519.PublicKey { return i.key.Public().(ed25519.PublicKey) }

// Fingerprint returns the realm key fingerprint "realm:" + first 8 bytes of sha256(pub) in hex.
func (i *Identity) Fingerprint() string { return KeyFingerprint(i.PublicKey()) }

// SenderID is the envelope sender id of messages sealed with the realm key (equal to the fingerprint).
func (i *Identity) SenderID() string { return i.Fingerprint() }

// KeyFingerprint returns "realm:" + hex(sha256(pub)[:8]), the realm key id used as pubkey_fp and as the
// envelope sender of realm-signed messages.
func KeyFingerprint(pub ed25519.PublicKey) string {
	s := sha256.Sum256(pub)
	return "realm:" + hex.EncodeToString(s[:8])
}

// Epoch returns the current realm epoch.
func (i *Identity) Epoch() int64 {
	i.mu.Lock()
	defer i.mu.Unlock()
	return i.epoch
}

// Bump raises the epoch by one, persists it atomically and returns the new epoch. It starts from the larger
// of the in-memory and on-disk epoch so a bump never goes backwards.
func (i *Identity) Bump() (int64, error) { return i.bumpPast(0) }

// bumpPast sets the epoch to max(current, seen) + 1 and persists it atomically.
func (i *Identity) bumpPast(seen int64) (int64, error) {
	i.mu.Lock()
	defer i.mu.Unlock()
	path := filepath.Join(i.dir, EpochFile)
	cur := max(i.epoch, seen)
	if disk, err := readEpoch(path); err == nil && disk > cur {
		cur = disk
	}
	next := cur + 1
	if err := writeAtomic(path, []byte(strconv.FormatInt(next, 10)+"\n")); err != nil {
		return 0, errs.New(errs.EInternal, fmt.Sprintf("realm: write epoch: %v", err))
	}
	i.epoch = next
	return next, nil
}

// SealFunc seals an envelope with the realm key.
type SealFunc func(envelope.Envelope) (envelope.Envelope, error)

// Sealer returns a function that seals an envelope with the realm key, setting realm and the current epoch.
// Empty fields get defaults: v 1, msg_id a new ULID, ts now (RFC 3339 UTC), origin core, sender SenderID().
func (i *Identity) Sealer() SealFunc {
	return func(e envelope.Envelope) (envelope.Envelope, error) {
		e.Realm = i.realmID
		e.Epoch = i.Epoch()
		if e.V == 0 {
			e.V = envelope.CurrentVersion
		}
		if e.MsgID == "" {
			e.MsgID = envelope.NewULID()
		}
		if e.TS == "" {
			e.TS = time.Now().UTC().Format(time.RFC3339Nano)
		}
		if e.Origin == "" {
			e.Origin = envelope.OriginCore
		}
		if e.Sender == "" {
			e.Sender = i.SenderID()
		}
		return envelope.Seal(e, i.key)
	}
}
