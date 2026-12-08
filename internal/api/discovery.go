package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"

	"buylens/internal/mechanism/config"
	"buylens/internal/mechanism/engine"
	"buylens/internal/mechanism/imgproc"
	"buylens/internal/mechanism/store"
	"buylens/internal/policy/discovery"
)

const discoveryBucket = "discovery"

func (s *Server) handleDiscoverySources(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"sources": s.discovery.Statuses(),
	})
}

func (s *Server) handleTestDiscoverySource(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	rep := s.discovery.TestSource(ctx, id)
	rep.Error = store.RedactSecrets(rep.Error)
	writeJSON(w, http.StatusOK, rep)
}

func (s *Server) handleAutoSearchDiscovery(w http.ResponseWriter, r *http.Request) {
	var body struct {
		QueryIndex       *int     `json:"query_index"`
		Platforms        []string `json:"platforms"`
		SourceIDs        []string `json:"source_ids"`
		UseAIRerank      bool     `json:"use_ai_rerank"`
		ProviderOverride string   `json:"provider_override"`
		LimitPerQuery    int      `json:"limit_per_query"`
	}
	if r.ContentLength > 0 {
		if err := json.NewDecoder(io.LimitReader(r.Body, 128<<10)).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
			writeError(w, http.StatusBadRequest, "BAD_JSON", "请求体 JSON 格式错误", "")
			return
		}
	}

	s.editMu.Lock()
	var sess discovery.Session
	if err := s.store.GetJSONItem(discoveryBucket, r.PathValue("id"), &sess); err != nil {
		s.editMu.Unlock()
		writeError(w, http.StatusNotFound, "NOT_FOUND", "找品记录不存在", "")
		return
	}
	s.editMu.Unlock()

	if s.discovery.ConfiguredRemoteCount() == 0 {
		writeError(w, http.StatusPreconditionFailed, "NO_AFFILIATE_SOURCE",
			"尚未在 .env 配置任何电商联盟 API 或 MCP 数据源（多多进宝 / 京东联盟 / 淘宝联盟 / MCP）",
			"可在下方查看 .env 环境变量配置指南；也可先直接用浏览器侧栏「扫这一页挑 Top 5」。")
		return
	}

	queries := sess.Plan.Queries
	if len(queries) == 0 {
		queries = []discovery.PlannedQuery{{Query: sess.Prompt, Platforms: sess.Platforms}}
	}
	if body.QueryIndex != nil && *body.QueryIndex >= 0 && *body.QueryIndex < len(queries) {
		queries = []discovery.PlannedQuery{queries[*body.QueryIndex]}
	} else if len(queries) > 2 {
		queries = queries[:2]
	}

	limit := body.LimitPerQuery
	if limit <= 0 || limit > 30 {
		limit = 15
	}
	var minCents, maxCents int64
	if sess.Plan.BudgetMinYuan != nil && *sess.Plan.BudgetMinYuan > 0 {
		minCents = engine.YuanToCents(*sess.Plan.BudgetMinYuan)
	}
	if sess.Plan.BudgetMaxYuan != nil && *sess.Plan.BudgetMaxYuan > 0 {
		maxCents = engine.YuanToCents(*sess.Plan.BudgetMaxYuan)
	}

	plats := body.Platforms
	if len(plats) == 0 {
		plats = sess.Platforms
	}

	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()

	var (
		allIncoming []discovery.CandidateItem
		allReports  []discovery.SourceRunReport
	)
	for _, q := range queries {
		if strings.TrimSpace(q.Query) == "" {
			continue
		}
		items, reps := s.discovery.SearchAll(ctx, discovery.SearchRequest{
			Query:          q.Query,
			BudgetMinCents: minCents,
			BudgetMaxCents: maxCents,
			Limit:          limit,
		}, plats, body.SourceIDs)
		for i := range reps {
			reps[i].Error = store.RedactSecrets(reps[i].Error)
		}
		allIncoming = append(allIncoming, items...)
		allReports = append(allReports, reps...)
	}

	merged, added := discovery.MergeCandidates(sess.Candidates, allIncoming)
	if len(merged) > 150 {
		merged = merged[:150]
	}
	profDoc, err := s.cfg.GetProfile(sess.ProfileID)
	if err != nil {
		profDoc = s.cfg.ActiveProfile()
	}
	preRanked := discovery.RankDeterministic(sess.Plan, profDoc.Profile, merged, sess.Ranked, nil)

	var aiBatch *discovery.TriageBatchResult
	if body.UseAIRerank && len(allIncoming) > 0 {
		var toRerank []discovery.CandidateItem
		for _, rc := range preRanked {
			if rc.Status != "filtered" {
				toRerank = append(toRerank, rc.Candidate)
				if len(toRerank) >= 16 {
					break
				}
			}
		}
		if len(toRerank) > 0 {
			rctx, rcancel := context.WithTimeout(r.Context(), 45*time.Second)
			if res, terr := s.router.TriageCandidates(rctx, sess.Plan, toRerank, body.ProviderOverride); terr == nil {
				aiBatch = &res
			}
			rcancel()
		}
	}

	finalRanked := discovery.RankDeterministic(sess.Plan, profDoc.Profile, merged, sess.Ranked, aiBatch)
	okSources := 0
	for _, rep := range allReports {
		if rep.OK {
			okSources++
		}
	}
	summary := fmt.Sprintf("联盟 API 自动拉回 %d 件（新增 %d 件，成功 %d/%d 次接口查询）；已按预算与排雷词排好序（返利单列展示，最终请核对详情参数与结算页）。",
		len(allIncoming), added, okSources, len(allReports))
	if aiBatch != nil && strings.TrimSpace(aiBatch.Summary) != "" {
		summary = strings.TrimSpace(aiBatch.Summary)
	}

	s.editMu.Lock()
	sess.Candidates = merged
	sess.Ranked = finalRanked
	sess.TriageSummary = summary
	sess.UpdatedAt = time.Now()
	if aiBatch != nil && aiBatch.TraceID != "" {
		sess.TraceIDs = append(sess.TraceIDs, aiBatch.TraceID)
	}
	err = s.store.SaveJSONItem(discoveryBucket, sess.ID, sess)
	s.editMu.Unlock()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "SAVE_FAILED", "保存搜品结果失败", "")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"session":     sess,
		"reports":     allReports,
		"added_count": added,
		"ai_reranked": aiBatch != nil,
	})
}

