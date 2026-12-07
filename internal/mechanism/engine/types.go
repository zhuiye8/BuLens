package engine

// Verdict represents the 5-second traffic-light decision.
type Verdict string

const (
	VerdictPass   Verdict = "PASS"
	VerdictWarn   Verdict = "WARN"
	VerdictReject Verdict = "REJECT"
)

// QuoteStage explicitly identifies how trustworthy a captured price is.
type QuoteStage string

const (
	QuoteStageDetailDisplay   QuoteStage = "detail_display"   // 商品详情展示价（预估，缺个人资格/篮子）
	QuoteStagePromoPopup      QuoteStage = "promo_popup"      // 详情页“优惠明细/到手价”弹窗
	QuoteStageCartSubtotal    QuoteStage = "cart_subtotal"    // 购物车勾选小计
	QuoteStageCheckoutPreview QuoteStage = "checkout_preview" // 结算页待付预览（最接近实付）
	QuoteStagePaidActual      QuoteStage = "paid_actual"      // 支付后订单实付金额
	QuoteStageUnknown         QuoteStage = "unknown"
)

func QuoteStageLabel(stage QuoteStage) string {
	switch stage {
	case QuoteStageDetailDisplay:
		return "详情展示价"
	case QuoteStagePromoPopup:
		return "优惠明细弹窗"
	case QuoteStageCartSubtotal:
		return "购物车勾选小计"
	case QuoteStageCheckoutPreview:
		return "结算待付预览"
	case QuoteStagePaidActual:
		return "订单实付"
	default:
		return "阶段未标注"
	}
}

// ExtractedProduct is the strict structured representation produced by the LLM extractor
// (or offline eval fixture / mock provider / fast-path parser) before deterministic rule evaluation.
type ExtractedProduct struct {
	Title          string            `json:"title"`
	URL            string            `json:"url,omitempty"`
	Platform       string            `json:"platform,omitempty"`      // taobao | tmall | jd | pdd | generic
	ShopName       string            `json:"shop_name,omitempty"`     // 店铺名（用于同店优惠与凑单分组）
	Category       string            `json:"category"`                // pants | tops_midlayer | shoes | outerwear | food | home | pet | electronics | daily | other
	Subcategory    string            `json:"subcategory,omitempty"`   // 细分品类，如“鹦鹉鸟笼”“纯牛奶”“机械键盘”
	ColorOrSKU     string            `json:"color_or_sku,omitempty"`  // e.g. "炭黑色 / XL" 或 "防溅别墅款 60cm"
	ChannelEntry   string            `json:"channel_entry,omitempty"` // e.g. "普通搜索" | "百亿补贴" | "直播间" | "首单礼金"
	Quantity       int               `json:"quantity,omitempty"`      // default 1
	Currency       string            `json:"currency,omitempty"`
	FastPathReason string            `json:"fast_path_reason,omitempty"` // share_link_only 等零 Token 快速分流原因
	UnitSpec       *UnitSpecInput    `json:"unit_spec,omitempty"`
	KeySpecs       []SpecEntry       `json:"key_specs,omitempty"`
	DomainChecks   []DomainCheck     `json:"domain_checks,omitempty"`
	Pricing        PricingInput      `json:"pricing"`
	Composition    CompositionInput  `json:"composition"`
	SizeChart      SizeChartInput    `json:"size_chart"`
	ReturnPolicy   ReturnPolicyInput `json:"return_policy"`
	StyleNotes     StyleNotesInput   `json:"style_notes"`
	MissingNotes   []string          `json:"missing_notes,omitempty"`
}

// UnitSpecInput captures net weight/volume/count for deterministic unit-price conversion.
type UnitSpecInput struct {
	Amount    float64 `json:"amount"`
	Unit      string  `json:"unit"`                 // g | kg | ml | l | count | sheet | roll | pack
	PackCount int     `json:"pack_count,omitempty"` // e.g. 12 盒 x 250ml -> amount=250, pack_count=12
	RawText   string  `json:"raw_text,omitempty"`
}

// SpecEntry represents a universal key-value product specification extracted from any category.
type SpecEntry struct {
	Key           string `json:"key"`
	Value         string `json:"value"`
	Unit          string `json:"unit,omitempty"`
	Confidence    string `json:"confidence,omitempty"` // high | medium | low | missing
	EvidenceSlice *int   `json:"evidence_slice,omitempty"`
}

