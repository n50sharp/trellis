package supervisor

import (
	"container/heap"
	"context"
	"fmt"
	"sync"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
)

// Default Keeper policy values.
const (
	DefaultHeartbeatInterval = 5 * time.Second
	DefaultMissedBeatLimit   = 3
	DefaultInitialBackoff    = 1 * time.Second
	DefaultMaxBackoff        = 60 * time.Second
	DefaultCrashWindow       = 2 * time.Minute
	DefaultCrashThreshold    = 5
)

// Keeper lifecycle states.
const (
	KeeperStateStarting   = "starting"
	KeeperStateRunning    = "running"
	KeeperStateRestarting = "restarting"
	KeeperStateCrashloop  = "crashloop"
	KeeperStateStopped    = "stopped"
)

// Clock abstracts time and timers for deterministic testing.
type Clock interface {
	Now() time.Time
	NewTimer(d time.Duration) Timer
}

// Timer represents a single-shot timer.
type Timer interface {
	C() <-chan time.Time
	Stop() bool
}

type realClock struct{}

func (realClock) Now() time.Time { return time.Now() }

func (realClock) NewTimer(d time.Duration) Timer {
	return &realTimer{t: time.NewTimer(d)}
}

type realTimer struct {
	t *time.Timer
}

func (r *realTimer) C() <-chan time.Time { return r.t.C }
func (r *realTimer) Stop() bool          { return r.t.Stop() }

// FakeClock is a deterministic Clock for unit tests.
type FakeClock struct {
	mu        sync.Mutex
	now       time.Time
	timers    fakeTimerHeap
	scheduled uint64
	waiters   []chan struct{}
}

// NewFakeClock returns a FakeClock starting at start.
func NewFakeClock(start time.Time) *FakeClock {
	return &FakeClock{now: start}
}

func (f *FakeClock) Now() time.Time {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.now
}

// Scheduled returns the cumulative number of timers created on this FakeClock.
func (f *FakeClock) Scheduled() uint64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.scheduled
}

func (f *FakeClock) NewTimer(d time.Duration) Timer {
	f.mu.Lock()
	defer f.mu.Unlock()

	f.scheduled++
	if d <= 0 {
		ch := make(chan time.Time, 1)
		ch <- f.now
		f.notifyWaitersLocked()
		return &fakeTimer{clock: f, dur: d, ch: ch, stopped: true}
	}

	ft := &fakeTimer{
		clock:    f,
		dur:      d,
		deadline: f.now.Add(d),
		ch:       make(chan time.Time, 1),
		index:    -1,
	}
	heap.Push(&f.timers, ft)
	f.notifyWaitersLocked()
	return ft
}

func (f *FakeClock) notifyWaitersLocked() {
	for _, w := range f.waiters {
		close(w)
	}
	f.waiters = nil
}

func (f *FakeClock) waitCond(timeout time.Duration, pred func() bool) bool {
	deadline := time.Now().Add(timeout)
	for {
		f.mu.Lock()
		if pred() {
			f.mu.Unlock()
			return true
		}
		ch := make(chan struct{})
		f.waiters = append(f.waiters, ch)
		f.mu.Unlock()

		rem := time.Until(deadline)
		if rem <= 0 {
			return false
		}
		select {
		case <-ch:
		case <-time.After(rem):
			return false
		}
	}
}

// WaitForTimers blocks until at least n active timers are pending or timeout elapses.
func (f *FakeClock) WaitForTimers(n int, timeout time.Duration) bool {
	return f.waitCond(timeout, func() bool {
		return len(f.timers) >= n
	})
}

// WaitForScheduled blocks until Scheduled() >= target or timeout elapses.
func (f *FakeClock) WaitForScheduled(target uint64, timeout time.Duration) bool {
	return f.waitCond(timeout, func() bool {
		return f.scheduled >= target
	})
}

// WaitForTimerDuration blocks until an active timer with duration d is pending or timeout elapses.
func (f *FakeClock) WaitForTimerDuration(d time.Duration, timeout time.Duration) bool {
	return f.waitCond(timeout, func() bool {
		for _, ft := range f.timers {
			if !ft.stopped && ft.dur == d {
				return true
			}
		}
		return false
	})
}

