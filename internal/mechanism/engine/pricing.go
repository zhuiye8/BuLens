package engine

import (
	"fmt"
	"math"
	"math/big"
	"strconv"
	"strings"
)

const defaultRefundAccountingNote = "留货真实成本 = 原实付现金 − 售后预览/实际退回现金 + 自付退运费 − 运费险实际赔款；退券、京豆、礼金单列。本单运费保障与活动资格以平台页面和承保结果为准。"

// YuanToCents converts a yuan float at the extraction boundary to exact integer cents (half-up).
func YuanToCents(y float64) int64 {
	if math.IsNaN(y) || math.IsInf(y, 0) || y <= 0 {
		return 0
	}
	// Legacy YAML and JSON express yuan as a decimal. Preserve its shortest
	// round-tripping spelling, including half-cent values such as 1.005.
	decimal := strconv.FormatFloat(y, 'f', -1, 64)
	whole, fraction, _ := strings.Cut(decimal, ".")
	fraction += "000"
	cents, err := strconv.ParseInt(whole+fraction[:2], 10, 64)
	if err != nil || cents == math.MaxInt64 {
		return 0
	}
	if fraction[2] >= '5' {
		cents++
	}
	return cents
}

// FormatYuan formats integer cents cleanly as ¥123.45.
func FormatYuan(cents int64) string {
	neg := cents < 0
	if neg {
		cents = -cents
	}
	yuan := cents / 100
	rem := cents % 100
	if neg {
		return fmt.Sprintf("-¥%d.%02d", yuan, rem)
	}
	return fmt.Sprintf("¥%d.%02d", yuan, rem)
}

// mulDivHalfUp computes round_half_up(a * b / c) using big.Int to prevent int64 overflow.
func mulDivHalfUp(a, b, c int64) int64 {
	if c <= 0 || a == 0 || b == 0 {
		return 0
	}
	num := new(big.Int).Mul(big.NewInt(a), big.NewInt(b))
	den := big.NewInt(c)
	neg := num.Sign() < 0
	if neg {
		num.Neg(num)
	}
	half := new(big.Int).Rsh(den, 1)
	num.Add(num, half)
	q := new(big.Int).Quo(num, den)
	if neg {
		q.Neg(q)
	}
	return q.Int64()
}

// applyRateHalfUp multiplies cents by a discount rate (e.g. 0.95 -> 9500 / 10000).
func applyRateHalfUp(cents int64, rate float64) int64 {
	if cents <= 0 || rate <= 0 || rate >= 1 {
		return cents
	}
	bps := int64(math.Round(rate * 10000))
	return mulDivHalfUp(cents, bps, 10000)
}