// DomainCheck captures a category-specific practical buyer pitfall check (e.g. birdcage bar spacing).
type DomainCheck struct {
	Item           string `json:"item"`
	Status         string `json:"status"` // verified | missing | risk | info
	Detail         string `json:"detail"`
	EvidenceSlices []int  `json:"evidence_slices,omitempty"`
}

// UnitPriceInfo is the deterministic int64-cent unit cost summary.
type UnitPriceInfo struct {
	TotalLabel     string `json:"total_label"`     // e.g. "1200 g" / "1200 抽"
	BaseLabel      string `json:"base_label"`      // e.g. "500g" / "100抽" / "个"
	UnitPriceCents int64  `json:"unit_price_cents"`
	UnitPriceText  string `json:"unit_price_text"` // e.g. "¥12.50 / 500g"
	AltPriceText   string `json:"alt_price_text,omitempty"`
}

type PricingInput struct {
	QuoteStage                QuoteStage `json:"quote_stage,omitempty"`                  // detail_display | promo_popup | cart_subtotal | checkout_preview | paid_actual
	PlatformObservedTotalYuan *float64   `json:"platform_observed_total_yuan,omitempty"` // 平台页面当场算出的真值金额
	ListedPriceYuan           float64    `json:"listed_price_yuan"`
	OriginalStrikePriceYuan   *float64   `json:"original_strike_price_yuan,omitempty"`
	ItemDiscountYuan          float64    `json:"item_discount_yuan,omitempty"`   // 单品立减 / 官方立减
	OfficialInstantOff        bool       `json:"official_instant_off,omitempty"` // 官方立减（常与跨店满减互斥）
	StoreCouponYuan           float64    `json:"store_coupon_yuan,omitempty"`    // 店铺券 / 商品券
	StoreCouponMinSpendYuan   float64    `json:"store_coupon_min_spend_yuan,omitempty"`
	StorePromoMutuallyExcl    *bool      `json:"store_promo_mutually_exclusive,omitempty"` // nil -> default true (2026-03-10 淘天同子单店铺券与多件折互斥择优)
	ExtraCouponYuan           float64    `json:"extra_coupon_yuan,omitempty"`              // 淘金币 / 红包 / 已确认隐藏券
	MultiPieceQty             int        `json:"multi_piece_qty,omitempty"`                // 如 2 件 8 折 -> 2
	MultiPieceDiscountRate    float64    `json:"multi_piece_discount_rate,omitempty"`      // 如 0.80
	MemberDiscountRate        float64    `json:"member_discount_rate,omitempty"`           // 如 88VIP 95 折 -> 0.95 (仅当本 SKU 确认可用)
	CrossStoreThresholdYuan   float64    `json:"cross_store_threshold_yuan,omitempty"`     // 如 每满 300 减 50 -> 300
	CrossStoreDiscountYuan    float64    `json:"cross_store_discount_yuan,omitempty"`      // 如 50
	CrossStoreRepeatable      bool       `json:"cross_store_repeatable,omitempty"`         // 每满 vs 满一次
	HasRealBasket             bool       `json:"has_real_basket,omitempty"`                // 是否有真实凑单购物篮（含实际凑单品总额）
	BasketOtherItemsYuan      float64    `json:"basket_other_items_yuan,omitempty"`        // 真实购物篮中其余凑单品参与基价总额
	HasRefundEvidence         bool       `json:"has_refund_evidence,omitempty"`            // 是否有明确退款/售后预览凭据
	RawPromoTexts             []string   `json:"raw_promo_texts,omitempty"`
	PromoUncertain            bool       `json:"promo_uncertain,omitempty"`
	PromoConfidence           string     `json:"promo_confidence,omitempty"` // high | medium | low | missing
}

