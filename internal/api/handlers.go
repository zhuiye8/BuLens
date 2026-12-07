package api

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"buylens/internal/mechanism/config"
	"buylens/internal/mechanism/engine"
	"buylens/internal/mechanism/imgproc"
	"buylens/internal/mechanism/jobs"
	"buylens/internal/mechanism/store"
)

const maxUploadBytes = 64 << 20 // 64 MiB per audit request

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	active := s.cfg.ActiveProfile()
	writeJSON(w, http.StatusOK, map[string]any{
		"status":         "ok",
		"version":        AppVersion,
		"active_profile": active.Profile.ProfileMeta,
		"time":           time.Now().Format(time.RFC3339),
	})
}

func (s *Server) handleBootstrap(w http.ResponseWriter, _ *http.Request) {
	active := s.cfg.ActiveProfile()
	writeJSON(w, http.StatusOK, map[string]any{
		"version":        AppVersion,
		"local_token":    s.localToken,
		"active_profile": active.Profile.ProfileMeta,
		"slots":          s.cfg.ModelsConfig().Slots,
	})
}

// --- Profiles ---

func (s *Server) handleListProfiles(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"profiles": s.cfg.ListProfiles(),
	})
}

func (s *Server) handleProfileTemplate(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"raw_yaml": s.cfg.TemplateYAML(),
	})
}

func (s *Server) handleGetProfile(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	doc, err := s.cfg.GetProfile(id)
	if err != nil {
		writeConfigError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, doc)
}

func (s *Server) handleActivateProfile(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	doc, err := s.cfg.SetActiveProfile(id)
	if err != nil {
		writeConfigError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, doc)
}

func (s *Server) handleProfileNLDraft(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Instruction      string `json:"instruction"`
		ExistingID       string `json:"existing_id"`
		ProviderOverride string `json:"provider_override"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "请求体 JSON 格式错误", "")
		return
	}
	if strings.TrimSpace(body.Instruction) == "" {
		writeError(w, http.StatusBadRequest, "EMPTY_INSTRUCTION", "请输入需要新建或修改的家人描述", "")
		return
	}
	draft, err := s.router.DraftProfileFromNL(r.Context(), body.Instruction, body.ExistingID, body.ProviderOverride)
	if err != nil {
		hint := ""
		var h interface{ Hint() string }
		if errors.As(err, &h) {
			hint = h.Hint()
		}
		writeError(w, http.StatusBadGateway, "DRAFT_FAILED", err.Error(), hint)
		return
	}
	targetID := strings.TrimSpace(body.ExistingID)
	if targetID == "" {
		targetID = strings.TrimSpace(draft.ProfileID)
	}
	preview := s.cfg.PreviewProfileDiff(targetID, draft.YAML)
	writeJSON(w, http.StatusOK, map[string]any{
		"draft":   draft,
		"preview": preview,
	})
}

func (s *Server) handleProfilePreviewDiff(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ProfileID string `json:"profile_id"`
		RawYAML   string `json:"raw_yaml"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "请求体 JSON 格式错误", "")
		return
	}
	writeJSON(w, http.StatusOK, s.cfg.PreviewProfileDiff(body.ProfileID, body.RawYAML))
}

func (s *Server) handleSaveProfile(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		RawYAML string `json:"raw_yaml"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "请求体 JSON 格式错误", "")
		return
	}
	doc, err := s.cfg.SaveProfile(id, body.RawYAML)
	if err != nil {
		writeConfigError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, doc)
}

func (s *Server) handleDeleteProfile(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.cfg.DeleteProfile(id); err != nil {
		writeConfigError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": id})
}

// --- Global Rules ---

func (s *Server) handleGetRules(w http.ResponseWriter, _ *http.Request) {
	rules, raw := s.cfg.GlobalRules()
	writeJSON(w, http.StatusOK, map[string]any{
		"rules":    rules,
		"raw_yaml": raw,
	})
}

func (s *Server) handleSaveRules(w http.ResponseWriter, r *http.Request) {
	var body struct {
		RawYAML string `json:"raw_yaml"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "请求体 JSON 格式错误", "")
		return
	}
	rules, err := s.cfg.SaveGlobalRules(body.RawYAML)
	if err != nil {
		writeConfigError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"rules": rules})
}

