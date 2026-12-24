// Package release manages the aux A/B installation slots, atomic current
// pointer, last-known-good (LKG) tracking, probation, quarantine, and rollback.
//
// Specification references:
//   - docs/spec/05-design.md section 6.3 (release.Manager), section 7.1 (ArtifactSig)
//   - docs/spec/03-architecture.md section 5.1 K2 and ADR-006 (aux A/B slots, probation, rollback)
//   - docs/spec/01-prd.md stories E15-S04, E25-S02
package release

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/gowebpki/jcs"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
)

const (
	// SlotA and SlotB are the two aux installation slots.
	SlotA = "a"
	SlotB = "b"

	// ManifestFileName is the bundle manifest filename verified against the detached signature.
	ManifestFileName = "manifest.json"

	// DefaultProbationDuration is the default probation window after activating a staged slot.
	DefaultProbationDuration = 10 * time.Minute

	// BundleKindAux is the envelope artifact kind accepted for aux bundles.
	BundleKindAux = "aux"
)

// Ledger event kinds emitted by Manager transitions.
const (
	EventStaged      = "release.staged"
	EventActivated   = "release.activated"
	EventRolledBack  = "release.rolled_back"
	EventQuarantined = "release.quarantined"
	EventPromotedLKG = "release.promoted_lkg"
)

// SlotStatus describes the lifecycle state of an aux slot.
type SlotStatus string

const (
	SlotIdle        SlotStatus = "idle"
	SlotStaged      SlotStatus = "staged"
	SlotProbation   SlotStatus = "probation"
	SlotActive      SlotStatus = "active"
	SlotQuarantined SlotStatus = "quarantined"
)

// SlotState records the bundle metadata and status for a single slot.
type SlotState struct {
	BundleHash string     `json:"bundle_hash"`
	Version    string     `json:"version"`
	Status     SlotStatus `json:"status"`
}

// SlotsState holds the per-slot states for slots a and b.
type SlotsState struct {
	A SlotState `json:"a"`
	B SlotState `json:"b"`
}

// State is the persisted release state stored in state.json of the slots folder (SlotsDir).
type State struct {
	Current        string     `json:"current"`
	LKG            string     `json:"lkg"`
	ProbationUntil *time.Time `json:"probation_until"`
	Slots          SlotsState `json:"slots"`
}

// ManifestFile describes one file in an aux bundle manifest.
type ManifestFile struct {
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size,omitempty"`
}

// Manifest is the JSON file inside a bundle directory covered by the detached ArtifactSig.
type Manifest struct {
	V       int            `json:"v"`
	Kind    string         `json:"kind"`
	Version string         `json:"version"`
	Files   []ManifestFile `json:"files"`
}

// Config configures a release Manager.
type Config struct {
	Root              string
	Ledger            *ledger.Writer
	Principal         string
	PinnedKey         ed25519.PublicKey
	PinnedKeyID       string
	Trust             *envelope.ArtifactTrust
	Now               func() time.Time
	ProbationDuration time.Duration
}

// Manager coordinates staging, activation, probation, rollback, and quarantine of aux slots.
type Manager struct {
	mu                sync.Mutex
	root              string
	auxDir            string
	currentPath       string
	statePath         string
	ledger            *ledger.Writer
	principal         string
	pinnedKey         ed25519.PublicKey
	pinnedKeyID       string
	trust             *envelope.ArtifactTrust
	nowFn             func() time.Time
	probationDuration time.Duration
	state             State
}