func (s *Server) handleLookupAuditCoupons(w http.ResponseWriter, r *http.Request) {
	run, err := s.store.GetRun(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "找不到这件商品", "")
		return
	}
	if s.discovery.ConfiguredRemoteCount() == 0 {
		writeJSON(w, http.StatusOK, map[string]any{
			"configured": false,
			"matches":    []discovery.CandidateItem{},
			"reports":    []discovery.SourceRunReport{},
			"hint":       "尚未在 .env 配置多多进宝 / 京东联盟 / 淘宝联盟 / MCP 凭证；配置后可在此一键反查公开隐藏券与返利预估。",
		})
		return
	}
	title := run.Input.Title
	rawURL := run.Input.URL
	plat := run.Input.Platform
	if run.Report != nil {
		if strings.TrimSpace(run.Report.Title) != "" {
			title = run.Report.Title
		}
		if strings.TrimSpace(run.Report.ProductURL) != "" {
			rawURL = run.Report.ProductURL
		}
		if strings.TrimSpace(run.Report.Platform) != "" {
			plat = run.Report.Platform
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	matches, reps := s.discovery.LookupProductCoupons(ctx, title, rawURL, plat)
	for i := range reps {
		reps[i].Error = store.RedactSecrets(reps[i].Error)
	}
	if matches == nil {
		matches = []discovery.CandidateItem{}
	}
	if reps == nil {
		reps = []discovery.SourceRunReport{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"configured": true,
		"matches":    matches,
		"reports":    reps,
		"note":       "公开隐藏券与返利来自联盟推广池（不含小众非推广店及个人账号私域价）；拼多多严打自买返利。",
	})
}

func (s *Server) handleListDiscoverySessions(w http.ResponseWriter, _ *http.Request) {
	raws := s.store.ListJSONItems(discoveryBucket)
	sessions := make([]discovery.Session, 0, len(raws))
	for _, b := range raws {
		var sess discovery.Session
		if json.Unmarshal(b, &sess) == nil && sess.ID != "" {
			if sess.Candidates == nil {
				sess.Candidates = []discovery.CandidateItem{}
			}
			if sess.Ranked == nil {
				sess.Ranked = []discovery.RankedCandidate{}
			}
			sessions = append(sessions, sess)
		}
	}
	sort.Slice(sessions, func(i, j int) bool {
		return sessions[i].UpdatedAt.After(sessions[j].UpdatedAt)
	})
	writeJSON(w, http.StatusOK, map[string]any{"sessions": sessions})
}

func (s *Server) handleGetDiscoverySession(w http.ResponseWriter, r *http.Request) {
	var sess discovery.Session
	if err := s.store.GetJSONItem(discoveryBucket, r.PathValue("id"), &sess); err != nil {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "找品记录不存在", "")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": sess})
}

func (s *Server) handleDeleteDiscoverySession(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.store.DeleteJSONItem(discoveryBucket, id); err != nil {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "找品记录不存在", "")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": id})
}

func (s *Server) handlePlanDiscovery(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Prompt           string   `json:"prompt"`
		ProfileID        string   `json:"profile_id"`
		BudgetMaxYuan    string   `json:"budget_max_yuan"`
		Platforms        []string `json:"platforms"`
		ProviderOverride string   `json:"provider_override"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 256<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "请求体 JSON 格式错误", "")
		return
	}
	prompt := strings.TrimSpace(body.Prompt)
	if prompt == "" {
		writeError(w, http.StatusBadRequest, "EMPTY_PROMPT", "请先写一句你想买什么，例如“200以内防溅玄凤鸟笼”", "")
		return
	}

	var budgetPtr *float64
	if rawB := strings.TrimSpace(body.BudgetMaxYuan); rawB != "" {
		v, err := moneyField(rawB)
		if err != nil || v <= 0 {
			writeError(w, http.StatusBadRequest, "BAD_BUDGET", "预算上限请填写大于 0 的数字（例如 200）", "")
			return
		}
		budgetPtr = &v
	}

	var profileDoc config.ProfileDocument
	if pid := strings.TrimSpace(body.ProfileID); pid != "" {
		doc, err := s.cfg.GetProfile(pid)
		if err != nil {
			writeConfigError(w, err)
			return
		}
		profileDoc = doc
	} else {
		profileDoc = s.cfg.ActiveProfile()
	}

	var plats []string
	for _, p := range body.Platforms {
		pl := strings.ToLower(strings.TrimSpace(p))
		if (pl == "taobao" || pl == "tmall" || pl == "jd" || pl == "pdd") && !slices.Contains(plats, pl) {
			plats = append(plats, pl)
		}
	}
	if len(plats) == 0 {
		plats = []string{"taobao", "jd", "pdd"}
	}

	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()
	planRes, err := s.router.PlanDiscovery(ctx, prompt, budgetPtr, plats, profileDoc.Profile, body.ProviderOverride)
	if err != nil {
		hint := ""
		var h interface{ Hint() string }
		if errors.As(err, &h) {
			hint = h.Hint()
		}
		writeError(w, http.StatusBadGateway, "PLAN_FAILED", err.Error(), hint)
		return
	}

	now := time.Now()
	sess := discovery.Session{
		ID:           store.NewID("dsc"),
		Prompt:       prompt,
		ProfileID:    profileDoc.Profile.ProfileMeta.ID,
		ProfileName:  profileDoc.Profile.ProfileMeta.DisplayName,
		Platforms:    plats,
		Plan:         planRes.Plan,
		ProviderUsed: planRes.ProviderID,
		ModelUsed:    planRes.Model,
		Candidates:   []discovery.CandidateItem{},
		Ranked:       []discovery.RankedCandidate{},
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	if planRes.TraceID != "" {
		sess.TraceIDs = []string{planRes.TraceID}
	}
	if err := s.store.SaveJSONItem(discoveryBucket, sess.ID, sess); err != nil {
		writeError(w, http.StatusInternalServerError, "SAVE_FAILED", "保存找品方案失败", "")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": sess})
}

func (s *Server) handleIngestDiscovery(w http.ResponseWriter, r *http.Request) {
	var body struct {
		AccountID        string                    `json:"account_id"`
		AccountLabel     string                    `json:"account_label"`
		DefaultPlatform  string                    `json:"default_platform"`
		RawText          string                    `json:"raw_text"`
		Candidates       []discovery.CandidateItem `json:"candidates"`
		UseAIRerank      bool                      `json:"use_ai_rerank"`
		ProviderOverride string                    `json:"provider_override"`
		ReplaceExisting  bool                      `json:"replace_existing"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 2<<20)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "请求体 JSON 格式错误", "")
		return
	}

	s.editMu.Lock()
	var sess discovery.Session
	if err := s.store.GetJSONItem(discoveryBucket, r.PathValue("id"), &sess); err != nil {
		s.editMu.Unlock()
		writeError(w, http.StatusNotFound, "NOT_FOUND", "找品记录不存在", "")
		return
	}
	s.editMu.Unlock()

	accID := strings.TrimSpace(body.AccountID)
	accLabel := strings.TrimSpace(body.AccountLabel)
	if accID != "" && accID != "public" && accLabel == "" {
		if doc, err := s.cfg.GetAccount(accID); err == nil {
			accLabel = doc.Account.Label
		}
	}

	incoming := make([]discovery.CandidateItem, 0, len(body.Candidates)+8)
	for _, c := range body.Candidates {
		if strings.TrimSpace(c.Title) == "" {
			continue
		}
		c.Title = store.RedactSecrets(c.Title)
		c.ShopName = store.RedactSecrets(c.ShopName)
		if c.AccountID == "" && accID != "" {
			c.AccountID = accID
		}
		if c.AccountLabel == "" && accLabel != "" {
			c.AccountLabel = accLabel
		}
		if c.Platform == "" && body.DefaultPlatform != "" {
			c.Platform = body.DefaultPlatform
		}
		incoming = append(incoming, c)
	}
	if strings.TrimSpace(body.RawText) != "" {
		parsed := discovery.ParseManualPasteLines(store.RedactSecrets(body.RawText), body.DefaultPlatform, accID, accLabel)
		incoming = append(incoming, parsed...)
	}
	if len(incoming) == 0 && len(sess.Candidates) == 0 {
		writeError(w, http.StatusBadRequest, "EMPTY_CANDIDATES", "没有收到有效的候选商品，请先在搜索页点扫页或粘贴几行商品标题与价格", "")
		return
	}

	base := sess.Candidates
	if body.ReplaceExisting {
		base = nil
	}
	merged, added := discovery.MergeCandidates(base, incoming)
	if len(merged) > 120 {
		merged = merged[:120]
	}

	profDoc, err := s.cfg.GetProfile(sess.ProfileID)
	if err != nil {
		profDoc = s.cfg.ActiveProfile()
	}

	// Stage 1: Deterministic rule triage first to keep LLM rerank compact & cheap.
	preRanked := discovery.RankDeterministic(sess.Plan, profDoc.Profile, merged, sess.Ranked, nil)

	var aiBatch *discovery.TriageBatchResult
	if body.UseAIRerank {
		var toRerank []discovery.CandidateItem
		for _, rc := range preRanked {
			if rc.Status != "filtered" {
				toRerank = append(toRerank, rc.Candidate)
				if len(toRerank) >= 16 {
					break
				}
			}
		}
		if len(toRerank) > 0 {
			ctx, cancel := context.WithTimeout(r.Context(), 50*time.Second)
			if res, terr := s.router.TriageCandidates(ctx, sess.Plan, toRerank, body.ProviderOverride); terr == nil {
				aiBatch = &res
			}
			cancel()
		}
	}

	finalRanked := discovery.RankDeterministic(sess.Plan, profDoc.Profile, merged, sess.Ranked, aiBatch)
	shortCount, maybeCount, filtCount := 0, 0, 0
	for _, rc := range finalRanked {
		switch rc.Status {
		case "shortlist":
			shortCount++
		case "maybe":
			maybeCount++
		default:
			filtCount++
		}
	}
	summary := fmt.Sprintf("共整理 %d 件候选：优先看 %d 件 · 备选 %d 件 · 已过滤 %d 件（搜索页粗筛仅作初选，点开详情补图后再决定）。",
		len(finalRanked), shortCount, maybeCount, filtCount)
	if aiBatch != nil && strings.TrimSpace(aiBatch.Summary) != "" {
		summary = strings.TrimSpace(aiBatch.Summary)
	}

	s.editMu.Lock()
	sess.Candidates = merged
	sess.Ranked = finalRanked
	sess.TriageSummary = summary
	sess.UpdatedAt = time.Now()
	if aiBatch != nil && aiBatch.TraceID != "" {
		sess.TraceIDs = append(sess.TraceIDs, aiBatch.TraceID)
	}
	err = s.store.SaveJSONItem(discoveryBucket, sess.ID, sess)
	s.editMu.Unlock()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "SAVE_FAILED", "保存粗筛结果失败", "")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"session":     sess,
		"added_count": added,
		"ai_reranked": aiBatch != nil,
	})
}

