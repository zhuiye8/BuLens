package store

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"buylens/internal/mechanism/engine"
	"buylens/internal/mechanism/imgproc"
)

var ErrNotFound = errors.New("audit run not found")

// RunStatus tracks the lifecycle of an audit job.
type RunStatus string

const (
	StatusQueued     RunStatus = "queued"
	StatusSlicing    RunStatus = "slicing"
	StatusExtracting RunStatus = "extracting"
	StatusAuditing   RunStatus = "auditing"
	StatusCompleted  RunStatus = "completed"
	StatusFailed     RunStatus = "failed"
	StatusCanceled   RunStatus = "canceled"
)

func (s RunStatus) IsTerminal() bool {
	return s == StatusCompleted || s == StatusFailed || s == StatusCanceled
}

type StageEvent struct {
	Stage      RunStatus `json:"stage"`
	Message    string    `json:"message"`
	At         time.Time `json:"at"`
	DurationMS int64     `json:"duration_ms,omitempty"`
}

type RawInputSnapshot struct {
	SnapshotID     string   `json:"snapshot_id,omitempty"`
	Title          string   `json:"title"`
	URL            string   `json:"url,omitempty"`
	Platform       string   `json:"platform,omitempty"`
	CategoryHint   string   `json:"category_hint,omitempty"`
	SelectedSKU    string   `json:"selected_sku,omitempty"`
	QuoteStage     string   `json:"quote_stage,omitempty"`
	ChannelEntry   string   `json:"channel_entry,omitempty"`
	PriceText      string   `json:"price_text,omitempty"`
	PromoTexts     []string `json:"promo_texts,omitempty"`
	AttributesText string   `json:"attributes_text,omitempty"`
	ServiceTags    []string `json:"service_tags,omitempty"`
	UserNote       string   `json:"user_note,omitempty"`
}

// AccountQuote attaches one account/channel's observed checkout price (or public coupon/rebate estimate)
// to an existing audited product without re-slicing or burning vision tokens.
type AccountQuote struct {
	ID                  string            `json:"id"`
	AccountID           string            `json:"account_id"` // "public" or BuyerAccount.ID
	AccountLabel        string            `json:"account_label,omitempty"`
	Platform            string            `json:"platform,omitempty"`
	SKU                 string            `json:"sku,omitempty"`
	ChannelEntry        string            `json:"channel_entry,omitempty"`
	QuoteStage          engine.QuoteStage `json:"quote_stage"`
	ObservedTotalCents  int64             `json:"observed_total_cents"`
	ShippingCents       int64             `json:"shipping_cents,omitempty"`
	PublicCouponCents   int64             `json:"public_coupon_cents,omitempty"`
	RebateEstimateCents int64             `json:"rebate_estimate_cents,omitempty"`
	SelfPurchaseRisk    bool              `json:"self_purchase_risk,omitempty"`
	Note                string            `json:"note,omitempty"`
	CapturedAt          time.Time         `json:"captured_at"`
	ExpiresAt           string            `json:"expires_at,omitempty"`
}

// AuditRun is the persisted unit for one product audit.
// MemberReports stores parallel deterministic verdicts for multiple family members sharing
// the exact same extracted product evidence without overwriting prior member judgments.
type AuditRun struct {
	ManualFacts    map[string]json.RawMessage    `json:"manual_facts,omitempty"`
	AccountQuotes  []AccountQuote                `json:"account_quotes,omitempty"`
	ID             string                        `json:"id"`
	Status         RunStatus                     `json:"status"`
	ProfileID      string                        `json:"profile_id"`
	ProfileName    string                        `json:"profile_name"`
	Source         string                        `json:"source"` // web | extension | cli
	IdempotencyKey string                        `json:"idempotency_key,omitempty"`
	Pinned         bool                          `json:"pinned"`
	CreatedAt      time.Time                     `json:"created_at"`
	UpdatedAt      time.Time                     `json:"updated_at"`
	DurationMS     int64                         `json:"duration_ms,omitempty"`
	Input          RawInputSnapshot              `json:"input"`
	ImageStats     imgproc.Stats                 `json:"image_stats"`
	Slices         []imgproc.ProcessedSlice      `json:"slices"`
	Extracted      *engine.ExtractedProduct      `json:"extracted,omitempty"`
	Report         *engine.AuditReport           `json:"report,omitempty"`
	MemberReports  map[string]engine.AuditReport `json:"member_reports,omitempty"`
	Stages         []StageEvent                  `json:"stages"`
	ProviderUsed   string                        `json:"provider_used,omitempty"`
	ModelUsed      string                        `json:"model_used,omitempty"`
	TraceIDs       []string                      `json:"trace_ids,omitempty"`
	Error          string                        `json:"error,omitempty"`
	ErrorHint      string                        `json:"error_hint,omitempty"`
}