// Advance moves the fake clock forward by d and fires any timers whose deadlines have passed.
func (f *FakeClock) Advance(d time.Duration) {
	f.mu.Lock()
	f.now = f.now.Add(d)
	var due []*fakeTimer
	for len(f.timers) > 0 && !f.timers[0].deadline.After(f.now) {
		ft := heap.Pop(&f.timers).(*fakeTimer)
		if !ft.stopped {
			ft.stopped = true
			due = append(due, ft)
		}
	}
	curNow := f.now
	f.mu.Unlock()

	for _, ft := range due {
		select {
		case ft.ch <- curNow:
		default:
		}
	}
}

type fakeTimer struct {
	clock    *FakeClock
	dur      time.Duration
	deadline time.Time
	ch       chan time.Time
	stopped  bool
	index    int
}

func (t *fakeTimer) C() <-chan time.Time { return t.ch }

func (t *fakeTimer) Stop() bool {
	t.clock.mu.Lock()
	defer t.clock.mu.Unlock()
	if t.stopped {
		return false
	}
	t.stopped = true
	if t.index >= 0 {
		heap.Remove(&t.clock.timers, t.index)
	}
	return true
}

type fakeTimerHeap []*fakeTimer

func (h fakeTimerHeap) Len() int           { return len(h) }
func (h fakeTimerHeap) Less(i, j int) bool { return h[i].deadline.Before(h[j].deadline) }
func (h fakeTimerHeap) Swap(i, j int) {
	h[i], h[j] = h[j], h[i]
	h[i].index = i
	h[j].index = j
}
func (h *fakeTimerHeap) Push(x any) {
	ft := x.(*fakeTimer)
	ft.index = len(*h)
	*h = append(*h, ft)
}
func (h *fakeTimerHeap) Pop() any {
	old := *h
	n := len(old)
	ft := old[n-1]
	ft.index = -1
	old[n-1] = nil
	*h = old[:n-1]
	return ft
}

// CrashloopEvent is passed to KeeperConfig.OnCrashloop when a supervised process crashloops.
type CrashloopEvent struct {
	LaunchID  string
	Principal string
	Spec      Spec
	Crashes   int
	Window    time.Duration
	At        time.Time
	Reason    string
}

// RestartEvent is passed to KeeperConfig.OnRestart whenever Keeper relaunches a process.
type RestartEvent struct {
	PrevLaunchID string
	NewLaunch    *Launch
	Principal    string
	Attempt      int
	Backoff      time.Duration
	Reason       string
}

// KeeperStatus describes the current supervision state for a principal.
type KeeperStatus struct {
	Principal   string
	State       string
	Launch      *Launch
	Crashes     int
	LastBackoff time.Duration
	MissedBeats int
	LastBeatAt  time.Time
}

// KeeperConfig configures a Keeper instance.
type KeeperConfig struct {
	Launcher          ProcessLauncher
	Ledger            *ledger.Writer
	Clock             Clock
	HeartbeatInterval time.Duration
	MissedBeatLimit   int
	InitialBackoff    time.Duration
	MaxBackoff        time.Duration
	CrashWindow       time.Duration
	CrashThreshold    int
	OnCrashloop       func(CrashloopEvent)
	OnRestart         func(RestartEvent)
}

// Keeper supervises processes launched via Launcher, enforces heartbeat liveness,
// restarts crashed launches with exponential backoff, and triggers crashloop callbacks.
type Keeper struct {
	cfg KeeperConfig

	mu          sync.Mutex
	byPrincipal map[string]*keptEntry
	byLaunchID  map[string]*keptEntry
}

type keptEntry struct {
	spec Spec

	mu          sync.Mutex
	state       string
	current     Launch
	startedAt   time.Time
	lastBeat    time.Time
	missedBeats int
	nextBackoff time.Duration
	lastBackoff time.Duration
	attempts    int
	crashTimes  []time.Time

	stopOnce sync.Once
	stopCh   chan struct{}
	doneOnce sync.Once
	doneCh   chan struct{}
}

