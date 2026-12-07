package engine

import (
	"errors"
	"fmt"
	"math/big"
	"slices"
	"sort"
	"strings"
	"time"

	"buylens/internal/mechanism/config"
)

const MaxBasketItems = 12

// BasketOptimizeRequest is the deterministic input to the multi-item x multi-account solver.
type BasketOptimizeRequest struct {
	Items     []BasketItemInput     `json:"items"`
	Accounts  []config.BuyerAccount `json:"accounts,omitempty"`
	Campaigns []BasketCampaignPromo `json:"campaigns,omitempty"`
	Now       time.Time             `json:"now,omitempty"`
}

// BasketCampaignPromo configures a platform-wide cross-store full-reduction template (e.g. 每满300减50).
type BasketCampaignPromo struct {
	Platform       string `json:"platform"`                  // taobao | tmall | jd | pdd
	Name           string `json:"name"`                      // e.g. "跨店每满300减50"
	ThresholdCents int64  `json:"threshold_cents"`           // int64 分
	DiscountCents  int64  `json:"discount_cents"`            // int64 分
	Repeatable     bool   `json:"repeatable"`                // 每满 vs 满一次
	Enabled        bool   `json:"enabled"`                   // true to activate
}

// BasketAccountQuote represents a real observed quote (or affiliate estimate) for one item on one account/channel.
type BasketAccountQuote struct {
	AccountID           string     `json:"account_id"`
	Platform            string     `json:"platform,omitempty"`
	ChannelEntry        string     `json:"channel_entry,omitempty"`
	QuoteStage          QuoteStage `json:"quote_stage,omitempty"`
	ObservedTotalCents  int64      `json:"observed_total_cents"`
	ShippingCents       int64      `json:"shipping_cents,omitempty"`
	PublicCouponCents   int64      `json:"public_coupon_cents,omitempty"`
	RebateEstimateCents int64      `json:"rebate_estimate_cents,omitempty"`
}

// BasketItemInput is one line item in the household shopping basket (strictly int64 cents).
type BasketItemInput struct {
	ID                       string               `json:"id"`
	RunID                    string               `json:"run_id,omitempty"`
	Title                    string               `json:"title"`
	Platform                 string               `json:"platform"` // taobao | tmall | jd | pdd | generic
	ShopName                 string               `json:"shop_name,omitempty"`
	SKU                      string               `json:"sku,omitempty"`
	Qty                      int                  `json:"qty"`
	UnitPriceCents           int64                `json:"unit_price_cents"`
	ItemDiscountCents        int64                `json:"item_discount_cents,omitempty"` // per unit
	OfficialInstantOff       bool                 `json:"official_instant_off,omitempty"`
	StoreCouponCents         int64                `json:"store_coupon_cents,omitempty"`
	StoreCouponMinSpendCents int64                `json:"store_coupon_min_spend_cents,omitempty"`
	MultiPieceQty            int                  `json:"multi_piece_qty,omitempty"`
	MultiPieceDiscountRate   float64              `json:"multi_piece_discount_rate,omitempty"`
	MemberDiscountEligible   bool                 `json:"member_discount_eligible,omitempty"`
	CrossStoreEligible       bool                 `json:"cross_store_eligible,omitempty"`
	ShippingCents            int64                `json:"shipping_cents,omitempty"`
	PublicCouponCents        int64                `json:"public_coupon_cents,omitempty"`
	RebateEstimateCents      int64                `json:"rebate_estimate_cents,omitempty"`
	Verdict                  Verdict              `json:"verdict,omitempty"`
	ReturnUncertain          bool                 `json:"return_uncertain,omitempty"`
	AccountOverrides         []BasketAccountQuote `json:"account_overrides,omitempty"`
}

// BasketAllocation records the exact 1-cent reconciled split for one line inside a sub-order.
type BasketAllocation struct {
	ItemID              string             `json:"item_id"`
	RunID               string             `json:"run_id,omitempty"`
	Title               string             `json:"title"`
	SKU                 string             `json:"sku,omitempty"`
	ShopName            string             `json:"shop_name,omitempty"`
	Qty                 int                `json:"qty"`
	GrossCents          int64              `json:"gross_cents"`
	GrossText           string             `json:"gross_text"`
	DiscountCents       int64              `json:"discount_cents"`
	DiscountText        string             `json:"discount_text"`
	NetCents            int64              `json:"net_cents"`
	NetText             string             `json:"net_text"`
	ShippingCents       int64              `json:"shipping_cents"`
	RebateEstimateCents int64              `json:"rebate_estimate_cents,omitempty"`
	ReturnUncertain     bool               `json:"return_uncertain,omitempty"`
	UsedObservedQuote   bool               `json:"used_observed_quote,omitempty"`
	ChannelEntry        string             `json:"channel_entry,omitempty"`
	ReturnSim           *BasketReturnCheck `json:"return_sim,omitempty"`
}

// BasketReturnCheck estimates the exact impact if a shopper returns only this single item from the sub-order.
type BasketReturnCheck struct {
	RefundCashCents       int64    `json:"refund_cash_cents"`
	RefundCashText        string   `json:"refund_cash_text"`
	ThresholdClawbackCents int64   `json:"threshold_clawback_cents"`
	ThresholdClawbackText string   `json:"threshold_clawback_text,omitempty"`
	ForfeitedVouchers     []string `json:"forfeited_vouchers,omitempty"`
	ForfeitedValueCents   int64    `json:"forfeited_value_cents,omitempty"`
	Note                  string   `json:"note"`
}

// BasketGapHint reports how close a sub-order is to unlocking the next full-reduction or voucher tier.
type BasketGapHint struct {
	PromoName     string `json:"promo_name"`
	NeedMoreCents int64  `json:"need_more_cents"`
	NeedMoreText  string `json:"need_more_text"`
	ExtraSaveCents int64 `json:"extra_save_cents"`
	ExtraSaveText string `json:"extra_save_text"`
	Message       string `json:"message"`
}

// BasketAppliedPromo describes one promotion or voucher actually deducted in a sub-order.
type BasketAppliedPromo struct {
	Name          string `json:"name"`
	Layer         string `json:"layer"`
	DiscountCents int64  `json:"discount_cents"`
	DiscountText  string `json:"discount_text"`
	Note          string `json:"note,omitempty"`
}

// BasketSubOrder represents one checkout order placed under one account.
type BasketSubOrder struct {
	OrderIndex            int                  `json:"order_index"`
	AccountID             string               `json:"account_id"`
	AccountLabel          string               `json:"account_label"`
	Platform              string               `json:"platform"`
	Membership            string               `json:"membership,omitempty"`
	HealthWarning         string               `json:"health_warning,omitempty"`
	GrossCents            int64                `json:"gross_cents"`
	GrossText             string               `json:"gross_text"`
	TotalDiscountCents    int64                `json:"total_discount_cents"`
	TotalDiscountText     string               `json:"total_discount_text"`
	SubtotalAfterDiscCents int64               `json:"subtotal_after_disc_cents"`
	SubtotalAfterDiscText string               `json:"subtotal_after_disc_text"`
	ShippingCents         int64                `json:"shipping_cents"`
	ShippingText          string               `json:"shipping_text"`
	PayTotalCents         int64                `json:"pay_total_cents"`
	PayTotalText          string               `json:"pay_total_text"`
	RebateEstimateCents   int64                `json:"rebate_estimate_cents,omitempty"`
	RebateEstimateText    string               `json:"rebate_estimate_text,omitempty"`
	SelfPurchaseRisk      bool                 `json:"self_purchase_risk,omitempty"`
	UsedObservedQuote     bool                 `json:"used_observed_quote,omitempty"`
	AppliedPromos         []BasketAppliedPromo `json:"applied_promos"`
	MutexNotes            []string             `json:"mutex_notes,omitempty"`
	GapHints              []BasketGapHint      `json:"gap_hints,omitempty"`
	Allocations           []BasketAllocation   `json:"allocations"`
}

