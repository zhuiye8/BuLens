package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"sync"
	"time"

	"buylens/internal/mechanism/config"
	"buylens/internal/mechanism/engine"
	"buylens/internal/mechanism/imgproc"
	"buylens/internal/mechanism/jobs"
	"buylens/internal/mechanism/store"
	"buylens/internal/policy/discovery"
	"buylens/internal/policy/llm"
)

const AppVersion = "0.1.0"

// Server exposes BuyLens REST + SSE APIs and optionally serves the built Web UI.
type Server struct {
	editMu     sync.Mutex
	cfg        *config.Manager
	store      *store.Store
	jobs       *jobs.Manager
	router     *llm.Router
	discovery  *discovery.Registry
	localToken string
	webFS      fs.FS
	mux        *http.ServeMux
}

func NewServer(cfg *config.Manager, st *store.Store, jm *jobs.Manager, rtr *llm.Router, localToken string, webFS fs.FS) *Server {
	s := &Server{
		cfg:        cfg,
		store:      st,
		jobs:       jm,
		router:     rtr,
		discovery:  discovery.NewRegistry(),
		localToken: localToken,
		webFS:      webFS,
		mux:        http.NewServeMux(),
	}
	s.registerRoutes()
	return s
}

func (s *Server) Handler() http.Handler {
	return s.withSecurity(s.mux)
}

func (s *Server) registerRoutes() {
	// Health & local session bootstrap
	s.mux.HandleFunc("GET /api/health", s.handleHealth)
	s.mux.HandleFunc("GET /api/bootstrap", s.handleBootstrap)

	// Profiles CRUD & NL HITL editing
	s.mux.HandleFunc("GET /api/profiles", s.handleListProfiles)
	s.mux.HandleFunc("POST /api/pair", s.handleListProfiles)
	s.mux.HandleFunc("GET /api/profiles/template", s.handleProfileTemplate)
	s.mux.HandleFunc("GET /api/profiles/{id}", s.handleGetProfile)
	s.mux.HandleFunc("POST /api/profiles/{id}/activate", s.handleActivateProfile)
	s.mux.HandleFunc("POST /api/profiles/nl-draft", s.handleProfileNLDraft)
	s.mux.HandleFunc("POST /api/profiles/preview-diff", s.handleProfilePreviewDiff)
	s.mux.HandleFunc("PUT /api/profiles/{id}", s.handleSaveProfile)
	s.mux.HandleFunc("DELETE /api/profiles/{id}", s.handleDeleteProfile)

	// Zero-credential buyer accounts & multi-account basket optimizer
	s.mux.HandleFunc("GET /api/accounts", s.handleListAccounts)
	s.mux.HandleFunc("GET /api/accounts/{id}", s.handleGetAccount)
	s.mux.HandleFunc("POST /api/accounts/preview", s.handlePreviewAccount)
	s.mux.HandleFunc("PUT /api/accounts/{id}", s.handleSaveAccount)
	s.mux.HandleFunc("DELETE /api/accounts/{id}", s.handleDeleteAccount)
	s.mux.HandleFunc("POST /api/basket/optimize", s.handleOptimizeBasket)

	// M2/M3 Product Discovery ("帮我找") + live affiliate/MCP source connectors
	s.mux.HandleFunc("GET /api/discovery/sources", s.handleDiscoverySources)
	s.mux.HandleFunc("POST /api/discovery/sources/{id}/test", s.handleTestDiscoverySource)
	s.mux.HandleFunc("GET /api/discovery/sessions", s.handleListDiscoverySessions)
	s.mux.HandleFunc("POST /api/discovery/plan", s.handlePlanDiscovery)
	s.mux.HandleFunc("GET /api/discovery/sessions/{id}", s.handleGetDiscoverySession)
	s.mux.HandleFunc("DELETE /api/discovery/sessions/{id}", s.handleDeleteDiscoverySession)
	s.mux.HandleFunc("POST /api/discovery/sessions/{id}/ingest", s.handleIngestDiscovery)
	s.mux.HandleFunc("POST /api/discovery/sessions/{id}/search", s.handleAutoSearchDiscovery)
	s.mux.HandleFunc("POST /api/discovery/sessions/{id}/promote", s.handlePromoteCandidate)

	// Global rules
	s.mux.HandleFunc("GET /api/rules", s.handleGetRules)
	s.mux.HandleFunc("PUT /api/rules", s.handleSaveRules)

	// Model router
	s.mux.HandleFunc("GET /api/models", s.handleGetModels)
	s.mux.HandleFunc("PUT /api/models/slots", s.handleUpdateSlots)
	s.mux.HandleFunc("PUT /api/models/providers/{id}", s.handleUpdateProvider)
	s.mux.HandleFunc("POST /api/models/providers/{id}/ping", s.handlePingProvider)

	// Audits, SSE streaming, abort, supplemental re-audit, slices
	s.mux.HandleFunc("GET /api/audits", s.handleListAudits)
	s.mux.HandleFunc("POST /api/audits", s.handleCreateAudit)
	s.mux.HandleFunc("GET /api/audits/{id}", s.handleGetAudit)
	s.mux.HandleFunc("GET /api/audits/{id}/stream", s.handleStreamAudit)
	s.mux.HandleFunc("POST /api/audits/{id}/abort", s.handleAbortAudit)
	s.mux.HandleFunc("POST /api/audits/{id}/reaudit", s.handleReaudit)
	s.mux.HandleFunc("PATCH /api/audits/{id}", s.handlePatchAudit)
	s.mux.HandleFunc("DELETE /api/audits/{id}", s.handleDeleteAudit)
	s.mux.HandleFunc("GET /api/audits/{id}/slices/{filename}", s.handleServeSlice)

	s.mux.HandleFunc("POST /api/audits/{id}/correction", s.handleCorrection)
	s.mux.HandleFunc("POST /api/audits/{id}/quotes", s.handleAddAuditQuote)
	s.mux.HandleFunc("DELETE /api/audits/{id}/quotes/{quoteId}", s.handleDeleteAuditQuote)
	s.mux.HandleFunc("POST /api/audits/{id}/checklist", s.handleGenerateAuditChecklist)
	s.mux.HandleFunc("POST /api/audits/{id}/lookup-coupons", s.handleLookupAuditCoupons)

	// Traces
	s.mux.HandleFunc("GET /api/traces", s.handleListTraces)

	// Built Web UI static handler (SPA fallback)
	s.mux.HandleFunc("/", s.handleStaticUI)
}

