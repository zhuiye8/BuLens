package engine

import (
	"strings"
	"testing"
	"time"

	"buylens/internal/mechanism/config"
)

func loadTestRules(t *testing.T) (config.GlobalRules, config.Profile, config.Profile) {
	t.Helper()
	mgr, err := config.NewManager("../../../config")
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	rules, _ := mgr.GlobalRules()
	me, err := mgr.GetProfile("me")
	if err != nil {
		t.Fatalf("get me profile: %v", err)
	}
	hh, err := mgr.GetProfile("household")
	if err != nil {
		t.Fatalf("get household profile: %v", err)
	}
	return rules, me.Profile, hh.Profile
}

func TestShareLinkFastPath_BirdcageJD(t *testing.T) {
	rules, _, hh := loadTestRules(t)
	raw := "【京东】https://3.cn/3f-8R1VC?jkl=@Q2PUyCP6Jk6Y@ MF8335 「鸟笼子防溅玄凤虎皮别墅款」\r\n点击链接直接打开 或者复制文案打开京东"
	ext, ok := InspectShareLinkFastPath(ShareLinkProbe{
		Title:          "【京东】https://3.cn/3f-8R1VC?jkl=@Q2PUyCP6Jk6Y@ MF8335 「鸟笼子防溅玄凤虎皮别墅款」",
		URL:            "https://3.cn/3f-8R1VC?jkl=@Q2PUyCP6Jk6Y@",
		AttributesText: raw,
		SliceCount:     0,
	})
	if !ok {
		t.Fatal("expected JD share link with 0 images to trigger zero-token fast-path")
	}
	if ext.Title != "鸟笼子防溅玄凤虎皮别墅款" {
		t.Fatalf("unexpected cleaned title: %q", ext.Title)
	}
	if ext.Platform != "jd" || ext.Category != "pet" || ext.Subcategory != "鹦鹉鸟笼" {
		t.Fatalf("unexpected classification: plat=%s cat=%s sub=%s", ext.Platform, ext.Category, ext.Subcategory)
	}
	if len(ext.DomainChecks) < 3 {
		t.Fatalf("expected broad pet starter domain checks, got %d", len(ext.DomainChecks))
	}

	rep := Evaluate(ext, rules, hh)
	if rep.Verdict != VerdictWarn || !rep.FailClosedCapped {
		t.Fatalf("expected fail-closed WARN, got %s (capped=%v)", rep.Verdict, rep.FailClosedCapped)
	}
	if rep.IsApparel {
		t.Fatal("birdcage must not be classified as apparel")
	}
	for _, f := range rep.Warnings {
		if f.Code == "COMPOSITION_MISSING" {
			t.Fatal("non-apparel birdcage must NOT emit clothing COMPOSITION_MISSING")
		}
	}
	hasSpecsMissing := false
	hasBulkyWarn := false
	for _, f := range rep.Warnings {
		if f.Code == "SPECS_MISSING" {
			hasSpecsMissing = true
		}
		if f.Code == "RETURN_BULKY_FREIGHT_WARN" {
			hasBulkyWarn = true
		}
	}
	if !hasSpecsMissing || !hasBulkyWarn {
		t.Fatalf("expected SPECS_MISSING and RETURN_BULKY_FREIGHT_WARN, got %+v", rep.Warnings)
	}
	for _, h := range rep.NextScreenshotHints {
		if strings.Contains(h, "水洗标") {
			t.Fatalf("birdcage hint must not ask for wash label: %q", h)
		}
	}
	note := BuildFastPathBuyerNote(rep)
	if !strings.Contains(note, "0 消耗") {
		t.Fatalf("expected zero-token explanation in note: %q", note)
	}
}

func TestShareLinkFastPath_SkipsWhenImagesOrPricePresent(t *testing.T) {
	if _, ok := InspectShareLinkFastPath(ShareLinkProbe{
		URL:        "https://3.cn/3f-8R1VC",
		SliceCount: 1,
	}); ok {
		t.Fatal("must not fast-path when image slices exist")
	}
	if _, ok := InspectShareLinkFastPath(ShareLinkProbe{
		Title:          "【京东】https://3.cn/3f-8R1VC 「鸟笼子防溅玄凤虎皮别墅款」 券后 189 元",
		URL:            "https://3.cn/3f-8R1VC",
		AttributesText: "券后 189 元",
		SliceCount:     0,
	}); ok {
		t.Fatal("must not fast-path when explicit price text exists")
	}
}