// NewKeeper creates a Keeper with defaults applied for zero-valued fields.
func NewKeeper(cfg KeeperConfig) (*Keeper, error) {
	if cfg.Launcher == nil {
		return nil, errs.New(errs.E_BAD_REQUEST, "supervisor: keeper requires a Launcher")
	}
	if cfg.Clock == nil {
		cfg.Clock = realClock{}
	}
	if cfg.HeartbeatInterval <= 0 {
		cfg.HeartbeatInterval = DefaultHeartbeatInterval
	}
	if cfg.MissedBeatLimit <= 0 {
		cfg.MissedBeatLimit = DefaultMissedBeatLimit
	}
	if cfg.InitialBackoff <= 0 {
		cfg.InitialBackoff = DefaultInitialBackoff
	}
	if cfg.MaxBackoff <= 0 {
		cfg.MaxBackoff = DefaultMaxBackoff
	}
	if cfg.CrashWindow <= 0 {
		cfg.CrashWindow = DefaultCrashWindow
	}
	if cfg.CrashThreshold == 0 {
		cfg.CrashThreshold = DefaultCrashThreshold
	}
	return &Keeper{
		cfg:         cfg,
		byPrincipal: make(map[string]*keptEntry),
		byLaunchID:  make(map[string]*keptEntry),
	}, nil
}

// Start launches spec and begins supervising it with heartbeats and restart policy.
func (k *Keeper) Start(ctx context.Context, spec Spec) (*Launch, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := validateSpec(spec); err != nil {
		return nil, err
	}

	k.mu.Lock()
	if existing, ok := k.byPrincipal[spec.Principal]; ok {
		existing.mu.Lock()
		st := existing.state
		existing.mu.Unlock()
		if st != KeeperStateStopped {
			k.mu.Unlock()
			return nil, errs.New(errs.E_CONFLICT, fmt.Sprintf("supervisor: principal %q already supervised (state=%s)", spec.Principal, st))
		}
	}
	entry := &keptEntry{
		spec:        spec,
		state:       KeeperStateStarting,
		nextBackoff: k.cfg.InitialBackoff,
		stopCh:      make(chan struct{}),
		doneCh:      make(chan struct{}),
	}
	k.byPrincipal[spec.Principal] = entry
	k.mu.Unlock()

	finishFailedStart := func() {
		k.mu.Lock()
		if k.byPrincipal[spec.Principal] == entry {
			delete(k.byPrincipal, spec.Principal)
		}
		k.mu.Unlock()
		entry.mu.Lock()
		entry.state = KeeperStateStopped
		entry.mu.Unlock()
		entry.doneOnce.Do(func() { close(entry.doneCh) })
	}

	launch, err := k.cfg.Launcher.Launch(ctx, spec)
	if err != nil {
		finishFailedStart()
		return nil, err
	}
	watchCh, err := k.cfg.Launcher.Watch(launch.ID)
	if err != nil {
		_ = k.cfg.Launcher.Signal(launch.ID, SignalKill)
		finishFailedStart()
		return nil, err
	}

	if isStopped(entry.stopCh) {
		_ = k.cfg.Launcher.Signal(launch.ID, SignalKill)
		<-watchCh
		entry.mu.Lock()
		entry.state = KeeperStateStopped
		entry.mu.Unlock()
		entry.doneOnce.Do(func() { close(entry.doneCh) })
		return nil, errs.New(errs.E_CONFLICT, fmt.Sprintf("supervisor: principal %q stopped during start", spec.Principal))
	}

	now := k.cfg.Clock.Now()
	entry.mu.Lock()
	entry.current = cloneLaunch(*launch)
	entry.startedAt = now
	entry.lastBeat = now
	entry.state = KeeperStateRunning
	entry.mu.Unlock()

	k.mu.Lock()
	k.byLaunchID[launch.ID] = entry
	k.mu.Unlock()

	go k.supervise(entry, watchCh)
	cp := cloneLaunch(*launch)
	return &cp, nil
}

