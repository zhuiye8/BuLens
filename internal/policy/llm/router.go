package llm

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"buylens/internal/mechanism/config"
	"buylens/internal/mechanism/engine"
	"buylens/internal/mechanism/imgproc"
	"buylens/internal/mechanism/store"
	"buylens/internal/policy/prompts"
	"buylens/internal/policy/schemas"
)

// Router dispatches vision_extract, text_audit, and profile_edit calls according to config/models.yaml,
// validates structured JSON outputs with 1-shot self-repair, and appends full redacted Traces.
type Router struct {
	cfg   *config.Manager
	store *store.Store
}

func NewRouter(cfg *config.Manager, st *store.Store) *Router {
	return &Router{cfg: cfg, store: st}
}

func (r *Router) buildProvider(res config.ResolvedProvider) (Provider, error) {
	switch res.Config.Driver {
	case "openai_compat":
		return NewOpenAICompat(res), nil
	case "cli_agy", "cli_codex":
		return NewCLIHarness(res), nil
	case "mock":
		return NewMock(), nil
	default:
		return nil, fmt.Errorf("未知 provider driver: %s", res.Config.Driver)
	}
}

func (r *Router) PingProvider(ctx context.Context, providerID string) (PingResult, error) {
	res, err := r.cfg.ResolveProvider(providerID)
	if err != nil {
		return PingResult{}, err
	}
	prov, err := r.buildProvider(res)
	if err != nil {
		return PingResult{}, err
	}
	return prov.Ping(ctx), nil
}

type ExtractResult struct {
	Product    engine.ExtractedProduct
	ProviderID string
	Model      string
	TraceID    string
}

func (r *Router) ExtractProduct(
	ctx context.Context,
	runID string,
	input store.RawInputSnapshot,
	slices []imgproc.ProcessedSlice,
	sliceDir string,
	providerOverride string,
) (ExtractResult, error) {
	modelsCfg := r.cfg.ModelsConfig()
	providerID := modelsCfg.Slots.VisionExtract
	if strings.TrimSpace(providerOverride) != "" {
		providerID = strings.TrimSpace(providerOverride)
	}
	res, err := r.cfg.ResolveProvider(providerID)
	if err != nil {
		return ExtractResult{}, err
	}
	if len(slices) > 0 && !res.Config.SupportsVision {
		return ExtractResult{}, WithHint(
			fmt.Errorf("视觉抽取槽位绑定了纯文本 Provider %q (%s)", res.ID, res.Model),
			"请在「模型与扩展」中将 vision_extract 切换为支持视觉的模型（如 qwen4-max / deepseek-v4.1-flash / deepseek-flash / cli_codex / cli_agy）。",
		)
	}

	var imgs []ImageInput
	for _, s := range slices {
		imgs = append(imgs, ImageInput{
			Index:    s.Index,
			Filename: s.Filename,
			Path:     s.Path,
			MimeType: "image/jpeg",
		})
	}

	userText := formatProductUserPrompt(input, slices)
	req := GenerateRequest{
		RunID:        runID,
		Slot:         "vision_extract",
		SystemPrompt: prompts.ExtractSystem,
		SchemaName:   "extracted_product",
		SchemaJSON:   schemas.ExtractedProduct,
		UserText:     userText,
		Images:       imgs,
		SliceDir:     sliceDir,
	}

	var extracted engine.ExtractedProduct
	modelUsed, traceID, err := r.callAndParseJSON(ctx, res, req, &extracted)
	if err != nil {
		return ExtractResult{}, err
	}

	// Preserve authoritative title/url/platform from user input if omitted by extractor.
	if strings.TrimSpace(extracted.Title) == "" {
		extracted.Title = strings.TrimSpace(input.Title)
	}
	if strings.TrimSpace(extracted.URL) == "" {
		extracted.URL = strings.TrimSpace(input.URL)
	}
	if strings.TrimSpace(extracted.Platform) == "" {
		extracted.Platform = strings.TrimSpace(input.Platform)
	}
	if strings.TrimSpace(extracted.Category) == "" && strings.TrimSpace(input.CategoryHint) != "" {
		extracted.Category = strings.TrimSpace(input.CategoryHint)
	}
	if strings.TrimSpace(extracted.ColorOrSKU) == "" && strings.TrimSpace(input.SelectedSKU) != "" {
		extracted.ColorOrSKU = strings.TrimSpace(input.SelectedSKU)
	}
	if strings.TrimSpace(extracted.ChannelEntry) == "" && strings.TrimSpace(input.ChannelEntry) != "" {
		extracted.ChannelEntry = strings.TrimSpace(input.ChannelEntry)
	}
	if extracted.Pricing.QuoteStage == "" && strings.TrimSpace(input.QuoteStage) != "" {
		extracted.Pricing.QuoteStage = engine.QuoteStage(strings.TrimSpace(input.QuoteStage))
	}

	return ExtractResult{
		Product:    extracted,
		ProviderID: res.ID,
		Model:      modelUsed,
		TraceID:    traceID,
	}, nil
}