// NewManager initializes or reloads a release Manager rooted at cfg.Root.
func NewManager(cfg Config) (*Manager, error) {
	root := filepath.Clean(strings.TrimSpace(cfg.Root))
	if root == "" || (root == "." && strings.TrimSpace(cfg.Root) == "") {
		return nil, errs.New(errs.E_BAD_REQUEST, "release: root must not be empty")
	}

	auxDir := SlotsDir(root)
	for _, dir := range []string{
		auxDir,
		filepath.Join(auxDir, SlotA),
		filepath.Join(auxDir, SlotB),
	} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, fmt.Errorf("release: create directory %q: %w", dir, err)
		}
	}

	principal := strings.TrimSpace(cfg.Principal)
	if principal == "" {
		principal = "core"
	}
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = func() time.Time { return time.Now().UTC() }
	}
	probDur := cfg.ProbationDuration
	if probDur <= 0 {
		probDur = DefaultProbationDuration
	}

	var pinnedCopy ed25519.PublicKey
	if len(cfg.PinnedKey) > 0 {
		if len(cfg.PinnedKey) != ed25519.PublicKeySize {
			return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: invalid pinned ed25519 key length %d", len(cfg.PinnedKey)))
		}
		pinnedCopy = append(ed25519.PublicKey(nil), cfg.PinnedKey...)
	}

	m := &Manager{
		root:              root,
		auxDir:            auxDir,
		currentPath:       filepath.Join(auxDir, "current"),
		statePath:         filepath.Join(auxDir, "state.json"),
		ledger:            cfg.Ledger,
		principal:         principal,
		pinnedKey:         pinnedCopy,
		pinnedKeyID:       cfg.PinnedKeyID,
		trust:             cfg.Trust,
		nowFn:             nowFn,
		probationDuration: probDur,
	}

	if err := m.loadOrInitStateLocked(); err != nil {
		return nil, err
	}
	return m, nil
}

// ReadStatus reads the release state from state.json of the slots folder without requiring a Manager.
func ReadStatus(root string) (State, error) {
	cleaned := filepath.Clean(strings.TrimSpace(root))
	if cleaned == "" || (cleaned == "." && strings.TrimSpace(root) == "") {
		return State{}, errs.New(errs.E_BAD_REQUEST, "release: root must not be empty")
	}
	statePath := filepath.Join(SlotsDir(cleaned), "state.json")
	raw, err := os.ReadFile(statePath)
	if err != nil {
		return State{}, err
	}
	var st State
	if err := json.Unmarshal(raw, &st); err != nil {
		return State{}, fmt.Errorf("release: parse state.json: %w", err)
	}
	return st, nil
}

// Status returns a snapshot of the current release state.
func (m *Manager) Status() State {
	m.mu.Lock()
	defer m.mu.Unlock()
	return cloneState(m.state)
}

// Probation reports whether a slot is currently in probation and its deadline.
func (m *Manager) Probation() (bool, time.Time) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.isInProbationLocked() || m.state.ProbationUntil == nil {
		return false, time.Time{}
	}
	return true, *m.state.ProbationUntil
}

// SlotDir returns the filesystem directory for slot ("a" or "b").
func (m *Manager) SlotDir(slot string) (string, error) {
	if !isValidSlot(slot) {
		return "", errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: invalid slot %q", slot))
	}
	return filepath.Join(m.auxDir, slot), nil
}

// CurrentSlot reads the atomic current pointer file (current in the slots folder).
func (m *Manager) CurrentSlot() (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return readCurrentPointer(m.currentPath)
}