// Beat records a heartbeat for the active launch ID.
func (k *Keeper) Beat(launchID string) error {
	k.mu.Lock()
	entry, ok := k.byLaunchID[launchID]
	k.mu.Unlock()
	if !ok {
		return errs.New(errs.E_NOT_FOUND, fmt.Sprintf("supervisor: active launch %q not found", launchID))
	}

	now := k.cfg.Clock.Now()
	entry.mu.Lock()
	defer entry.mu.Unlock()
	if entry.state != KeeperStateRunning || entry.current.ID != launchID {
		return errs.New(errs.E_NOT_FOUND, fmt.Sprintf("supervisor: launch %q is no longer active", launchID))
	}
	entry.lastBeat = now
	entry.missedBeats = 0
	return nil
}

// Status returns a snapshot of the supervision state for principal.
func (k *Keeper) Status(principal string) (KeeperStatus, bool) {
	k.mu.Lock()
	entry, ok := k.byPrincipal[principal]
	k.mu.Unlock()
	if !ok {
		return KeeperStatus{}, false
	}

	entry.mu.Lock()
	defer entry.mu.Unlock()
	var launchPtr *Launch
	if entry.current.ID != "" {
		cp := cloneLaunch(entry.current)
		launchPtr = &cp
	}
	return KeeperStatus{
		Principal:   principal,
		State:       entry.state,
		Launch:      launchPtr,
		Crashes:     len(entry.crashTimes),
		LastBackoff: entry.lastBackoff,
		MissedBeats: entry.missedBeats,
		LastBeatAt:  entry.lastBeat,
	}, true
}

// Stop terminates supervision for principal (or launch ID) and kills its active process if running.
func (k *Keeper) Stop(ctx context.Context, principalOrID string) error {
	k.mu.Lock()
	entry, ok := k.byPrincipal[principalOrID]
	if !ok {
		entry, ok = k.byLaunchID[principalOrID]
	}
	k.mu.Unlock()
	if !ok {
		return errs.New(errs.E_NOT_FOUND, fmt.Sprintf("supervisor: supervised target %q not found", principalOrID))
	}

	entry.stopOnce.Do(func() {
		close(entry.stopCh)
	})
	entry.mu.Lock()
	launchID := entry.current.ID
	entry.mu.Unlock()
	if launchID != "" {
		_ = k.cfg.Launcher.Signal(launchID, SignalKill)
	}

	if ctx == nil {
		ctx = context.Background()
	}
	select {
	case <-entry.doneCh:
	default:
		select {
		case <-entry.doneCh:
		case <-ctx.Done():
			return errs.New(errs.E_TIMEOUT, ctx.Err().Error())
		}
	}

	entry.mu.Lock()
	entry.state = KeeperStateStopped
	oldID := entry.current.ID
	entry.mu.Unlock()
	if oldID != "" {
		k.removeLaunchID(oldID)
	}
	return nil
}

// RestartKind stops and restarts every supervised entry whose spec.Kind matches kind.
// It returns E_NOT_FOUND when no entry of that kind is registered.
func (k *Keeper) RestartKind(ctx context.Context, kind string) error {
	if ctx == nil {
		ctx = context.Background()
	}
	k.mu.Lock()
	var specs []Spec
	for _, entry := range k.byPrincipal {
		if entry.spec.Kind == kind {
			specs = append(specs, entry.spec)
		}
	}
	k.mu.Unlock()
	if len(specs) == 0 {
		return errs.New(errs.E_NOT_FOUND, fmt.Sprintf("supervisor: no supervised %s child", kind))
	}
	for _, spec := range specs {
		if err := k.Stop(ctx, spec.Principal); err != nil {
			return err
		}
		if _, err := k.Start(ctx, spec); err != nil {
			return err
		}
	}
	return nil
}