func TestSanitizeMissingNotes_HidesEnglishSchemaKeys(t *testing.T) {
	rules, _, hh := loadTestRules(t)
	ext := ExtractedProduct{
		Title:    "某款显示器",
		Category: "electronics",
		Pricing:  PricingInput{ListedPriceYuan: 0},
		MissingNotes: []string{
			"无任何价格证据，listed_price_yuan 按规则填 0，quote_stage 记为 unknown。",
			"未提供优惠原文，raw_promo_texts 为空。",
			"未写明官方联保年限",
		},
	}
	rep := Evaluate(ext, rules, hh)
	for _, mf := range rep.MissingFields {
		if strings.Contains(mf, "listed_price_yuan") || strings.Contains(mf, "quote_stage") || strings.Contains(mf, "raw_promo_texts") {
			t.Fatalf("raw JSON field leaked into MissingFields: %q", mf)
		}
	}
	foundClean := false
	for _, mf := range rep.MissingFields {
		if mf == "未写明官方联保年限" {
			foundClean = true
		}
	}
	if !foundClean {
		t.Fatalf("expected clean Chinese missing note to be kept, got %v", rep.MissingFields)
	}
}

func TestComputeUnitPrice_ExactCents(t *testing.T) {
	milk := ComputeUnitPrice(&UnitSpecInput{Amount: 250, Unit: "ml", PackCount: 12}, 3600) // 3000ml for ¥36.00 -> ¥6.00/500ml
	if milk == nil || milk.UnitPriceCents != 600 || milk.UnitPriceText != "¥6.00 / 500ml" {
		t.Fatalf("unexpected milk unit price: %+v", milk)
	}
	catFood := ComputeUnitPrice(&UnitSpecInput{Amount: 1.5, Unit: "kg"}, 12000) // 1500g for ¥120 -> ¥40.00/500g
	if catFood == nil || catFood.UnitPriceCents != 4000 {
		t.Fatalf("unexpected cat food unit price: %+v", catFood)
	}
	tissue := ComputeUnitPrice(&UnitSpecInput{Amount: 100, Unit: "sheet", PackCount: 24}, 2880) // 2400抽 for ¥28.80 -> ¥1.20/100抽
	if tissue == nil || tissue.UnitPriceCents != 120 {
		t.Fatalf("unexpected tissue unit price: %+v", tissue)
	}
}