// TraceRecord captures complete Meta-Harness diagnostics with secrets redacted.
type TraceRecord struct {
	TraceID          string    `json:"trace_id"`
	RunID            string    `json:"run_id,omitempty"`
	Slot             string    `json:"slot"`
	ProviderID       string    `json:"provider_id"`
	Driver           string    `json:"driver"`
	Wire             string    `json:"wire,omitempty"`
	Model            string    `json:"model"`
	ReasoningEffort  string    `json:"reasoning_effort,omitempty"`
	PromptVersion    string    `json:"prompt_version"`
	SliceCount       int       `json:"slice_count"`
	DurationMS       int64     `json:"duration_ms"`
	InputTokens      int       `json:"input_tokens,omitempty"`
	OutputTokens     int       `json:"output_tokens,omitempty"`
	CachedTokens     int       `json:"cached_tokens,omitempty"`
	Status           string    `json:"status"` // ok | error | canceled
	Error            string    `json:"error,omitempty"`
	ReasoningPreview string    `json:"reasoning_preview,omitempty"`
	OutputPreview    string    `json:"output_preview,omitempty"`
	CreatedAt        time.Time `json:"created_at"`
}

// Store persists AuditRuns and redacted JSONL TraceRecords locally under data/.
type Store struct {
	mu      sync.RWMutex
	traceMu sync.Mutex
	rootDir string
	runs    map[string]AuditRun
}

func New(dataDir string) (*Store, error) {
	if err := os.MkdirAll(filepath.Join(dataDir, "runs"), 0o755); err != nil {
		return nil, err
	}
	s := &Store{
		rootDir: dataDir,
		runs:    make(map[string]AuditRun),
	}
	if err := s.loadIndex(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *Store) loadIndex() error {
	runsDir := filepath.Join(s.rootDir, "runs")
	entries, err := os.ReadDir(runsDir)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		p := filepath.Join(runsDir, e.Name(), "run.json")
		b, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		var run AuditRun
		if err := json.Unmarshal(b, &run); err != nil {
			continue
		}
		// Any run left non-terminal from a prior crashed server transitions to failed (liveness).
		if !run.Status.IsTerminal() {
			run.Status = StatusFailed
			run.Error = "服务曾异常重启，任务已中断，请点击重试"
			run.UpdatedAt = time.Now()
		}
		if run.Slices == nil {
			run.Slices = []imgproc.ProcessedSlice{}
		}
		if run.Stages == nil {
			run.Stages = []StageEvent{}
		}
		for i := range run.Slices {
			run.Slices[i].Path = filepath.Join(runsDir, run.ID, "slices", run.Slices[i].Filename)
		}
		s.runs[run.ID] = run
	}
	return nil
}

func (s *Store) EnsureLocalToken(envOverride string) (string, error) {
	if t := strings.TrimSpace(envOverride); t != "" {
		return t, nil
	}
	tokPath := filepath.Join(s.rootDir, ".local_token")
	if b, err := os.ReadFile(tokPath); err == nil {
		if t := strings.TrimSpace(string(b)); len(t) >= 16 {
			return t, nil
		}
	}
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	tok := "bl_" + hex.EncodeToString(buf)
	if err := os.WriteFile(tokPath, []byte(tok+"\n"), 0o600); err != nil {
		return "", err
	}
	return tok, nil
}

func (s *Store) SliceDir(runID string) string {
	return filepath.Join(s.rootDir, "runs", sanitizeID(runID), "slices")
}

func (s *Store) SlicePath(runID, filename string) (string, error) {
	if filename == "" || filename != filepath.Base(filename) || strings.Contains(filename, "..") {
		return "", ErrNotFound
	}
	full := filepath.Join(s.SliceDir(runID), filename)
	if _, err := os.Stat(full); err != nil {
		return "", ErrNotFound
	}
	return full, nil
}

func (s *Store) SaveRun(run AuditRun) error {
	if run.Slices == nil {
		run.Slices = []imgproc.ProcessedSlice{}
	}
	if run.Stages == nil {
		run.Stages = []StageEvent{}
	}
	run.UpdatedAt = time.Now()
	dir := filepath.Join(s.rootDir, "runs", sanitizeID(run.ID))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(run, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".run-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Rename(tmpPath, filepath.Join(dir, "run.json")); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}

	s.mu.Lock()
	s.runs[run.ID] = run
	s.mu.Unlock()
	return nil
}

func (s *Store) GetRun(id string) (AuditRun, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	r, ok := s.runs[id]
	if !ok {
		return AuditRun{}, ErrNotFound
	}
	return r, nil
}

func (s *Store) ListRuns() []AuditRun {
	s.mu.RLock()
	out := make([]AuditRun, 0, len(s.runs))
	for _, r := range s.runs {
		out = append(out, r)
	}
	s.mu.RUnlock()
	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAt.After(out[j].CreatedAt)
	})
	return out
}

