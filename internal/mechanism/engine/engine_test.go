package engine_test

import (
	"testing"

	"buylens/internal/mechanism/config"
	"buylens/internal/mechanism/engine"
)

func TestComputePricingTable(t *testing.T) {
	obs215 := 215.0
	cases := []struct {
		name               string
		in                 engine.PricingInput
		wantDirectCents    int64
		wantBundleCents    int64
		wantBundleApp      bool
		wantTheoHidden     bool
		wantTheoCents      int64
		wantObservedMis    bool
		wantConflictLogged bool
	}{
		{
			name:            "no promos exact penny",
			in:              engine.PricingInput{ListedPriceYuan: 199.95},
			wantDirectCents: 19995,
			wantBundleCents: 19995,
			wantBundleApp:   false,
		},
		{
			name: "no real basket hides speculative cross store bundle",
			in: engine.PricingInput{
				ListedPriceYuan:         239,
				ItemDiscountYuan:        20,
				CrossStoreThresholdYuan: 300,
				CrossStoreDiscountYuan:  50,
				CrossStoreRepeatable:    true,
			},
			wantDirectCents: 21900,
			wantBundleCents: 21900,
			wantBundleApp:   false,
			wantTheoHidden:  true,
			wantTheoCents:   18250,
		},
		{
			name: "real basket A=240 B=80 total 320 allocates 22.50 not 24.00",
			in: engine.PricingInput{
				ListedPriceYuan:         240,
				CrossStoreThresholdYuan: 300,
				CrossStoreDiscountYuan:  30,
				HasRealBasket:           true,
				BasketOtherItemsYuan:    80,
				HasRefundEvidence:       true,
			},
			wantDirectCents: 24000,
			wantBundleCents: 21750, // 240 - 240*30/320 = 240 - 22.50 = 217.50
			wantBundleApp:   true,
		},
		{
			name: "parallel threshold store 300-40 AND cross store 300-50 both hit",
			in: engine.PricingInput{
				ListedPriceYuan:         300,
				StoreCouponYuan:         40,
				StoreCouponMinSpendYuan: 300,
				CrossStoreThresholdYuan: 300,
				CrossStoreDiscountYuan:  50,
			},
			wantDirectCents: 21000,
			wantBundleCents: 21000,
			wantBundleApp:   false,
		},
		{
			name: "2026-03-10 mutual exclusion: 2 for 80pct vs store coupon 20 picks 160 not 140",
			in: engine.PricingInput{
				ListedPriceYuan:        200,
				StoreCouponYuan:        20,
				MultiPieceQty:          2,
				MultiPieceDiscountRate: 0.80,
				HasRealBasket:          true,
				HasRefundEvidence:      true,
			},
			wantDirectCents:    18000,
			wantBundleCents:    16000,
			wantBundleApp:      true,
			wantConflictLogged: true,
		},
		{
			name: "official instant off skips cross store reduction",
			in: engine.PricingInput{
				ListedPriceYuan:         300,
				ItemDiscountYuan:        45,
				OfficialInstantOff:      true,
				CrossStoreThresholdYuan: 300,
				CrossStoreDiscountYuan:  50,
				HasRealBasket:           true,
				BasketOtherItemsYuan:    45,
				HasRefundEvidence:       true,
			},
			wantDirectCents: 25500,
			wantBundleCents: 25500,
			wantBundleApp:   false,
		},
		{
			name: "observed platform total wins on 1-cent or larger mismatch",
			in: engine.PricingInput{
				QuoteStage:                engine.QuoteStageCheckoutPreview,
				PlatformObservedTotalYuan: &obs215,
				ListedPriceYuan:           239,
				ItemDiscountYuan:          20,
			},
			wantDirectCents: 21500,
			wantBundleCents: 21500,
			wantObservedMis: true,
		},
		{
			name:            "zero listed price fail closed",
			in:              engine.PricingInput{ListedPriceYuan: 0},
			wantDirectCents: 0,
			wantBundleCents: 0,
		},
	}

	if len(cases) == 0 {
		t.Fatal("test cases must not be empty")
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := engine.ComputePricing(tc.in, true)
			if got.DirectNetPriceCents != tc.wantDirectCents {
				t.Errorf("direct = %d (%s), want %d", got.DirectNetPriceCents, got.DirectNetPriceText, tc.wantDirectCents)
			}
			if got.BundleNetPriceCents != tc.wantBundleCents {
				t.Errorf("bundle = %d (%s), want %d", got.BundleNetPriceCents, got.BundleNetPriceText, tc.wantBundleCents)
			}
			if got.BundleApplicable != tc.wantBundleApp {
				t.Errorf("bundleApplicable = %v, want %v", got.BundleApplicable, tc.wantBundleApp)
			}
			if got.TheoreticalBundleHidden != tc.wantTheoHidden {
				t.Errorf("theoreticalHidden = %v, want %v", got.TheoreticalBundleHidden, tc.wantTheoHidden)
			}
			if tc.wantTheoCents > 0 && got.TheoreticalBundleCents != tc.wantTheoCents {
				t.Errorf("theoreticalCents = %d, want %d", got.TheoreticalBundleCents, tc.wantTheoCents)
			}
			if got.ObservedMismatch != tc.wantObservedMis {
				t.Errorf("observedMismatch = %v, want %v", got.ObservedMismatch, tc.wantObservedMis)
			}
			if tc.wantConflictLogged && got.StorePromoConflictNote == "" {
				t.Errorf("expected StorePromoConflictNote for mutually exclusive promos")
			}
		})
	}
}