// --- Models ---

func (s *Server) handleGetModels(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.cfg.PublicModelsView())
}

func (s *Server) handleUpdateSlots(w http.ResponseWriter, r *http.Request) {
	var slots config.ModelSlots
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&slots); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "请求体 JSON 格式错误", "")
		return
	}
	view, err := s.cfg.UpdateSlots(slots)
	if err != nil {
		writeConfigError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleUpdateProvider(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var patch config.ProviderPatch
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&patch); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "请求体 JSON 格式错误", "")
		return
	}
	view, err := s.cfg.UpdateProvider(id, patch)
	if err != nil {
		writeConfigError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handlePingProvider(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	res, err := s.router.PingProvider(r.Context(), id)
	if err != nil {
		writeConfigError(w, err)
		return
	}
	res.Message = store.RedactSecrets(res.Message)
	res.Hint = store.RedactSecrets(res.Hint)
	writeJSON(w, http.StatusOK, res)
}

// --- Audits ---

func (s *Server) handleListAudits(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"runs": s.store.ListRuns(),
	})
}

type auditCreatePayload struct {
	SnapshotID       string   `json:"snapshot_id"`
	Title            string   `json:"title"`
	URL              string   `json:"url"`
	Platform         string   `json:"platform"`
	CategoryHint     string   `json:"category_hint"`
	SelectedSKU      string   `json:"selected_sku"`
	QuoteStage       string   `json:"quote_stage"`
	ChannelEntry     string   `json:"channel_entry"`
	PriceText        string   `json:"price_text"`
	PromoTexts       []string `json:"promo_texts"`
	AttributesText   string   `json:"attributes_text"`
	ServiceTags      []string `json:"service_tags"`
	UserNote         string   `json:"user_note"`
	ProfileID        string   `json:"profile_id"`
	ProviderOverride string   `json:"provider_override"`
	SkipBuyerNote    bool     `json:"skip_buyer_note"`
	Source           string   `json:"source"`
	Images           []struct {
		Name       string `json:"name"`
		Role       string `json:"role"`
		DataBase64 string `json:"data_base64"`
	} `json:"images"`
}

func (s *Server) handleCreateAudit(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxUploadBytes)

	idemKey := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if idemKey != "" {
		if existing, ok := s.store.FindRecentByIdempotency(idemKey, 60*time.Second); ok {
			writeJSON(w, http.StatusOK, map[string]any{
				"run":          existing,
				"deduplicated": true,
			})
			return
		}
	}

	payload, rawImgs, err := parseAuditRequest(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST", err.Error(), "支持 multipart/form-data 上传截图或 application/json Base64 投喂。")
		return
	}
	if strings.TrimSpace(payload.Title) == "" && len(rawImgs) == 0 && strings.TrimSpace(payload.AttributesText) == "" {
		writeError(w, http.StatusBadRequest, "EMPTY_AUDIT", "请至少提供商品标题、规格文案或 1 张商品详情/截图", "")
		return
	}
	if strings.TrimSpace(payload.Title) == "" {
		payload.Title = fmt.Sprintf("截图待识别商品 (%s)", time.Now().Format("15:04"))
	}

	var profileDoc config.ProfileDocument
	if strings.TrimSpace(payload.ProfileID) != "" {
		doc, err := s.cfg.GetProfile(strings.TrimSpace(payload.ProfileID))
		if err != nil {
			writeConfigError(w, err)
			return
		}
		profileDoc = doc
	} else {
		profileDoc = s.cfg.ActiveProfile()
	}

	now := time.Now()
	runID := store.NewID("aud")
	source := defaultStr(payload.Source, "web")
	input := store.RawInputSnapshot{
		SnapshotID:     strings.TrimSpace(payload.SnapshotID),
		Title:          strings.TrimSpace(payload.Title),
		URL:            strings.TrimSpace(payload.URL),
		Platform:       strings.TrimSpace(payload.Platform),
		CategoryHint:   strings.TrimSpace(payload.CategoryHint),
		SelectedSKU:    strings.TrimSpace(payload.SelectedSKU),
		QuoteStage:     strings.TrimSpace(payload.QuoteStage),
		ChannelEntry:   strings.TrimSpace(payload.ChannelEntry),
		PriceText:      strings.TrimSpace(payload.PriceText),
		PromoTexts:     cleanStrings(payload.PromoTexts),
		AttributesText: strings.TrimSpace(payload.AttributesText),
		ServiceTags:    cleanStrings(payload.ServiceTags),
		UserNote:       strings.TrimSpace(payload.UserNote),
	}

	initial := store.AuditRun{
		ID:             runID,
		Status:         store.StatusQueued,
		ProfileID:      profileDoc.Profile.ProfileMeta.ID,
		ProfileName:    profileDoc.Profile.ProfileMeta.DisplayName,
		Source:         source,
		IdempotencyKey: idemKey,
		CreatedAt:      now,
		UpdatedAt:      now,
		Input:          input,
		Slices:         []imgproc.ProcessedSlice{},
		Stages: []store.StageEvent{{
			Stage:   store.StatusQueued,
			Message: fmt.Sprintf("任务已入队 · 目标成员「%s」· 待处理图片 %d 张", profileDoc.Profile.ProfileMeta.DisplayName, len(rawImgs)),
			At:      now,
		}},
	}

	started, err := s.jobs.Start(initial, func(ctx context.Context, rep *jobs.Reporter) error {
		return s.runAuditPipeline(ctx, rep, runID, rawImgs, nil, input, profileDoc.Profile, payload.ProviderOverride, payload.SkipBuyerNote)
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "START_FAILED", err.Error(), "")
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"run": started})
}