type BuyerNoteResult struct {
	BuyerNote      string `json:"buyer_note"`
	StyleMatchNote string `json:"style_match_note"`
	TraceID        string `json:"-"`
}

func (r *Router) SynthesizeBuyerNote(
	ctx context.Context,
	runID string,
	report engine.AuditReport,
	profile config.Profile,
	providerOverride string,
) (BuyerNoteResult, error) {
	modelsCfg := r.cfg.ModelsConfig()
	providerID := modelsCfg.Slots.TextAudit
	if strings.TrimSpace(providerOverride) != "" {
		providerID = strings.TrimSpace(providerOverride)
	}
	res, err := r.cfg.ResolveProvider(providerID)
	if err != nil {
		return BuyerNoteResult{}, err
	}

	payload := map[string]any{
		"audit_report": report,
		"demographics": profile.Demographics,
	}
	if len(profile.HouseholdNotes) > 0 {
		payload["household_notes"] = profile.HouseholdNotes
	}
	if report.IsApparel && profile.ProfileMeta.ID != "household" && profile.ProfileMeta.Kind != "household" {
		payload["style_constraints"] = profile.StyleConstraints
	}
	b, _ := json.MarshalIndent(payload, "", "  ")
	req := GenerateRequest{
		RunID:        runID,
		Slot:         "text_audit",
		SystemPrompt: prompts.BuyerNoteSystem,
		SchemaName:   "buyer_note",
		SchemaJSON:   schemas.BuyerNote,
		UserText:     "请基于以下已算好的审计报告输出精炼日常中文 JSON 建议（非服饰商品 style_match_note 必须为空字符串）：\n" + string(b),
	}

	var out BuyerNoteResult
	_, traceID, err := r.callAndParseJSON(ctx, res, req, &out)
	if err != nil {
		return BuyerNoteResult{}, err
	}
	out.TraceID = traceID
	return out, nil
}

type ProfileDraftResult struct {
	ProfileID   string `json:"profile_id"`
	DisplayName string `json:"display_name"`
	Summary     string `json:"summary"`
	YAML        string `json:"yaml"`
	ProviderID  string `json:"provider_id"`
	Model       string `json:"model"`
	TraceID     string `json:"trace_id"`
}

