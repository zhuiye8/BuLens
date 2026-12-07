package api_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"buylens/internal/api"
	"buylens/internal/mechanism/config"
	"buylens/internal/mechanism/jobs"
	"buylens/internal/mechanism/store"
	"buylens/internal/policy/llm"
)

func setupTestServer(t *testing.T) (*httptest.Server, string) {
	t.Helper()
	cfgDir := filepath.Join(t.TempDir(), "config")
	err := filepath.Walk("../../config", func(p string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel("../../config", p)
		dst := filepath.Join(cfgDir, rel)
		if info.IsDir() {
			return os.MkdirAll(dst, 0o755)
		}
		b, rerr := os.ReadFile(p)
		if rerr != nil {
			return rerr
		}
		return os.WriteFile(dst, b, 0o644)
	})
	if err != nil {
		t.Fatalf("copy config: %v", err)
	}

	cfg, err := config.NewManager(cfgDir)
	if err != nil {
		t.Fatalf("config.NewManager: %v", err)
	}
	st, err := store.New(t.TempDir())
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	tok, err := st.EnsureLocalToken("bl_test_token_0123456789abcdef")
	if err != nil {
		t.Fatalf("EnsureLocalToken: %v", err)
	}
	jm := jobs.NewManager(st, 30*time.Second)
	rtr := llm.NewRouter(cfg, st)
	srv := api.NewServer(cfg, st, jm, rtr, tok, nil)
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return ts, tok
}

