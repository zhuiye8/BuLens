package llm

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"buylens/internal/mechanism/config"
	"buylens/internal/mechanism/engine"
	"buylens/internal/policy/discovery"
	"buylens/internal/policy/prompts"
	"buylens/internal/policy/schemas"
)

type DiscoveryPlanResult struct {
	Plan       discovery.Plan
	ProviderID string
	Model      string
	TraceID    string
}

// PlanDiscovery decomposes a shopper's plain-Chinese request into anti-trick queries,
// avoid keywords, and a dynamic category-specific buyer checklist.
func (r *Router) PlanDiscovery(
	ctx context.Context,
	promptText string,
	budgetMaxYuan *float64,
	platforms []string,
	profile config.Profile,
	providerOverride string,
) (DiscoveryPlanResult, error) {
	modelsCfg := r.cfg.ModelsConfig()
	providerID := modelsCfg.Slots.TextAudit
	if strings.TrimSpace(providerOverride) != "" {
		providerID = strings.TrimSpace(providerOverride)
	}
	res, err := r.cfg.ResolveProvider(providerID)
	if err != nil {
		return DiscoveryPlanResult{}, err
	}

	var b strings.Builder
	fmt.Fprintf(&b, "购物需求：%s\n", strings.TrimSpace(promptText))
	if budgetMaxYuan != nil && *budgetMaxYuan > 0 {
		fmt.Fprintf(&b, "预算上限：%.2f 元\n", *budgetMaxYuan)
	}
	if len(platforms) > 0 {
		fmt.Fprintf(&b, "偏好平台：%s\n", strings.Join(platforms, ", "))
	}
	fmt.Fprintf(&b, "购买场景/对象：%s (%s)\n", profile.ProfileMeta.DisplayName, profile.ProfileMeta.ID)
	if len(profile.HouseholdNotes) > 0 {
		fmt.Fprintf(&b, "家庭通用备忘：%s\n", strings.Join(profile.HouseholdNotes, "；"))
	}
	if profile.ProfileMeta.ID != "household" && profile.ProfileMeta.Kind != "household" {
		if profile.Demographics.HeightCM > 0 || profile.Demographics.WeightKG > 0 || profile.Demographics.BodyType != "" {
			fmt.Fprintf(&b, "成员身形（仅当找服饰鞋包时参考）：%.0fcm / %.0fkg %s\n",
				profile.Demographics.HeightCM, profile.Demographics.WeightKG, profile.Demographics.BodyType)
		}
		if len(profile.CategoryConstraints) > 0 {
			cb, _ := json.Marshal(profile.CategoryConstraints)
			fmt.Fprintf(&b, "成员服饰约束（仅当找服饰鞋包时参考）：%s\n", string(cb))
		}
	}

	req := GenerateRequest{
		Slot:         "text_audit",
		SystemPrompt: prompts.DiscoveryPlanSystem,
		SchemaName:   "discovery_plan",
		SchemaJSON:   schemas.DiscoveryPlan,
		UserText:     b.String(),
	}
	var plan discovery.Plan
	modelUsed, traceID, err := r.callAndParseJSON(ctx, res, req, &plan)
	if err != nil {
		return DiscoveryPlanResult{}, err
	}
	if budgetMaxYuan != nil && *budgetMaxYuan > 0 && plan.BudgetMaxYuan == nil {
		v := *budgetMaxYuan
		plan.BudgetMaxYuan = &v
	}
	if plan.MustHave == nil {
		plan.MustHave = []string{}
	}
	if plan.AvoidKeywords == nil {
		plan.AvoidKeywords = []string{}
	}
	if plan.Checklist == nil {
		plan.Checklist = []discovery.PlanChecklistItem{}
	}
	discovery.BuildSearchLinks(&plan, platforms)
	return DiscoveryPlanResult{
		Plan:       plan,
		ProviderID: res.ID,
		Model:      modelUsed,
		TraceID:    traceID,
	}, nil
}

type ChecklistDraftResult struct {
	Category        string               `json:"category"`
	Subcategory     string               `json:"subcategory"`
	DomainChecks    []engine.DomainCheck `json:"domain_checks"`
	ScreenshotHints []string             `json:"screenshot_hints"`
	ProviderID      string               `json:"-"`
	Model           string               `json:"-"`
	TraceID         string               `json:"-"`
}