func (r *Router) DraftProfileFromNL(
	ctx context.Context,
	instruction string,
	existingID string,
	providerOverride string,
) (ProfileDraftResult, error) {
	modelsCfg := r.cfg.ModelsConfig()
	providerID := modelsCfg.Slots.ProfileEdit
	if strings.TrimSpace(providerOverride) != "" {
		providerID = strings.TrimSpace(providerOverride)
	}
	res, err := r.cfg.ResolveProvider(providerID)
	if err != nil {
		return ProfileDraftResult{}, err
	}

	var b strings.Builder
	b.WriteString("### 参考 Schema 模板 (`config/profiles/_template.yaml`)\n```yaml\n")
	b.WriteString(strings.TrimSpace(r.cfg.TemplateYAML()))
	b.WriteString("\n```\n\n")

	if strings.TrimSpace(existingID) != "" {
		if doc, err := r.cfg.GetProfile(existingID); err == nil {
			fmt.Fprintf(&b, "### 待修改的已有档案 (`config/profiles/%s.yaml`，请保留未提及的原有规则)\n```yaml\n%s\n```\n\n",
				existingID, strings.TrimSpace(doc.RawYAML))
		}
	}
	b.WriteString("### 用户自然语言需求\n")
	b.WriteString(strings.TrimSpace(instruction))

	req := GenerateRequest{
		Slot:         "profile_edit",
		SystemPrompt: prompts.ProfileEditSystem,
		SchemaName:   "profile_draft",
		SchemaJSON:   schemas.ProfileDraft,
		UserText:     b.String(),
	}

	var out ProfileDraftResult
	modelUsed, traceID, err := r.callAndParseJSON(ctx, res, req, &out)
	if err != nil {
		return ProfileDraftResult{}, err
	}
	out.YAML = stripYAMLFences(out.YAML)
	out.ProviderID = res.ID
	out.Model = modelUsed
	out.TraceID = traceID
	return out, nil
}

func (r *Router) callAndParseJSON(ctx context.Context, res config.ResolvedProvider, req GenerateRequest, dest any) (string, string, error) {
	prov, err := r.buildProvider(res)
	if err != nil {
		return "", "", err
	}
	traceID := store.NewID("trc")
	start := time.Now()
	resp, err := prov.GenerateJSON(ctx, req)
	if err != nil {
		status := "error"
		if errors.Is(err, context.Canceled) {
			status = "canceled"
		}
		_ = r.store.AppendTrace(store.TraceRecord{
			TraceID:         traceID,
			RunID:           req.RunID,
			Slot:            req.Slot,
			ProviderID:      res.ID,
			Driver:          res.Config.Driver,
			Wire:            res.Config.Wire,
			Model:           res.Model,
			ReasoningEffort: res.Config.ReasoningEffort,
			PromptVersion:   prompts.Version,
			SliceCount:      len(req.Images),
			DurationMS:      time.Since(start).Milliseconds(),
			Status:          status,
			Error:           err.Error(),
		})
		return "", traceID, err
	}

	jsonBytes, perr := ExtractJSONObject(resp.RawText)
	if perr == nil {
		perr = schemas.Decode(req.SchemaName, jsonBytes, dest)
	}

	// Single self-repair retry for malformed JSON (never retry indefinitely).
	if perr != nil && res.Config.Driver == "openai_compat" && ctx.Err() == nil {
		repairReq := GenerateRequest{
			RunID:           req.RunID,
			Slot:            req.Slot + "_repair",
			SystemPrompt:    "你是严格的 JSON 修复器。将用户提供的不合法输出修正为完全符合给定 Schema 的单个合法 JSON 对象，严禁编造新事实，仅输出 JSON。",
			SchemaName:      req.SchemaName,
			SchemaJSON:      req.SchemaJSON,
			UserText:        fmt.Sprintf("解析错误：%v\n\n原始输出：\n%s", perr, store.TruncateRunes(resp.RawText, 6000)),
			ReasoningEffort: "none",
		}
		if rresp, rerr := prov.GenerateJSON(ctx, repairReq); rerr == nil {
			if rb, rperr := ExtractJSONObject(rresp.RawText); rperr == nil {
				if uerr := schemas.Decode(req.SchemaName, rb, dest); uerr == nil {
					resp.RawText = string(rb)
					resp.InputTokens += rresp.InputTokens
					resp.OutputTokens += rresp.OutputTokens
					resp.DurationMS += rresp.DurationMS
					perr = nil
				}
			}
		}
	}

	rec := store.TraceRecord{
		TraceID:          traceID,
		RunID:            req.RunID,
		Slot:             req.Slot,
		ProviderID:       res.ID,
		Driver:           res.Config.Driver,
		Wire:             res.Config.Wire,
		Model:            defaultStr(resp.Model, res.Model),
		ReasoningEffort:  res.Config.ReasoningEffort,
		PromptVersion:    prompts.Version,
		SliceCount:       len(req.Images),
		DurationMS:       resp.DurationMS,
		InputTokens:      resp.InputTokens,
		OutputTokens:     resp.OutputTokens,
		CachedTokens:     resp.CachedTokens,
		Status:           "ok",
		ReasoningPreview: resp.ReasoningText,
		OutputPreview:    resp.RawText,
	}
	if perr != nil {
		rec.Status = "error"
		rec.Error = perr.Error()
		_ = r.store.AppendTrace(rec)
		return rec.Model, traceID, WithHint(
			fmt.Errorf("模型输出结构化 JSON 校验失败: %w", perr),
			"请重新识别，或在设置中切换识别方式。",
		)
	}
	_ = r.store.AppendTrace(rec)
	return rec.Model, traceID, nil
}