// Stage verifies bundleDir and sig with the pinned key, copies files into the idle slot,
// re-hashes every file, marks the slot staged, and appends a release.staged ledger event.
func (m *Manager) Stage(bundleDir string, sig []byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.ledger == nil {
		return errs.New(errs.E_INTERNAL, "release: ledger writer is required")
	}
	targetSlot := m.idleSlotLocked()

	dirInfo, err := os.Lstat(bundleDir)
	if err != nil {
		return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: stat bundle dir: %v", err))
	}
	if dirInfo.Mode()&os.ModeSymlink != 0 || !dirInfo.IsDir() {
		return errs.New(errs.E_BAD_REQUEST, "release: bundleDir must be a real directory")
	}

	manifestPath := filepath.Join(bundleDir, ManifestFileName)
	mInfo, err := os.Lstat(manifestPath)
	if err != nil {
		return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: missing %s: %v", ManifestFileName, err))
	}
	if !mInfo.Mode().IsRegular() {
		return errs.New(errs.E_BAD_REQUEST, "release: manifest.json must be a regular file")
	}
	manifestBytes, err := os.ReadFile(manifestPath)
	if err != nil {
		return fmt.Errorf("release: read manifest: %w", err)
	}

	trust, err := m.buildTrust(sig)
	if err != nil {
		return err
	}
	now := m.nowFn().UTC()
	sigMeta, err := envelope.VerifyArtifact(sig, manifestBytes, trust, now)
	if err != nil {
		return mapEnvelopeError(err)
	}
	if sigMeta.Kind != BundleKindAux {
		return errs.New(errs.E_FORBIDDEN, fmt.Sprintf("release: unexpected artifact kind %q", sigMeta.Kind))
	}

	manifest, err := parseAndValidateManifest(manifestBytes)
	if err != nil {
		return err
	}
	if manifest.Version != sigMeta.Version {
		return errs.New(errs.E_BAD_SIGNATURE, fmt.Sprintf("release: manifest version %q != signed version %q", manifest.Version, sigMeta.Version))
	}

	// Probation is checked after the signature, so an artifact signed by another key is told apart from a busy slot.
	if m.isInProbationLocked() {
		return errs.New(errs.E_CONFLICT, "release: cannot stage while probation is active")
	}

	// Only-up version check against current active version.
	prevVersion := ""
	if m.state.Current != "" {
		curSlot := m.slotRefLocked(m.state.Current)
		prevVersion = curSlot.Version
		cmp, err := CompareVersions(manifest.Version, curSlot.Version)
		if err != nil {
			return errs.New(errs.E_BAD_REQUEST, err.Error())
		}
		if cmp <= 0 {
			return errs.New(errs.E_STALE_EPOCH, fmt.Sprintf("release: version %q is not greater than current %q", manifest.Version, curSlot.Version))
		}
	}

	// Reject re-staging an already quarantined bundle hash while another slot is active. With nothing active there is
	// nothing to protect: a new machine whose first trial failed takes the same bundle when the installer runs again.
	if m.state.Current != "" && ((m.state.Slots.A.Status == SlotQuarantined && m.state.Slots.A.BundleHash == sigMeta.SHA256) ||
		(m.state.Slots.B.Status == SlotQuarantined && m.state.Slots.B.BundleHash == sigMeta.SHA256)) {
		return errs.New(errs.E_CONFLICT, fmt.Sprintf("release: bundle %s is quarantined", sigMeta.SHA256))
	}

	if err := verifyBundleTree(bundleDir, manifest); err != nil {
		return err
	}

	slotDir := filepath.Join(m.auxDir, targetSlot)
	if err := copyBundleToSlot(bundleDir, slotDir, manifestBytes, manifest); err != nil {
		_ = clearDir(slotDir)
		return err
	}

	// Re-hash every file inside the destination slot after copy.
	slotManifestBytes, err := os.ReadFile(filepath.Join(slotDir, ManifestFileName))
	if err != nil {
		_ = clearDir(slotDir)
		return fmt.Errorf("release: re-read slot manifest: %w", err)
	}
	if sha256Prefixed(slotManifestBytes) != sigMeta.SHA256 {
		_ = clearDir(slotDir)
		return errs.New(errs.E_BAD_SIGNATURE, "release: slot manifest hash mismatch after copy")
	}
	if err := verifyBundleTree(slotDir, manifest); err != nil {
		_ = clearDir(slotDir)
		return err
	}

	*m.slotRefLocked(targetSlot) = SlotState{
		BundleHash: sigMeta.SHA256,
		Version:    manifest.Version,
		Status:     SlotStaged,
	}
	if err := m.saveStateLocked(); err != nil {
		return err
	}

	payload := map[string]any{
		"slot":        targetSlot,
		"version":     manifest.Version,
		"bundle_hash": sigMeta.SHA256,
	}
	if prevVersion != "" {
		payload["previous_version"] = prevVersion
	}
	return m.appendEventLocked(EventStaged, payload)
}