type CompositionInput struct {
	Items           []MaterialEntry `json:"items"`
	StandardCode    string          `json:"standard_code,omitempty"` // e.g. "GB/T 14272-2021"
	DownType        string          `json:"down_type,omitempty"`     // e.g. "白鸭绒" | "白鹅绒"
	FabricWeightGSM *float64        `json:"fabric_weight_gsm,omitempty"`
	FabricWeightOz  *float64        `json:"fabric_weight_oz,omitempty"`
	DownClusterPct  *float64        `json:"down_cluster_pct,omitempty"` // 仅当水洗标明确标注“绒子含量”时填写！
	DownFillWeightG *float64        `json:"down_fill_weight_g,omitempty"`
	UpperMaterial   string          `json:"upper_material,omitempty"`
	SoleThicknessCM *float64        `json:"sole_thickness_cm,omitempty"`
	Confidence      string          `json:"confidence"` // high | medium | low | missing
	SourceNote      string          `json:"source_note,omitempty"`
	EvidenceSlices  []int           `json:"evidence_slices,omitempty"`
}

type MaterialEntry struct {
	Name          string  `json:"name"`
	Percent       float64 `json:"percent"`
	Part          string  `json:"part,omitempty"` // shell(面料) | lining(里料) | filling(填充物) | trim(辅料) | upper(鞋面) | unknown
	RawText       string  `json:"raw_text,omitempty"`
	EvidenceSlice *int    `json:"evidence_slice,omitempty"`
}

type SizeChartInput struct {
	Unit           string    `json:"unit,omitempty"` // default cm
	IsFlatLay      *bool     `json:"is_flat_lay,omitempty"`
	Rows           []SizeRow `json:"rows"`
	Confidence     string    `json:"confidence"` // high | medium | low | missing
	SourceNote     string    `json:"source_note,omitempty"`
	EvidenceSlices []int     `json:"evidence_slices,omitempty"`
}

type SizeRow struct {
	Size                string    `json:"size"`
	ThighWidthCM        *float64  `json:"thigh_width_cm,omitempty"`
	LegOpeningCM        *float64  `json:"leg_opening_cm,omitempty"`
	LengthCM            *float64  `json:"length_cm,omitempty"`
	WaistCM             *float64  `json:"waist_cm,omitempty"`
	HipCM               *float64  `json:"hip_cm,omitempty"`
	ChestWidthCM        *float64  `json:"chest_width_cm,omitempty"`
	ShoulderCM          *float64  `json:"shoulder_cm,omitempty"`
	FootLengthMM        *float64  `json:"foot_length_mm,omitempty"`
	RecommendedWeightKG []float64 `json:"recommended_weight_kg,omitempty"`
}

type ReturnPolicyInput struct {
	SevenDayReturn      *bool  `json:"seven_day_return,omitempty"`
	FreightInsurance    *bool  `json:"freight_insurance,omitempty"`
	BulkyOrAssembly     *bool  `json:"bulky_or_assembly,omitempty"`
	OpenedNonReturnable *bool  `json:"opened_non_returnable,omitempty"`
	Notes               string `json:"notes,omitempty"`
	EvidenceSlices      []int  `json:"evidence_slices,omitempty"`
}

type StyleNotesInput struct {
	FitDescription string   `json:"fit_description,omitempty"`
	Colors         []string `json:"colors,omitempty"`
	CareLabelText  string   `json:"care_label_text,omitempty"`
	ClosureType    string   `json:"closure_type,omitempty"`
}

// AuditReport is the deterministic output satisfying the Audit Output Contract.
type AuditReport struct {
	Verdict             Verdict          `json:"verdict"`
	VerdictReason       string           `json:"verdict_reason"`
	BuyerNote           string           `json:"buyer_note,omitempty"`
	StyleMatchNote      string           `json:"style_match_note,omitempty"`
	ProfileID           string           `json:"profile_id"`
	ProfileDisplayName  string           `json:"profile_display_name"`
	Category            string           `json:"category"`
	CategoryLabel       string           `json:"category_label,omitempty"`
	Subcategory         string           `json:"subcategory,omitempty"`
	IsApparel           bool             `json:"is_apparel"`
	FastPathReason      string           `json:"fast_path_reason,omitempty"`
	ShopName            string           `json:"shop_name,omitempty"`
	Title               string           `json:"title"`
	ProductURL          string           `json:"product_url,omitempty"`
	Platform            string           `json:"platform,omitempty"`
	ColorOrSKU          string           `json:"color_or_sku,omitempty"`
	ChannelEntry        string           `json:"channel_entry,omitempty"`
	RedFlags            []Finding        `json:"red_flags"`
	Warnings            []Finding        `json:"warnings"`
	Passes              []Finding        `json:"passes"`
	MissingFields       []string         `json:"missing_fields"`
	NextScreenshotHints []string         `json:"next_screenshot_hints"`
	FailClosedCapped    bool             `json:"fail_closed_capped"`
	UnitPrice           *UnitPriceInfo   `json:"unit_price,omitempty"`
	KeySpecs            []SpecEntry      `json:"key_specs,omitempty"`
	DomainChecks        []DomainCheck    `json:"domain_checks,omitempty"`
	MaterialSummary     MaterialSummary  `json:"material_summary"`
	SizeAdvice          SizeAdvice       `json:"size_advice"`
	Pricing             PricingBreakdown `json:"pricing"`
	LaundryAlerts       []LaundryAlert   `json:"laundry_alerts"`
	ReturnCheck         ReturnCheck      `json:"return_check"`
	RuleChecksCount     int              `json:"rule_checks_count"`
}