func (s *Server) handleGetAudit(w http.ResponseWriter, r *http.Request) {
	run, err := s.store.GetRun(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "审计记录不存在", "")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"run": run})
}

func (s *Server) handleStreamAudit(w http.ResponseWriter, r *http.Request) {
	runID := r.PathValue("id")
	ch, unsub, err := s.jobs.Subscribe(runID)
	if err != nil {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "审计记录不存在", "")
		return
	}
	defer unsub()

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "NO_STREAM", "当前连接不支持 SSE 流式推送", "")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-heartbeat.C:
			_, _ = fmt.Fprint(w, ": heartbeat\n\n")
			flusher.Flush()
		case ev := <-ch:
			data, merr := json.Marshal(ev)
			if merr != nil {
				continue
			}
			_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.Type, data)
			flusher.Flush()
			if ev.Run.Status.IsTerminal() {
				return
			}
		}
	}
}

func (s *Server) handleAbortAudit(w http.ResponseWriter, r *http.Request) {
	run, err := s.jobs.Abort(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "审计记录不存在", "")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"run": run})
}

func (s *Server) handleReaudit(w http.ResponseWriter, r *http.Request) {
	s.editMu.Lock()
	defer s.editMu.Unlock()
	r.Body = http.MaxBytesReader(w, r.Body, maxUploadBytes)
	runID := r.PathValue("id")
	existing, err := s.store.GetRun(runID)
	if err != nil {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "审计记录不存在", "")
		return
	}
	if !existing.Status.IsTerminal() {
		writeError(w, http.StatusConflict, "RUN_ACTIVE", "该任务正在执行中，请等待完成或先点击停止", "")
		return
	}

	var (
		profileID        string
		evalAllProfiles  bool
		providerOverride string
		reextract        bool
		skipBuyerNote    bool
		extraNote        string
		rawImgs          []imgproc.RawImage
	)
	ct := r.Header.Get("Content-Type")
	if strings.HasPrefix(ct, "multipart/form-data") {
		if err := r.ParseMultipartForm(maxUploadBytes); err != nil {
			writeError(w, http.StatusBadRequest, "BAD_MULTIPART", "解析上传表单失败: "+err.Error(), "")
			return
		}
		profileID = strings.TrimSpace(r.FormValue("profile_id"))
		evalAllProfiles = r.FormValue("evaluate_all_profiles") == "true"
		providerOverride = strings.TrimSpace(r.FormValue("provider_override"))
		reextract = r.FormValue("reextract") == "true" || r.FormValue("reextract") == "1"
		skipBuyerNote = r.FormValue("skip_buyer_note") == "true"
		extraNote = strings.TrimSpace(r.FormValue("user_note"))
		rawImgs, err = readMultipartImages(r)
		if err != nil {
			writeError(w, http.StatusBadRequest, "BAD_IMAGE", err.Error(), "")
			return
		}
	} else if r.ContentLength > 0 {
		var body struct {
			ProfileID           string `json:"profile_id"`
			EvaluateAllProfiles bool   `json:"evaluate_all_profiles"`
			ProviderOverride    string `json:"provider_override"`
			Reextract           bool   `json:"reextract"`
			SkipBuyerNote       bool   `json:"skip_buyer_note"`
			UserNote            string `json:"user_note"`
			Images              []struct {
				Name       string `json:"name"`
				Role       string `json:"role"`
				DataBase64 string `json:"data_base64"`
			} `json:"images"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
			writeError(w, http.StatusBadRequest, "BAD_JSON", "请求体 JSON 格式错误", "")
			return
		}
		profileID = strings.TrimSpace(body.ProfileID)
		evalAllProfiles = body.EvaluateAllProfiles
		providerOverride = strings.TrimSpace(body.ProviderOverride)
		reextract = body.Reextract
		skipBuyerNote = body.SkipBuyerNote
		extraNote = strings.TrimSpace(body.UserNote)
		for _, im := range body.Images {
			if b, derr := decodeDataBase64(im.DataBase64); derr == nil && len(b) > 0 {
				rawImgs = append(rawImgs, imgproc.RawImage{
					Name: im.Name,
					Role: imgproc.NormalizeRole(im.Role),
					Data: b,
				})
			}
		}
	}

	var profileDoc config.ProfileDocument
	if profileID != "" {
		doc, err := s.cfg.GetProfile(profileID)
		if err != nil {
			writeConfigError(w, err)
			return
		}
		profileDoc = doc
	} else {
		doc, err := s.cfg.GetProfile(existing.ProfileID)
		if err != nil {
			profileDoc = s.cfg.ActiveProfile()
		} else {
			profileDoc = doc
		}
	}

	// Fast path: zero-cost deterministic re-evaluation preserving ALL prior member reports!
	if len(rawImgs) == 0 && !reextract && existing.Extracted != nil && existing.Status == store.StatusCompleted {
		rules, _ := s.cfg.GlobalRules()
		reports := make(map[string]engine.AuditReport)
		for id, rep := range existing.MemberReports {
			reports[id] = rep
		}
		existing.MemberReports = reports
		// Preserve legacy primary report under its original member key if not yet indexed.
		if existing.Report != nil && existing.ProfileID != "" {
			if _, has := existing.MemberReports[existing.ProfileID]; !has {
				existing.MemberReports[existing.ProfileID] = *existing.Report
			}
		}

		if evalAllProfiles {
			allProfs := s.cfg.ListProfiles()
			for _, doc := range allProfs {
				rep := engine.Evaluate(*existing.Extracted, rules, doc.Profile)
				existing.MemberReports[doc.Profile.ProfileMeta.ID] = rep
			}
			activeRep := existing.MemberReports[profileDoc.Profile.ProfileMeta.ID]
			existing.ProfileID = profileDoc.Profile.ProfileMeta.ID
			existing.ProfileName = profileDoc.Profile.ProfileMeta.DisplayName
			existing.Report = &activeRep
			existing.Stages = append(existing.Stages, store.StageEvent{
				Stage:   store.StatusCompleted,
				Message: fmt.Sprintf("已复用同一份证据为全部 %d 位家人并行判定（零 Token 消耗）", len(allProfs)),
				At:      time.Now(),
			})
		} else {
			report := engine.Evaluate(*existing.Extracted, rules, profileDoc.Profile)
			existing.MemberReports[profileDoc.Profile.ProfileMeta.ID] = report
			existing.ProfileID = profileDoc.Profile.ProfileMeta.ID
			existing.ProfileName = profileDoc.Profile.ProfileMeta.DisplayName
			existing.Report = &report
			existing.Stages = append(existing.Stages, store.StageEvent{
				Stage:   store.StatusCompleted,
				Message: fmt.Sprintf("已为「%s」追加判定 · %s（保留其他家人结果 · 零 Token）", profileDoc.Profile.ProfileMeta.DisplayName, report.Verdict),
				At:      time.Now(),
			})
		}
		if err := s.store.SaveRun(existing); err != nil {
			writeError(w, http.StatusInternalServerError, "SAVE_FAILED", err.Error(), "")
			return
		}
		existing, _ = s.store.GetRun(existing.ID)
		writeJSON(w, http.StatusOK, map[string]any{"run": existing, "instant": true})
		return
	}

	// Full async re-extraction (with optional supplemental screenshots appended).
	if extraNote != "" {
		if existing.Input.UserNote != "" {
			existing.Input.UserNote += "\n" + extraNote
		} else {
			existing.Input.UserNote = extraNote
		}
	}
	existing.MemberReports = nil
	existing.Report = nil
	existing.Status = store.StatusQueued
	existing.ProfileID = profileDoc.Profile.ProfileMeta.ID
	existing.ProfileName = profileDoc.Profile.ProfileMeta.DisplayName
	existing.Error = ""
	existing.ErrorHint = ""
	existing.Stages = append(existing.Stages, store.StageEvent{
		Stage:   store.StatusQueued,
		Message: fmt.Sprintf("重新审计入队 · 新增补图 %d 张 · 目标成员「%s」", len(rawImgs), profileDoc.Profile.ProfileMeta.DisplayName),
		At:      time.Now(),
	})

	started, err := s.jobs.Start(existing, func(ctx context.Context, rep *jobs.Reporter) error {
		return s.runAuditPipeline(ctx, rep, existing.ID, rawImgs, existing.Slices, existing.Input, profileDoc.Profile, providerOverride, skipBuyerNote)
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "START_FAILED", err.Error(), "")
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"run": started, "instant": false})
}

func (s *Server) handlePatchAudit(w http.ResponseWriter, r *http.Request) {
	s.editMu.Lock()
	defer s.editMu.Unlock()
	run, err := s.store.GetRun(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "审计记录不存在", "")
		return
	}
	if !run.Status.IsTerminal() {
		writeError(w, 409, "RUN_ACTIVE", "请等这件商品看完后再选入对比", "")
		return
	}
	var body struct {
		Pinned *bool `json:"pinned"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "请求体 JSON 格式错误", "")
		return
	}
	if body.Pinned != nil {
		run.Pinned = *body.Pinned
	}
	if err := s.store.SaveRun(run); err != nil {
		writeError(w, http.StatusInternalServerError, "SAVE_FAILED", err.Error(), "")
		return
	}
	run, _ = s.store.GetRun(run.ID)
	writeJSON(w, http.StatusOK, map[string]any{"run": run})
}