func (s *Server) runAuditPipeline(
	ctx context.Context,
	rep *jobs.Reporter,
	runID string,
	rawImages []imgproc.RawImage,
	existingSlices []imgproc.ProcessedSlice,
	input store.RawInputSnapshot,
	profile config.Profile,
	providerOverride string,
	skipBuyerNote bool,
) error {
	start := time.Now()
	sliceDir := s.store.SliceDir(runID)

	// Stage 1: Pure-Go image slicing & dedupe
	allSlices := make([]imgproc.ProcessedSlice, len(existingSlices))
	copy(allSlices, existingSlices)
	var stats imgproc.Stats
	if len(rawImages) > 0 {
		if err := rep.Update(store.StatusSlicing, fmt.Sprintf("正在解码、去重与切片 %d 张详情图片…", len(rawImages)), nil); err != nil {
			return err
		}
		opts := imgproc.DefaultOptions()
		opts.StartIndex = len(existingSlices)
		remaining := opts.MaxSlices - len(existingSlices)
		if remaining <= 0 {
			remaining = 4 // allow up to 4 supplemental tag/size screenshots
		}
		opts.MaxSlices = remaining

		newSlices, st, err := imgproc.ProcessImages(rawImages, sliceDir, opts)
		if err != nil {
			return err
		}
		stats = st
		allSlices = append(allSlices, newSlices...)
		msg := fmt.Sprintf("切片完成 · 输出 %d 张（累计 %d 张", len(newSlices), len(allSlices))
		if st.SkippedDupes > 0 {
			msg += fmt.Sprintf("，去重 %d", st.SkippedDupes)
		}
		if st.SkippedTiny > 0 {
			msg += fmt.Sprintf("，过滤小图标 %d", st.SkippedTiny)
		}
		if st.SkippedAVIF > 0 {
			msg += fmt.Sprintf("，跳过未转码 AVIF %d（请用扩展采集或截图粘贴）", st.SkippedAVIF)
		}
		if st.TruncatedSlices > 0 {
			msg += fmt.Sprintf("，超出上限截断 %d（已优先保留洗标/尺码/框选）", st.TruncatedSlices)
		}
		msg += "）"
		if err := rep.Update(store.StatusSlicing, msg, func(r *store.AuditRun) {
			r.Slices = allSlices
			r.ImageStats = stats
		}); err != nil {
			return err
		}
	} else {
		if err := rep.Update(store.StatusSlicing, fmt.Sprintf("复用已有 %d 张切片，无新图片上传", len(allSlices)), func(r *store.AuditRun) {
			r.Slices = allSlices
		}); err != nil {
			return err
		}
	}

	// Stage 2: Multimodal extraction via Role-Based Model Router (with zero-token share-link fast-path)
	modelsCfg := s.cfg.ModelsConfig()
	targetProv := modelsCfg.Slots.VisionExtract
	if strings.TrimSpace(providerOverride) != "" {
		targetProv = strings.TrimSpace(providerOverride)
	}
	resProv, _ := s.cfg.ResolveProvider(targetProv)

	if resProv.Config.Driver != "mock" {
		if fastExt, isLinkOnly := engine.InspectShareLinkFastPath(engine.ShareLinkProbe{
			Title:          input.Title,
			URL:            input.URL,
			Platform:       input.Platform,
			CategoryHint:   input.CategoryHint,
			PriceText:      input.PriceText,
			PromoTexts:     input.PromoTexts,
			AttributesText: input.AttributesText,
			UserNote:       input.UserNote,
			SliceCount:     len(allSlices),
		}); isLinkOnly {
			var autoQuotes []store.AccountQuote
			stageMsg := "仅收到分享链接（0 张图）· 已跳过模型调用（0 消耗），待补图核实"
			if s.discovery != nil && s.discovery.ConfiguredRemoteCount() > 0 {
				lctx, lcancel := context.WithTimeout(ctx, 10*time.Second)
				matches, _ := s.discovery.LookupProductCoupons(lctx, fastExt.Title, fastExt.URL, fastExt.Platform)
				lcancel()
				if len(matches) > 0 {
					best := matches[0]
					if best.ShopName != "" && fastExt.ShopName == "" {
						fastExt.ShopName = best.ShopName
					}
					if best.PriceCents > 0 {
						fastExt.Pricing.ListedPriceYuan = float64(best.PriceCents) / 100.0
						fastExt.Pricing.StoreCouponYuan = float64(best.CouponCents) / 100.0
						fastExt.Pricing.QuoteStage = engine.QuoteStageDetailDisplay
						fastExt.Pricing.PromoConfidence = "medium"
					}
					eff := best.NetEstimateCents
					if eff <= 0 {
						eff = best.PriceCents
					}
					if eff > 0 {
						autoQuotes = append(autoQuotes, store.AccountQuote{
							ID:                  store.NewID("qt"),
							AccountID:           "public",
							AccountLabel:        defaultStr(best.ChannelEntry, "联盟公开查券"),
							Platform:            best.Platform,
							ChannelEntry:        "联盟隐藏券",
							QuoteStage:          engine.QuoteStageDetailDisplay,
							ObservedTotalCents:  eff,
							PublicCouponCents:   best.CouponCents,
							RebateEstimateCents: best.RebateEstimateCents,
							SelfPurchaseRisk:    best.SelfPurchaseRisk,
							Note:                "已通过官方联盟 API 自动拉取公开券后参考价（非个人账号实付）",
							CapturedAt:          time.Now(),
						})
						stageMsg = fmt.Sprintf("已通过联盟 API 自动查到公开参考价 %s（0 模型消耗），补详情图可完成参数核验", engine.FormatYuan(eff))
					}
				}
			}
			rules, _ := s.cfg.GlobalRules()
			report := engine.Evaluate(fastExt, rules, profile)
			report.BuyerNote = engine.BuildFastPathBuyerNote(report)
			if len(autoQuotes) > 0 {
				report.BuyerNote = fmt.Sprintf("已通过官方联盟接口查到公开券后参考价 %s（0 模型消耗）；但联盟接口看不到水洗标/实测参数表与你的 88VIP/PLUS 私域价，请补 1–2 张详情参数图或结算页核实。", engine.FormatYuan(autoQuotes[0].ObservedTotalCents))
			}
			report.StyleMatchNote = ""
			elapsed := time.Since(start).Milliseconds()
			return rep.Update(store.StatusCompleted, stageMsg, func(r *store.AuditRun) {
				r.Extracted = &fastExt
				r.Report = &report
				if len(autoQuotes) > 0 {
					r.AccountQuotes = append(r.AccountQuotes, autoQuotes...)
				}
				if r.MemberReports == nil {
					r.MemberReports = make(map[string]engine.AuditReport)
				}
				r.MemberReports[profile.ProfileMeta.ID] = report
				r.ProviderUsed = "fast_path"
				r.ModelUsed = "zero-token-link-check"
				r.DurationMS = elapsed
				r.Error = ""
				r.ErrorHint = ""
			})
		}
	}

	if err := rep.Update(store.StatusExtracting, fmt.Sprintf("视觉抽取中 · %s (%s) · 识别价格、核心参数、材质标签与退换保障…", resProv.ID, defaultStr(resProv.Model, resProv.Config.Driver)), func(r *store.AuditRun) {
		r.ProviderUsed = resProv.ID
		r.ModelUsed = resProv.Model
	}); err != nil {
		return err
	}

	extRes, err := s.router.ExtractProduct(ctx, runID, input, allSlices, sliceDir, providerOverride)
	if err != nil {
		return err
	}

	// Supplemental extraction may fill gaps but keeps facts checked by the shopper.
	saved, err := s.store.GetRun(runID)
	if err != nil {
		return err
	}
	if len(saved.ManualFacts) > 0 {
		data, err := json.Marshal(saved.ManualFacts)
		if err != nil {
			return err
		}
		var manual factChanges
		if err = json.Unmarshal(data, &manual); err != nil {
			return err
		}
		if err = manual.apply(&extRes.Product); err != nil {
			return err
		}
	}

	// Stage 3: 100% Deterministic rules & net-price engine
	rules, _ := s.cfg.GlobalRules()
	if err := rep.Update(store.StatusAuditing, fmt.Sprintf("确定性精算中 · 按「%s」核对净价、核心参数、避坑项与退换保障…", profile.ProfileMeta.DisplayName), func(r *store.AuditRun) {
		r.Extracted = &extRes.Product
		r.ProviderUsed = extRes.ProviderID
		r.ModelUsed = extRes.Model
		if extRes.TraceID != "" {
			r.TraceIDs = append(r.TraceIDs, extRes.TraceID)
		}
	}); err != nil {
		return err
	}

	report := engine.Evaluate(extRes.Product, rules, profile)

	// Optional grounded 1-line buyer note (graceful degradation: never fails or alters verdict).
	var noteTraceID string
	if !skipBuyerNote && ctx.Err() == nil {
		noteOverride := providerOverride
		noteCtx, nCancel := context.WithTimeout(ctx, 40*time.Second)
		if noteRes, nerr := s.router.SynthesizeBuyerNote(noteCtx, runID, report, profile, noteOverride); nerr == nil {
			report.BuyerNote = strings.TrimSpace(noteRes.BuyerNote)
			if report.IsApparel && profile.ProfileMeta.ID != "household" && profile.ProfileMeta.Kind != "household" {
				report.StyleMatchNote = strings.TrimSpace(noteRes.StyleMatchNote)
			} else {
				report.StyleMatchNote = ""
			}
			noteTraceID = noteRes.TraceID
		}
		nCancel()
	}

	elapsed := time.Since(start).Milliseconds()
	summaryMsg := fmt.Sprintf("审计完成 · %s · 核对 %d 条规则 · 耗时 %.1f s", report.Verdict, report.RuleChecksCount, float64(elapsed)/1000.0)
	return rep.Update(store.StatusCompleted, summaryMsg, func(r *store.AuditRun) {
		r.Report = &report
		if r.MemberReports == nil {
			r.MemberReports = make(map[string]engine.AuditReport)
		}
		r.MemberReports[profile.ProfileMeta.ID] = report
		r.DurationMS = elapsed
		r.Error = ""
		r.ErrorHint = ""
		if noteTraceID != "" {
			r.TraceIDs = append(r.TraceIDs, noteTraceID)
		}
	})
}