func TestSecurityCSRFAndTokenEnforcement(t *testing.T) {
	ts, tok := setupTestServer(t)

	// 1. Evil cross-site Origin rejected with 403.
	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/audits", bytes.NewBufferString(`{"title":"x"}`))
	req.Header.Set("Origin", "https://evil.example.com")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("do: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("evil origin status = %d, want 403", resp.StatusCode)
	}

	// 2. Missing X-BuyLens-Token on POST rejected with 401.
	req2, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/audits", bytes.NewBufferString(`{"title":"x"}`))
	req2.Header.Set("Content-Type", "application/json")
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatalf("do2: %v", err)
	}
	_ = resp2.Body.Close()
	if resp2.StatusCode != http.StatusUnauthorized {
		t.Fatalf("missing token status = %d, want 401", resp2.StatusCode)
	}

	// 3. Valid token + mock provider completes full audit E2E & idempotency deduplicates.
	body := `{"title":"冬季绵羊毛双褶宽直筒西裤","platform":"tmall","provider_override":"mock"}`
	req3, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/audits", bytes.NewBufferString(body))
	req3.Header.Set("Content-Type", "application/json")
	req3.Header.Set("X-BuyLens-Token", tok)
	req3.Header.Set("Idempotency-Key", "idem-123")
	resp3, err := http.DefaultClient.Do(req3)
	if err != nil {
		t.Fatalf("do3: %v", err)
	}
	defer resp3.Body.Close()
	if resp3.StatusCode != http.StatusAccepted {
		t.Fatalf("create audit status = %d, want 202", resp3.StatusCode)
	}
	var created struct {
		Run store.AuditRun `json:"run"`
	}
	if err := json.NewDecoder(resp3.Body).Decode(&created); err != nil {
		t.Fatalf("decode: %v", err)
	}

	// Idempotent duplicate returns same run ID with HTTP 200.
	reqDup, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/audits", bytes.NewBufferString(body))
	reqDup.Header.Set("Content-Type", "application/json")
	reqDup.Header.Set("X-BuyLens-Token", tok)
	reqDup.Header.Set("Idempotency-Key", "idem-123")
	respDup, err := http.DefaultClient.Do(reqDup)
	if err != nil {
		t.Fatalf("doDup: %v", err)
	}
	defer respDup.Body.Close()
	var dup struct {
		Run          store.AuditRun `json:"run"`
		Deduplicated bool           `json:"deduplicated"`
	}
	_ = json.NewDecoder(respDup.Body).Decode(&dup)
	if !dup.Deduplicated || dup.Run.ID != created.Run.ID {
		t.Fatalf("expected deduplicated run %s, got %+v", created.Run.ID, dup)
	}

	// Wait for mock run completion and assert deterministic REJECT verdict.
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		r, err := http.Get(ts.URL + "/api/audits/" + created.Run.ID)
		if err != nil {
			t.Fatalf("get: %v", err)
		}
		var detail struct {
			Run store.AuditRun `json:"run"`
		}
		_ = json.NewDecoder(r.Body).Decode(&detail)
		_ = r.Body.Close()
		if detail.Run.Status == store.StatusCompleted {
			if detail.Run.Report == nil || detail.Run.Report.Verdict != "REJECT" {
				t.Fatalf("expected REJECT wool trap verdict, got %+v", detail.Run.Report)
			}
			// Regression test: empty slices MUST serialize as [] (never null) to avoid frontend crash.
			if detail.Run.Slices == nil {
				t.Fatalf("expected non-nil Slices slice on completed run without images")
			}
			// Regression test: multi-member re-audit preserves original member report without overwriting.
			dadBody := `{"raw_yaml":"profile_meta:\n  id: \"dad\"\n  display_name: \"老爸\"\n  active: false\ndemographics:\n  description: \"55岁\"\n  height_cm: 170\n  weight_kg: 78\n  body_type: \"肚子偏大\"\nlaundry_habits:\n  washing: \"只能机洗\"\n  drying: \"自然晾干\"\nstyle_constraints:\n  existing_items: []\n  target_vibe: \"宽松\"\n  preferred_colors: []\ncategory_constraints: {}\n"}`
			putDad, _ := http.NewRequest(http.MethodPut, ts.URL+"/api/profiles/dad", bytes.NewBufferString(dadBody))
			putDad.Header.Set("Content-Type", "application/json")
			putDad.Header.Set("X-BuyLens-Token", tok)
			pdResp, err := http.DefaultClient.Do(putDad)
			if err != nil || pdResp.StatusCode != http.StatusOK {
				t.Fatalf("create dad profile failed: err=%v status=%v", err, pdResp)
			}
			_ = pdResp.Body.Close()

			reReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/audits/"+created.Run.ID+"/reaudit", bytes.NewBufferString(`{"profile_id":"dad","reextract":false}`))
			reReq.Header.Set("Content-Type", "application/json")
			reReq.Header.Set("X-BuyLens-Token", tok)
			reResp, err := http.DefaultClient.Do(reReq)
			if err != nil || reResp.StatusCode != http.StatusOK {
				t.Fatalf("reaudit dad failed: err=%v", err)
			}
			var reOut struct {
				Run     store.AuditRun `json:"run"`
				Instant bool           `json:"instant"`
			}
			_ = json.NewDecoder(reResp.Body).Decode(&reOut)
			_ = reResp.Body.Close()
			if !reOut.Instant || len(reOut.Run.MemberReports) != 2 {
				t.Fatalf("expected instant multi-member preservation (2 members), got instant=%v len=%d", reOut.Instant, len(reOut.Run.MemberReports))
			}
			if _, ok := reOut.Run.MemberReports["me"]; !ok {
				t.Fatal("original member report 'me' was overwritten!")
			}
			if _, ok := reOut.Run.MemberReports["dad"]; !ok {
				t.Fatal("new member report 'dad' missing!")
			}
			t.Run("核价预览与保存", func(t *testing.T) { testCorrections(t, ts, tok, reOut.Run) })

			return
		}
		if detail.Run.Status == store.StatusFailed {
			t.Fatalf("mock run failed: %s", detail.Run.Error)
		}
		time.Sleep(60 * time.Millisecond)
	}
	t.Fatal("timed out waiting for mock audit completion")
}