func (s *Server) handleDeleteAudit(w http.ResponseWriter, r *http.Request) {
	s.editMu.Lock()
	defer s.editMu.Unlock()
	id := r.PathValue("id")
	_, _ = s.jobs.Abort(id)
	if err := s.store.DeleteRun(id); err != nil {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "审计记录不存在", "")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": id})
}

func (s *Server) handleServeSlice(w http.ResponseWriter, r *http.Request) {
	full, err := s.store.SlicePath(r.PathValue("id"), r.PathValue("filename"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "private, max-age=3600")
	w.Header().Set("Content-Type", "image/jpeg")
	http.ServeFile(w, r, full)
}

// --- Traces ---

func (s *Server) handleListTraces(w http.ResponseWriter, r *http.Request) {
	runID := strings.TrimSpace(r.URL.Query().Get("run_id"))
	limit := 40
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			limit = n
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"traces": s.store.ListTraces(runID, limit),
	})
}

// --- Helpers ---

func parseAuditRequest(r *http.Request) (auditCreatePayload, []imgproc.RawImage, error) {
	ct := r.Header.Get("Content-Type")
	if strings.HasPrefix(ct, "multipart/form-data") {
		if err := r.ParseMultipartForm(maxUploadBytes); err != nil {
			return auditCreatePayload{}, nil, fmt.Errorf("解析 multipart 表单失败: %w", err)
		}
		var p auditCreatePayload
		if meta := strings.TrimSpace(r.FormValue("meta")); meta != "" {
			if err := json.Unmarshal([]byte(meta), &p); err != nil {
				return auditCreatePayload{}, nil, fmt.Errorf("meta JSON 格式错误: %w", err)
			}
		}
		if v := r.FormValue("title"); v != "" {
			p.Title = v
		}
		if v := r.FormValue("url"); v != "" {
			p.URL = v
		}
		if v := r.FormValue("platform"); v != "" {
			p.Platform = v
		}
		if v := r.FormValue("category_hint"); v != "" {
			p.CategoryHint = v
		}
		if v := r.FormValue("snapshot_id"); v != "" {
			p.SnapshotID = v
		}
		if v := r.FormValue("selected_sku"); v != "" {
			p.SelectedSKU = v
		}
		if v := r.FormValue("quote_stage"); v != "" {
			p.QuoteStage = v
		}
		if v := r.FormValue("channel_entry"); v != "" {
			p.ChannelEntry = v
		}
		if v := r.FormValue("price_text"); v != "" {
			p.PriceText = v
		}
		if v := r.FormValue("attributes_text"); v != "" {
			p.AttributesText = v
		}
		if v := r.FormValue("user_note"); v != "" {
			p.UserNote = v
		}
		if v := r.FormValue("profile_id"); v != "" {
			p.ProfileID = v
		}
		if v := r.FormValue("provider_override"); v != "" {
			p.ProviderOverride = v
		}
		if v := r.FormValue("source"); v != "" {
			p.Source = v
		}
		if r.FormValue("skip_buyer_note") == "true" {
			p.SkipBuyerNote = true
		}
		if v := strings.TrimSpace(r.FormValue("promo_texts")); v != "" {
			if strings.HasPrefix(v, "[") {
				_ = json.Unmarshal([]byte(v), &p.PromoTexts)
			} else {
				p.PromoTexts = strings.Split(v, "\n")
			}
		}
		if v := strings.TrimSpace(r.FormValue("service_tags")); v != "" {
			if strings.HasPrefix(v, "[") {
				_ = json.Unmarshal([]byte(v), &p.ServiceTags)
			} else {
				p.ServiceTags = strings.Split(v, ",")
			}
		}
		imgs, err := readMultipartImages(r)
		return p, imgs, err
	}

	var p auditCreatePayload
	if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
		return auditCreatePayload{}, nil, fmt.Errorf("JSON 解析失败: %w", err)
	}
	var imgs []imgproc.RawImage
	for i, im := range p.Images {
		b, err := decodeDataBase64(im.DataBase64)
		if err != nil || len(b) == 0 {
			continue
		}
		name := im.Name
		if name == "" {
			name = fmt.Sprintf("capture_%02d.jpg", i+1)
		}
		imgs = append(imgs, imgproc.RawImage{
			Name: name,
			Role: imgproc.NormalizeRole(im.Role),
			Data: b,
		})
	}
	return p, imgs, nil
}

