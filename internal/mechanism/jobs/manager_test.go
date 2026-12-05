package jobs_test

import (
	"context"
	"testing"
	"time"

	"buylens/internal/mechanism/jobs"
	"buylens/internal/mechanism/store"
)

func TestAbortLinearizability(t *testing.T) {
	st, err := store.New(t.TempDir())
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	jm := jobs.NewManager(st, 30*time.Second)

	started := make(chan struct{})
	release := make(chan struct{})
	runID := "aud_test_abort"

	_, err = jm.Start(store.AuditRun{
		ID:        runID,
		Status:    store.StatusQueued,
		CreatedAt: time.Now(),
	}, func(ctx context.Context, rep *jobs.Reporter) error {
		close(started)
		<-ctx.Done()
		<-release
		// Attempt a late write after user Abort; must be rejected and NOT overwrite canceled status.
		_ = rep.Update(store.StatusCompleted, "should be ignored", nil)
		return nil
	})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}

	<-started
	aborted, err := jm.Abort(runID)
	if err != nil {
		t.Fatalf("Abort: %v", err)
	}
	if aborted.Status != store.StatusCanceled {
		t.Fatalf("Abort returned status %s, want canceled", aborted.Status)
	}

	close(release)
	time.Sleep(80 * time.Millisecond)

	final, err := st.GetRun(runID)
	if err != nil {
		t.Fatalf("GetRun: %v", err)
	}
	if final.Status != store.StatusCanceled {
		t.Fatalf("linearizability violated: status reverted to %s", final.Status)
	}
}