// BasketPlan is one complete, actionable household checkout plan.
type BasketPlan struct {
	Key                     string           `json:"key"`     // cheapest | single_account | return_safe
	Label                   string           `json:"label"`   // 总价最低 | 单号省心 | 最抗退货
	Tagline                 string           `json:"tagline"` // concise plain-Chinese trade-off
	TotalGrossCents         int64            `json:"total_gross_cents"`
	TotalGrossText          string           `json:"total_gross_text"`
	TotalDiscountCents      int64            `json:"total_discount_cents"`
	TotalDiscountText       string           `json:"total_discount_text"`
	TotalShippingCents      int64            `json:"total_shipping_cents"`
	TotalShippingText       string           `json:"total_shipping_text"`
	TotalPayCents           int64            `json:"total_pay_cents"`
	TotalPayText            string           `json:"total_pay_text"`
	TotalRebateEstimateCents int64           `json:"total_rebate_estimate_cents,omitempty"`
	TotalRebateEstimateText string           `json:"total_rebate_estimate_text,omitempty"`
	DeltaVsCheapestCents    int64            `json:"delta_vs_cheapest_cents"`
	DeltaVsCheapestText     string           `json:"delta_vs_cheapest_text,omitempty"`
	SavingsVsDirectCents    int64            `json:"savings_vs_direct_cents"`
	SavingsVsDirectText     string           `json:"savings_vs_direct_text,omitempty"`
	WorstReturnLossCents    int64            `json:"worst_return_loss_cents"`
	WorstReturnLossText     string           `json:"worst_return_loss_text,omitempty"`
	ForfeitableVoucherCount int              `json:"forfeitable_voucher_count"`
	AccountCount            int              `json:"account_count"`
	OrderCount              int              `json:"order_count"`
	Orders                  []BasketSubOrder `json:"orders"`
	Warnings                []string         `json:"warnings,omitempty"`
}

// BasketOptimizeResult holds the 3 ranked deterministic plans plus direct-buy baseline.
type BasketOptimizeResult struct {
	Summary              string       `json:"summary"`
	ItemCount            int          `json:"item_count"`
	DirectBaselineCents  int64        `json:"direct_baseline_cents"`
	DirectBaselineText   string       `json:"direct_baseline_text"`
	BestPayCents         int64        `json:"best_pay_cents"`
	BestPayText          string       `json:"best_pay_text"`
	SavingsVsDirectCents int64        `json:"savings_vs_direct_cents"`
	SavingsVsDirectText  string       `json:"savings_vs_direct_text"`
	ExactSearch          bool         `json:"exact_search"`
	ExpiredVouchersCount int          `json:"expired_vouchers_count,omitempty"`
	RebateDisclaimer     string       `json:"rebate_disclaimer,omitempty"`
	Plans                []BasketPlan `json:"plans"`
}

func platformFamily(p string) string {
	switch strings.ToLower(strings.TrimSpace(p)) {
	case "taobao", "tmall":
		return "tb_tm"
	case "jd":
		return "jd"
	case "pdd":
		return "pdd"
	default:
		return "generic"
	}
}

func familyDisplayName(fam string) string {
	switch fam {
	case "tb_tm":
		return "淘宝/天猫"
	case "jd":
		return "京东"
	case "pdd":
		return "拼多多"
	default:
		return "通用平台"
	}
}

func isAuthoritativeStage(stage QuoteStage) bool {
	return stage == QuoteStageCheckoutPreview || stage == QuoteStagePaidActual
}

