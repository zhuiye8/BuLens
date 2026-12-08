package api_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"buylens/internal/mechanism/store"
	"buylens/internal/policy/discovery"
)

func TestDiscoveryLifecycleAndOnDemandChecklist(t *testing.T) {
	h, st, tok := setupM1TestServer(t)

	// 1. Sources endpoint shows page_scan ready + M3 affiliate slots reserved
	rr := doJSON(t, h, tok, "GET", "/api/discovery/sources", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("GET /api/discovery/sources -> %d", rr.Code)
	}
	var srcResp struct {
		Sources []discovery.SourceStatus `json:"sources"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &srcResp)
	if len(srcResp.Sources) < 5 || !srcResp.Sources[0].Configured {
		t.Fatalf("unexpected sources: %+v", srcResp.Sources)
	}

	// 2. Plan discovery using offline mock provider
	rr = doJSON(t, h, tok, "POST", "/api/discovery/plan", map[string]any{
		"prompt":            "找一个 150 以内的 V60 手冲咖啡陶瓷滤杯",
		"profile_id":        "household",
		"budget_max_yuan":   "150",
		"platforms":         []string{"taobao", "jd", "pdd"},
		"provider_override": "mock",
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("POST /api/discovery/plan -> %d: %s", rr.Code, rr.Body.String())
	}
	var planResp struct {
		Session discovery.Session `json:"session"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &planResp)
	sessID := planResp.Session.ID
	if sessID == "" || len(planResp.Session.Plan.Queries) == 0 || len(planResp.Session.Plan.Queries[0].Links) == 0 {
		t.Fatalf("expected non-empty discovery session with links: %+v", planResp.Session)
	}

	// 3. Ingest scanned + manually pasted candidates with mock AI rerank
	rr = doJSON(t, h, tok, "POST", "/api/discovery/sessions/"+sessID+"/ingest", map[string]any{
		"account_id":        "my_jd",
		"default_platform":  "jd",
		"use_ai_rerank":     true,
		"provider_override": "mock",
		"candidates": []map[string]any{
			{"platform": "jd", "title": "有田烧 V60 陶瓷咖啡滤杯 01号", "url": "https://item.jd.com/111111.html", "price_text": "¥89.00", "shop_name": "咖啡器具旗舰店"},
			{"platform": "jd", "title": "滤杯滤纸试用装", "url": "https://item.jd.com/222222.html", "price_text": "¥9.90"},
			{"platform": "jd", "title": "大师限定手冲套装", "url": "https://item.jd.com/333333.html", "price_text": "¥399.00"},
		},
		"raw_text": "HARIO 树脂滤杯 ¥49.00 天猫",
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("ingest -> %d: %s", rr.Code, rr.Body.String())
	}
	var ingResp struct {
		Session    discovery.Session `json:"session"`
		AddedCount int               `json:"added_count"`
		AIReranked bool              `json:"ai_reranked"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &ingResp)
	if ingResp.AddedCount != 4 || !ingResp.AIReranked || len(ingResp.Session.Ranked) != 4 {
		t.Fatalf("unexpected ingest resp: added=%d ai=%v ranked=%d", ingResp.AddedCount, ingResp.AIReranked, len(ingResp.Session.Ranked))
	}
	topID := ingResp.Session.Ranked[0].Candidate.ID

	// 4. Promote top candidate into AuditRun (idempotent if called twice)
	rr = doJSON(t, h, tok, "POST", "/api/discovery/sessions/"+sessID+"/promote", map[string]any{
		"candidate_id": topID,
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("promote -> %d: %s", rr.Code, rr.Body.String())
	}
	var promResp struct {
		Run store.AuditRun `json:"run"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &promResp)
	if promResp.Run.ID == "" || promResp.Run.Report == nil || promResp.Run.Report.Verdict != "WARN" {
		t.Fatalf("promoted run must be fail-closed WARN pending screenshots: %+v", promResp.Run)
	}
	if len(promResp.Run.AccountQuotes) != 1 || promResp.Run.AccountQuotes[0].AccountID != "my_jd" {
		t.Fatalf("expected account quote attached from scanned account, got %+v", promResp.Run.AccountQuotes)
	}

	// 5. On-demand lightweight AI checklist endpoint for ANY long-tail bare link
	rr = doJSON(t, h, tok, "POST", "/api/audits", map[string]any{
		"title":      "【淘宝】https://e.tb.cn/h.abc123 「3D打印机 PEI 磁吸热床钢板」",
		"url":        "https://e.tb.cn/h.abc123",
		"profile_id": "household",
	})
	var bareCreated struct{ Run store.AuditRun `json:"run"` }
	_ = json.Unmarshal(rr.Body.Bytes(), &bareCreated)
	for range 40 {
		r, _ := st.GetRun(bareCreated.Run.ID)
		if r.Status.IsTerminal() {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	rr = doJSON(t, h, tok, "POST", "/api/audits/"+bareCreated.Run.ID+"/checklist", map[string]any{
		"provider_override": "mock",
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("POST /api/audits/{id}/checklist -> %d: %s", rr.Code, rr.Body.String())
	}
	var chkResp struct{ Run store.AuditRun `json:"run"` }
	_ = json.Unmarshal(rr.Body.Bytes(), &chkResp)
	if chkResp.Run.Report == nil || len(chkResp.Run.Report.DomainChecks) < 3 {
		t.Fatalf("expected AI generated domain_checks, got %+v", chkResp.Run.Report)
	}

	// 6. Delete discovery session cleanly
	rr = doJSON(t, h, tok, "DELETE", "/api/discovery/sessions/"+sessID, nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("DELETE discovery session -> %d", rr.Code)
	}
}

func TestM3AutoSearchAndCouponLookup(t *testing.T) {
	// Mock JD Union endpoint to verify end-to-end M3 auto-search, coupon lookup, and fast-path auto-enrich.
	jdSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		inner := `{"code":200,"data":[{"skuId":100088899,"skuName":"玄凤防溅别墅鸟笼 60cm 加粗","materialUrl":"item.jd.com/100088899.html","owner":"g","inOrderCount30Days":880,"shopInfo":{"shopName":"宠物自营旗舰店"},"priceInfo":{"price":189.0,"lowestPrice":189.0,"lowestCouponPrice":159.0},"couponInfo":{"couponList":[{"discount":30.0,"quota":150.0,"isBest":1}]},"commissionInfo":{"couponCommission":7.95,"commissionShare":5.0}}]}`
		payload, _ := json.Marshal(map[string]any{
			"jd_union_open_goods_query_responce": map[string]any{"queryResult": inner},
		})
		_, _ = w.Write(payload)
	}))
	defer jdSrv.Close()

	t.Setenv("JD_UNION_APP_KEY", "jd_test_key")
	t.Setenv("JD_UNION_APP_SECRET", "jd_test_secret")
	t.Setenv("JD_UNION_ENDPOINT", jdSrv.URL)

	h, st, tok := setupM1TestServer(t)

	// 1. Sources endpoint detects jd_union configured=true dynamically
	rr := doJSON(t, h, tok, "GET", "/api/discovery/sources", nil)
	if rr.Code != http.StatusOK || !bytes.Contains(rr.Body.Bytes(), []byte(`"id":"jd_union"`)) {
		t.Fatalf("unexpected sources response: %d %s", rr.Code, rr.Body.String())
	}

	// 2. Test source probe endpoint
	rr = doJSON(t, h, tok, "POST", "/api/discovery/sources/jd_union/test", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("test jd_union -> %d: %s", rr.Code, rr.Body.String())
	}
	var testRep discovery.SourceRunReport
	_ = json.Unmarshal(rr.Body.Bytes(), &testRep)
	if !testRep.OK || testRep.Count != 1 {
		t.Fatalf("expected testRep OK with 1 item, got %+v", testRep)
	}

	// 3. Plan + live auto-search against JD Union
	rr = doJSON(t, h, tok, "POST", "/api/discovery/plan", map[string]any{
		"prompt":            "200以内防溅玄凤鸟笼",
		"profile_id":        "household",
		"budget_max_yuan":   "200",
		"platforms":         []string{"jd"},
		"provider_override": "mock",
	})
	var planResp struct{ Session discovery.Session `json:"session"` }
	_ = json.Unmarshal(rr.Body.Bytes(), &planResp)

	rr = doJSON(t, h, tok, "POST", "/api/discovery/sessions/"+planResp.Session.ID+"/search", map[string]any{
		"platforms":         []string{"jd"},
		"use_ai_rerank":     true,
		"provider_override": "mock",
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("auto-search -> %d: %s", rr.Code, rr.Body.String())
	}
	var searchResp struct {
		Session    discovery.Session           `json:"session"`
		Reports    []discovery.SourceRunReport `json:"reports"`
		AddedCount int                         `json:"added_count"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &searchResp)
	if searchResp.AddedCount < 1 || len(searchResp.Session.Ranked) == 0 {
		t.Fatalf("expected auto-search candidates, got %+v", searchResp)
	}
	if searchResp.Session.Ranked[0].Candidate.CouponCents != 3000 {
		t.Fatalf("expected ¥30 coupon preserved, got %+v", searchResp.Session.Ranked[0].Candidate)
	}

	// 4. Bare JD URL fast-path auto-enriches public coupon quote at 0 LLM tokens!
	rr = doJSON(t, h, tok, "POST", "/api/audits", map[string]any{
		"title":      "https://item.jd.com/100088899.html 玄凤鸟笼",
		"url":        "https://item.jd.com/100088899.html",
		"profile_id": "household",
	})
	var bare struct{ Run store.AuditRun `json:"run"` }
	_ = json.Unmarshal(rr.Body.Bytes(), &bare)
	var doneRun store.AuditRun
	for range 40 {
		r, _ := st.GetRun(bare.Run.ID)
		if r.Status.IsTerminal() {
			doneRun = r
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if doneRun.ProviderUsed != "fast_path" || len(doneRun.AccountQuotes) != 1 || doneRun.AccountQuotes[0].ObservedTotalCents != 15900 {
		t.Fatalf("expected fast-path auto-enriched quote ¥159, got provider=%s quotes=%+v", doneRun.ProviderUsed, doneRun.AccountQuotes)
	}

	// 5. Explicit single-item coupon lookup endpoint
	rr = doJSON(t, h, tok, "POST", "/api/audits/"+doneRun.ID+"/lookup-coupons", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("lookup-coupons -> %d: %s", rr.Code, rr.Body.String())
	}
	var lResp struct {
		Configured bool                      `json:"configured"`
		Matches    []discovery.CandidateItem `json:"matches"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &lResp)
	if !lResp.Configured || len(lResp.Matches) != 1 || lResp.Matches[0].RebateEstimateCents != 795 {
		t.Fatalf("unexpected lookup response: %+v", lResp)
	}
}