func formatProductUserPrompt(in store.RawInputSnapshot, slices []imgproc.ProcessedSlice) string {
	var b strings.Builder
	b.WriteString("请抽取以下商品的真实价格/优惠规则、水洗标/材质成分、平铺尺码表、退换货保障与护理信息：\n")
	if in.Title != "" {
		fmt.Fprintf(&b, "标题：%s\n", strings.TrimSpace(in.Title))
	}
	if in.Platform != "" {
		fmt.Fprintf(&b, "平台：%s\n", strings.TrimSpace(in.Platform))
	}
	if in.URL != "" {
		fmt.Fprintf(&b, "链接：%s\n", strings.TrimSpace(in.URL))
	}
	if in.CategoryHint != "" {
		fmt.Fprintf(&b, "品类提示：%s\n", strings.TrimSpace(in.CategoryHint))
	}
	if in.SelectedSKU != "" {
		fmt.Fprintf(&b, "当前已选 SKU/规格：%s\n", strings.TrimSpace(in.SelectedSKU))
	}
	if in.QuoteStage != "" {
		fmt.Fprintf(&b, "页面报价阶段提示：%s\n", strings.TrimSpace(in.QuoteStage))
	}
	if in.ChannelEntry != "" {
		fmt.Fprintf(&b, "页面入口/渠道：%s\n", strings.TrimSpace(in.ChannelEntry))
	}
	if in.PriceText != "" {
		fmt.Fprintf(&b, "页面价格文本：%s\n", strings.TrimSpace(in.PriceText))
	}
	if len(in.PromoTexts) > 0 {
		fmt.Fprintf(&b, "页面优惠/满减/券文案：\n- %s\n", strings.Join(in.PromoTexts, "\n- "))
	}
	if len(in.ServiceTags) > 0 {
		fmt.Fprintf(&b, "服务保障标签：%s\n", strings.Join(in.ServiceTags, " / "))
	}
	if in.AttributesText != "" {
		fmt.Fprintf(&b, "商品规格与参数文本：\n%s\n", store.TruncateRunes(strings.TrimSpace(in.AttributesText), 4000))
	}
	if in.UserNote != "" {
		fmt.Fprintf(&b, "用户补充说明：%s\n", strings.TrimSpace(in.UserNote))
	}
	fmt.Fprintf(&b, "附带详情页图片切片数：%d 张（索引 0..%d，已按框选/洗标/尺码表/优惠优先排序）。", len(slices), max(0, len(slices)-1))
	if len(slices) > 0 {
		b.WriteByte('\n')
		for _, s := range slices {
			if s.Role != "" {
				fmt.Fprintf(&b, "- slice_%02d (index=%d): role=%s source=%s (%dx%d)\n", s.Index, s.Index, s.Role, s.SourceName, s.Width, s.Height)
			}
		}
	}
	return b.String()
}

func stripYAMLFences(s string) string {
	t := strings.TrimSpace(s)
	if strings.HasPrefix(t, "```") {
		lines := strings.Split(t, "\n")
		if len(lines) >= 2 {
			lines = lines[1:]
		}
		if len(lines) > 0 && strings.HasPrefix(strings.TrimSpace(lines[len(lines)-1]), "```") {
			lines = lines[:len(lines)-1]
		}
		return strings.TrimSpace(strings.Join(lines, "\n")) + "\n"
	}
	return t + "\n"
}