func (s *Store) FindRecentByIdempotency(key string, window time.Duration) (AuditRun, bool) {
	if strings.TrimSpace(key) == "" {
		return AuditRun{}, false
	}
	cutoff := time.Now().Add(-window)
	s.mu.RLock()
	defer s.mu.RUnlock()
	var best AuditRun
	found := false
	for _, r := range s.runs {
		if r.IdempotencyKey == key && r.CreatedAt.After(cutoff) && r.Status != StatusFailed && r.Status != StatusCanceled {
			if !found || r.CreatedAt.After(best.CreatedAt) {
				best = r
				found = true
			}
		}
	}
	return best, found
}

func (s *Store) DeleteRun(id string) error {
	s.mu.Lock()
	if _, ok := s.runs[id]; !ok {
		s.mu.Unlock()
		return ErrNotFound
	}
	delete(s.runs, id)
	s.mu.Unlock()
	return os.RemoveAll(filepath.Join(s.rootDir, "runs", sanitizeID(id)))
}

func (s *Store) AppendTrace(rec TraceRecord) error {
	if rec.CreatedAt.IsZero() {
		rec.CreatedAt = time.Now()
	}
	rec.Error = RedactSecrets(rec.Error)
	rec.ReasoningPreview = TruncateRunes(RedactSecrets(rec.ReasoningPreview), 1200)
	rec.OutputPreview = TruncateRunes(RedactSecrets(rec.OutputPreview), 2400)

	line, err := json.Marshal(rec)
	if err != nil {
		return err
	}

	s.traceMu.Lock()
	defer s.traceMu.Unlock()
	f, err := os.OpenFile(filepath.Join(s.rootDir, "traces.jsonl"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.Write(append(line, '\n'))
	return err
}

func (s *Store) ListTraces(runID string, limit int) []TraceRecord {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	s.traceMu.Lock()
	f, err := os.Open(filepath.Join(s.rootDir, "traces.jsonl"))
	if err != nil {
		s.traceMu.Unlock()
		return []TraceRecord{}
	}
	defer func() {
		_ = f.Close()
		s.traceMu.Unlock()
	}()

	var all []TraceRecord
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for sc.Scan() {
		var rec TraceRecord
		if json.Unmarshal(sc.Bytes(), &rec) == nil {
			if runID == "" || rec.RunID == runID {
				all = append(all, rec)
			}
		}
	}
	// Return newest first.
	for i, j := 0, len(all)-1; i < j; i, j = i+1, j-1 {
		all[i], all[j] = all[j], all[i]
	}
	if len(all) > limit {
		all = all[:limit]
	}
	return all
}

func NewID(prefix string) string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return fmt.Sprintf("%s_%s_%s", prefix, time.Now().Format("20060102_150405"), hex.EncodeToString(b))
}

var (
	secretKeyRe = regexp.MustCompile(`(?i)\b(sk-[a-z0-9._-]{8,}|bl_[a-z0-9_-]{8,})\b`)
	bearerRe    = regexp.MustCompile(`(?i)Bearer\s+[a-z0-9._-]{8,}`)
	cnPhoneRe   = regexp.MustCompile(`1[3-9]\d{9}`)
)

// RedactSecrets masks API keys, bearer tokens, and accidental mobile numbers before writing errors or traces.
func RedactSecrets(s string) string {
	if s == "" {
		return s
	}
	s = bearerRe.ReplaceAllString(s, "Bearer [REDACTED]")
	s = secretKeyRe.ReplaceAllString(s, "[REDACTED_KEY]")
	s = cnPhoneRe.ReplaceAllStringFunc(s, func(match string) string { return match[:3] + "****" + match[7:] })
	return s
}

func TruncateRunes(s string, maxLen int) string {
	rs := []rune(s)
	if len(rs) <= maxLen {
		return s
	}
	return string(rs[:maxLen]) + "…"
}

func sanitizeID(id string) string {
	clean := filepath.Base(strings.TrimSpace(id))
	clean = strings.ReplaceAll(clean, "..", "")
	if clean == "" || clean == "." {
		return "invalid"
	}
	return clean
}