// Activate flips the atomic current pointer to the staged slot, starts probation,
// and appends a release.activated ledger event.
func (m *Manager) Activate() error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.ledger == nil {
		return errs.New(errs.E_INTERNAL, "release: ledger writer is required")
	}
	if m.isInProbationLocked() {
		return errs.New(errs.E_CONFLICT, "release: probation already active")
	}

	stagedSlot := ""
	if m.state.Slots.A.Status == SlotStaged {
		stagedSlot = SlotA
	} else if m.state.Slots.B.Status == SlotStaged {
		stagedSlot = SlotB
	}
	if stagedSlot == "" {
		return errs.New(errs.E_CONFLICT, "release: no staged slot to activate")
	}

	stagedState := m.slotRefLocked(stagedSlot)
	if m.state.Current != "" {
		curState := m.slotRefLocked(m.state.Current)
		cmp, err := CompareVersions(stagedState.Version, curState.Version)
		if err != nil {
			return errs.New(errs.E_BAD_REQUEST, err.Error())
		}
		if cmp <= 0 {
			return errs.New(errs.E_STALE_EPOCH, fmt.Sprintf("release: staged version %q is not greater than current %q", stagedState.Version, curState.Version))
		}
	}

	// Re-verify staged slot integrity on disk before switching the pointer.
	slotDir := filepath.Join(m.auxDir, stagedSlot)
	manifestBytes, err := os.ReadFile(filepath.Join(slotDir, ManifestFileName))
	if err != nil {
		return errs.New(errs.E_BAD_SIGNATURE, fmt.Sprintf("release: read staged manifest: %v", err))
	}
	if sha256Prefixed(manifestBytes) != stagedState.BundleHash {
		return errs.New(errs.E_BAD_SIGNATURE, "release: staged manifest hash mismatch")
	}
	manifest, err := parseAndValidateManifest(manifestBytes)
	if err != nil {
		return err
	}
	if err := verifyBundleTree(slotDir, manifest); err != nil {
		return err
	}

	prevSlot := m.state.Current
	if prevSlot != "" {
		m.state.LKG = prevSlot
		m.slotRefLocked(prevSlot).Status = SlotActive
	}

	if err := atomicWriteFile(m.currentPath, []byte(stagedSlot), 0o644); err != nil {
		return err
	}

	until := m.nowFn().UTC().Add(m.probationDuration)
	m.state.Current = stagedSlot
	m.state.ProbationUntil = &until
	stagedState.Status = SlotProbation

	if err := m.saveStateLocked(); err != nil {
		return err
	}

	payload := map[string]any{
		"slot":            stagedSlot,
		"version":         stagedState.Version,
		"bundle_hash":     stagedState.BundleHash,
		"probation_until": until.Format(time.RFC3339Nano),
	}
	if prevSlot != "" {
		payload["previous_slot"] = prevSlot
	}
	return m.appendEventLocked(EventActivated, payload)
}

// Healthy records a healthy aux check. Once probation elapses, it promotes the
// current slot to LKG and appends a release.promoted_lkg ledger event.
func (m *Manager) Healthy() error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.ledger == nil {
		return errs.New(errs.E_INTERNAL, "release: ledger writer is required")
	}
	if !m.isInProbationLocked() {
		return nil
	}
	now := m.nowFn().UTC()
	if m.state.ProbationUntil != nil && now.Before(*m.state.ProbationUntil) {
		return nil
	}

	curSlot := m.state.Current
	curState := m.slotRefLocked(curSlot)
	m.state.LKG = curSlot
	m.state.ProbationUntil = nil
	curState.Status = SlotActive

	if err := m.saveStateLocked(); err != nil {
		return err
	}

	return m.appendEventLocked(EventPromotedLKG, map[string]any{
		"slot":        curSlot,
		"version":     curState.Version,
		"bundle_hash": curState.BundleHash,
	})
}

// Failed handles a probation health failure (crashloop, missed readiness, missed heartbeats),
// immediately flipping the pointer back to LKG and quarantining the failed slot.
func (m *Manager) Failed(reason string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.ledger == nil {
		return errs.New(errs.E_INTERNAL, "release: ledger writer is required")
	}
	if !m.isInProbationLocked() {
		return errs.New(errs.E_CONFLICT, "release: not currently in probation")
	}
	reason = strings.TrimSpace(reason)
	if reason == "" {
		reason = "health_check_failed"
	}
	return m.rollbackFromProbationLocked(reason, false)
}

// Rollback manually reverts the current probation slot back to LKG and marks it quarantined.
func (m *Manager) Rollback() error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.ledger == nil {
		return errs.New(errs.E_INTERNAL, "release: ledger writer is required")
	}
	if m.state.LKG == "" || m.state.Current == "" || m.state.Current == m.state.LKG {
		return errs.New(errs.E_CONFLICT, "release: no last-known-good slot to roll back to")
	}
	if m.slotRefLocked(m.state.LKG).Status == SlotQuarantined {
		return errs.New(errs.E_CONFLICT, fmt.Sprintf("release: cannot roll back to quarantined last-known-good slot %q", m.state.LKG))
	}
	return m.rollbackFromProbationLocked("manual rollback", true)
}