// ComputePricing computes deterministic int64-cent pricing using:
//  1. Observed platform truth first (reconciled to the exact penny when provided).
//  2. Parallel threshold baseline (both store coupon & cross-store thresholds judge against
//     the same `afterItem` single-item promo baseline rather than chaining serially).
//  3. 2026-03-10 mutual exclusion between same-order store multi-piece discounts and store coupons
//     (pick the better one by default; never double-deduct both).
//  4. Honest bundle gating: speculative "退掉凑单品省 ¥X" is hidden behind TheoreticalBundleHidden
//     unless HasRealBasket && HasRefundEvidence are both true.
func ComputePricing(in PricingInput, allowSplitReturn bool) PricingBreakdown {
	stage := normalizeQuoteStage(in.QuoteStage)
	listed := YuanToCents(in.ListedPriceYuan)
	var strike int64
	if in.OriginalStrikePriceYuan != nil {
		strike = YuanToCents(*in.OriginalStrikePriceYuan)
	}
	itemDisc := YuanToCents(in.ItemDiscountYuan)
	storeCoupon := YuanToCents(in.StoreCouponYuan)
	storeCouponMin := YuanToCents(in.StoreCouponMinSpendYuan)
	extraCoupon := YuanToCents(in.ExtraCouponYuan)
	csThreshold := YuanToCents(in.CrossStoreThresholdYuan)
	csDiscount := YuanToCents(in.CrossStoreDiscountYuan)
	basketOther := YuanToCents(in.BasketOtherItemsYuan)

	storeMutuallyExcl := true
	if in.StorePromoMutuallyExcl != nil {
		storeMutuallyExcl = *in.StorePromoMutuallyExcl
	}

	out := PricingBreakdown{
		Currency:          "CNY",
		QuoteStage:        stage,
		QuoteStageLabel:   QuoteStageLabel(stage),
		ListedPriceCents:  listed,
		ListedPriceText:   FormatYuan(listed),
		DirectSteps:       []PriceStep{},
		HasRealBasket:     in.HasRealBasket,
		HasRefundEvidence: in.HasRefundEvidence,
		PromoUncertain:    in.PromoUncertain,
		PromoConfidence:   in.PromoConfidence,
		RawPromoTexts:     in.RawPromoTexts,
	}
	if strike > listed {
		out.StrikePriceCents = strike
		out.StrikePriceText = FormatYuan(strike)
	}
	if in.PlatformObservedTotalYuan != nil && *in.PlatformObservedTotalYuan >= 0 {
		obs := YuanToCents(*in.PlatformObservedTotalYuan)
		out.ObservedTotalCents = &obs
		out.ObservedTotalText = FormatYuan(obs)
	}

	if listed <= 0 {
		if out.ObservedTotalCents != nil {
			out.DirectNetPriceCents = *out.ObservedTotalCents
			out.DirectNetPriceText = out.ObservedTotalText
			out.BundleNetPriceCents = *out.ObservedTotalCents
			out.BundleNetPriceText = out.ObservedTotalText
			out.DirectSteps = []PriceStep{{
				Label:       fmt.Sprintf("平台显示总额（%s）", out.QuoteStageLabel),
				DeltaCents:  *out.ObservedTotalCents,
				ResultCents: *out.ObservedTotalCents,
			}}
			return out
		}
		out.DirectNetPriceText = "待核实"
		out.BundleNetPriceText = "待核实"
		out.PromoUncertain = true
		return out
	}

	// --- 1. Direct single-item purchase (不凑单 · 平行门槛基准) ---
	cur := listed
	directSteps := []PriceStep{{
		Label:       "当前 SKU 标价（已剥离划线原价）",
		DeltaCents:  listed,
		ResultCents: cur,
	}}

	if itemDisc > 0 {
		d := minInt64(itemDisc, cur)
		cur -= d
		lbl := "单品立减 / 官方立减"
		if in.OfficialInstantOff {
			lbl = "官方立减（单件直降）"
		}
		directSteps = append(directSteps, PriceStep{
			Label:       lbl,
			DeltaCents:  -d,
			ResultCents: cur,
		})
	}
	// Parallel threshold baseline (平行优惠门槛统一对照单品优惠价 afterItem).
	parallelBase := cur
	if in.HasRealBasket && basketOther > 0 {
		out.BasketBaseText = FormatYuan(parallelBase + basketOther)
		if csThreshold > 0 && !in.OfficialInstantOff && parallelBase+basketOther < csThreshold {
			out.BasketGapText = FormatYuan(csThreshold - parallelBase - basketOther)
		}
	}

	// 1a. Store coupon (checked against parallelBase)
	if storeCoupon > 0 && (storeCouponMin == 0 || parallelBase >= storeCouponMin) {
		d := minInt64(storeCoupon, cur)
		cur -= d
		note := "无门槛"
		if storeCouponMin > 0 {
			note = fmt.Sprintf("平行门槛基准 %s ≥ %s", FormatYuan(parallelBase), FormatYuan(storeCouponMin))
		}
		directSteps = append(directSteps, PriceStep{
			Label:       "店铺券 / 商品券",
			DeltaCents:  -d,
			ResultCents: cur,
			Note:        note,
		})
	}

	// 1b. Cross-store reduction (checked against parallelBase; skipped if official_instant_off)
	if !in.OfficialInstantOff && csThreshold > 0 && csDiscount > 0 && csDiscount < csThreshold && parallelBase >= csThreshold {
		times := int64(1)
		if in.CrossStoreRepeatable {
			times = parallelBase / csThreshold
		}
		d := minInt64(times*csDiscount, cur)
		cur -= d
		directSteps = append(directSteps, PriceStep{
			Label:       fmt.Sprintf("跨店满减（平行基准直达 %s×%d）", FormatYuan(csThreshold), times),
			DeltaCents:  -d,
			ResultCents: cur,
			Note:        fmt.Sprintf("按单品优惠价 %s 判定门槛", FormatYuan(parallelBase)),
		})
	}

	// 1c. Member discount rate (e.g. confirmed 88VIP 95折 applies after store & cross-store)
	if in.MemberDiscountRate > 0 && in.MemberDiscountRate < 1 && cur > 0 {
		next := applyRateHalfUp(cur, in.MemberDiscountRate)
		d := cur - next
		cur = next
		directSteps = append(directSteps, PriceStep{
			Label:       fmt.Sprintf("已确认会员折扣（%.1f折）", in.MemberDiscountRate*10),
			DeltaCents:  -d,
			ResultCents: cur,
		})
	}

	// 1d. Non-cash assets / confirmed extra coupon (淘金币 / 红包)
	if extraCoupon > 0 && cur > 0 {
		d := minInt64(extraCoupon, cur)
		cur -= d
		directSteps = append(directSteps, PriceStep{
			Label:       "已确认红包 / 淘金币 / 额外券",
			DeltaCents:  -d,
			ResultCents: cur,
		})
	}

	computedDirect := maxInt64(0, cur)
	out.DirectSteps = directSteps

	// Reconcile against observed platform total (truth wins if even 1 cent differs!).
	if out.ObservedTotalCents != nil {
		diff := *out.ObservedTotalCents - computedDirect
		out.ObservedDeltaCents = diff
		if diff != 0 {
			out.ObservedMismatch = true
			out.DirectSteps = append(out.DirectSteps, PriceStep{
				Label:       fmt.Sprintf("平台显示真值对齐（%s）", out.QuoteStageLabel),
				DeltaCents:  diff,
				ResultCents: *out.ObservedTotalCents,
				Note:        fmt.Sprintf("明细合计 %s 与平台显示 %s 相差 %s，已保留平台金额", FormatYuan(computedDirect), out.ObservedTotalText, FormatYuan(absInt64(diff))),
			})
		}
		out.DirectNetPriceCents = *out.ObservedTotalCents
		out.DirectNetPriceText = out.ObservedTotalText
	} else {
		out.DirectNetPriceCents = computedDirect
		out.DirectNetPriceText = FormatYuan(computedDirect)
	}

	out.BundleNetPriceCents = out.DirectNetPriceCents
	out.BundleNetPriceText = out.DirectNetPriceText

	if !allowSplitReturn {
		return out
	}

	// --- 2. Bundle / multi-piece simulation (parallel baseline + store mutual exclusion) ---
	bCur := parallelBase
	bundleSteps := []PriceStep{{
		Label:       "当前 SKU 标价",
		DeltaCents:  listed,
		ResultCents: listed,
	}}
	if itemDisc > 0 {
		d := minInt64(itemDisc, listed)
		bundleSteps = append(bundleSteps, PriceStep{
			Label:       "单品立减 / 官方立减",
			DeltaCents:  -d,
			ResultCents: bCur,
		})
	}

	var bundleKinds []string
	var formulaParts []string
	var totalKnownAddOn int64
	var primaryThreshold int64
	var primaryDiscount int64

	// 2a & 2b. Store-level promotions: multi-piece discount vs store coupon.
	// Per Taobao 2026-03-10 announcement, same-order multi-piece discount and store coupon are
	// mutually exclusive (choose best) unless explicitly marked stackable.
	hasMulti := in.MultiPieceQty >= 2 && in.MultiPieceDiscountRate > 0 && in.MultiPieceDiscountRate < 1 && parallelBase > 0
	multiSave := int64(0)
	if hasMulti {
		multiSave = parallelBase - applyRateHalfUp(parallelBase, in.MultiPieceDiscountRate)
	}

	hasStoreCoupon := storeCoupon > 0 && parallelBase > 0
	couponSave := int64(0)
	couponNeedsBundle := false
	couponAddOn := int64(0)
	if hasStoreCoupon {
		if storeCouponMin == 0 || parallelBase >= storeCouponMin {
			couponSave = minInt64(storeCoupon, parallelBase)
		} else if storeCoupon < storeCouponMin && (!in.HasRealBasket || parallelBase+basketOther >= storeCouponMin) {
			basketDenom := storeCouponMin
			if in.HasRealBasket && parallelBase+basketOther >= storeCouponMin {
				basketDenom = parallelBase + basketOther
			}
			couponSave = minInt64(mulDivHalfUp(parallelBase, storeCoupon, basketDenom), parallelBase)
			couponNeedsBundle = true
			couponAddOn = storeCouponMin - parallelBase
		}
	}

	applyMulti := false
	applyCoupon := false
	switch {
	case hasMulti && hasStoreCoupon && storeMutuallyExcl:
		if multiSave >= couponSave {
			applyMulti = true
			out.StorePromoConflictNote = fmt.Sprintf("同子单互斥择优（2026-03-10 规则）：%d件%.1f折（省 %s）与店铺券（省 %s）不可叠加，已取较优的多件折扣。",
				in.MultiPieceQty, in.MultiPieceDiscountRate*10, FormatYuan(multiSave), FormatYuan(couponSave))
		} else {
			applyCoupon = true
			out.StorePromoConflictNote = fmt.Sprintf("同子单互斥择优（2026-03-10 规则）：店铺券（省 %s）优于 %d件%.1f折（省 %s），不可叠加，已取店铺券。",
				FormatYuan(couponSave), in.MultiPieceQty, in.MultiPieceDiscountRate*10, FormatYuan(multiSave))
		}
	default:
		applyMulti = hasMulti
		applyCoupon = hasStoreCoupon
	}

	if applyMulti && multiSave > 0 {
		d := minInt64(multiSave, bCur)
		bCur -= d
		addOn := int64(in.MultiPieceQty-1) * parallelBase
		totalKnownAddOn += addOn
		bundleKinds = append(bundleKinds, "multi_piece")
		formulaParts = append(formulaParts, fmt.Sprintf("%d件%.1f折（同拍 %d 件）", in.MultiPieceQty, in.MultiPieceDiscountRate*10, in.MultiPieceQty))
		bundleSteps = append(bundleSteps, PriceStep{
			Label:       fmt.Sprintf("多件折扣（%d件%.1f折分摊）", in.MultiPieceQty, in.MultiPieceDiscountRate*10),
			DeltaCents:  -d,
			ResultCents: bCur,
			Note:        fmt.Sprintf("单件折算 -%s", FormatYuan(d)),
		})
	}
	if applyCoupon && couponSave > 0 {
		d := minInt64(couponSave, bCur)
		bCur -= d
		if couponNeedsBundle {
			totalKnownAddOn += couponAddOn
			primaryThreshold = storeCouponMin
			primaryDiscount = storeCoupon
			bundleKinds = append(bundleKinds, "store_coupon")
			formulaParts = append(formulaParts, fmt.Sprintf("同店券满%s减%s分摊 -%s", FormatYuan(storeCouponMin), FormatYuan(storeCoupon), FormatYuan(d)))
			bundleSteps = append(bundleSteps, PriceStep{
				Label:       fmt.Sprintf("同店凑单店铺券（满%s减%s）", FormatYuan(storeCouponMin), FormatYuan(storeCoupon)),
				DeltaCents:  -d,
				ResultCents: bCur,
				Note:        fmt.Sprintf("同店缺口 %s", FormatYuan(couponAddOn)),
			})
		} else {
			bundleSteps = append(bundleSteps, PriceStep{
				Label:       "店铺券 / 商品券",
				DeltaCents:  -d,
				ResultCents: bCur,
			})
		}
	}

	// 2c. Cross-store threshold reduction (parallel baseline against parallelBase; blocked if official_instant_off)
	if !in.OfficialInstantOff && csThreshold > 0 && csDiscount > 0 && csDiscount < csThreshold && bCur > 0 {
		if in.HasRealBasket && basketOther > 0 {
			// Real basket allocation: use actual basket total (A + B), NOT idealized threshold!
			basketTotal := parallelBase + basketOther
			if basketTotal >= csThreshold {
				times := int64(1)
				if in.CrossStoreRepeatable {
					times = basketTotal / csThreshold
				}
				totalDisc := times * csDiscount
				alloc := minInt64(mulDivHalfUp(parallelBase, totalDisc, basketTotal), bCur)
				bCur -= alloc
				primaryThreshold = times * csThreshold
				primaryDiscount = totalDisc
				totalKnownAddOn = basketOther
				bundleKinds = append(bundleKinds, "cross_store")
				formulaParts = append(formulaParts, fmt.Sprintf("实篮总计 %s（含凑单品 %s），满%s减%s按 %s/%s 分摊 -%s",
					FormatYuan(basketTotal), FormatYuan(basketOther), FormatYuan(primaryThreshold), FormatYuan(totalDisc),
					FormatYuan(parallelBase), FormatYuan(basketTotal), FormatYuan(alloc)))
				bundleSteps = append(bundleSteps, PriceStep{
					Label:       fmt.Sprintf("跨店满减实篮分摊（满%s减%s）", FormatYuan(primaryThreshold), FormatYuan(totalDisc)),
					DeltaCents:  -alloc,
					ResultCents: bCur,
					Note:        fmt.Sprintf("实篮分母 %s（非理想门槛）", FormatYuan(basketTotal)),
				})
			}
		} else if parallelBase < csThreshold {
			alloc := minInt64(mulDivHalfUp(parallelBase, csDiscount, csThreshold), bCur)
			addOn := csThreshold - parallelBase
			if len(bundleKinds) == 0 {
				totalKnownAddOn = addOn
			}
			primaryThreshold = csThreshold
			primaryDiscount = csDiscount
			bundleKinds = append(bundleKinds, "cross_store")
			formulaParts = append(formulaParts, fmt.Sprintf("跨店满%s减%s理想卡线估算 -%s（约差 %s）",
				FormatYuan(csThreshold), FormatYuan(csDiscount), FormatYuan(alloc), FormatYuan(addOn)))
			bCur -= alloc
			bundleSteps = append(bundleSteps, PriceStep{
				Label:       fmt.Sprintf("跨店满减估算（满%s减%s）", FormatYuan(csThreshold), FormatYuan(csDiscount)),
				DeltaCents:  -alloc,
				ResultCents: bCur,
				Note:        fmt.Sprintf("假设凑单总额恰好等于 %s", FormatYuan(csThreshold)),
			})
		} else if in.CrossStoreRepeatable && parallelBase%csThreshold != 0 {
			nextMult := (parallelBase/csThreshold + 1) * csThreshold
			totalDisc := (parallelBase/csThreshold + 1) * csDiscount
			alloc := minInt64(mulDivHalfUp(parallelBase, totalDisc, nextMult), bCur)
			addOn := nextMult - parallelBase
			if len(bundleKinds) == 0 {
				totalKnownAddOn = addOn
			}
			primaryThreshold = nextMult
			primaryDiscount = totalDisc
			bundleKinds = append(bundleKinds, "cross_store")
			formulaParts = append(formulaParts, fmt.Sprintf("每满凑下一档 %s 减 %s 理想估算 -%s（约差 %s）",
				FormatYuan(nextMult), FormatYuan(totalDisc), FormatYuan(alloc), FormatYuan(addOn)))
			bCur -= alloc
			bundleSteps = append(bundleSteps, PriceStep{
				Label:       fmt.Sprintf("跨店每满凑下一档估算（%s减%s）", FormatYuan(nextMult), FormatYuan(totalDisc)),
				DeltaCents:  -alloc,
				ResultCents: bCur,
				Note:        fmt.Sprintf("假设凑单后总额恰好等于 %s", FormatYuan(nextMult)),
			})
		} else {
			times := int64(1)
			if in.CrossStoreRepeatable {
				times = parallelBase / csThreshold
			}
			d := minInt64(times*csDiscount, bCur)
			bCur -= d
			bundleSteps = append(bundleSteps, PriceStep{
				Label:       fmt.Sprintf("跨店满减（单件已满 %s×%d）", FormatYuan(csThreshold), times),
				DeltaCents:  -d,
				ResultCents: bCur,
			})
		}
	}

	if in.MemberDiscountRate > 0 && in.MemberDiscountRate < 1 && bCur > 0 {
		next := applyRateHalfUp(bCur, in.MemberDiscountRate)
		d := bCur - next
		bCur = next
		bundleSteps = append(bundleSteps, PriceStep{
			Label:       fmt.Sprintf("已确认会员折扣（%.1f折）", in.MemberDiscountRate*10),
			DeltaCents:  -d,
			ResultCents: bCur,
		})
	}

	if extraCoupon > 0 && bCur > 0 {
		d := minInt64(extraCoupon, bCur)
		bCur -= d
		bundleSteps = append(bundleSteps, PriceStep{
			Label:       "已确认红包 / 淘金币 / 额外券",
			DeltaCents:  -d,
			ResultCents: bCur,
		})
	}

	bCur = maxInt64(0, bCur)
	if len(bundleKinds) > 0 && bCur < out.DirectNetPriceCents {
		out.RefundAccountingNote = defaultRefundAccountingNote
		out.BundleSteps = bundleSteps
		out.BundleThresholdCents = primaryThreshold
		out.BundleDiscountCents = primaryDiscount
		out.BundleAddOnNeedCents = totalKnownAddOn
		out.BundleAddOnNeedText = FormatYuan(totalKnownAddOn)
		if len(bundleKinds) == 1 {
			out.BundleType = bundleKinds[0]
		} else {
			out.BundleType = "combined"
		}

		// P0 HONESTY GATE: only present bold "BundleApplicable / 退后省 ¥X" when backed by a real basket AND refund evidence!
		if in.HasRealBasket && in.HasRefundEvidence {
			out.BundleApplicable = true
			out.BundleNetPriceCents = bCur
			out.BundleNetPriceText = FormatYuan(bCur)
			out.SavingsVsDirectCents = out.DirectNetPriceCents - bCur
			out.SavingsVsDirectText = FormatYuan(out.SavingsVsDirectCents)
			out.BundleFormula = fmt.Sprintf("%s → 预计分摊单件 %s（较直买差额 %s，仍以售后实际退款为准）",
				strings.Join(formulaParts, " + "), out.BundleNetPriceText, out.SavingsVsDirectText)
		} else {
			out.TheoreticalBundleHidden = true
			out.TheoreticalBundleCents = bCur
			out.TheoreticalBundleText = FormatYuan(bCur)
			missingWhy := "缺少真实凑单购物篮与退款凭据"
			if in.HasRealBasket && !in.HasRefundEvidence {
				missingWhy = "缺少平台售后退款预览凭据（京东部分东券需全退才返券）"
			} else if !in.HasRealBasket && in.HasRefundEvidence {
				missingWhy = "缺少实际凑单商品总额（理想卡线分摊偏乐观）"
			}
			out.TheoreticalBundleNote = fmt.Sprintf("默认收起：%s。若理想卡线试算约 %s（%s），不作为保证到手价。",
				missingWhy, out.TheoreticalBundleText, strings.Join(formulaParts, "；"))
			out.BundleFormula = out.TheoreticalBundleNote
		}
	}

	return out
}

func normalizeQuoteStage(s QuoteStage) QuoteStage {
	switch s {
	case QuoteStageDetailDisplay, QuoteStagePromoPopup, QuoteStageCartSubtotal, QuoteStageCheckoutPreview, QuoteStagePaidActual:
		return s
	default:
		return QuoteStageUnknown
	}
}

func minInt64(a, b int64) int64 {
	if a < b {
		return a
	}
	return b
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

func absInt64(a int64) int64 {
	if a < 0 {
		return -a
	}
	return a
}