func TestOptimizeBasket_Taobao88VIPPostDiscountAndReturnSafe(t *testing.T) {
	now := time.Date(2026, 12, 7, 16, 0, 0, 0, time.Local)
	tbAcc := config.BuyerAccount{
		ID:         "my_taobao",
		Label:      "我的淘宝 (88VIP)",
		Platform:   "taobao",
		Membership: "88vip",
		Vouchers: []config.AccountVoucher{
			{
				ID:                          "v_1000_100",
				Name:                        "88VIP 满1000减100消费券",
				Layer:                       "platform_after_discount",
				MinSpendCents:               100000,
				DiscountCents:               10000,
				StackableWithCrossStore:     true,
				PartialRefundReturnsVoucher: false,
				ExpiresAt:                   "2026-12-31",
				Enabled:                     true,
			},
			{
				ID:            "v_expired",
				Name:          "过期神券",
				Layer:         "platform_after_discount",
				MinSpendCents: 10000,
				DiscountCents: 9000,
				ExpiresAt:     "2026-11-01",
				Enabled:       true,
			},
		},
	}

	// Items: two sure-keep items (600 + 600 = 1200; minus cross-store 4*50=200 -> 1000 exact after cross-store!)
	// plus one uncertain coat (300; minus 50 cross-store -> 250).
	// Cheapest can merge all (1500 - 250 cross-store = 1250 -> -100 88VIP = 1150).
	// Return-safe isolates the uncertain coat into its own sub-order so returning it will NOT forfeit the 88VIP voucher on the two sure-keep items (still 1150 total!).
	res, err := OptimizeBasket(BasketOptimizeRequest{
		Now:      now,
		Accounts: []config.BuyerAccount{tbAcc},
		Campaigns: []BasketCampaignPromo{
			{Platform: "taobao", Name: "跨店每满300减50", ThresholdCents: 30000, DiscountCents: 5000, Repeatable: true, Enabled: true},
		},
		Items: []BasketItemInput{
			{ID: "a", Title: "玄凤鸟笼", Platform: "tmall", ShopName: "鸟具店", Qty: 1, UnitPriceCents: 60000, CrossStoreEligible: true, Verdict: VerdictPass},
			{ID: "b", Title: "空气净化器滤芯", Platform: "tmall", ShopName: "家电店", Qty: 1, UnitPriceCents: 60000, CrossStoreEligible: true, Verdict: VerdictPass},
			{ID: "c", Title: "待核实外套", Platform: "taobao", ShopName: "服装店", Qty: 1, UnitPriceCents: 30000, CrossStoreEligible: true, Verdict: VerdictWarn, ReturnUncertain: true},
		},
	})
	if err != nil {
		t.Fatalf("OptimizeBasket: %v", err)
	}
	if res.ExpiredVouchersCount != 1 {
		t.Fatalf("expected 1 expired voucher ignored, got %d", res.ExpiredVouchersCount)
	}
	if res.BestPayCents != 115000 {
		t.Fatalf("expected best pay 115000 cents (¥1150.00), got %d (%s)", res.BestPayCents, res.BestPayText)
	}
	if len(res.Plans) != 3 {
		t.Fatalf("expected 3 plans, got %d", len(res.Plans))
	}
	safe := res.Plans[2]
	if safe.Key != "return_safe" || safe.ForfeitableVoucherCount != 0 {
		t.Fatalf("expected return_safe plan to isolate uncertain item with 0 forfeitable vouchers, got %+v", safe)
	}
	if safe.OrderCount != 2 {
		t.Fatalf("expected return_safe plan to split into 2 orders, got %d", safe.OrderCount)
	}
	// Verify exact 1-cent allocation invariant on every order of every plan.
	for _, plan := range res.Plans {
		for _, o := range plan.Orders {
			var sum int64
			for _, al := range o.Allocations {
				sum += al.NetCents
			}
			if sum != o.SubtotalAfterDiscCents {
				t.Fatalf("plan %s order %d allocation sum %d != subtotal %d", plan.Key, o.OrderIndex, sum, o.SubtotalAfterDiscCents)
			}
		}
	}
}

func TestOptimizeBasket_JDJingVsDongMutualExclusionAndPLUSStack(t *testing.T) {
	now := time.Date(2026, 12, 7, 16, 0, 0, 0, time.Local)
	jdAcc := config.BuyerAccount{
		ID:         "my_jd",
		Label:      "我的京东",
		Platform:   "jd",
		Membership: "jd_plus",
		Vouchers: []config.AccountVoucher{
			{ID: "j1", Name: "京券15", Layer: "jd_jing_quan", DiscountCents: 1500, Enabled: true},
			{ID: "j2", Name: "京券20", Layer: "jd_jing_quan", DiscountCents: 2000, Enabled: true}, // stackable = 35
			{ID: "d1", Name: "东券满300减30", Layer: "jd_dong_quan", MinSpendCents: 30000, DiscountCents: 3000, Enabled: true},
			{ID: "p1", Name: "PLUS满200减20", Layer: "jd_plus_subsidy", MinSpendCents: 20000, DiscountCents: 2000, Enabled: true},
		},
	}
	res, err := OptimizeBasket(BasketOptimizeRequest{
		Now:      now,
		Accounts: []config.BuyerAccount{jdAcc},
		Items: []BasketItemInput{
			{ID: "cage", Title: "鸟笼别墅款", Platform: "jd", Qty: 1, UnitPriceCents: 30000},
		},
	})
	if err != nil {
		t.Fatalf("OptimizeBasket JD: %v", err)
	}
	// 300 - max(15+20=35, 30) = 265; PLUS 200-20 stacks -> 245 (24500 cents).
	if res.BestPayCents != 24500 {
		t.Fatalf("expected JD 24500 cents (京券35 + PLUS20, excluding 东券30), got %d", res.BestPayCents)
	}
	if len(res.Plans[0].Orders[0].MutexNotes) == 0 {
		t.Fatal("expected JD 京券/东券 mutual exclusion note")
	}
}

