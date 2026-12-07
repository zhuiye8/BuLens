package discovery

import (
	"context"
	"time"
)

// SourceStatus describes one registered discovery plugin (ready or awaiting M3 credentials).
type SourceStatus struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Platforms   []string `json:"platforms"`
	Kind        string   `json:"kind"` // browser_scan | affiliate_api | mcp
	Configured  bool     `json:"configured"`
	StatusHint  string   `json:"status_hint"`
	EnvVars     []string `json:"env_vars,omitempty"`
	RiskWarning string   `json:"risk_warning,omitempty"`
}

// SearchRequest is the normalized query passed to any DiscoverySource plugin (used by M3 affiliate/MCP drivers).
type SearchRequest struct {
	Query          string `json:"query"`
	Platform       string `json:"platform,omitempty"`
	BudgetMinCents int64  `json:"budget_min_cents,omitempty"`
	BudgetMaxCents int64  `json:"budget_max_cents,omitempty"`
	Limit          int    `json:"limit,omitempty"`
}

// DiscoverySource is the unified pluggable source interface shared by M2 (page scan) and M3 (affiliate APIs / MCP).
type DiscoverySource interface {
	Status() SourceStatus
	Search(ctx context.Context, req SearchRequest) ([]CandidateItem, error)
}

// PlanChecklistItem is an AI-generated category-specific pitfall check before deep audit.
type PlanChecklistItem struct {
	Item   string `json:"item"`
	Why    string `json:"why"`
	Target string `json:"target,omitempty"`
}

// PlannedQuery represents one anti-trick search query generated for a user's shopping need.
type PlannedQuery struct {
	Query     string       `json:"query"`
	Angle     string       `json:"angle"`
	Platforms []string     `json:"platforms"`
	FilterTip string       `json:"filter_tip,omitempty"`
	Links     []SearchLink `json:"links,omitempty"`
}

// SearchLink is a direct user-clickable search URL for one platform (zero background scraping).
type SearchLink struct {
	Platform  string `json:"platform"`
	Label     string `json:"label"`
	URL       string `json:"url"`
	CopyOnly  bool   `json:"copy_only,omitempty"`
	Hint      string `json:"hint,omitempty"`
}

// Plan is the structured output of Stage 1 AI need decomposition.
type Plan struct {
	IntentSummary string              `json:"intent_summary"`
	Category      string              `json:"category"`
	CategoryLabel string              `json:"category_label,omitempty"`
	Subcategory   string              `json:"subcategory,omitempty"`
	BudgetMinYuan *float64            `json:"budget_min_yuan,omitempty"`
	BudgetMaxYuan *float64            `json:"budget_max_yuan,omitempty"`
	MustHave      []string            `json:"must_have"`
	AvoidKeywords []string            `json:"avoid_keywords"`
	Checklist     []PlanChecklistItem `json:"checklist"`
	Queries       []PlannedQuery      `json:"queries"`
}

// CandidateItem is one raw product listing collected from a search page, manual paste, or affiliate API.
type CandidateItem struct {
	ID                  string   `json:"id"`
	Source              string   `json:"source"` // page_scan | manual_paste | pdd_ddk | jd_union | tb_alimama | mcp
	Platform            string   `json:"platform"`
	Title               string   `json:"title"`
	URL                 string   `json:"url,omitempty"`
	ImageURL            string   `json:"image_url,omitempty"`
	ShopName            string   `json:"shop_name,omitempty"`
	PriceText           string   `json:"price_text,omitempty"`
	PriceCents          int64    `json:"price_cents"`
	CouponCents         int64    `json:"coupon_cents,omitempty"`
	CouponText          string   `json:"coupon_text,omitempty"`
	NetEstimateCents    int64    `json:"net_estimate_cents,omitempty"`
	NetEstimateText     string   `json:"net_estimate_text,omitempty"`
	RebateEstimateCents int64    `json:"rebate_estimate_cents,omitempty"`
	RebateEstimateText  string   `json:"rebate_estimate_text,omitempty"`
	SelfPurchaseRisk    bool     `json:"self_purchase_risk,omitempty"`
	SalesText           string   `json:"sales_text,omitempty"`
	Tags                []string `json:"tags,omitempty"`
	ChannelEntry        string   `json:"channel_entry,omitempty"`
	AccountID           string   `json:"account_id,omitempty"`
	AccountLabel        string   `json:"account_label,omitempty"`
}