// OptimizeBasket deterministically computes optimal split/merge orders across household accounts
// using exact int64-cent arithmetic, enforcing 2026 Taobao/JD/PDD mutual-exclusion rules and
// producing 3 distinct shopper plans: cheapest, single_account, and return_safe.
func OptimizeBasket(req BasketOptimizeRequest) (BasketOptimizeResult, error) {
	if len(req.Items) == 0 {
		return BasketOptimizeResult{}, errors.New("请至少选择 1 件商品再计算凑单方案")
	}
	if len(req.Items) > MaxBasketItems {
		return BasketOptimizeResult{}, fmt.Errorf("单次最多同时计算 %d 件商品（当前 %d 件）", MaxBasketItems, len(req.Items))
	}
	now := req.Now
	if now.IsZero() {
		now = time.Now()
	}

	items := make([]BasketItemInput, len(req.Items))
	for i, it := range req.Items {
		if it.Qty <= 0 {
			it.Qty = 1
		}
		if strings.TrimSpace(it.ID) == "" {
			it.ID = fmt.Sprintf("item_%d", i+1)
		}
		if strings.TrimSpace(it.Title) == "" {
			it.Title = fmt.Sprintf("商品 %d", i+1)
		}
		if it.UnitPriceCents < 0 || it.ItemDiscountCents < 0 || it.ShippingCents < 0 {
			return BasketOptimizeResult{}, fmt.Errorf("商品「%s」金额不能为负数", it.Title)
		}
		if it.UnitPriceCents == 0 && len(it.AccountOverrides) == 0 {
			return BasketOptimizeResult{}, fmt.Errorf("商品「%s」缺少有效标价或账号实付价，请先补充价格", it.Title)
		}
		if it.Verdict == VerdictWarn {
			it.ReturnUncertain = true
		}
		it.Platform = strings.ToLower(strings.TrimSpace(it.Platform))
		if it.Platform == "" {
			it.Platform = "generic"
		}
		items[i] = it
	}

	// Filter active non-expired vouchers per account.
	expiredCount := 0
	accounts := make([]config.BuyerAccount, 0, len(req.Accounts)+4)
	accIndex := map[string]int{}
	for _, a := range req.Accounts {
		cleanV := make([]config.AccountVoucher, 0, len(a.Vouchers))
		for _, v := range a.Vouchers {
			if !v.Enabled {
				continue
			}
			if v.IsExpired(now) {
				expiredCount++
				continue
			}
			if v.DiscountCents <= 0 {
				continue
			}
			cleanV = append(cleanV, v)
		}
		a.Vouchers = cleanV
		a.Platform = strings.ToLower(strings.TrimSpace(a.Platform))
		accIndex[a.ID] = len(accounts)
		accounts = append(accounts, a)
	}

	// Build active campaign map by platform family.
	campaigns := map[string][]BasketCampaignPromo{}
	for _, c := range req.Campaigns {
		if !c.Enabled || c.ThresholdCents <= 0 || c.DiscountCents <= 0 {
			continue
		}
		fam := platformFamily(c.Platform)
		campaigns[fam] = append(campaigns[fam], c)
	}

	// Ensure every item has at least one compatible account (adding virtual public fallback if needed).
	itemAccChoices := make([][]int, len(items))
	ensureVirtual := func(fam, rawPlat string) int {
		vid := "public_" + fam
		if idx, ok := accIndex[vid]; ok {
			return idx
		}
		p := rawPlat
		if fam == "tb_tm" {
			p = "taobao"
		}
		va := config.BuyerAccount{
			ID:         vid,
			Label:      fmt.Sprintf("公开基准 (%s)", familyDisplayName(fam)),
			Platform:   p,
			Membership: "none",
			HealthNote: "normal",
		}
		accIndex[vid] = len(accounts)
		accounts = append(accounts, va)
		return len(accounts) - 1
	}

	for i, it := range items {
		fam := platformFamily(it.Platform)
		seen := map[int]bool{}
		for aIdx, acc := range accounts {
			if strings.HasPrefix(acc.ID, "public_") {
				continue
			}
			if platformFamily(acc.Platform) == fam && it.UnitPriceCents > 0 {
				seen[aIdx] = true
			}
		}
		for _, ov := range it.AccountOverrides {
			if ov.ObservedTotalCents <= 0 {
				continue
			}
			if aIdx, ok := accIndex[ov.AccountID]; ok {
				seen[aIdx] = true
			} else if ov.AccountID == "public" || ov.AccountID == "" {
				ovFam := fam
				if ov.Platform != "" {
					ovFam = platformFamily(ov.Platform)
				}
				seen[ensureVirtual(ovFam, defaultPlatform(ov.Platform, it.Platform))] = true
			}
		}
		if len(seen) == 0 {
			seen[ensureVirtual(fam, it.Platform)] = true
		}
		choices := make([]int, 0, len(seen))
		for aIdx := range seen {
			choices = append(choices, aIdx)
		}
		sort.Ints(choices)
		itemAccChoices[i] = choices
	}

	// Direct-buy baseline: each item purchased solo on its first available account with NO account vouchers or cross-store promo.
	var directBaseline int64
	for i, it := range items {
		firstAcc := accounts[itemAccChoices[i][0]]
		baseAcc := config.BuyerAccount{
			ID:       firstAcc.ID,
			Label:    firstAcc.Label,
			Platform: firstAcc.Platform,
		}
		so := evalSingleSubOrder([]BasketItemInput{it}, baseAcc, nil, nil, 0, false)
		directBaseline += so.PayTotalCents
	}

	// Enumerate account assignments (exact when total combinations <= 512, pruned otherwise).
	totalAssignCombos := 1
	exactSearch := len(items) <= 7
	for _, ch := range itemAccChoices {
		totalAssignCombos *= len(ch)
		if totalAssignCombos > 512 {
			exactSearch = false
			break
		}
	}

	var assignments [][]int
	if totalAssignCombos <= 512 {
		cur := make([]int, len(items))
		var dfs func(pos int)
		dfs = func(pos int) {
			if pos == len(items) {
				cp := make([]int, len(items))
				copy(cp, cur)
				assignments = append(assignments, cp)
				return
			}
			for _, aIdx := range itemAccChoices[pos] {
				cur[pos] = aIdx
				dfs(pos + 1)
			}
		}
		dfs(0)
	} else {
		// Deterministic heuristic assignments covering single-account-per-platform + per-item cheapest solo.
		assignments = buildPrunedAssignments(items, accounts, itemAccChoices, campaigns)
	}

	var (
		bestCheapest     *scoredPlan
		bestSingle       *scoredPlan
		bestReturnSafe   *scoredPlan
	)

	// Cache best per-account split evaluations keyed by (accountIndex, itemBitmask, mode).
	type accKey struct {
		accIdx int
		mask   uint32
		mode   uint8 // 0=cheapest, 1=single_order, 2=return_safe
	}
	cache := make(map[accKey]accEvalResult, 256)

	evalAccountBucket := func(accIdx int, idxs []int, mode uint8) accEvalResult {
		var mask uint32
		for _, id := range idxs {
			mask |= 1 << uint(id)
		}
		k := accKey{accIdx: accIdx, mask: mask, mode: mode}
		if cached, ok := cache[k]; ok {
			return cached
		}
		bucketItems := make([]BasketItemInput, len(idxs))
		for j, id := range idxs {
			bucketItems[j] = items[id]
		}
		acc := accounts[accIdx]
		fam := platformFamily(acc.Platform)
		res := optimizeSingleAccount(bucketItems, acc, campaigns[fam], mode, exactSearch)
		cache[k] = res
		return res
	}

	for _, assign := range assignments {
		grouped := make(map[int][]int)
		var usedAccs []int
		for itemIdx, accIdx := range assign {
			if _, ok := grouped[accIdx]; !ok {
				usedAccs = append(usedAccs, accIdx)
			}
			grouped[accIdx] = append(grouped[accIdx], itemIdx)
		}
		sort.Ints(usedAccs)

		for _, mode := range []uint8{0, 1, 2} {
			var orders []BasketSubOrder
			var totalPay, totalGross, totalDisc, totalShip, totalRebate, worstLoss int64
			forfeitCount := 0
			for _, aIdx := range usedAccs {
				res := evalAccountBucket(aIdx, grouped[aIdx], mode)
				orders = append(orders, res.orders...)
				totalPay += res.totalPay
				totalGross += res.totalGross
				totalDisc += res.totalDisc
				totalShip += res.totalShip
				totalRebate += res.totalRebate
				if res.worstUncertainLoss > worstLoss {
					worstLoss = res.worstUncertainLoss
				}
				forfeitCount += res.uncertainForfeitCount
			}
			cand := scoredPlan{
				totalPay:       totalPay,
				totalGross:     totalGross,
				totalDisc:      totalDisc,
				totalShip:      totalShip,
				totalRebate:    totalRebate,
				worstLoss:      worstLoss,
				forfeitCount:   forfeitCount,
				accountCount:   len(usedAccs),
				orderCount:     len(orders),
				orders:         orders,
			}
			if bestCheapest == nil || betterCheapest(cand, *bestCheapest) {
				cp := cand
				bestCheapest = &cp
			}
			if bestSingle == nil || betterSingle(cand, *bestSingle) {
				cp := cand
				bestSingle = &cp
			}
			if bestReturnSafe == nil || betterReturnSafe(cand, *bestReturnSafe) {
				cp := cand
				bestReturnSafe = &cp
			}
		}
	}

	cheapestPay := bestCheapest.totalPay
	planCheapest := materializePlan("cheapest", "总价最低", "全家合计现金实付最少", *bestCheapest, cheapestPay, directBaseline)
	singleTag := "尽量集中最少账号与订单，物流售后最省心"
	if bestSingle.totalPay == cheapestPay {
		singleTag = "与总价最低一致，既省钱又省心"
	} else {
		singleTag = fmt.Sprintf("比最低方案多 %s，但账号/订单更少更好管", FormatYuan(bestSingle.totalPay-cheapestPay))
	}
	planSingle := materializePlan("single_account", "单号省心", singleTag, *bestSingle, cheapestPay, directBaseline)

	hasUncertain := slices.ContainsFunc(items, func(it BasketItemInput) bool { return it.ReturnUncertain })
	safeTag := "把可能退货的商品与大额不可退消费券拆开，降低退货损失"
	if !hasUncertain {
		safeTag = "当前商品均无高退货风险标记；若某件尺码/规格拿不准，可勾选「可能退货」重算"
	} else if bestReturnSafe.totalPay == cheapestPay && bestReturnSafe.forfeitCount == 0 && bestReturnSafe.worstLoss == 0 {
		safeTag = "既是最便宜方案，单件退货也不会连累大额券作废"
	} else if bestReturnSafe.totalPay > cheapestPay {
		safeTag = fmt.Sprintf("比最低方案多 %s，可避免单件退货倒扣/作废消费券", FormatYuan(bestReturnSafe.totalPay-cheapestPay))
	}
	planSafe := materializePlan("return_safe", "最抗退货", safeTag, *bestReturnSafe, cheapestPay, directBaseline)

	savings := directBaseline - cheapestPay
	if savings < 0 {
		savings = 0
	}

	summary := buildBasketSummary(planCheapest, planSingle, planSafe, hasUncertain, savings)
	rebateDisclaimer := ""
	if planCheapest.TotalRebateEstimateCents > 0 || planSingle.TotalRebateEstimateCents > 0 || planSafe.TotalRebateEstimateCents > 0 {
		rebateDisclaimer = "预估返利均单列展示，未从实付现金中扣除；拼多多严打自买自推返利，请勿同设备多号刷佣金以防黑号。"
	}

	return BasketOptimizeResult{
		Summary:              summary,
		ItemCount:            len(items),
		DirectBaselineCents:  directBaseline,
		DirectBaselineText:   FormatYuan(directBaseline),
		BestPayCents:         cheapestPay,
		BestPayText:          FormatYuan(cheapestPay),
		SavingsVsDirectCents: savings,
		SavingsVsDirectText:  FormatYuan(savings),
		ExactSearch:          exactSearch,
		ExpiredVouchersCount: expiredCount,
		RebateDisclaimer:     rebateDisclaimer,
		Plans:                []BasketPlan{planCheapest, planSingle, planSafe},
	}, nil
}

type scoredPlan struct {
	totalPay     int64
	totalGross   int64
	totalDisc    int64
	totalShip    int64
	totalRebate  int64
	worstLoss    int64
	forfeitCount int
	accountCount int
	orderCount   int
	orders       []BasketSubOrder
}

func betterCheapest(a, b scoredPlan) bool {
	if a.totalPay != b.totalPay {
		return a.totalPay < b.totalPay
	}
	if a.forfeitCount != b.forfeitCount {
		return a.forfeitCount < b.forfeitCount
	}
	if a.accountCount != b.accountCount {
		return a.accountCount < b.accountCount
	}
	if a.orderCount != b.orderCount {
		return a.orderCount < b.orderCount
	}
	return a.worstLoss < b.worstLoss
}

func betterSingle(a, b scoredPlan) bool {
	if a.accountCount != b.accountCount {
		return a.accountCount < b.accountCount
	}
	if a.orderCount != b.orderCount {
		return a.orderCount < b.orderCount
	}
	if a.totalPay != b.totalPay {
		return a.totalPay < b.totalPay
	}
	return a.worstLoss < b.worstLoss
}

func betterReturnSafe(a, b scoredPlan) bool {
	if a.forfeitCount != b.forfeitCount {
		return a.forfeitCount < b.forfeitCount
	}
	if a.worstLoss != b.worstLoss {
		return a.worstLoss < b.worstLoss
	}
	if a.totalPay != b.totalPay {
		return a.totalPay < b.totalPay
	}
	return a.orderCount < b.orderCount
}