// StopAll stops all supervised entries and waits for their supervisor loops to exit.
func (k *Keeper) StopAll(ctx context.Context) error {
	k.mu.Lock()
	entries := make([]*keptEntry, 0, len(k.byPrincipal))
	for _, e := range k.byPrincipal {
		entries = append(entries, e)
	}
	k.mu.Unlock()

	var firstErr error
	for _, e := range entries {
		if err := k.Stop(ctx, e.spec.Principal); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func (k *Keeper) supervise(entry *keptEntry, watchCh <-chan ExitEvent) {
	defer entry.doneOnce.Do(func() { close(entry.doneCh) })

	for {
		exitReason, stopped := k.waitExitOrHeartbeatTimeout(entry, watchCh)
		if stopped {
			entry.mu.Lock()
			entry.state = KeeperStateStopped
			oldID := entry.current.ID
			entry.mu.Unlock()
			if oldID != "" {
				_ = k.cfg.Launcher.Signal(oldID, SignalKill)
			}
			if watchCh != nil {
				<-watchCh
			}
			if oldID != "" {
				k.removeLaunchID(oldID)
			}
			return
		}

		now := k.cfg.Clock.Now()
		entry.mu.Lock()
		prevLaunch := entry.current
		uptime := now.Sub(entry.startedAt)
		if uptime >= k.cfg.CrashWindow {
			entry.nextBackoff = k.cfg.InitialBackoff
		}

		cutoff := now.Add(-k.cfg.CrashWindow)
		kept := entry.crashTimes[:0]
		for _, ts := range entry.crashTimes {
			if !ts.Before(cutoff) {
				kept = append(kept, ts)
			}
		}
		entry.crashTimes = append(kept, now)
		crashesInWindow := len(entry.crashTimes)

		if k.cfg.CrashThreshold > 0 && crashesInWindow > k.cfg.CrashThreshold {
			entry.state = KeeperStateCrashloop
			entry.mu.Unlock()
			k.removeLaunchID(prevLaunch.ID)

			windowS := int64(k.cfg.CrashWindow / time.Second)
			if windowS < 1 {
				windowS = 1
			}
			_ = recordLedgerEvent(context.Background(), k.cfg.Ledger, EventProcCrashloop, procAuditMeta(prevLaunch), procCrashloopPayload{
				LaunchID:  prevLaunch.ID,
				Principal: prevLaunch.Principal,
				Crashes:   crashesInWindow,
				WindowS:   windowS,
				Reason:    exitReason,
			})
			// Close doneCh before invoking OnCrashloop so synchronous Stop/Start inside
			// the callback (e.g. rollback) does not deadlock waiting for supervise to return.
			entry.doneOnce.Do(func() { close(entry.doneCh) })
			if k.cfg.OnCrashloop != nil {
				redactedSpec := entry.spec
				redactedSpec.Password = ""
				k.cfg.OnCrashloop(CrashloopEvent{
					LaunchID:  prevLaunch.ID,
					Principal: prevLaunch.Principal,
					Spec:      redactedSpec,
					Crashes:   crashesInWindow,
					Window:    k.cfg.CrashWindow,
					At:        now,
					Reason:    exitReason,
				})
			}
			return
		}

		backoff := entry.nextBackoff
		next := backoff * 2
		if next > k.cfg.MaxBackoff {
			next = k.cfg.MaxBackoff
		}
		entry.nextBackoff = next
		entry.lastBackoff = backoff
		entry.attempts++
		attempt := entry.attempts
		entry.state = KeeperStateRestarting
		entry.mu.Unlock()
		k.removeLaunchID(prevLaunch.ID)

		if !k.waitBackoff(entry, backoff) || isStopped(entry.stopCh) {
			entry.mu.Lock()
			entry.state = KeeperStateStopped
			entry.mu.Unlock()
			return
		}

		newLaunch, err := k.cfg.Launcher.Launch(context.Background(), entry.spec)
		if err != nil {
			if isStopped(entry.stopCh) {
				entry.mu.Lock()
				entry.state = KeeperStateStopped
				entry.mu.Unlock()
				return
			}
			// Treat launch failure as another crash iteration on next loop.
			watchCh = closedExitChannel(ExitEvent{
				LaunchID:  prevLaunch.ID,
				Principal: entry.spec.Principal,
				ExitCode:  -1,
				Err:       err,
				ExitedAt:  k.cfg.Clock.Now().UTC(),
			})
			continue
		}
		nextWatch, err := k.cfg.Launcher.Watch(newLaunch.ID)
		if err != nil {
			_ = k.cfg.Launcher.Signal(newLaunch.ID, SignalKill)
			if isStopped(entry.stopCh) {
				entry.mu.Lock()
				entry.state = KeeperStateStopped
				entry.mu.Unlock()
				return
			}
			watchCh = closedExitChannel(ExitEvent{
				LaunchID:  newLaunch.ID,
				Principal: entry.spec.Principal,
				ExitCode:  -1,
				Err:       err,
				ExitedAt:  k.cfg.Clock.Now().UTC(),
			})
			continue
		}

		if isStopped(entry.stopCh) {
			_ = k.cfg.Launcher.Signal(newLaunch.ID, SignalKill)
			<-nextWatch
			entry.mu.Lock()
			entry.state = KeeperStateStopped
			entry.mu.Unlock()
			return
		}

		restartNow := k.cfg.Clock.Now()
		entry.mu.Lock()
		entry.current = cloneLaunch(*newLaunch)
		entry.startedAt = restartNow
		entry.lastBeat = restartNow
		entry.missedBeats = 0
		entry.state = KeeperStateRunning
		entry.mu.Unlock()

		k.mu.Lock()
		k.byLaunchID[newLaunch.ID] = entry
		k.mu.Unlock()

		_ = recordLedgerEvent(context.Background(), k.cfg.Ledger, EventProcRestarted, procAuditMeta(*newLaunch), procRestartedPayload{
			LaunchID:     newLaunch.ID,
			PrevLaunchID: prevLaunch.ID,
			Principal:    newLaunch.Principal,
			Attempt:      attempt,
			BackoffMs:    backoff.Milliseconds(),
			Reason:       exitReason,
		})

		if k.cfg.OnRestart != nil {
			cp := cloneLaunch(*newLaunch)
			k.cfg.OnRestart(RestartEvent{
				PrevLaunchID: prevLaunch.ID,
				NewLaunch:    &cp,
				Principal:    newLaunch.Principal,
				Attempt:      attempt,
				Backoff:      backoff,
				Reason:       exitReason,
			})
		}
		watchCh = nextWatch
	}
}

func (k *Keeper) waitExitOrHeartbeatTimeout(entry *keptEntry, watchCh <-chan ExitEvent) (reason string, stopped bool) {
	nextDelay := k.cfg.HeartbeatInterval
	for {
		if isStopped(entry.stopCh) {
			return "stopped", true
		}
		tm := k.cfg.Clock.NewTimer(nextDelay)
		select {
		case <-entry.stopCh:
			tm.Stop()
			return "stopped", true
		case ev, ok := <-watchCh:
			tm.Stop()
			if !ok {
				return "exited", false
			}
			if ev.Signal != "" {
				return "signal:" + ev.Signal, false
			}
			return fmt.Sprintf("exit_code:%d", ev.ExitCode), false
		case now := <-tm.C():
			entry.mu.Lock()
			elapsed := now.Sub(entry.lastBeat)
			if elapsed < k.cfg.HeartbeatInterval {
				nextDelay = k.cfg.HeartbeatInterval - elapsed
				entry.mu.Unlock()
				continue
			}
			missed := int(elapsed / k.cfg.HeartbeatInterval)
			entry.missedBeats = missed
			launchID := entry.current.ID
			entry.mu.Unlock()

			if missed >= k.cfg.MissedBeatLimit {
				_ = k.cfg.Launcher.Signal(launchID, SignalKill)
				// Wait for the killed process to exit before restarting.
				select {
				case <-entry.stopCh:
					return "stopped", true
				case <-watchCh:
					return "missed_heartbeat", false
				}
			}
			rem := elapsed % k.cfg.HeartbeatInterval
			nextDelay = k.cfg.HeartbeatInterval - rem
		}
	}
}

func (k *Keeper) waitBackoff(entry *keptEntry, d time.Duration) bool {
	tm := k.cfg.Clock.NewTimer(d)
	defer tm.Stop()
	select {
	case <-entry.stopCh:
		return false
	case <-tm.C():
		return true
	}
}

func (k *Keeper) removeLaunchID(id string) {
	k.mu.Lock()
	delete(k.byLaunchID, id)
	k.mu.Unlock()
}

func isStopped(ch <-chan struct{}) bool {
	select {
	case <-ch:
		return true
	default:
		return false
	}
}

func closedExitChannel(ev ExitEvent) <-chan ExitEvent {
	ch := make(chan ExitEvent, 1)
	ch <- ev
	close(ch)
	return ch
}