// GenerateDomainChecklist runs a lightweight text-only LLM call to build product-specific pitfall checks
// for any long-tail product title/bare link on demand (never hardcoding product rules).
func (r *Router) GenerateDomainChecklist(
	ctx context.Context,
	runID string,
	title string,
	platform string,
	userNote string,
	providerOverride string,
) (ChecklistDraftResult, error) {
	modelsCfg := r.cfg.ModelsConfig()
	providerID := modelsCfg.Slots.TextAudit
	if strings.TrimSpace(providerOverride) != "" {
		providerID = strings.TrimSpace(providerOverride)
	}
	res, err := r.cfg.ResolveProvider(providerID)
	if err != nil {
		return ChecklistDraftResult{}, err
	}

	var b strings.Builder
	fmt.Fprintf(&b, "商品标题：%s\n", strings.TrimSpace(title))
	if strings.TrimSpace(platform) != "" {
		fmt.Fprintf(&b, "平台：%s\n", strings.TrimSpace(platform))
	}
	if strings.TrimSpace(userNote) != "" {
		fmt.Fprintf(&b, "买家补充：%s\n", strings.TrimSpace(userNote))
	}

	req := GenerateRequest{
		RunID:        runID,
		Slot:         "text_audit",
		SystemPrompt: prompts.ChecklistSystem,
		SchemaName:   "checklist_draft",
		SchemaJSON:   schemas.ChecklistDraft,
		UserText:     b.String(),
	}
	var out ChecklistDraftResult
	modelUsed, traceID, err := r.callAndParseJSON(ctx, res, req, &out)
	if err != nil {
		return ChecklistDraftResult{}, err
	}
	out.ProviderID = res.ID
	out.Model = modelUsed
	out.TraceID = traceID
	return out, nil
}

// TriageCandidates performs optional lightweight Stage-2 text reranking on top candidates.
func (r *Router) TriageCandidates(
	ctx context.Context,
	plan discovery.Plan,
	candidates []discovery.CandidateItem,
	providerOverride string,
) (discovery.TriageBatchResult, error) {
	modelsCfg := r.cfg.ModelsConfig()
	providerID := modelsCfg.Slots.TextAudit
	if strings.TrimSpace(providerOverride) != "" {
		providerID = strings.TrimSpace(providerOverride)
	}
	res, err := r.cfg.ResolveProvider(providerID)
	if err != nil {
		return discovery.TriageBatchResult{}, err
	}

	type compactCand struct {
		ID       string   `json:"id"`
		Platform string   `json:"platform"`
		Title    string   `json:"title"`
		Price    string   `json:"price,omitempty"`
		Coupon   string   `json:"coupon,omitempty"`
		Shop     string   `json:"shop,omitempty"`
		Sales    string   `json:"sales,omitempty"`
		Tags     []string `json:"tags,omitempty"`
	}
	limit := len(candidates)
	if limit > 20 {
		limit = 20
	}
	compact := make([]compactCand, 0, limit)
	for _, c := range candidates[:limit] {
		price := c.NetEstimateText
		if price == "" {
			price = c.PriceText
		}
		compact = append(compact, compactCand{
			ID:       c.ID,
			Platform: c.Platform,
			Title:    c.Title,
			Price:    price,
			Coupon:   c.CouponText,
			Shop:     c.ShopName,
			Sales:    c.SalesText,
			Tags:     c.Tags,
		})
	}
	payload := map[string]any{
		"plan": map[string]any{
			"intent_summary":  plan.IntentSummary,
			"category":        plan.Category,
			"subcategory":     plan.Subcategory,
			"budget_min_yuan": plan.BudgetMinYuan,
			"budget_max_yuan": plan.BudgetMaxYuan,
			"must_have":       plan.MustHave,
			"avoid_keywords":  plan.AvoidKeywords,
		},
		"candidates": compact,
	}
	pb, _ := json.Marshal(payload)
	req := GenerateRequest{
		Slot:         "text_audit",
		SystemPrompt: prompts.TriageSystem,
		SchemaName:   "triage_batch",
		SchemaJSON:   schemas.TriageBatch,
		UserText:     "请粗筛以下搜索页候选商品（绝不宣称一定能买，仅挑出最值得精审的条目）：\n" + string(pb),
	}
	var out discovery.TriageBatchResult
	_, traceID, err := r.callAndParseJSON(ctx, res, req, &out)
	if err != nil {
		return discovery.TriageBatchResult{}, err
	}
	out.TraceID = traceID
	return out, nil
}
