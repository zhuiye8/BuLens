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

func setupM1TestServer(t *testing.T) (http.Handler, *store.Store, string) {
	t.Helper()
	tmpCfg := filepath.Join(t.TempDir(), "config")
	err := filepath.Walk("../../config", func(path string, info os.FileInfo, werr error) error {
		if werr != nil {
			return werr
		}
		rel, _ := filepath.Rel("../../config", path)
		dst := filepath.Join(tmpCfg, rel)
		if info.IsDir() {
			return os.MkdirAll(dst, 0o755)
		}
		b, rerr := os.ReadFile(path)
		if rerr != nil {
			return rerr
		}
		return os.WriteFile(dst, b, 0o644)
	})
	if err != nil {
		t.Fatalf("copy config: %v", err)
	}
	cfgMgr, err := config.NewManager(tmpCfg)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	st, err := store.New(filepath.Join(t.TempDir(), "data"))
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	jm := jobs.NewManager(st, 15*time.Second)
	rtr := llm.NewRouter(cfgMgr, st)
	tok := "bl_test_token_1234567890"
	srv := api.NewServer(cfgMgr, st, jm, rtr, tok, nil)
	return srv.Handler(), st, tok
}

func doJSON(t *testing.T, h http.Handler, tok, method, target string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode body: %v", err)
		}
	}
	req := httptest.NewRequest(method, target, &buf)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://127.0.0.1:7788")
	if tok != "" {
		req.Header.Set("X-BuyLens-Token", tok)
	}
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	return rr
}

func TestAccountsQuotesBasketAndFastPath(t *testing.T) {
	h, st, tok := setupM1TestServer(t)

	// 1. List starter accounts
	rr := doJSON(t, h, tok, "GET", "/api/accounts", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("GET /api/accounts -> %d: %s", rr.Code, rr.Body.String())
	}

	// 2. Reject unauthenticated account save
	rr = doJSON(t, h, "", "PUT", "/api/accounts/test_acc", map[string]any{"raw_yaml": "id: test_acc\nlabel: X\nplatform: jd\n"})
	if rr.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", rr.Code)
	}

	// 3. Reject cookie in account wallet
	rr = doJSON(t, h, tok, "PUT", "/api/accounts/bad_acc", map[string]any{
		"raw_yaml": "id: bad_acc\nlabel: Bad\nplatform: taobao\ncookie: secret=1\n",
	})
	if rr.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 rejecting cookie field, got %d: %s", rr.Code, rr.Body.String())
	}

	// 4. Share-link-only JD birdcage triggers zero-token fast-path (0 LLM trace calls!).
	rr = doJSON(t, h, tok, "POST", "/api/audits", map[string]any{
		"title":           "【京东】https://3.cn/3f-8R1VC?jkl=@Q2PUyCP6Jk6Y@ MF8335 「鸟笼子防溅玄凤虎皮别墅款」",
		"url":             "https://3.cn/3f-8R1VC?jkl=@Q2PUyCP6Jk6Y@",
		"attributes_text": "【京东】https://3.cn/3f-8R1VC?jkl=@Q2PUyCP6Jk6Y@ MF8335 「鸟笼子防溅玄凤虎皮别墅款」\n点击链接直接打开",
		"profile_id":      "household",
	})
	if rr.Code != http.StatusAccepted {
		t.Fatalf("POST /api/audits -> %d: %s", rr.Code, rr.Body.String())
	}
	var created struct {
		Run store.AuditRun `json:"run"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &created)

	// Wait briefly for instant fast-path completion.
	var finalRun store.AuditRun
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		r, _ := st.GetRun(created.Run.ID)
		if r.Status.IsTerminal() {
			finalRun = r
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if finalRun.Status != store.StatusCompleted || finalRun.ProviderUsed != "fast_path" {
		t.Fatalf("expected fast_path completed run, got status=%s provider=%s err=%s", finalRun.Status, finalRun.ProviderUsed, finalRun.Error)
	}
	if len(st.ListTraces(finalRun.ID, 10)) != 0 {
		t.Fatalf("expected 0 LLM traces for share-link fast-path")
	}
	if finalRun.Report == nil || finalRun.Report.Category != "pet" || finalRun.Report.StyleMatchNote != "" {
		t.Fatalf("unexpected birdcage report: %+v", finalRun.Report)
	}

	// 5. Attach two multi-account quotes to the same birdcage run and delete one later.
	rr = doJSON(t, h, tok, "POST", "/api/audits/"+finalRun.ID+"/quotes", map[string]any{
		"account_id":          "my_jd",
		"channel_entry":       "普通搜索",
		"quote_stage":         "checkout_preview",
		"observed_total_yuan": "188.00",
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("add quote jd -> %d: %s", rr.Code, rr.Body.String())
	}
	rr = doJSON(t, h, tok, "POST", "/api/audits/"+finalRun.ID+"/quotes", map[string]any{
		"account_id":           "family_pdd",
		"platform":             "pdd",
		"channel_entry":        "百亿补贴",
		"quote_stage":          "checkout_preview",
		"observed_total_yuan":  "159.50",
		"rebate_estimate_yuan": "5.00",
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("add quote pdd -> %d: %s", rr.Code, rr.Body.String())
	}
	var qResp struct {
		Quote store.AccountQuote `json:"quote"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &qResp)
	if !qResp.Quote.SelfPurchaseRisk {
		t.Fatal("expected SelfPurchaseRisk=true for PDD rebate quote")
	}

	// 6. Optimize basket directly from run_ids -> should pick PDD ¥159.50!
	rr = doJSON(t, h, tok, "POST", "/api/basket/optimize", map[string]any{
		"run_ids": []string{finalRun.ID},
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("POST /api/basket/optimize -> %d: %s", rr.Code, rr.Body.String())
	}
	var opt struct {
		BestPayCents int64 `json:"best_pay_cents"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &opt)
	if opt.BestPayCents != 15950 {
		t.Fatalf("expected optimizer to pick 15950 cents from PDD quote, got %d", opt.BestPayCents)
	}

	// 7. Delete quote cleanly.
	rr = doJSON(t, h, tok, "DELETE", "/api/audits/"+finalRun.ID+"/quotes/"+qResp.Quote.ID, nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("DELETE quote -> %d: %s", rr.Code, rr.Body.String())
	}
}