func materializePlan(key, label, tagline string, sp scoredPlan, cheapestPay, directBaseline int64) BasketPlan {
	orders := make([]BasketSubOrder, len(sp.orders))
	copy(orders, sp.orders)
	var warnings []string
	seenWarn := map[string]bool{}
	addWarn := func(w string) {
		if w != "" && !seenWarn[w] {
			seenWarn[w] = true
			warnings = append(warnings, w)
		}
	}
	for i := range orders {
		orders[i].OrderIndex = i + 1
		if orders[i].HealthWarning != "" {
			addWarn(orders[i].HealthWarning)
		}
		if orders[i].SelfPurchaseRisk {
			addWarn("含拼多多返利预估：严禁同设备/同 IP 自买自推或频繁切号，谨防冻佣与黑号。")
		}
		for _, al := range orders[i].Allocations {
			if al.ReturnUncertain && al.ReturnSim != nil && (len(al.ReturnSim.ForfeitedVouchers) > 0 || al.ReturnSim.ThresholdClawbackCents > 0) {
				addWarn(fmt.Sprintf("「%s」标为可能退货：%s", al.Title, al.ReturnSim.Note))
			}
		}
	}
	delta := sp.totalPay - cheapestPay
	save := directBaseline - sp.totalPay
	if save < 0 {
		save = 0
	}
	p := BasketPlan{
		Key:                      key,
		Label:                    label,
		Tagline:                  tagline,
		TotalGrossCents:          sp.totalGross,
		TotalGrossText:           FormatYuan(sp.totalGross),
		TotalDiscountCents:       sp.totalDisc,
		TotalDiscountText:        FormatYuan(sp.totalDisc),
		TotalShippingCents:       sp.totalShip,
		TotalShippingText:        FormatYuan(sp.totalShip),
		TotalPayCents:            sp.totalPay,
		TotalPayText:             FormatYuan(sp.totalPay),
		TotalRebateEstimateCents: sp.totalRebate,
		DeltaVsCheapestCents:     delta,
		SavingsVsDirectCents:     save,
		SavingsVsDirectText:      FormatYuan(save),
		WorstReturnLossCents:     sp.worstLoss,
		ForfeitableVoucherCount:  sp.forfeitCount,
		AccountCount:             sp.accountCount,
		OrderCount:               len(orders),
		Orders:                   orders,
		Warnings:                 warnings,
	}
	if sp.totalRebate > 0 {
		p.TotalRebateEstimateText = FormatYuan(sp.totalRebate)
	}
	if delta > 0 {
		p.DeltaVsCheapestText = "+" + FormatYuan(delta)
	}
	if sp.worstLoss > 0 {
		p.WorstReturnLossText = FormatYuan(sp.worstLoss)
	}
	return p
}

func buildBasketSummary(cheap, single, safe BasketPlan, hasUncertain bool, savings int64) string {
	var accNames []string
	for _, o := range cheap.Orders {
		if !slices.Contains(accNames, o.AccountLabel) {
			accNames = append(accNames, o.AccountLabel)
		}
	}
	base := fmt.Sprintf("最低总实付 %s（用 %s，共 %d 单）", cheap.TotalPayText, strings.Join(accNames, " + "), cheap.OrderCount)
	if savings > 0 {
		base += fmt.Sprintf("，比单件裸买省 %s", FormatYuan(savings))
	}
	if hasUncertain && (cheap.ForfeitableVoucherCount > 0 || cheap.WorstReturnLossCents > 0) {
		if safe.ForfeitableVoucherCount < cheap.ForfeitableVoucherCount || safe.WorstReturnLossCents < cheap.WorstReturnLossCents {
			base += fmt.Sprintf("；注意部分商品可能退货，可切换「最抗退货」方案（%s）避免作废大额券。", safe.TotalPayText)
		} else {
			base += "；注意若退掉带券子单里的单件商品，可能跌破满减门槛或作废消费券。"
		}
	} else if single.OrderCount < cheap.OrderCount && single.DeltaVsCheapestCents > 0 {
		base += fmt.Sprintf("；若想合单省心仅多 %s。", FormatYuan(single.DeltaVsCheapestCents))
	} else {
		base += "。"
	}
	return base
}

type accEvalResult struct {
	orders                []BasketSubOrder
	totalPay              int64
	totalGross            int64
	totalDisc             int64
	totalShip             int64
	totalRebate           int64
	worstUncertainLoss    int64
	uncertainForfeitCount int
}

func optimizeSingleAccount(
	items []BasketItemInput,
	acc config.BuyerAccount,
	camps []BasketCampaignPromo,
	mode uint8,
	exact bool,
) accEvalResult {
	var partitions [][][]int
	n := len(items)
	if mode == 1 {
		// Single order preferred; also check all-merged first.
		all := make([]int, n)
		for i := range n {
			all[i] = i
		}
		partitions = [][][]int{{all}}
	} else if exact && n <= 6 {
		partitions = generateAllPartitions(n)
	} else {
		partitions = generateSmartPartitions(items)
	}

	// Keep vouchers capped to top 6 by discount to preserve <5ms deterministic bound.
	vouchers := make([]config.AccountVoucher, len(acc.Vouchers))
	copy(vouchers, acc.Vouchers)
	sort.Slice(vouchers, func(i, j int) bool {
		if vouchers[i].DiscountCents != vouchers[j].DiscountCents {
			return vouchers[i].DiscountCents > vouchers[j].DiscountCents
		}
		return vouchers[i].ID < vouchers[j].ID
	})
	if len(vouchers) > 6 {
		vouchers = vouchers[:6]
	}

	var best *accEvalResult
	for _, part := range partitions {
		k := len(part)
		groups := make([][]BasketItemInput, k)
		for gi, idxs := range part {
			grp := make([]BasketItemInput, len(idxs))
			for j, idx := range idxs {
				grp[j] = items[idx]
			}
			groups[gi] = grp
		}

		// Assign each single-use voucher to one sub-order (or skip = -1) when k > 1.
		voucherAssigns := buildVoucherAssignments(len(vouchers), k, exact)
		for _, va := range voucherAssigns {
			remBalance := acc.Balances.CoinMaxDiscountCents + acc.Balances.RedPacketCents
			orders := make([]BasketSubOrder, k)
			var totalPay, totalGross, totalDisc, totalShip, totalRebate, worstLoss int64
			forfeitCount := 0
			for gi := range k {
				var gv []config.AccountVoucher
				for vi, target := range va {
					if target == gi {
						gv = append(gv, vouchers[vi])
					}
				}
				so := evalSingleSubOrder(groups[gi], acc, gv, camps, remBalance, true)
				usedBal := soPaymentBalanceUsed(so)
				remBalance -= usedBal
				if remBalance < 0 {
					remBalance = 0
				}
				orders[gi] = so
				totalPay += so.PayTotalCents
				totalGross += so.GrossCents
				totalDisc += so.TotalDiscountCents
				totalShip += so.ShippingCents
				totalRebate += so.RebateEstimateCents
				for _, al := range so.Allocations {
					if al.ReturnUncertain && al.ReturnSim != nil {
						loss := al.ReturnSim.ThresholdClawbackCents + al.ReturnSim.ForfeitedValueCents
						if loss > worstLoss {
							worstLoss = loss
						}
						forfeitCount += len(al.ReturnSim.ForfeitedVouchers)
					}
				}
			}
			cur := accEvalResult{
				orders:                orders,
				totalPay:              totalPay,
				totalGross:            totalGross,
				totalDisc:             totalDisc,
				totalShip:             totalShip,
				totalRebate:           totalRebate,
				worstUncertainLoss:    worstLoss,
				uncertainForfeitCount: forfeitCount,
			}
			if best == nil || betterAccEval(cur, *best, mode) {
				cp := cur
				best = &cp
			}
		}
	}
	return *best
}

func betterAccEval(a, b accEvalResult, mode uint8) bool {
	if mode == 2 {
		if a.uncertainForfeitCount != b.uncertainForfeitCount {
			return a.uncertainForfeitCount < b.uncertainForfeitCount
		}
		if a.worstUncertainLoss != b.worstUncertainLoss {
			return a.worstUncertainLoss < b.worstUncertainLoss
		}
	}
	if a.totalPay != b.totalPay {
		return a.totalPay < b.totalPay
	}
	if a.uncertainForfeitCount != b.uncertainForfeitCount {
		return a.uncertainForfeitCount < b.uncertainForfeitCount
	}
	if len(a.orders) != len(b.orders) {
		return len(a.orders) < len(b.orders)
	}
	return a.worstUncertainLoss < b.worstUncertainLoss
}

func soPaymentBalanceUsed(so BasketSubOrder) int64 {
	var sum int64
	for _, p := range so.AppliedPromos {
		if p.Layer == "payment_balance" {
			sum += p.DiscountCents
		}
	}
	return sum
}