func (s *Server) handleStaticUI(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "API 路由不存在", "")
		return
	}
	if s.webFS == nil {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = fmt.Fprint(w, `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>BuyLens API</title></head><body style="font-family:system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 20px;line-height:1.6"><h1>BuyLens 本地服务已运行</h1><p>未检测到 <code>web/dist</code> 构建产物。请先执行 <code>pnpm --dir web build</code>，或在开发模式运行 <code>pnpm --dir web dev</code>。</p><p>健康检查：<a href="/api/health">/api/health</a></p></body></html>`)
		return
	}

	cleanPath := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	if cleanPath == "" || cleanPath == "." {
		cleanPath = "index.html"
	}
	f, err := s.webFS.Open(cleanPath)
	if err != nil {
		// SPA fallback to index.html
		cleanPath = "index.html"
		f, err = s.webFS.Open(cleanPath)
		if err != nil {
			http.NotFound(w, r)
			return
		}
	}
	info, statErr := f.Stat()
	_ = f.Close()
	if statErr != nil || info.IsDir() {
		cleanPath = "index.html"
	}
	data, err := fs.ReadFile(s.webFS, cleanPath)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	switch {
	case strings.HasSuffix(cleanPath, ".html"):
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
	case strings.HasSuffix(cleanPath, ".js") || strings.HasSuffix(cleanPath, ".mjs"):
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	case strings.HasSuffix(cleanPath, ".css"):
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
	case strings.HasSuffix(cleanPath, ".svg"):
		w.Header().Set("Content-Type", "image/svg+xml")
	case strings.HasSuffix(cleanPath, ".png"):
		w.Header().Set("Content-Type", "image/png")
	case strings.HasSuffix(cleanPath, ".ico"):
		w.Header().Set("Content-Type", "image/x-icon")
	case strings.HasSuffix(cleanPath, ".woff2"):
		w.Header().Set("Content-Type", "font/woff2")
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

type apiError struct {
	Error   string                   `json:"error"`
	Code    string                   `json:"code"`
	Hint    string                   `json:"hint,omitempty"`
	Details []config.ValidationError `json:"details,omitempty"`
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code, msg, hint string) {
	writeJSON(w, status, apiError{
		Error: store.RedactSecrets(msg),
		Code:  code,
		Hint:  store.RedactSecrets(hint),
	})
}

func writeConfigError(w http.ResponseWriter, err error) {
	var vf config.ValidationFailedError
	if errors.As(err, &vf) {
		for i := range vf.Errors {
			vf.Errors[i].Message = store.RedactSecrets(vf.Errors[i].Message)
		}
		writeJSON(w, http.StatusBadRequest, apiError{
			Error:   "配置校验失败，请修正以下字段",
			Code:    "VALIDATION_FAILED",
			Details: vf.Errors,
		})
		return
	}
	if errors.Is(err, config.ErrNotFound) {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "目标配置不存在", "")
		return
	}
	if errors.Is(err, config.ErrLastProfile) {
		writeError(w, http.StatusBadRequest, "LAST_PROFILE", "至少保留 1 份家庭成员档案，无法删除最后一份", "")
		return
	}
	writeError(w, http.StatusInternalServerError, "CONFIG_ERROR", err.Error(), "")
}

func defaultStr(v, fb string) string {
	if strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	return fb
}