func readMultipartImages(r *http.Request) ([]imgproc.RawImage, error) {
	if r.MultipartForm == nil {
		return nil, nil
	}
	var roles []string
	if rawRoles := strings.TrimSpace(r.FormValue("image_roles")); rawRoles != "" {
		_ = json.Unmarshal([]byte(rawRoles), &roles)
	}
	var out []imgproc.RawImage
	idx := 0
	for _, field := range []string{"images", "image", "files"} {
		for _, fh := range r.MultipartForm.File[field] {
			f, err := fh.Open()
			if err != nil {
				return nil, fmt.Errorf("打开上传图片 %s 失败: %w", fh.Filename, err)
			}
			b, rerr := io.ReadAll(io.LimitReader(f, 32<<20))
			_ = f.Close()
			if rerr != nil {
				return nil, fmt.Errorf("读取上传图片 %s 失败: %w", fh.Filename, rerr)
			}
			var role imgproc.ImageRole
			if idx < len(roles) && strings.TrimSpace(roles[idx]) != "" {
				role = imgproc.NormalizeRole(roles[idx])
			}
			out = append(out, imgproc.RawImage{Name: fh.Filename, Role: role, Data: b})
			idx++
		}
	}
	return out, nil
}

func decodeDataBase64(raw string) ([]byte, error) {
	s := strings.TrimSpace(raw)
	if idx := strings.Index(s, ";base64,"); idx >= 0 {
		s = s[idx+len(";base64,"):]
	}
	return base64.StdEncoding.DecodeString(s)
}

func cleanStrings(in []string) []string {
	var out []string
	for _, s := range in {
		s = strings.TrimSpace(s)
		if s != "" {
			out = append(out, s)
		}
	}
	return out
}