func buildVoucherAssignments(vCount, k int, exact bool) [][]int {
	if vCount == 0 {
		return [][]int{{}}
	}
	if k == 1 {
		a := make([]int, vCount)
		return [][]int{a}
	}
	// Limit exponential growth: k^vCount <= 256 -> exact; otherwise assign all to each single group + round-robin.
	combos := 1
	for range vCount {
		combos *= k
		if combos > 256 {
			break
		}
	}
	if exact && combos <= 256 {
		var out [][]int
		cur := make([]int, vCount)
		var dfs func(i int)
		dfs = func(i int) {
			if i == vCount {
				cp := make([]int, vCount)
				copy(cp, cur)
				out = append(out, cp)
				return
			}
			for g := range k {
				cur[i] = g
				dfs(i + 1)
			}
		}
		dfs(0)
		return out
	}
	var out [][]int
	for g := range k {
		a := make([]int, vCount)
		for i := range vCount {
			a[i] = g
		}
		out = append(out, a)
	}
	rr := make([]int, vCount)
	for i := range vCount {
		rr[i] = i % k
	}
	out = append(out, rr)
	return out
}

func generateAllPartitions(n int) [][][]int {
	var res [][][]int
	var cur [][]int
	var dfs func(idx int)
	dfs = func(idx int) {
		if idx == n {
			cp := make([][]int, len(cur))
			for i, g := range cur {
				gcp := make([]int, len(g))
				copy(gcp, g)
				cp[i] = gcp
			}
			res = append(res, cp)
			return
		}
		for i := range cur {
			cur[i] = append(cur[i], idx)
			dfs(idx + 1)
			cur[i] = cur[i][:len(cur[i])-1]
		}
		cur = append(cur, []int{idx})
		dfs(idx + 1)
		cur = cur[:len(cur)-1]
	}
	dfs(0)
	return res
}

func generateSmartPartitions(items []BasketItemInput) [][][]int {
	n := len(items)
	var out [][][]int
	seen := map[string]bool{}
	add := func(p [][]int) {
		var clean [][]int
		for _, g := range p {
			if len(g) == 0 {
				continue
			}
			cp := append([]int(nil), g...)
			sort.Ints(cp)
			clean = append(clean, cp)
		}
		sort.Slice(clean, func(i, j int) bool { return clean[i][0] < clean[j][0] })
		key := fmt.Sprint(clean)
		if !seen[key] {
			seen[key] = true
			out = append(out, clean)
		}
	}

	// 1. All merged.
	all := make([]int, n)
	for i := range n {
		all[i] = i
	}
	add([][]int{all})

	// 2. All split solo.
	solo := make([][]int, n)
	for i := range n {
		solo[i] = []int{i}
	}
	add(solo)

	// 3. Safe items merged + each uncertain item isolated.
	var safe []int
	var safeSplit [][]int
	for i, it := range items {
		if it.ReturnUncertain {
			safeSplit = append(safeSplit, []int{i})
		} else {
			safe = append(safe, i)
		}
	}
	if len(safe) > 0 && len(safeSplit) > 0 {
		add(append([][]int{safe}, safeSplit...))
	}

	// 4. Grouped by shop.
	shopMap := map[string][]int{}
	for i, it := range items {
		sk := strings.TrimSpace(it.ShopName)
		if sk == "" {
			sk = fmt.Sprintf("_solo_%d", i)
		}
		shopMap[sk] = append(shopMap[sk], i)
	}
	var byShop [][]int
	for _, g := range shopMap {
		byShop = append(byShop, g)
	}
	add(byShop)

	// 5. Cross-store eligible vs official-instant-off separated.
	var csYes, csNo []int
	for i, it := range items {
		if it.CrossStoreEligible && !it.OfficialInstantOff {
			csYes = append(csYes, i)
		} else {
			csNo = append(csNo, i)
		}
	}
	if len(csYes) > 0 && len(csNo) > 0 {
		add([][]int{csYes, csNo})
	}

	// 6. Isolate single observed-checkout override items.
	var nonObs []int
	var obsSplit [][]int
	for i, it := range items {
		hasAuth := slices.ContainsFunc(it.AccountOverrides, func(o BasketAccountQuote) bool {
			return o.ObservedTotalCents > 0 && isAuthoritativeStage(o.QuoteStage)
		})
		if hasAuth {
			obsSplit = append(obsSplit, []int{i})
		} else {
			nonObs = append(nonObs, i)
		}
	}
	if len(obsSplit) > 0 && len(nonObs) > 0 {
		add(append([][]int{nonObs}, obsSplit...))
	}

	return out
}

func buildPrunedAssignments(
	items []BasketItemInput,
	accounts []config.BuyerAccount,
	choices [][]int,
	campaigns map[string][]BasketCampaignPromo,
) [][]int {
	var out [][]int
	seen := map[string]bool{}
	add := func(a []int) {
		k := fmt.Sprint(a)
		if !seen[k] {
			seen[k] = true
			out = append(out, append([]int(nil), a...))
		}
	}
	// First choice per item.
	first := make([]int, len(items))
	for i, ch := range choices {
		first[i] = ch[0]
	}
	add(first)

	// Prefer each single account globally whenever allowed.
	for aIdx := range accounts {
		a := make([]int, len(items))
		for i, ch := range choices {
			if slices.Contains(ch, aIdx) {
				a[i] = aIdx
			} else {
				a[i] = ch[0]
			}
		}
		add(a)
	}

	// Per-item cheapest solo account.
	cheapestSolo := make([]int, len(items))
	for i, it := range items {
		bestIdx := choices[i][0]
		var bestPay int64 = 1<<62 - 1
		for _, aIdx := range choices[i] {
			acc := accounts[aIdx]
			fam := platformFamily(acc.Platform)
			so := evalSingleSubOrder([]BasketItemInput{it}, acc, acc.Vouchers, campaigns[fam], acc.Balances.CoinMaxDiscountCents+acc.Balances.RedPacketCents, false)
			if so.PayTotalCents < bestPay {
				bestPay = so.PayTotalCents
				bestIdx = aIdx
			}
		}
		cheapestSolo[i] = bestIdx
	}
	add(cheapestSolo)
	return out
}

func findAccountOverride(it BasketItemInput, accountID string) (BasketAccountQuote, bool) {
	for _, ov := range it.AccountOverrides {
		if ov.ObservedTotalCents <= 0 {
			continue
		}
		if ov.AccountID == accountID {
			return ov, true
		}
		if strings.HasPrefix(accountID, "public_") && (ov.AccountID == "" || ov.AccountID == "public") {
			return ov, true
		}
	}
	return BasketAccountQuote{}, false
}

