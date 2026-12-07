package jobs

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"buylens/internal/mechanism/store"
)

// Event represents a live SSE frame emitted for an AuditRun.
type Event struct {
	Type string         `json:"type"` // snapshot | stage | completed | failed | canceled
	Run  store.AuditRun `json:"run"`
}

type activeJob struct {
	cancel   context.CancelFunc
	canceled bool
}

// Manager enforces state transitions, linearizable cancellation, hard timeout watchdogs (liveness),
// and SSE broadcast with instant state replay.
type Manager struct {
	mu      sync.Mutex
	store   *store.Store
	active  map[string]*activeJob
	subs    map[string]map[chan Event]struct{}
	timeout time.Duration
}

func NewManager(st *store.Store, hardTimeout time.Duration) *Manager {
	if hardTimeout <= 0 {
		hardTimeout = 4 * time.Minute
	}
	return &Manager{
		store:   st,
		active:  make(map[string]*activeJob),
		subs:    make(map[string]map[chan Event]struct{}),
		timeout: hardTimeout,
	}
}

// WorkFunc runs the job pipeline inside a cancelable, timeout-bounded context.
type WorkFunc func(ctx context.Context, reporter *Reporter) error

// Reporter allows background workers to report stage transitions safely without overwriting a canceled run.
type Reporter struct {
	mgr   *Manager
	runID string
	job   *activeJob
	start time.Time
}

func (r *Reporter) IsCanceled() bool {
	r.mgr.mu.Lock()
	defer r.mgr.mu.Unlock()
	return r.job.canceled
}

func (r *Reporter) Update(stage store.RunStatus, message string, mutate func(*store.AuditRun)) error {
	r.mgr.mu.Lock()
	if r.job.canceled {
		r.mgr.mu.Unlock()
		return context.Canceled
	}
	run, err := r.mgr.store.GetRun(r.runID)
	if err != nil {
		r.mgr.mu.Unlock()
		return err
	}
	if stage != "" {
		run.Status = stage
	}
	if message != "" {
		run.Stages = append(run.Stages, store.StageEvent{
			Stage:      run.Status,
			Message:    message,
			At:         time.Now(),
			DurationMS: time.Since(r.start).Milliseconds(),
		})
	}
	if mutate != nil {
		mutate(&run)
	}
	if err := r.mgr.store.SaveRun(run); err != nil {
		r.mgr.mu.Unlock()
		return err
	}
	run, _ = r.mgr.store.GetRun(r.runID)
	evType := "stage"
	if run.Status == store.StatusCompleted {
		evType = "completed"
	} else if run.Status == store.StatusFailed {
		evType = "failed"
	}
	r.mgr.broadcastLocked(r.runID, Event{Type: evType, Run: run})
	r.mgr.mu.Unlock()
	return nil
}

// Start persists the initial run and launches fn asynchronously with watchdog timeout.
func (m *Manager) Start(initial store.AuditRun, fn WorkFunc) (store.AuditRun, error) {
	if err := m.store.SaveRun(initial); err != nil {
		return store.AuditRun{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), m.timeout)
	aj := &activeJob{cancel: cancel}

	m.mu.Lock()
	m.active[initial.ID] = aj
	m.broadcastLocked(initial.ID, Event{Type: "snapshot", Run: initial})
	m.mu.Unlock()

	rep := &Reporter{mgr: m, runID: initial.ID, job: aj, start: time.Now()}
	go func() {
		defer func() {
			cancel()
			m.mu.Lock()
			if m.active[initial.ID] == aj {
				delete(m.active, initial.ID)
			}
			m.mu.Unlock()
		}()
		err := fn(ctx, rep)
		if err != nil {
			m.finishError(initial.ID, aj, rep.start, ctx, err)
		}
	}()

	return initial, nil
}

func (m *Manager) finishError(runID string, aj *activeJob, start time.Time, ctx context.Context, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if aj.canceled {
		return // Linearizability: never overwrite an explicit user Abort.
	}
	run, gerr := m.store.GetRun(runID)
	if gerr != nil {
		return
	}
	if run.Status.IsTerminal() {
		return
	}
	run.DurationMS = time.Since(start).Milliseconds()
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
		run.Status = store.StatusFailed
		run.Error = fmt.Sprintf("任务超时（已超过 %s 上限）", m.timeout)
		run.ErrorHint = "请先选一两张清楚的截图重试，或在设置里选择「快速看」。"
	} else if errors.Is(err, context.Canceled) {
		run.Status = store.StatusCanceled
		run.Error = "任务已停止"
	} else {
		run.Status = store.StatusFailed
		run.Error = store.RedactSecrets(err.Error())
		var hinted interface{ Hint() string }
		if errors.As(err, &hinted) {
			run.ErrorHint = store.RedactSecrets(hinted.Hint())
		}
	}
	run.Stages = append(run.Stages, store.StageEvent{
		Stage:      run.Status,
		Message:    run.Error,
		At:         time.Now(),
		DurationMS: run.DurationMS,
	})
	_ = m.store.SaveRun(run)
	evType := "failed"
	if run.Status == store.StatusCanceled {
		evType = "canceled"
	}
	m.broadcastLocked(runID, Event{Type: evType, Run: run})
}

// Abort immediately cancels the job context and writes terminal canceled status linearizably.
func (m *Manager) Abort(runID string) (store.AuditRun, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	run, err := m.store.GetRun(runID)
	if err != nil {
		return store.AuditRun{}, err
	}
	if aj, ok := m.active[runID]; ok {
		aj.canceled = true
		aj.cancel()
	}
	if !run.Status.IsTerminal() {
		run.Status = store.StatusCanceled
		run.Error = "已由用户手动停止"
		run.Stages = append(run.Stages, store.StageEvent{
			Stage:   store.StatusCanceled,
			Message: "已手动停止审计并终止后台模型调用",
			At:      time.Now(),
		})
		if err := m.store.SaveRun(run); err != nil {
			return store.AuditRun{}, err
		}
		m.broadcastLocked(runID, Event{Type: "canceled", Run: run})
	}
	return run, nil
}

// Subscribe returns a buffered SSE channel pre-loaded with the current snapshot and an unsubscribe func.
func (m *Manager) Subscribe(runID string) (<-chan Event, func(), error) {
	m.mu.Lock()
	run, err := m.store.GetRun(runID)
	if err != nil {
		m.mu.Unlock()
		return nil, nil, err
	}
	ch := make(chan Event, 32)
	ch <- Event{Type: "snapshot", Run: run}
	if m.subs[runID] == nil {
		m.subs[runID] = make(map[chan Event]struct{})
	}
	m.subs[runID][ch] = struct{}{}
	m.mu.Unlock()

	unsub := func() {
		m.mu.Lock()
		if set, ok := m.subs[runID]; ok {
			delete(set, ch)
			if len(set) == 0 {
				delete(m.subs, runID)
			}
		}
		m.mu.Unlock()
	}
	return ch, unsub, nil
}

func (m *Manager) broadcastLocked(runID string, ev Event) {
	set, ok := m.subs[runID]
	if !ok {
		return
	}
	for ch := range set {
		select {
		case ch <- ev:
		default:
			// Drop oldest frame so a slow reader never deadlocks workers (deadlock freedom).
			select {
			case <-ch:
			default:
			}
			select {
			case ch <- ev:
			default:
			}
		}
	}
}