func callJSON(t *testing.T, method, path, token string, payload any, status int, out any) {
	t.Helper()
	data, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest(method, path, bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-BuyLens-Token", token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != status {
		t.Fatalf("%s returned %d, expected %d", method, resp.StatusCode, status)
	}
	if out != nil {
		if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
			t.Fatal(err)
		}
	}
}
func testCorrections(t *testing.T, ts *httptest.Server, token string, original store.AuditRun) {
	base := ts.URL + "/api/audits/" + original.ID
	patch := map[string]any{"revision": original.UpdatedAt, "changes": map[string]any{"observed": "169.09", "partner": "80.50", "freight": "yes", "refund_evidence": false}}
	var result struct {
		Run store.AuditRun `json:"run"`
	}
	callJSON(t, "POST", base+"/correction", "", patch, 401, nil)
	callJSON(t, "POST", base+"/correction", token, patch, 200, &result)
	if result.Run.Report.Pricing.DirectNetPriceCents != 16909 || result.Run.Report.Pricing.BundleApplicable || !result.Run.Report.Pricing.HasRealBasket {
		t.Fatal("preview did not apply observed price and basket evidence")
	}
	callJSON(t, "GET", base, token, nil, 200, &result)
	if !result.Run.UpdatedAt.Equal(original.UpdatedAt) || result.Run.Report.Pricing.DirectNetPriceCents != original.Report.Pricing.DirectNetPriceCents {
		t.Fatal("preview changed the saved run")
	}
	patch["save"] = true
	callJSON(t, "POST", base+"/correction", token, patch, 200, &result)
	var saved struct {
		Run store.AuditRun `json:"run"`
	}
	callJSON(t, "GET", base, token, nil, 200, &saved)
	if saved.Run.Report.Pricing.DirectNetPriceCents != 16909 || len(saved.Run.TraceIDs) != len(original.TraceIDs) || len(saved.Run.MemberReports) != 2 || saved.Run.MemberReports["me"].Pricing.DirectNetPriceCents != 16909 || saved.Run.Report.Verdict != "REJECT" {
		t.Fatal("correction lost verdict, kept stale verdicts or called a model")
	}
	callJSON(t, "POST", base+"/correction", token, patch, 409, nil)
	patch["revision"] = saved.Run.UpdatedAt
	patch["changes"] = map[string]any{"observed": "22..3"}
	callJSON(t, "POST", base+"/correction", token, patch, 400, nil)
	patch["changes"] = map[string]any{"materials": []any{map[string]any{"name": "羊毛", "part": "shell", "percent": 101}}}
	callJSON(t, "POST", base+"/correction", token, patch, 400, nil)
	patch["changes"] = map[string]any{"sizes": []any{map[string]any{"size": "XL", "length_cm": 101.5, "thigh_width_cm": 36}}, "flat_lay": "flat"}
	callJSON(t, "POST", base+"/correction", token, patch, 200, &result)
	if len(result.Run.Extracted.SizeChart.Rows) != 1 || *result.Run.Extracted.SizeChart.Rows[0].LengthCM != 101.5 {
		t.Fatal("corrected size row missing")
	}
	patch["revision"] = result.Run.UpdatedAt
	patch["changes"] = map[string]any{"materials": []any{}, "sizes": []any{}}
	callJSON(t, "POST", base+"/correction", token, patch, 200, &result)
	if result.Run.Report.Verdict == "PASS" || len(result.Run.Report.MissingFields) == 0 {
		t.Fatal("removing evidence must require supplementation")
	}
}
func TestProfilePreviewRequiresSeparateSave(t *testing.T) {
	ts, token := setupTestServer(t)
	raw := "profile_meta: {id: family, display_name: 家人}\ndemographics: {height_cm: 170, weight_kg: 78}\n"
	payload := map[string]string{"profile_id": "family", "raw_yaml": raw}
	var preview config.ProfileDiffPreview
	callJSON(t, "POST", ts.URL+"/api/profiles/preview-diff", token, payload, 200, &preview)
	if !preview.Valid || !preview.IsNew || !preview.Diff.Changed || preview.Profile.Demographics.HeightCM != 170 {
		t.Fatal("missing structured before/after preview")
	}
	callJSON(t, "GET", ts.URL+"/api/profiles/family", token, nil, 404, nil)
	callJSON(t, "PUT", ts.URL+"/api/profiles/family", token, payload, 200, nil)
	var doc config.ProfileDocument
	callJSON(t, "GET", ts.URL+"/api/profiles/family", token, nil, 200, &doc)
	if doc.Profile.Demographics.WeightKG != 78 {
		t.Fatal("confirmed weight was lost")
	}
}

func TestPairingChecksActualCredential(t *testing.T) {
	ts, token := setupTestServer(t)
	callJSON(t, "POST", ts.URL+"/api/pair", "invalid", nil, 401, nil)
	var result struct {
		Profiles []config.ProfileDocument `json:"profiles"`
	}
	callJSON(t, "POST", ts.URL+"/api/pair", token, nil, 200, &result)
	if len(result.Profiles) == 0 {
		t.Fatal("pairing returned no members")
	}
}