// Quarantine marks slot ("a" or "b") quarantined. If slot is currently running in
// probation with a valid non-quarantined LKG fallback, Quarantine rolls back to LKG first.
// The active or fallback LKG slot cannot be quarantined.
func (m *Manager) Quarantine(slot string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.ledger == nil {
		return errs.New(errs.E_INTERNAL, "release: ledger writer is required")
	}
	if !isValidSlot(slot) {
		return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: invalid slot %q", slot))
	}

	if slot == m.state.Current {
		if m.state.LKG != "" && m.state.LKG != slot && m.slotRefLocked(m.state.LKG).Status != SlotQuarantined {
			return m.rollbackFromProbationLocked("quarantined active probation slot", true)
		}
		return errs.New(errs.E_CONFLICT, fmt.Sprintf("release: cannot quarantine active LKG slot %q without fallback", slot))
	}
	if slot == m.state.LKG {
		return errs.New(errs.E_CONFLICT, fmt.Sprintf("release: cannot quarantine last-known-good slot %q", slot))
	}

	target := m.slotRefLocked(slot)
	if target.Status == SlotQuarantined {
		return nil
	}
	target.Status = SlotQuarantined
	if err := m.saveStateLocked(); err != nil {
		return err
	}

	return m.appendEventLocked(EventQuarantined, map[string]any{
		"slot":        slot,
		"version":     target.Version,
		"bundle_hash": target.BundleHash,
		"reason":      "manual quarantine",
	})
}

func (m *Manager) rollbackFromProbationLocked(reason string, manual bool) error {
	failedSlot := m.state.Current
	failedState := *m.slotRefLocked(failedSlot)
	lkgSlot := m.state.LKG

	if lkgSlot != "" && m.slotRefLocked(lkgSlot).Status == SlotQuarantined {
		if manual {
			return errs.New(errs.E_CONFLICT, fmt.Sprintf("release: cannot roll back to quarantined last-known-good slot %q", lkgSlot))
		}
		// Never reactivate a quarantined slot on failure; clear LKG and quarantine without fallback.
		lkgSlot = ""
		m.state.LKG = ""
	}

	if lkgSlot == "" || lkgSlot == failedSlot {
		_ = os.Remove(m.currentPath)
		m.state.Current = ""
		if m.state.LKG == failedSlot {
			m.state.LKG = ""
		}
		m.state.ProbationUntil = nil
		m.slotRefLocked(failedSlot).Status = SlotQuarantined
		if err := m.saveStateLocked(); err != nil {
			return err
		}
		return m.appendEventLocked(EventQuarantined, map[string]any{
			"slot":        failedSlot,
			"version":     failedState.Version,
			"bundle_hash": failedState.BundleHash,
			"reason":      reason,
		})
	}

	// Flip the atomic pointer back to LKG first so any restart sees LKG immediately.
	if err := atomicWriteFile(m.currentPath, []byte(lkgSlot), 0o644); err != nil {
		return err
	}

	lkgState := m.slotRefLocked(lkgSlot)
	lkgState.Status = SlotActive
	m.slotRefLocked(failedSlot).Status = SlotQuarantined
	m.state.Current = lkgSlot
	m.state.ProbationUntil = nil

	if err := m.saveStateLocked(); err != nil {
		return err
	}

	return m.appendEventsLocked([]eventSpec{
		{
			Kind: EventRolledBack,
			Payload: map[string]any{
				"from_slot":    failedSlot,
				"to_slot":      lkgSlot,
				"from_version": failedState.Version,
				"to_version":   lkgState.Version,
				"bundle_hash":  failedState.BundleHash,
				"reason":       reason,
				"manual":       manual,
			},
		},
		{
			Kind: EventQuarantined,
			Payload: map[string]any{
				"slot":        failedSlot,
				"version":     failedState.Version,
				"bundle_hash": failedState.BundleHash,
				"reason":      reason,
			},
		},
	})
}

type eventSpec struct {
	Kind    string
	Payload map[string]any
}

func (m *Manager) appendEventLocked(kind string, payload map[string]any) error {
	return m.appendEventsLocked([]eventSpec{{Kind: kind, Payload: payload}})
}