// RankedCandidate pairs a CandidateItem with deterministic rule triage + optional AI rerank note.
type RankedCandidate struct {
	Candidate    CandidateItem `json:"candidate"`
	Status       string        `json:"status"` // shortlist | maybe | filtered
	Score        int           `json:"score"`
	Reasons      []string      `json:"reasons"`
	RiskNote     string        `json:"risk_note,omitempty"`
	MatchedMust  []string      `json:"matched_must,omitempty"`
	MatchedAvoid []string      `json:"matched_avoid,omitempty"`
	AIReranked   bool          `json:"ai_reranked,omitempty"`
	LinkedRunID  string        `json:"linked_run_id,omitempty"`
}

// TriageAdjustment is the optional lightweight LLM rerank output for one candidate.
type TriageAdjustment struct {
	ID          string `json:"id"`
	Verdict     string `json:"verdict"` // pick | maybe | skip
	ScoreAdjust int    `json:"score_adjust"`
	Reason      string `json:"reason"`
	RiskNote    string `json:"risk_note,omitempty"`
}

// TriageBatchResult holds Stage-2 lightweight LLM rerank adjustments.
type TriageBatchResult struct {
	Summary string             `json:"summary"`
	Items   []TriageAdjustment `json:"items"`
	TraceID string             `json:"-"`
}

// Session persists one end-to-end "帮我找" shopping discovery workflow locally.
type Session struct {
	ID            string            `json:"id"`
	Prompt        string            `json:"prompt"`
	ProfileID     string            `json:"profile_id"`
	ProfileName   string            `json:"profile_name"`
	Platforms     []string          `json:"platforms"`
	Plan          Plan              `json:"plan"`
	ProviderUsed  string            `json:"provider_used,omitempty"`
	ModelUsed     string            `json:"model_used,omitempty"`
	TraceIDs      []string          `json:"trace_ids,omitempty"`
	TriageSummary string            `json:"triage_summary,omitempty"`
	Candidates    []CandidateItem   `json:"candidates"`
	Ranked        []RankedCandidate `json:"ranked"`
	CreatedAt     time.Time         `json:"created_at"`
	UpdatedAt     time.Time         `json:"updated_at"`
}

// DefaultRegistryStatuses returns all discovery sources (M2 active page scanner + M3 affiliate/MCP slots).
func DefaultRegistryStatuses() []SourceStatus {
	return []SourceStatus{
		{
			ID:         "page_scan",
			Name:       "浏览器侧栏扫页（只读单页）",
			Platforms:  []string{"taobao", "tmall", "jd", "pdd"},
			Kind:       "browser_scan",
			Configured: true,
			StatusHint: "已就绪 · 零配置、全网店铺覆盖、天然反映当前登录账号价格",
		},
		{
			ID:          "pdd_ddk",
			Name:        "多多进宝（拼多多联盟）",
			Platforms:   []string{"pdd"},
			Kind:        "affiliate_api",
			Configured:  false,
			EnvVars:     []string{"PDD_DDK_CLIENT_ID", "PDD_DDK_CLIENT_SECRET", "PDD_DDK_PID"},
			StatusHint:  "预留 M3 接口 · 个人推手免备案，接入后可自动搜品与查隐藏券",
			RiskWarning: "拼多多严打自买自推返利，返利仅作参考提示，慎勿同设备多号刷佣。",
		},
		{
			ID:         "jd_union",
			Name:       "京东联盟（京粉）",
			Platforms:  []string{"jd"},
			Kind:       "affiliate_api",
			Configured: false,
			EnvVars:    []string{"JD_UNION_APP_KEY", "JD_UNION_APP_SECRET", "JD_UNION_SITE_ID"},
			StatusHint: "预留 M3 接口 · union.jd.com 个人实名可申请",
		},
		{
			ID:         "tb_alimama",
			Name:       "淘宝联盟（阿里妈妈）",
			Platforms:  []string{"taobao", "tmall"},
			Kind:       "affiliate_api",
			Configured: false,
			EnvVars:    []string{"TB_ALIMAMA_APP_KEY", "TB_ALIMAMA_APP_SECRET", "TB_ALIMAMA_ADZONE_ID"},
			StatusHint: "预留 M3 接口 · 个人申请 AppKey 需完成媒体备案",
		},
		{
			ID:         "affiliate_mcp",
			Name:       "外部电商 MCP 桥接（taoke-mcp 等）",
			Platforms:  []string{"taobao", "tmall", "jd", "pdd"},
			Kind:       "mcp",
			Configured: false,
			EnvVars:    []string{"BUYLENS_COMMERCE_MCP_CMD"},
			StatusHint: "预留 M3 接口 · 可直接复用开源电商联盟 MCP Server",
		},
	}
}