func TestEvaluateFailClosedLowConfidence(t *testing.T) {
	mgr, err := config.NewManager("../../../config")
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	rules, _ := mgr.GlobalRules()
	me := mgr.ActiveProfile().Profile
	bt := true
	thigh := 35.5
	leg := 23.0
	length := 101.5

	rep := engine.Evaluate(engine.ExtractedProduct{
		Title:    "纯棉宽直筒休闲裤",
		Category: "pants",
		Pricing:  engine.PricingInput{ListedPriceYuan: 199, PromoConfidence: "high"},
		Composition: engine.CompositionInput{
			Items:      []engine.MaterialEntry{{Name: "棉", Percent: 100}},
			Confidence: "low",
		},
		SizeChart: engine.SizeChartInput{
			IsFlatLay:  &bt,
			Rows:       []engine.SizeRow{{Size: "XL", ThighWidthCM: &thigh, LegOpeningCM: &leg, LengthCM: &length}},
			Confidence: "low",
		},
		ReturnPolicy: engine.ReturnPolicyInput{SevenDayReturn: &bt, FreightInsurance: &bt},
	}, rules, me)

	if rep.Verdict != engine.VerdictWarn {
		t.Fatalf("verdict = %s, want WARN (Fail-Closed)", rep.Verdict)
	}
	if !rep.FailClosedCapped {
		t.Fatalf("expected FailClosedCapped = true")
	}
	if len(rep.MissingFields) < 2 {
		t.Fatalf("expected >= 2 missing fields, got %v", rep.MissingFields)
	}
	if len(rep.NextScreenshotHints) == 0 {
		t.Fatalf("expected actionable NextScreenshotHints")
	}
}

func TestHalfCentAndBasketThreshold(t *testing.T) {
	if got := engine.YuanToCents(1.005); got != 101 {
		t.Errorf("half cent rounded to %d", got)
	}
	p := engine.ComputePricing(engine.PricingInput{ListedPriceYuan: 200, StoreCouponYuan: 40, StoreCouponMinSpendYuan: 300, HasRealBasket: true, BasketOtherItemsYuan: 50, HasRefundEvidence: true, CrossStoreThresholdYuan: 300, CrossStoreDiscountYuan: 30}, true)
	if p.BundleApplicable || p.BasketBaseText != "¥250.00" || p.BasketGapText != "¥50.00" {
		t.Fatalf("ineligible basket received discount: %+v", p)
	}
}

func TestFamilyHardPreferences(t *testing.T) {
	mgr, err := config.NewManager("../../../config")
	if err != nil {
		t.Fatal(err)
	}
	rules, _ := mgr.GlobalRules()
	member := mgr.ActiveProfile().Profile
	member.CategoryConstraints = map[string]map[string]any{"pants": {"pure_cotton_only": true}, "shoes": {"no_laces": true}}
	yes := true
	product := engine.ExtractedProduct{Title: "宽松休闲裤", Category: "pants", Pricing: engine.PricingInput{ListedPriceYuan: 99}, Composition: engine.CompositionInput{Confidence: "high", Items: []engine.MaterialEntry{{Name: "棉", Percent: 80, Part: "shell"}, {Name: "涤纶", Percent: 20, Part: "shell"}}}, ReturnPolicy: engine.ReturnPolicyInput{SevenDayReturn: &yes, FreightInsurance: &yes}}
	got := engine.Evaluate(product, rules, member)
	if got.Verdict != engine.VerdictReject {
		t.Fatal("cotton-only member accepted known blend")
	}
	product.Composition.Items = []engine.MaterialEntry{{Name: "棉", Percent: 100, Part: "lining"}}
	got = engine.Evaluate(product, rules, member)
	if got.Verdict != engine.VerdictWarn || len(got.MissingFields) == 0 {
		t.Fatal("lining mistaken for shell")
	}
	product.Category = "shoes"
	product.Title = "休闲鞋"
	product.StyleNotes.ClosureType = "系带"
	product.Composition.UpperMaterial = "牛皮"
	if engine.Evaluate(product, rules, member).Verdict != engine.VerdictReject {
		t.Fatal("lace requirement ignored")
	}
}