func (m *Manager) appendEventsLocked(specs []eventSpec) error {
	evs := make([]ledger.Event, 0, len(specs))
	for _, sp := range specs {
		raw, err := json.Marshal(sp.Payload)
		if err != nil {
			return fmt.Errorf("release: marshal %s payload: %w", sp.Kind, err)
		}
		canon, err := jcs.Transform(raw)
		if err != nil {
			return fmt.Errorf("release: canonicalize %s payload: %w", sp.Kind, err)
		}
		evs = append(evs, ledger.Event{
			Kind:        sp.Kind,
			Principal:   m.principal,
			Sensitivity: ledger.SensitivityInternal,
			Payload:     canon,
		})
	}
	if _, err := m.ledger.Append(context.Background(), evs); err != nil {
		return fmt.Errorf("release: append ledger events: %w", err)
	}
	return nil
}

func (m *Manager) loadOrInitStateLocked() error {
	raw, err := os.ReadFile(m.statePath)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("release: read state.json: %w", err)
		}
		m.state = State{
			Slots: SlotsState{
				A: SlotState{Status: SlotIdle},
				B: SlotState{Status: SlotIdle},
			},
		}
		return m.saveStateLocked()
	}

	var st State
	if err := json.Unmarshal(raw, &st); err != nil {
		return fmt.Errorf("release: decode state.json: %w", err)
	}
	if st.Slots.A.Status == "" {
		st.Slots.A.Status = SlotIdle
	}
	if st.Slots.B.Status == "" {
		st.Slots.B.Status = SlotIdle
	}
	if st.Current != "" && !isValidSlot(st.Current) {
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("release: invalid current slot %q in state.json", st.Current))
	}
	if st.LKG != "" && !isValidSlot(st.LKG) {
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("release: invalid lkg slot %q in state.json", st.LKG))
	}

	ptr, err := readCurrentPointer(m.currentPath)
	if err == nil && ptr != "" && ptr != st.Current {
		// Reconcile if crash happened between atomic pointer flip and state.json write.
		prevCurrent := st.Current
		st.Current = ptr
		lkgRef := &st.Slots.A
		if st.LKG == SlotB {
			lkgRef = &st.Slots.B
		}
		if ptr == st.LKG && prevCurrent != "" && lkgRef.Status != SlotQuarantined {
			st.ProbationUntil = nil
			if prevCurrent == SlotA {
				st.Slots.A.Status = SlotQuarantined
			} else if prevCurrent == SlotB {
				st.Slots.B.Status = SlotQuarantined
			}
			if ptr == SlotA {
				st.Slots.A.Status = SlotActive
			} else {
				st.Slots.B.Status = SlotActive
			}
		} else {
			if st.LKG == "" && prevCurrent != "" {
				st.LKG = prevCurrent
			}
			target := &st.Slots.A
			if ptr == SlotB {
				target = &st.Slots.B
			}
			if target.Status == SlotStaged {
				target.Status = SlotProbation
				until := m.nowFn().UTC().Add(m.probationDuration)
				st.ProbationUntil = &until
			}
		}
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}

	m.state = st
	return nil
}

func (m *Manager) saveStateLocked() error {
	raw, err := json.MarshalIndent(m.state, "", "  ")
	if err != nil {
		return fmt.Errorf("release: encode state.json: %w", err)
	}
	raw = append(raw, '\n')
	return atomicWriteFile(m.statePath, raw, 0o644)
}

func (m *Manager) isInProbationLocked() bool {
	if m.state.Current == "" {
		return false
	}
	return m.slotRefLocked(m.state.Current).Status == SlotProbation || m.state.ProbationUntil != nil
}

func (m *Manager) idleSlotLocked() string {
	if m.state.Current == SlotA {
		return SlotB
	}
	if m.state.Current == SlotB {
		return SlotA
	}
	return SlotA
}

func (m *Manager) slotRefLocked(slot string) *SlotState {
	if slot == SlotA {
		return &m.state.Slots.A
	}
	return &m.state.Slots.B
}