type Finding struct {
	Code           string `json:"code"`
	Severity       string `json:"severity"` // reject | warn | pass
	Title          string `json:"title"`
	Detail         string `json:"detail"`
	RuleRef        string `json:"rule_ref,omitempty"`
	EvidenceSlices []int  `json:"evidence_slices,omitempty"`
}

type MaterialClaimCheck struct {
	MaterialID           string   `json:"material_id"`
	DisplayName          string   `json:"display_name"`
	MatchedKeyword       string   `json:"matched_keyword"`
	PartEvaluated        string   `json:"part_evaluated,omitempty"`         // shell | all | upper | filling
	ActualPct            *float64 `json:"actual_pct,omitempty"`             // nil when qualitative (e.g. shoe upper) or unverified
	VerifiedMaterialName string   `json:"verified_material_name,omitempty"` // qualitative confirmation without fabricating 100%
	MinRequiredPct       float64  `json:"min_required_pct"`
	Status               string   `json:"status"` // pass | concept_addition | imitation | unverified | ambiguous
}

type MaterialSummary struct {
	Items            []MaterialEntry      `json:"items"`
	StandardCode     string               `json:"standard_code,omitempty"`
	DownType         string               `json:"down_type,omitempty"`
	ClaimedHighValue []MaterialClaimCheck `json:"claimed_high_value,omitempty"`
	FabricWeightGSM  *float64             `json:"fabric_weight_gsm,omitempty"`
	FabricWeightOz   *float64             `json:"fabric_weight_oz,omitempty"`
	DownClusterPct   *float64             `json:"down_cluster_pct,omitempty"`
	DownFillWeightG  *float64             `json:"down_fill_weight_g,omitempty"`
	UpperMaterial    string               `json:"upper_material,omitempty"`
	SoleThicknessCM  *float64             `json:"sole_thickness_cm,omitempty"`
	Confidence       string               `json:"confidence"`
	SourceNote       string               `json:"source_note,omitempty"`
	EvidenceSlices   []int                `json:"evidence_slices,omitempty"`
}

type SizeAdvice struct {
	RecommendedSize string             `json:"recommended_size,omitempty"`
	Status          string             `json:"status"` // match | borderline | veto | missing | not_applicable
	Summary         string             `json:"summary"`
	Unit            string             `json:"unit"`
	EvaluatedRows   []EvaluatedSizeRow `json:"evaluated_rows,omitempty"`
	Confidence      string             `json:"confidence,omitempty"`
	EvidenceSlices  []int              `json:"evidence_slices,omitempty"`
}

type EvaluatedSizeRow struct {
	Size        string        `json:"size"`
	Recommended bool          `json:"recommended"`
	Status      string        `json:"status"` // match | borderline | veto
	Metrics     []MetricCheck `json:"metrics"`
	FailCount   int           `json:"fail_count"`
	WarnCount   int           `json:"warn_count"`
	Score       float64       `json:"score"`
}

type MetricCheck struct {
	Key       string   `json:"key"`
	Label     string   `json:"label"`
	Actual    *float64 `json:"actual,omitempty"`
	Unit      string   `json:"unit"`
	TargetMin *float64 `json:"target_min,omitempty"`
	TargetMax *float64 `json:"target_max,omitempty"`
	HardMin   *float64 `json:"hard_min,omitempty"`
	Status    string   `json:"status"` // ok | borderline | fail | missing
	Note      string   `json:"note,omitempty"`
}