func evalSingleSubOrder(
	items []BasketItemInput,
	acc config.BuyerAccount,
	assignedVouchers []config.AccountVoucher,
	camps []BasketCampaignPromo,
	availBalanceCents int64,
	withReturnSim bool,
) BasketSubOrder {
	fam := platformFamily(acc.Platform)
	so := BasketSubOrder{
		AccountID:     acc.ID,
		AccountLabel:  acc.Label,
		Platform:      acc.Platform,
		Membership:    acc.Membership,
		AppliedPromos: []BasketAppliedPromo{},
	}
	if acc.HealthNote == "return_sensitive" && len(items) > 1 {
		so.HealthWarning = fmt.Sprintf("账号「%s」标有近期退货偏多提醒，慎用合单后退单件以免降权/黑号。", acc.Label)
	}

	// Layer 3: Single-item authoritative observed checkout override always wins!
	if len(items) == 1 {
		it := items[0]
		if ov, ok := findAccountOverride(it, acc.ID); ok && (isAuthoritativeStage(ov.QuoteStage) || it.UnitPriceCents == 0) {
			gross := it.UnitPriceCents * int64(it.Qty)
			if gross <= 0 {
				gross = ov.ObservedTotalCents
			}
			obs := ov.ObservedTotalCents
			ship := ov.ShippingCents
			if ship == 0 {
				ship = it.ShippingCents
			}
			disc := gross - obs
			if disc < 0 {
				disc = 0
				gross = obs
			}
			rebate := ov.RebateEstimateCents
			if rebate == 0 {
				rebate = it.RebateEstimateCents
			}
			stageLbl := QuoteStageLabel(ov.QuoteStage)
			so.GrossCents = gross
			so.GrossText = FormatYuan(gross)
			so.TotalDiscountCents = disc
			so.TotalDiscountText = FormatYuan(disc)
			so.SubtotalAfterDiscCents = obs
			so.SubtotalAfterDiscText = FormatYuan(obs)
			so.ShippingCents = ship
			so.ShippingText = FormatYuan(ship)
			so.PayTotalCents = obs + ship
			so.PayTotalText = FormatYuan(obs + ship)
			so.RebateEstimateCents = rebate
			if rebate > 0 {
				so.RebateEstimateText = FormatYuan(rebate)
			}
			so.SelfPurchaseRisk = fam == "pdd" && rebate > 0
			so.UsedObservedQuote = true
			if disc > 0 {
				so.AppliedPromos = append(so.AppliedPromos, BasketAppliedPromo{
					Name:          fmt.Sprintf("实测%s差额", stageLbl),
					Layer:         "observed_override",
					DiscountCents: disc,
					DiscountText:  "-" + FormatYuan(disc),
					Note:          strings.TrimSpace(ov.ChannelEntry),
				})
			}
			if ov.PublicCouponCents > 0 {
				so.AppliedPromos = append(so.AppliedPromos, BasketAppliedPromo{
					Name:          "含公开隐藏券参考",
					Layer:         "info",
					DiscountCents: 0,
					DiscountText:  FormatYuan(ov.PublicCouponCents),
					Note:          "已按实付价计入，不重复扣减",
				})
			}
			so.Allocations = []BasketAllocation{{
				ItemID:              it.ID,
				RunID:               it.RunID,
				Title:               it.Title,
				SKU:                 it.SKU,
				ShopName:            it.ShopName,
				Qty:                 it.Qty,
				GrossCents:          gross,
				GrossText:           FormatYuan(gross),
				DiscountCents:       disc,
				DiscountText:        FormatYuan(disc),
				NetCents:            obs,
				NetText:             FormatYuan(obs),
				ShippingCents:       ship,
				RebateEstimateCents: rebate,
				ReturnUncertain:     it.ReturnUncertain,
				UsedObservedQuote:   true,
				ChannelEntry:        ov.ChannelEntry,
			}}
			return so
		}
	}

	n := len(items)
	grossEach := make([]int64, n)
	afterItemEach := make([]int64, n)
	var totalGross, totalItemDisc, totalAfterItem, totalShip, totalRebate int64
	for i, it := range items {
		g := it.UnitPriceCents * int64(it.Qty)
		d := minInt64(it.ItemDiscountCents*int64(it.Qty), g)
		if ov, ok := findAccountOverride(it, acc.ID); ok && g == 0 {
			g = ov.ObservedTotalCents
			d = 0
		}
		if ov, ok := findAccountOverride(it, acc.ID); ok && ov.RebateEstimateCents > 0 {
			totalRebate += ov.RebateEstimateCents
		} else {
			totalRebate += it.RebateEstimateCents
		}
		grossEach[i] = g
		afterItemEach[i] = g - d
		totalGross += g
		totalItemDisc += d
		totalAfterItem += g - d
		totalShip += it.ShippingCents
	}

	cur := totalAfterItem
	if totalItemDisc > 0 {
		so.AppliedPromos = append(so.AppliedPromos, BasketAppliedPromo{
			Name:          "单品立减 / 官方立减",
			Layer:         "item_discount",
			DiscountCents: totalItemDisc,
			DiscountText:  "-" + FormatYuan(totalItemDisc),
		})
	}

	// Track which non-refundable account vouchers are actually applied.
	type usedVoucher struct {
		name              string
		discountCents     int64
		returnsOnPartial  bool
	}
	var usedVouchers []usedVoucher

	// Step 2: Same-shop promos (store coupon vs multi-piece discount -> 2026-03-10 mutual exclusion).
	shopIndices := map[string][]int{}
	var shopOrder []string
	for i, it := range items {
		sk := strings.TrimSpace(it.ShopName)
		if sk == "" {
			sk = fmt.Sprintf("_item_%d", i)
		}
		if _, ok := shopIndices[sk]; !ok {
			shopOrder = append(shopOrder, sk)
		}
		shopIndices[sk] = append(shopIndices[sk], i)
	}

	for _, sk := range shopOrder {
		idxs := shopIndices[sk]
		var shopBase int64
		shopQty := 0
		var bestItemCoupon int64
		var bestCouponName string
		var bestCouponVoucher *config.AccountVoucher
		var multiDisc int64
		var multiLabel string

		for _, idx := range idxs {
			it := items[idx]
			shopBase += afterItemEach[idx]
			shopQty += it.Qty
			if it.PublicCouponCents > 0 {
				if it.PublicCouponCents > bestItemCoupon && shopBase >= it.PublicCouponCents {
					bestItemCoupon = it.PublicCouponCents
					bestCouponName = "公开隐藏券"
				}
			}
		}
		for _, idx := range idxs {
			it := items[idx]
			if it.StoreCouponCents > 0 && shopBase >= it.StoreCouponMinSpendCents && it.StoreCouponCents > bestItemCoupon {
				bestItemCoupon = it.StoreCouponCents
				bestCouponName = "店铺券"
				bestCouponVoucher = nil
			}
			if it.MultiPieceQty > 0 && shopQty >= it.MultiPieceQty && it.MultiPieceDiscountRate > 0 && it.MultiPieceDiscountRate < 1 {
				afterRate := applyRateHalfUp(shopBase, it.MultiPieceDiscountRate)
				md := shopBase - afterRate
				if md > multiDisc {
					multiDisc = md
					multiLabel = fmt.Sprintf("多件折（满%d件 %.1f折）", it.MultiPieceQty, it.MultiPieceDiscountRate*10)
				}
			}
		}
		for vi := range assignedVouchers {
			v := &assignedVouchers[vi]
			if v.Layer != "store_coupon" {
				continue
			}
			if v.ShopName != "" && !strings.EqualFold(strings.TrimSpace(v.ShopName), sk) {
				continue
			}
			if shopBase >= v.MinSpendCents && v.DiscountCents > bestItemCoupon {
				bestItemCoupon = v.DiscountCents
				bestCouponName = v.Name
				bestCouponVoucher = v
			}
		}

		if bestItemCoupon > 0 && multiDisc > 0 {
			if multiDisc > bestItemCoupon {
				d := minInt64(multiDisc, cur)
				cur -= d
				so.AppliedPromos = append(so.AppliedPromos, BasketAppliedPromo{
					Name:          multiLabel,
					Layer:         "shop_promo",
					DiscountCents: d,
					DiscountText:  "-" + FormatYuan(d),
					Note:          "与店铺券互斥，已择优",
				})
				so.MutexNotes = append(so.MutexNotes, fmt.Sprintf("同店「%s」(-%s) 与「%s」(-%s) 互斥，已自动选更省的多件折。", multiLabel, FormatYuan(multiDisc), bestCouponName, FormatYuan(bestItemCoupon)))
			} else {
				d := minInt64(bestItemCoupon, cur)
				cur -= d
				so.AppliedPromos = append(so.AppliedPromos, BasketAppliedPromo{
					Name:          bestCouponName,
					Layer:         "shop_promo",
					DiscountCents: d,
					DiscountText:  "-" + FormatYuan(d),
					Note:          "与多件折互斥，已择优",
				})
				if bestCouponVoucher != nil {
					usedVouchers = append(usedVouchers, usedVoucher{name: bestCouponVoucher.Name, discountCents: d, returnsOnPartial: bestCouponVoucher.PartialRefundReturnsVoucher})
				}
				so.MutexNotes = append(so.MutexNotes, fmt.Sprintf("同店「%s」(-%s) 与「%s」(-%s) 互斥，已自动选更省的券。", bestCouponName, FormatYuan(bestItemCoupon), multiLabel, FormatYuan(multiDisc)))
			}
		} else if bestItemCoupon > 0 {
			d := minInt64(bestItemCoupon, cur)
			cur -= d
			so.AppliedPromos = append(so.AppliedPromos, BasketAppliedPromo{
				Name:          bestCouponName,
				Layer:         "shop_promo",
				DiscountCents: d,
				DiscountText:  "-" + FormatYuan(d),
			})
			if bestCouponVoucher != nil {
				usedVouchers = append(usedVouchers, usedVoucher{name: bestCouponVoucher.Name, discountCents: d, returnsOnPartial: bestCouponVoucher.PartialRefundReturnsVoucher})
			}
		} else if multiDisc > 0 {
			d := minInt64(multiDisc, cur)
			cur -= d
			so.AppliedPromos = append(so.AppliedPromos, BasketAppliedPromo{
				Name:          multiLabel,
				Layer:         "shop_promo",
				DiscountCents: d,
				DiscountText:  "-" + FormatYuan(d),
			})
		}
	}

	// Step 3: Cross-store full reduction evaluated on parallel afterItem baseline.
	var csBase int64
	for i, it := range items {
		if it.CrossStoreEligible && !it.OfficialInstantOff {
			csBase += afterItemEach[i]
		}
	}
	if csBase > 0 {
		var bestCS int64
		var bestCSName string
		var bestGap *BasketGapHint
		allCS := make([]BasketCampaignPromo, 0, len(camps)+2)
		allCS = append(allCS, camps...)
		for _, v := range assignedVouchers {
			if v.Layer == "cross_store" {
				allCS = append(allCS, BasketCampaignPromo{
					Platform:       acc.Platform,
					Name:           v.Name,
					ThresholdCents: v.MinSpendCents,
					DiscountCents:  v.DiscountCents,
					Repeatable:     v.Repeatable,
					Enabled:        true,
				})
			}
		}
		for _, c := range allCS {
			if c.ThresholdCents <= 0 || c.DiscountCents <= 0 {
				continue
			}
			var disc int64
			var gap int64
			if c.Repeatable {
				times := csBase / c.ThresholdCents
				disc = times * c.DiscountCents
				rem := csBase % c.ThresholdCents
				if rem > 0 {
					gap = c.ThresholdCents - rem
				}
			} else if csBase >= c.ThresholdCents {
				disc = c.DiscountCents
			} else {
				gap = c.ThresholdCents - csBase
			}
			if disc > bestCS {
				bestCS = disc
				bestCSName = c.Name
			}
			if gap > 0 && gap <= c.ThresholdCents*2/3 {
				if bestGap == nil || gap < bestGap.NeedMoreCents {
					bestGap = &BasketGapHint{
						PromoName:      c.Name,
						NeedMoreCents:  gap,
						NeedMoreText:   FormatYuan(gap),
						ExtraSaveCents: c.DiscountCents,
						ExtraSaveText:  FormatYuan(c.DiscountCents),
						Message:        fmt.Sprintf("「%s」还差 %s，凑满可多省 %s（建议优先凑家里真要买的常备品）。", c.Name, FormatYuan(gap), FormatYuan(c.DiscountCents)),
					}
				}
			}
		}
		if bestCS > 0 {
			d := minInt64(bestCS, cur)
			cur -= d
			so.AppliedPromos = append(so.AppliedPromos, BasketAppliedPromo{
				Name:          defaultStrNonEmpty(bestCSName, "跨店满减"),
				Layer:         "cross_store",
				DiscountCents: d,
				DiscountText:  "-" + FormatYuan(d),
				Note:          fmt.Sprintf("按平行折后基价 %s 计算", FormatYuan(csBase)),
			})
		}
		if bestGap != nil {
			so.GapHints = append(so.GapHints, *bestGap)
		}
	}

	// Step 4: JD strict mutual exclusion — 京券 (multiple stackable, no threshold) vs 东券 (full reduction).
	if fam == "jd" {
		var jingSum int64
		var jingList []config.AccountVoucher
		var bestDong *config.AccountVoucher
		for vi := range assignedVouchers {
			v := assignedVouchers[vi]
			switch v.Layer {
			case "jd_jing_quan":
				jingSum += v.DiscountCents
				jingList = append(jingList, v)
			case "jd_dong_quan":
				if totalAfterItem >= v.MinSpendCents {
					if bestDong == nil || v.DiscountCents > bestDong.DiscountCents {
						cp := v
						bestDong = &cp
					}
				} else {
					gap := v.MinSpendCents - totalAfterItem
					if gap > 0 && gap <= v.MinSpendCents/2 {
						so.GapHints = append(so.GapHints, BasketGapHint{
							PromoName:      v.Name,
							NeedMoreCents:  gap,
							NeedMoreText:   FormatYuan(gap),
							ExtraSaveCents: v.DiscountCents,
							ExtraSaveText:  FormatYuan(v.DiscountCents),
							Message:        fmt.Sprintf("「%s」还差 %s，凑满可省 %s。", v.Name, FormatYuan(gap), FormatYuan(v.DiscountCents)),
						})
					}
				}
			}
		}
		if jingSum > 0 && bestDong != nil {
			if jingSum >= bestDong.DiscountCents {
				d := minInt64(jingSum, cur)
				cur -= d
				names := make([]string, len(jingList))
				for i, jv := range jingList {
					names[i] = jv.Name
					usedVouchers = append(usedVouchers, usedVoucher{name: jv.Name, discountCents: jv.DiscountCents, returnsOnPartial: jv.PartialRefundReturnsVoucher})
				}
				so.AppliedPromos = append(so.AppliedPromos, BasketAppliedPromo{
					Name:          fmt.Sprintf("京券叠加 (%d 张)", len(jingList)),
					Layer:         "jd_jing_quan",
					DiscountCents: d,
					DiscountText:  "-" + FormatYuan(d),
					Note:          strings.Join(names, " + "),
				})
				so.MutexNotes = append(so.MutexNotes, fmt.Sprintf("京东京券(-%s)与东券「%s」(-%s)互斥，已自动选京券叠加。", FormatYuan(jingSum), bestDong.Name, FormatYuan(bestDong.DiscountCents)))
			} else {
				d := minInt64(bestDong.DiscountCents, cur)
				cur -= d
				usedVouchers = append(usedVouchers, usedVoucher{name: bestDong.Name, discountCents: d, returnsOnPartial: bestDong.PartialRefundReturnsVoucher})
				so.AppliedPromos = append(so.AppliedPromos, BasketAppliedPromo{
					Name:          bestDong.Name,
					Layer:         "jd_dong_quan",
					DiscountCents: d,
					DiscountText:  "-" + FormatYuan(d),
					Note:          "与京券互斥，已择优",
				})
				so.MutexNotes = append(so.MutexNotes, fmt.Sprintf("京东东券「%s」(-%s)与京券(-%s)互斥，已自动选东券。", bestDong.Name, FormatYuan(bestDong.DiscountCents), FormatYuan(jingSum)))
			}
		} else if jingSum > 0 {
			d := minInt64(jingSum, cur)
			cur -= d
			for _, jv := range jingList {
				usedVouchers = append(usedVouchers, usedVoucher{name: jv.Name, discountCents: jv.DiscountCents, returnsOnPartial: jv.PartialRefundReturnsVoucher})
			}
			so.AppliedPromos = append(so.AppliedPromos, BasketAppliedPromo{
				Name:          fmt.Sprintf("京券叠加 (%d 张)", len(jingList)),
				Layer:         "jd_jing_quan",
				DiscountCents: d,
				DiscountText:  "-" + FormatYuan(d),
			})
		} else if bestDong != nil {
			d := minInt64(bestDong.DiscountCents, cur)
			cur -= d
			usedVouchers = append(usedVouchers, usedVoucher{name: bestDong.Name, discountCents: d, returnsOnPartial: bestDong.PartialRefundReturnsVoucher})
			so.AppliedPromos = append(so.AppliedPromos, BasketAppliedPromo{
				Name:          bestDong.Name,
				Layer:         "jd_dong_quan",
				DiscountCents: d,
				DiscountText:  "-" + FormatYuan(d),
			})
		}
	}

	// Step 5: Member discount (e.g. 88VIP 95折 on eligible items).
	if acc.MemberDiscountRate > 0 && acc.MemberDiscountRate < 1 && totalAfterItem > 0 && cur > 0 {
		var eligWeight int64
		for i, it := range items {
			if it.MemberDiscountEligible {
				eligWeight += afterItemEach[i]
			}
		}
		if eligWeight > 0 {
			eligBase := mulDivHalfUp(cur, eligWeight, totalAfterItem)
			afterMem := applyRateHalfUp(eligBase, acc.MemberDiscountRate)
			md := minInt64(eligBase-afterMem, cur)
			if md > 0 {
				cur -= md
				so.AppliedPromos = append(so.AppliedPromos, BasketAppliedPromo{
					Name:          fmt.Sprintf("会员 %.1f 折 (%s)", acc.MemberDiscountRate*10, membershipLabel(acc.Membership)),
					Layer:         "member_rate",
					DiscountCents: md,
					DiscountText:  "-" + FormatYuan(md),
				})
			}
		}
	}

	// Step 6: Platform account voucher layer (Taobao 88VIP post-discount threshold / JD PLUS subsidy / PDD month voucher).
	var bestPlatV *config.AccountVoucher
	for vi := range assignedVouchers {
		v := assignedVouchers[vi]
		applicable := (fam == "tb_tm" && v.Layer == "platform_after_discount") ||
			(fam == "jd" && v.Layer == "jd_plus_subsidy") ||
			(fam == "pdd" && v.Layer == "pdd_month_voucher")
		if !applicable {
			continue
		}
		basis := cur // Post-other-discounts remaining subtotal (2026 Taobao 88VIP & conservative JD/PDD check)
		if basis >= v.MinSpendCents {
			if bestPlatV == nil || v.DiscountCents > bestPlatV.DiscountCents {
				cp := v
				bestPlatV = &cp
			}
		} else {
			gap := v.MinSpendCents - basis
			if gap > 0 && gap <= v.MinSpendCents/2 {
				so.GapHints = append(so.GapHints, BasketGapHint{
					PromoName:      v.Name,
					NeedMoreCents:  gap,
					NeedMoreText:   FormatYuan(gap),
					ExtraSaveCents: v.DiscountCents,
					ExtraSaveText:  FormatYuan(v.DiscountCents),
					Message:        fmt.Sprintf("「%s」折后余额还差 %s，凑满可多省 %s（注意部分退货通常不退券）。", v.Name, FormatYuan(gap), FormatYuan(v.DiscountCents)),
				})
			}
		}
	}
	if bestPlatV != nil {
		d := minInt64(bestPlatV.DiscountCents, cur)
		cur -= d
		usedVouchers = append(usedVouchers, usedVoucher{name: bestPlatV.Name, discountCents: d, returnsOnPartial: bestPlatV.PartialRefundReturnsVoucher})
		note := "按扣完前置优惠后余额门槛计算"
		if !bestPlatV.PartialRefundReturnsVoucher {
			note += " · 部分退货不退券"
		}
		so.AppliedPromos = append(so.AppliedPromos, BasketAppliedPromo{
			Name:          bestPlatV.Name,
			Layer:         bestPlatV.Layer,
			DiscountCents: d,
			DiscountText:  "-" + FormatYuan(d),
			Note:          note,
		})
	}

	// Step 7: Payment-layer personal balance (淘金币 / 超级红包; never shifts parallel thresholds).
	if availBalanceCents > 0 && cur > 0 {
		use := minInt64(availBalanceCents, cur)
		cur -= use
		so.AppliedPromos = append(so.AppliedPromos, BasketAppliedPromo{
			Name:          "淘金币 / 红包抵扣（预估）",
			Layer:         "payment_balance",
			DiscountCents: use,
			DiscountText:  "-" + FormatYuan(use),
			Note:          "支付层抵扣，不影响满减门槛",
		})
	}

	totalDisc := totalGross - cur
	so.GrossCents = totalGross
	so.GrossText = FormatYuan(totalGross)
	so.TotalDiscountCents = totalDisc
	so.TotalDiscountText = FormatYuan(totalDisc)
	so.SubtotalAfterDiscCents = cur
	so.SubtotalAfterDiscText = FormatYuan(cur)
	so.ShippingCents = totalShip
	so.ShippingText = FormatYuan(totalShip)
	so.PayTotalCents = cur + totalShip
	so.PayTotalText = FormatYuan(cur + totalShip)
	so.RebateEstimateCents = totalRebate
	if totalRebate > 0 {
		so.RebateEstimateText = FormatYuan(totalRebate)
	}
	so.SelfPurchaseRisk = fam == "pdd" && totalRebate > 0

	// Step 8: Exact 1-cent proportional allocation (largest-remainder method).
	netSplits := allocateLargestRemainder(cur, afterItemEach, grossEach)
	allocs := make([]BasketAllocation, n)
	for i, it := range items {
		reb := it.RebateEstimateCents
		chEntry := ""
		if ov, ok := findAccountOverride(it, acc.ID); ok {
			if ov.RebateEstimateCents > 0 {
				reb = ov.RebateEstimateCents
			}
			chEntry = ov.ChannelEntry
		}
		netC := netSplits[i]
		discC := grossEach[i] - netC
		alloc := BasketAllocation{
			ItemID:              it.ID,
			RunID:               it.RunID,
			Title:               it.Title,
			SKU:                 it.SKU,
			ShopName:            it.ShopName,
			Qty:                 it.Qty,
			GrossCents:          grossEach[i],
			GrossText:           FormatYuan(grossEach[i]),
			DiscountCents:       discC,
			DiscountText:        FormatYuan(discC),
			NetCents:            netC,
			NetText:             FormatYuan(netC),
			ShippingCents:       it.ShippingCents,
			RebateEstimateCents: reb,
			ReturnUncertain:     it.ReturnUncertain,
			ChannelEntry:        chEntry,
		}
		if withReturnSim {
			if n == 1 {
				alloc.ReturnSim = &BasketReturnCheck{
					RefundCashCents: cur,
					RefundCashText:  FormatYuan(cur),
					Note:            "独立成单：整单退货不连累其他商品；若优惠券仍在有效期内通常按平台规则退回。",
				}
			} else {
				rest := make([]BasketItemInput, 0, n-1)
				for j := range n {
					if j != i {
						rest = append(rest, items[j])
					}
				}
				withoutI := evalSingleSubOrder(rest, acc, assignedVouchers, camps, availBalanceCents, false)
				refundCash := cur - withoutI.SubtotalAfterDiscCents
				if refundCash < 0 {
					refundCash = 0
				}
				if refundCash > cur {
					refundCash = cur
				}
				clawback := netC - refundCash
				if clawback < 0 {
					clawback = 0
				}
				var forfeited []string
				var forfeitVal int64
				for _, uv := range usedVouchers {
					if !uv.returnsOnPartial {
						forfeited = append(forfeited, uv.name)
						forfeitVal += uv.discountCents
					}
				}
				noteParts := []string{fmt.Sprintf("预计退回现金约 %s（以售后预览为准）", FormatYuan(refundCash))}
				if clawback > 0 {
					noteParts = append(noteParts, fmt.Sprintf("跌破门槛倒扣约 %s", FormatYuan(clawback)))
				}
				if len(forfeited) > 0 {
					noteParts = append(noteParts, fmt.Sprintf("部分退货不退券：%s", strings.Join(forfeited, "、")))
				}
				rc := &BasketReturnCheck{
					RefundCashCents:        refundCash,
					RefundCashText:         FormatYuan(refundCash),
					ThresholdClawbackCents: clawback,
					ForfeitedVouchers:      forfeited,
					ForfeitedValueCents:    forfeitVal,
					Note:                   strings.Join(noteParts, "；"),
				}
				if clawback > 0 {
					rc.ThresholdClawbackText = FormatYuan(clawback)
				}
				alloc.ReturnSim = rc
			}
		}
		allocs[i] = alloc
	}
	so.Allocations = allocs
	return so
}