func (m *Manager) buildTrust(sigJSON []byte) (envelope.ArtifactTrust, error) {
	if m.trust != nil {
		return *m.trust, nil
	}
	if len(m.pinnedKey) != ed25519.PublicKeySize {
		return envelope.ArtifactTrust{}, errs.New(errs.E_UNAUTHENTICATED, "release: no pinned verification key configured")
	}

	keyID := m.pinnedKeyID
	if keyID == "" {
		var parsed envelope.ArtifactSig
		if err := json.Unmarshal(sigJSON, &parsed); err != nil {
			return envelope.ArtifactTrust{}, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: parse signature: %v", err))
		}
		if len(parsed.Signers) == 0 || parsed.Signers[0].KeyID == "" {
			return envelope.ArtifactTrust{}, errs.New(errs.E_BAD_SIGNATURE, "release: signature missing signer key_id")
		}
		keyID = parsed.Signers[0].KeyID
	}

	return envelope.ArtifactTrust{
		Keys: map[string]ed25519.PublicKey{
			keyID: m.pinnedKey,
		},
		AllowedSigners: map[string][]string{
			BundleKindAux: {keyID},
		},
	}, nil
}

func mapEnvelopeError(err error) error {
	var envErr *envelope.Error
	if errors.As(err, &envErr) {
		return errs.New(envErr.Code, envErr.Error())
	}
	return errs.New(errs.E_BAD_SIGNATURE, err.Error())
}

func parseAndValidateManifest(raw []byte) (Manifest, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	var m Manifest
	if err := dec.Decode(&m); err != nil {
		return Manifest{}, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: invalid manifest JSON: %v", err))
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return Manifest{}, errs.New(errs.E_BAD_REQUEST, "release: trailing data in manifest JSON")
	}
	if m.V != 1 {
		return Manifest{}, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: unsupported manifest version v=%d", m.V))
	}
	if m.Kind != BundleKindAux {
		return Manifest{}, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: invalid manifest kind %q", m.Kind))
	}
	if _, err := parseVersion(m.Version); err != nil {
		return Manifest{}, errs.New(errs.E_BAD_REQUEST, err.Error())
	}
	if len(m.Files) == 0 {
		return Manifest{}, errs.New(errs.E_BAD_REQUEST, "release: manifest must list at least one file")
	}

	seen := make(map[string]struct{}, len(m.Files))
	for _, f := range m.Files {
		if err := validateManifestRelPath(f.Path); err != nil {
			return Manifest{}, err
		}
		if _, dup := seen[f.Path]; dup {
			return Manifest{}, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: duplicate manifest file %q", f.Path))
		}
		seen[f.Path] = struct{}{}
		if !isValidSHA256(f.SHA256) {
			return Manifest{}, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: invalid sha256 %q for %q", f.SHA256, f.Path))
		}
		if f.Size < 0 {
			return Manifest{}, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: negative size for %q", f.Path))
		}
	}
	return m, nil
}

func validateManifestRelPath(rel string) error {
	if rel == "" || strings.Contains(rel, "\\") || strings.HasPrefix(rel, "/") {
		return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: invalid manifest file path %q", rel))
	}
	cleaned := path.Clean(rel)
	if cleaned != rel || cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, "../") || cleaned == ManifestFileName {
		return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: unsafe manifest file path %q", rel))
	}
	return nil
}

func verifyBundleTree(dir string, manifest Manifest) error {
	expected := make(map[string]ManifestFile, len(manifest.Files))
	for _, f := range manifest.Files {
		expected[f.Path] = f
	}

	seen := make(map[string]bool, len(manifest.Files))
	var walk func(curDir, relPrefix string) error
	walk = func(curDir, relPrefix string) error {
		entries, err := os.ReadDir(curDir)
		if err != nil {
			return fmt.Errorf("release: read bundle dir %q: %w", curDir, err)
		}
		if relPrefix != "" && len(entries) == 0 {
			return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: unexpected empty directory %q in bundle", relPrefix))
		}
		for _, entry := range entries {
			name := entry.Name()
			rel := name
			if relPrefix != "" {
				rel = relPrefix + "/" + name
			}
			fullPath := filepath.Join(curDir, name)
			info, err := os.Lstat(fullPath)
			if err != nil {
				return fmt.Errorf("release: lstat %q: %w", rel, err)
			}
			if info.Mode()&os.ModeSymlink != 0 {
				return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: symlink %q not allowed in bundle", rel))
			}
			if info.IsDir() {
				if err := walk(fullPath, rel); err != nil {
					return err
				}
				continue
			}
			if !info.Mode().IsRegular() {
				return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: non-regular file %q not allowed in bundle", rel))
			}
			if rel == ManifestFileName {
				continue
			}
			spec, ok := expected[rel]
			if !ok {
				return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: unknown file %q in bundle", rel))
			}
			seen[rel] = true
			if err := verifyFileDigest(fullPath, spec); err != nil {
				return err
			}
		}
		return nil
	}

	if err := walk(dir, ""); err != nil {
		return err
	}
	for _, f := range manifest.Files {
		if !seen[f.Path] {
			return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("release: missing file %q listed in manifest", f.Path))
		}
	}
	return nil
}