type PriceStep struct {
	Label       string `json:"label"`
	DeltaCents  int64  `json:"delta_cents"`
	ResultCents int64  `json:"result_cents"`
	Note        string `json:"note,omitempty"`
}

type PricingBreakdown struct {
	BasketBaseText          string      `json:"basket_base_text,omitempty"`
	BasketGapText           string      `json:"basket_gap_text,omitempty"`
	Currency                string      `json:"currency"`
	QuoteStage              QuoteStage  `json:"quote_stage"`
	QuoteStageLabel         string      `json:"quote_stage_label"`
	ChannelEntry            string      `json:"channel_entry,omitempty"`
	SelectedSKU             string      `json:"selected_sku,omitempty"`
	ObservedTotalCents      *int64      `json:"observed_platform_total_cents,omitempty"`
	ObservedTotalText       string      `json:"observed_platform_total_text,omitempty"`
	ObservedDeltaCents      int64       `json:"observed_delta_cents,omitempty"`
	ObservedMismatch        bool        `json:"observed_mismatch"`
	ListedPriceCents        int64       `json:"listed_price_cents"`
	ListedPriceText         string      `json:"listed_price_text"`
	StrikePriceCents        int64       `json:"strike_price_cents,omitempty"`
	StrikePriceText         string      `json:"strike_price_text,omitempty"`
	DirectNetPriceCents     int64       `json:"direct_net_price_cents"`
	DirectNetPriceText      string      `json:"direct_net_price_text"`
	DirectSteps             []PriceStep `json:"direct_steps"`
	BundleApplicable        bool        `json:"bundle_applicable"` // 仅当存在真实购物篮与退款凭据时为 true
	BundleNetPriceCents     int64       `json:"bundle_net_price_cents"`
	BundleNetPriceText      string      `json:"bundle_net_price_text"`
	BundleType              string      `json:"bundle_type,omitempty"`
	BundleThresholdCents    int64       `json:"bundle_threshold_cents,omitempty"`
	BundleDiscountCents     int64       `json:"bundle_discount_cents,omitempty"`
	BundleAddOnNeedCents    int64       `json:"bundle_addon_needed_cents,omitempty"`
	BundleAddOnNeedText     string      `json:"bundle_addon_needed_text,omitempty"`
	BundleFormula           string      `json:"bundle_formula,omitempty"`
	BundleSteps             []PriceStep `json:"bundle_steps,omitempty"`
	SavingsVsDirectCents    int64       `json:"savings_vs_direct_cents"`
	SavingsVsDirectText     string      `json:"savings_vs_direct_text,omitempty"`
	TheoreticalBundleHidden bool        `json:"theoretical_bundle_hidden"` // 缺真实篮子/退款凭据时默认收起
	TheoreticalBundleCents  int64       `json:"theoretical_bundle_cents,omitempty"`
	TheoreticalBundleText   string      `json:"theoretical_bundle_text,omitempty"`
	TheoreticalBundleNote   string      `json:"theoretical_bundle_note,omitempty"`
	StorePromoConflictNote  string      `json:"store_promo_conflict_note,omitempty"`
	RefundAccountingNote    string      `json:"refund_accounting_note,omitempty"`
	HasRealBasket           bool        `json:"has_real_basket"`
	HasRefundEvidence       bool        `json:"has_refund_evidence"`
	PromoUncertain          bool        `json:"promo_uncertain"`
	PromoConfidence         string      `json:"promo_confidence,omitempty"`
	RawPromoTexts           []string    `json:"raw_promo_texts,omitempty"`
}

type LaundryAlert struct {
	Severity string `json:"severity"` // warn | info
	Title    string `json:"title"`
	Detail   string `json:"detail"`
}

type ReturnCheck struct {
	SevenDayReturn   *bool  `json:"seven_day_return,omitempty"`
	FreightInsurance *bool  `json:"freight_insurance,omitempty"`
	Summary          string `json:"summary"`
	Notes            string `json:"notes,omitempty"`
}