// allocateLargestRemainder splits total integer cents across items proportionally so sum(out) == total exactly.
func allocateLargestRemainder(total int64, primaryWeights, fallbackWeights []int64) []int64 {
	n := len(primaryWeights)
	out := make([]int64, n)
	if n == 0 || total <= 0 {
		return out
	}
	weights := primaryWeights
	var sumW int64
	for _, w := range weights {
		if w > 0 {
			sumW += w
		}
	}
	if sumW == 0 {
		weights = fallbackWeights
		for _, w := range weights {
			if w > 0 {
				sumW += w
			}
		}
	}
	if sumW == 0 {
		base := total / int64(n)
		rem := total % int64(n)
		for i := range n {
			out[i] = base
			if int64(i) < rem {
				out[i]++
			}
		}
		return out
	}

	type remItem struct {
		idx int
		rem *big.Int
	}
	rems := make([]remItem, n)
	den := big.NewInt(sumW)
	totalBig := big.NewInt(total)
	var assigned int64
	for i := range n {
		w := weights[i]
		if w < 0 {
			w = 0
		}
		num := new(big.Int).Mul(totalBig, big.NewInt(w))
		q, r := new(big.Int).QuoRem(num, den, new(big.Int))
		out[i] = q.Int64()
		assigned += out[i]
		rems[i] = remItem{idx: i, rem: r}
	}
	left := total - assigned
	sort.Slice(rems, func(i, j int) bool {
		cmp := rems[i].rem.Cmp(rems[j].rem)
		if cmp != 0 {
			return cmp > 0
		}
		return rems[i].idx < rems[j].idx
	})
	for i := 0; i < len(rems) && left > 0; i++ {
		out[rems[i].idx]++
		left--
	}
	return out
}

func membershipLabel(m string) string {
	switch m {
	case "88vip":
		return "88VIP"
	case "jd_plus":
		return "JD PLUS"
	case "pdd_month_card_v3":
		return "省钱月卡 V3"
	case "pdd_month_card":
		return "省钱月卡"
	default:
		return "普通号"
	}
}

func defaultPlatform(a, b string) string {
	if strings.TrimSpace(a) != "" {
		return strings.TrimSpace(a)
	}
	return strings.TrimSpace(b)
}

func defaultStrNonEmpty(a, fb string) string {
	if strings.TrimSpace(a) != "" {
		return strings.TrimSpace(a)
	}
	return fb
}