func verifyFileDigest(fullPath string, spec ManifestFile) error {
	f, err := os.Open(fullPath)
	if err != nil {
		return fmt.Errorf("release: open %q: %w", spec.Path, err)
	}
	defer f.Close()

	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return fmt.Errorf("release: hash %q: %w", spec.Path, err)
	}
	if spec.Size > 0 && n != spec.Size {
		return errs.New(errs.E_BAD_SIGNATURE, fmt.Sprintf("release: size mismatch for %q: got %d, want %d", spec.Path, n, spec.Size))
	}
	got := "sha256:" + hex.EncodeToString(h.Sum(nil))
	if got != spec.SHA256 {
		return errs.New(errs.E_BAD_SIGNATURE, fmt.Sprintf("release: sha256 mismatch for %q: got %s, want %s", spec.Path, got, spec.SHA256))
	}
	return nil
}

func copyBundleToSlot(bundleDir, slotDir string, manifestBytes []byte, manifest Manifest) error {
	if err := clearDir(slotDir); err != nil {
		return err
	}
	if err := atomicWriteFile(filepath.Join(slotDir, ManifestFileName), manifestBytes, 0o644); err != nil {
		return err
	}
	for _, spec := range manifest.Files {
		srcPath := filepath.Join(bundleDir, filepath.FromSlash(spec.Path))
		dstPath := filepath.Join(slotDir, filepath.FromSlash(spec.Path))
		if err := os.MkdirAll(filepath.Dir(dstPath), 0o755); err != nil {
			return fmt.Errorf("release: mkdir for %q: %w", spec.Path, err)
		}
		if err := copyFileSynced(srcPath, dstPath); err != nil {
			return fmt.Errorf("release: copy %q: %w", spec.Path, err)
		}
	}
	return nil
}

func copyFileSynced(srcPath, dstPath string) error {
	srcInfo, err := os.Lstat(srcPath)
	if err != nil {
		return err
	}
	in, err := os.Open(srcPath)
	if err != nil {
		return err
	}
	defer in.Close()

	perm := os.FileMode(0o644)
	if srcInfo.Mode()&0o111 != 0 {
		perm = 0o755
	}

	out, err := os.OpenFile(dstPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, perm)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	if err := out.Sync(); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

func clearDir(dir string) error {
	if err := os.RemoveAll(dir); err != nil {
		return fmt.Errorf("release: remove slot dir %q: %w", dir, err)
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("release: recreate slot dir %q: %w", dir, err)
	}
	return nil
}

func atomicWriteFile(dstPath string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(dstPath)
	base := filepath.Base(dstPath)
	tmp, err := os.CreateTemp(dir, "."+base+".tmp-*")
	if err != nil {
		return fmt.Errorf("release: create temp file for %q: %w", dstPath, err)
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if err := tmp.Chmod(perm); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("release: chmod temp file: %w", err)
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("release: write temp file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("release: fsync temp file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("release: close temp file: %w", err)
	}
	if err := atomicReplaceFile(tmpPath, dstPath); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func readCurrentPointer(currentPath string) (string, error) {
	raw, err := os.ReadFile(currentPath)
	if err != nil {
		return "", err
	}
	slot := strings.TrimSpace(string(raw))
	if !isValidSlot(slot) {
		return "", errs.New(errs.E_INTERNAL, fmt.Sprintf("release: invalid current pointer value %q", slot))
	}
	return slot, nil
}

func isValidSlot(s string) bool {
	return s == SlotA || s == SlotB
}

func isValidSHA256(s string) bool {
	if !strings.HasPrefix(s, "sha256:") || len(s) != len("sha256:")+64 {
		return false
	}
	for i := len("sha256:"); i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func sha256Prefixed(b []byte) string {
	sum := sha256.Sum256(b)
	return "sha256:" + hex.EncodeToString(sum[:])
}

func cloneState(s State) State {
	out := s
	if s.ProbationUntil != nil {
		t := *s.ProbationUntil
		out.ProbationUntil = &t
	}
	return out
}