func TestOptimizeBasket_MultiAccountCrossPlatformAndRebateSeparate(t *testing.T) {
	now := time.Date(2026, 12, 7, 16, 0, 0, 0, time.Local)
	tb := config.BuyerAccount{ID: "tb", Label: "我的淘宝", Platform: "taobao"}
	pdd := config.BuyerAccount{ID: "pdd", Label: "老爸拼多多", Platform: "pdd"}

	res, err := OptimizeBasket(BasketOptimizeRequest{
		Now:      now,
		Accounts: []config.BuyerAccount{tb, pdd},
		Items: []BasketItemInput{
			{
				ID:             "cage",
				Title:          "玄凤鸟笼 60cm",
				Platform:       "taobao",
				Qty:            1,
				UnitPriceCents: 19900,
				AccountOverrides: []BasketAccountQuote{
					{AccountID: "tb", Platform: "taobao", ChannelEntry: "普通搜索", QuoteStage: QuoteStageCheckoutPreview, ObservedTotalCents: 17900},
					{AccountID: "pdd", Platform: "pdd", ChannelEntry: "百亿补贴", QuoteStage: QuoteStageCheckoutPreview, ObservedTotalCents: 15800, RebateEstimateCents: 600},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("OptimizeBasket cross-platform: %v", err)
	}
	// Cash pay must be ¥158.00 (NOT ¥152.00; rebate kept strictly separate!).
	if res.BestPayCents != 15800 {
		t.Fatalf("expected PDD cash pay 15800 cents without deducting rebate, got %d", res.BestPayCents)
	}
	o := res.Plans[0].Orders[0]
	if o.AccountID != "pdd" || o.RebateEstimateCents != 600 || !o.SelfPurchaseRisk {
		t.Fatalf("expected pdd order with separate rebate & self-purchase risk flag, got %+v", o)
	}
}

func TestAllocateLargestRemainder_ExactSumOnThreeWaySplit(t *testing.T) {
	got := allocateLargestRemainder(10000, []int64{100, 100, 100}, nil)
	if len(got) != 3 || got[0]+got[1]+got[2] != 10000 {
		t.Fatalf("expected exact sum 10000, got %v", got)
	}
	if got[0] != 3334 || got[1] != 3333 || got[2] != 3333 {
		t.Fatalf("unexpected deterministic remainder split: %v", got)
	}
}

func TestOptimizeBasket_Performance10Items(t *testing.T) {
	items := make([]BasketItemInput, 10)
	for i := range 10 {
		items[i] = BasketItemInput{
			ID:                 string(rune('a' + i)),
			Title:              "商品",
			Platform:           "taobao",
			ShopName:           "店A",
			Qty:                1,
			UnitPriceCents:     9900 + int64(i)*1000,
			CrossStoreEligible: true,
			ReturnUncertain:    i%3 == 0,
		}
	}
	start := time.Now()
	res, err := OptimizeBasket(BasketOptimizeRequest{
		Items: items,
		Accounts: []config.BuyerAccount{
			{ID: "tb1", Label: "我的淘宝", Platform: "taobao", Membership: "88vip"},
			{ID: "tb2", Label: "老妈淘宝", Platform: "taobao", Membership: "none"},
		},
		Campaigns: []BasketCampaignPromo{
			{Platform: "taobao", Name: "每满300减50", ThresholdCents: 30000, DiscountCents: 5000, Repeatable: true, Enabled: true},
		},
	})
	if err != nil {
		t.Fatalf("10-item optimize failed: %v", err)
	}
	if elapsed := time.Since(start); elapsed > 200*time.Millisecond {
		t.Fatalf("10-item optimize too slow: %s", elapsed)
	}
	if res.BestPayCents <= 0 || len(res.Plans) != 3 {
		t.Fatalf("unexpected 10-item result: %+v", res)
	}
}