func (s *Server) handlePromoteCandidate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		CandidateID string `json:"candidate_id"`
		ProfileID   string `json:"profile_id"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "请求体 JSON 格式错误", "")
		return
	}

	s.editMu.Lock()
	defer s.editMu.Unlock()
	var sess discovery.Session
	if err := s.store.GetJSONItem(discoveryBucket, r.PathValue("id"), &sess); err != nil {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "找品记录不存在", "")
		return
	}
	idx := -1
	for i, rc := range sess.Ranked {
		if rc.Candidate.ID == strings.TrimSpace(body.CandidateID) {
			idx = i
			break
		}
	}
	if idx == -1 {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "未找到该候选商品", "")
		return
	}
	rc := sess.Ranked[idx]
	if rc.LinkedRunID != "" {
		if existingRun, err := s.store.GetRun(rc.LinkedRunID); err == nil {
			writeJSON(w, http.StatusOK, map[string]any{"run": existingRun, "session": sess, "existing": true})
			return
		}
	}

	profID := defaultStr(body.ProfileID, sess.ProfileID)
	profDoc, err := s.cfg.GetProfile(profID)
	if err != nil {
		profDoc = s.cfg.ActiveProfile()
	}

	c := rc.Candidate
	checks := make([]engine.DomainCheck, 0, len(sess.Plan.Checklist))
	for _, item := range sess.Plan.Checklist {
		detail := item.Why
		if item.Target != "" {
			detail += "（参考：" + item.Target + "）"
		}
		checks = append(checks, engine.DomainCheck{
			Item:   item.Item,
			Status: "missing",
			Detail: detail,
		})
	}
	ext := engine.ExtractedProduct{
		Title:        c.Title,
		URL:          c.URL,
		Platform:     c.Platform,
		ShopName:     c.ShopName,
		Category:     sess.Plan.Category,
		Subcategory:  sess.Plan.Subcategory,
		ChannelEntry: defaultStr(c.ChannelEntry, "搜索页粗筛"),
		Currency:     "CNY",
		DomainChecks: checks,
		Pricing: engine.PricingInput{
			QuoteStage:      engine.QuoteStageDetailDisplay,
			ListedPriceYuan: float64(c.PriceCents) / 100.0,
			StoreCouponYuan: float64(c.CouponCents) / 100.0,
			PromoUncertain:  true,
			PromoConfidence: "low",
		},
		Composition: engine.CompositionInput{Items: []engine.MaterialEntry{}, Confidence: "missing"},
		SizeChart:   engine.SizeChartInput{Rows: []engine.SizeRow{}, Confidence: "missing"},
		ReturnPolicy: engine.ReturnPolicyInput{
			Notes: "来自搜索结果页粗筛，尚未读取详情页服务保障栏。",
		},
	}
	rules, _ := s.cfg.GlobalRules()
	rep := engine.Evaluate(ext, rules, profDoc.Profile)
	rep.BuyerNote = "该商品来自「帮我找」搜索页粗筛（尚未看详情长图与结算页）。请打开原链接用侧栏点「帮我看这件」，或粘贴结算页与参数表截图完成精审。"
	rep.StyleMatchNote = ""

	now := time.Now()
	run := store.AuditRun{
		ID:          store.NewID("aud"),
		Status:      store.StatusCompleted,
		ProfileID:   profDoc.Profile.ProfileMeta.ID,
		ProfileName: profDoc.Profile.ProfileMeta.DisplayName,
		Source:      "discovery",
		CreatedAt:   now,
		UpdatedAt:   now,
		Input: store.RawInputSnapshot{
			Title:        c.Title,
			URL:          c.URL,
			Platform:     c.Platform,
			CategoryHint: sess.Plan.Category,
			PriceText:    c.PriceText,
			ChannelEntry: c.ChannelEntry,
			UserNote:     "来自找品方案：" + sess.Prompt,
		},
		Slices:        []imgproc.ProcessedSlice{},
		Extracted:     &ext,
		Report:        &rep,
		MemberReports: map[string]engine.AuditReport{profDoc.Profile.ProfileMeta.ID: rep},
		ProviderUsed:  "discovery",
		ModelUsed:     "search-shortlist",
		Stages: []store.StageEvent{{
			Stage:   store.StatusCompleted,
			Message: "已从「帮我找」送入精审清单（0 Token · 待补详情图与结算价）",
			At:      now,
		}},
	}
	if c.PriceCents > 0 && c.AccountID != "" {
		run.AccountQuotes = []store.AccountQuote{{
			ID:                  store.NewID("qt"),
			AccountID:           c.AccountID,
			AccountLabel:        defaultStr(c.AccountLabel, c.AccountID),
			Platform:            c.Platform,
			ChannelEntry:        defaultStr(c.ChannelEntry, "搜索页"),
			QuoteStage:          engine.QuoteStageDetailDisplay,
			ObservedTotalCents:  effectiveCandCents(c),
			PublicCouponCents:   c.CouponCents,
			RebateEstimateCents: c.RebateEstimateCents,
			SelfPurchaseRisk:    c.SelfPurchaseRisk,
			Note:                "搜索页初价（待结算页复核）",
			CapturedAt:          now,
		}}
	}
	if err := s.store.SaveRun(run); err != nil {
		writeError(w, http.StatusInternalServerError, "SAVE_FAILED", "创建精审记录失败", "")
		return
	}
	sess.Ranked[idx].LinkedRunID = run.ID
	sess.UpdatedAt = now
	_ = s.store.SaveJSONItem(discoveryBucket, sess.ID, sess)

	run, _ = s.store.GetRun(run.ID)
	writeJSON(w, http.StatusOK, map[string]any{"run": run, "session": sess})
}

func effectiveCandCents(c discovery.CandidateItem) int64 {
	if c.NetEstimateCents > 0 {
		return c.NetEstimateCents
	}
	return c.PriceCents
}

// handleGenerateAuditChecklist runs an on-demand lightweight text-LLM call to replace generic starter checks
// with truly product-specific pitfall checks for ANY bare link / long-tail product (no hardcoded keyword overfitting).
func (s *Server) handleGenerateAuditChecklist(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ProviderOverride string `json:"provider_override"`
	}
	if r.ContentLength > 0 {
		_ = json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&body)
	}

	s.editMu.Lock()
	run, err := s.store.GetRun(r.PathValue("id"))
	s.editMu.Unlock()
	if err != nil {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "找不到这件商品", "")
		return
	}
	if !run.Status.IsTerminal() {
		writeError(w, http.StatusConflict, "RUN_ACTIVE", "任务正在执行中，请稍候", "")
		return
	}
	title := run.Input.Title
	plat := run.Input.Platform
	if run.Extracted != nil && strings.TrimSpace(run.Extracted.Title) != "" {
		title = run.Extracted.Title
	}
	if run.Extracted != nil && strings.TrimSpace(run.Extracted.Platform) != "" {
		plat = run.Extracted.Platform
	}

	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	draft, err := s.router.GenerateDomainChecklist(ctx, run.ID, title, plat, run.Input.UserNote, body.ProviderOverride)
	if err != nil {
		hint := ""
		var h interface{ Hint() string }
		if errors.As(err, &h) {
			hint = h.Hint()
		}
		writeError(w, http.StatusBadGateway, "CHECKLIST_FAILED", err.Error(), hint)
		return
	}

	s.editMu.Lock()
	defer s.editMu.Unlock()
	run, err = s.store.GetRun(run.ID)
	if err != nil {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "找不到这件商品", "")
		return
	}
	if run.Extracted == nil {
		run.Extracted = &engine.ExtractedProduct{
			Title:       title,
			URL:         run.Input.URL,
			Platform:    plat,
			Category:    draft.Category,
			Subcategory: draft.Subcategory,
		}
	}
	ext := *run.Extracted
	if draft.Category != "" {
		ext.Category = draft.Category
	}
	if strings.TrimSpace(draft.Subcategory) != "" {
		ext.Subcategory = strings.TrimSpace(draft.Subcategory)
	}
	ext.DomainChecks = draft.DomainChecks

	profDoc, perr := s.cfg.GetProfile(run.ProfileID)
	if perr != nil {
		profDoc = s.cfg.ActiveProfile()
	}
	rules, _ := s.cfg.GlobalRules()
	rep := engine.Evaluate(ext, rules, profDoc.Profile)
	for _, h := range draft.ScreenshotHints {
		h = strings.TrimSpace(h)
		if h != "" && !slices.Contains(rep.NextScreenshotHints, h) {
			rep.NextScreenshotHints = append(rep.NextScreenshotHints, h)
		}
	}
	if run.Report != nil && run.Report.BuyerNote != "" {
		rep.BuyerNote = run.Report.BuyerNote
	}
	rep.StyleMatchNote = ""

	run.Extracted = &ext
	run.Report = &rep
	if run.MemberReports == nil {
		run.MemberReports = map[string]engine.AuditReport{}
	}
	run.MemberReports[run.ProfileID] = rep
	if draft.TraceID != "" {
		run.TraceIDs = append(run.TraceIDs, draft.TraceID)
	}
	run.Stages = append(append([]store.StageEvent(nil), run.Stages...), store.StageEvent{
		Stage:   store.StatusCompleted,
		Message: fmt.Sprintf("已由 AI (%s) 生成 %d 条该商品专属避坑检查项", defaultStr(draft.Model, draft.ProviderID), len(draft.DomainChecks)),
		At:      time.Now(),
	})
	if err := s.store.SaveRun(run); err != nil {
		writeError(w, http.StatusInternalServerError, "SAVE_FAILED", "保存清单失败", "")
		return
	}
	run, _ = s.store.GetRun(run.ID)
	writeJSON(w, http.StatusOK, map[string]any{"run": run})
}
