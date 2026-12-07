package engine

import (
	"fmt"
	"math"
	"slices"
	"strings"

	"buylens/internal/mechanism/config"
)

// Evaluate performs 100% deterministic anti-trick auditing, size matching, net-price arithmetic,
// part-aware composition verification, GB/T 14272-2021 down label checking, laundry habit alerts,
// actionable next-screenshot guidance, and Fail-Closed verdict capping.
func Evaluate(ext ExtractedProduct, rules config.GlobalRules, profile config.Profile) AuditReport {
	items := make([]MaterialEntry, len(ext.Composition.Items))
	copy(items, ext.Composition.Items)
	for i := range items {
		items[i].Part = normalizeMaterialPart(items[i].Part)
	}

	category := normalizeCategory(ext.Category)
	isApparel := IsApparelCategory(category)
	report := AuditReport{
		ProfileID:           profile.ProfileMeta.ID,
		ProfileDisplayName:  profile.ProfileMeta.DisplayName,
		Category:            category,
		CategoryLabel:       CategoryLabel(category),
		Subcategory:         strings.TrimSpace(ext.Subcategory),
		IsApparel:           isApparel,
		FastPathReason:      strings.TrimSpace(ext.FastPathReason),
		ShopName:            strings.TrimSpace(ext.ShopName),
		Title:               strings.TrimSpace(ext.Title),
		ProductURL:          strings.TrimSpace(ext.URL),
		Platform:            strings.TrimSpace(ext.Platform),
		ColorOrSKU:          strings.TrimSpace(ext.ColorOrSKU),
		ChannelEntry:        strings.TrimSpace(ext.ChannelEntry),
		RedFlags:            []Finding{},
		Warnings:            []Finding{},
		Passes:              []Finding{},
		MissingFields:       []string{},
		NextScreenshotHints: []string{},
		LaundryAlerts:       []LaundryAlert{},
		MaterialSummary: MaterialSummary{
			Items:           items,
			StandardCode:    strings.TrimSpace(ext.Composition.StandardCode),
			DownType:        strings.TrimSpace(ext.Composition.DownType),
			FabricWeightGSM: ext.Composition.FabricWeightGSM,
			FabricWeightOz:  ext.Composition.FabricWeightOz,
			DownClusterPct:  ext.Composition.DownClusterPct,
			DownFillWeightG: ext.Composition.DownFillWeightG,
			UpperMaterial:   strings.TrimSpace(ext.Composition.UpperMaterial),
			SoleThicknessCM: ext.Composition.SoleThicknessCM,
			Confidence:      normalizeConfidence(ext.Composition.Confidence),
			SourceNote:      ext.Composition.SourceNote,
			EvidenceSlices:  ext.Composition.EvidenceSlices,
		},
	}

	addFinding := func(f Finding) {
		switch f.Severity {
		case "reject":
			report.RedFlags = append(report.RedFlags, f)
		case "warn":
			report.Warnings = append(report.Warnings, f)
		default:
			report.Passes = append(report.Passes, f)
		}
	}
	addHint := func(h string) {
		h = strings.TrimSpace(h)
		if h != "" && !slices.Contains(report.NextScreenshotHints, h) {
			report.NextScreenshotHints = append(report.NextScreenshotHints, h)
		}
	}

	// 1. Pricing calculation (truth-first + parallel baseline + store mutual exclusion)
	report.RuleChecksCount++
	report.Pricing = ComputePricing(ext.Pricing, rules.PricingLogic.AllowSplitReturnCalc)
	report.Pricing.ChannelEntry = report.ChannelEntry
	report.Pricing.SelectedSKU = report.ColorOrSKU
	if report.Pricing.ListedPriceCents <= 0 && report.Pricing.ObservedTotalCents == nil {
		report.MissingFields = append(report.MissingFields, "商品标价与平台显示价均缺失")
		if isApparel {
			addHint("请截取选中目标颜色/尺码后的「价格 + 优惠明细」或结算待付预览页。")
		} else {
			addHint("请截取选中目标规格后的「价格 + 优惠明细」或结算待付预览页。")
		}
		detailMsg := "请先选定规格并截取价格或结算预览页后重审，系统拒绝猜测价格。"
		if isApparel {
			detailMsg = "请先选定颜色/尺码并截取价格或结算预览页后重审，系统拒绝猜测价格。"
		}
		addFinding(Finding{
			Code:     "PRICE_MISSING",
			Severity: "warn",
			Title:    "未识别到有效报价",
			Detail:   detailMsg,
			RuleRef:  "pricing_logic",
		})
	} else {
		baseUnitCents := report.Pricing.DirectNetPriceCents
		if report.Pricing.ObservedTotalCents != nil && *report.Pricing.ObservedTotalCents > 0 {
			baseUnitCents = *report.Pricing.ObservedTotalCents
		}
		report.UnitPrice = ComputeUnitPrice(ext.UnitSpec, baseUnitCents)
		if report.Pricing.ObservedMismatch {
			addFinding(Finding{
				Code:     "PRICE_MISMATCH_OBSERVED",
				Severity: "warn",
				Title:    fmt.Sprintf("优惠明细未对齐（以平台显示 %s 为准）", report.Pricing.ObservedTotalText),
				Detail:   fmt.Sprintf("已按%s保留平台金额 %s，与提取出的分项优惠试算相差 %s；可能含未识别券、专属权益或限额。", report.Pricing.QuoteStageLabel, report.Pricing.ObservedTotalText, FormatYuan(absInt64(report.Pricing.ObservedDeltaCents))),
				RuleRef:  "pricing_logic.observed_reconcile",
			})
			addHint("若需核对差额，请点开并截取「优惠明细」弹窗完整列表。")
		}
		if report.Pricing.StorePromoConflictNote != "" {
			addFinding(Finding{
				Code:     "STORE_PROMO_MUTUAL_EXCL",
				Severity: "pass",
				Title:    "已按店铺优惠互斥择优处理（未重复扣减）",
				Detail:   report.Pricing.StorePromoConflictNote,
				RuleRef:  "pricing_logic.mutual_exclusion",
			})
		}
		if rules.PricingLogic.WarnWhenPromoUncertain && (ext.Pricing.PromoUncertain || normalizeConfidence(ext.Pricing.PromoConfidence) == "low") {
			addFinding(Finding{
				Code:     "PROMO_UNCERTAIN",
				Severity: "warn",
				Title:    "这张券能不能用，还需看结算页",
				Detail:   "详情页展示价可能包含未领取券或限人群权益，下单前请截取购物车/结算待付预览页确认。",
				RuleRef:  "pricing_logic",
			})
			addHint("请打开所选规格的「优惠明细」弹窗或结算预览页截图（注意避开手机号/地址）。")
		}
	}

	// 2. Material composition (apparel) OR universal specs & domain pitfall pack (non-apparel)
	compConf := normalizeConfidence(ext.Composition.Confidence)
	hasComposition := len(items) > 0 || (category == "shoes" && strings.TrimSpace(ext.Composition.UpperMaterial) != "")
	titleLower := strings.ToLower(report.Title)

	if isApparel {
		if rules.FailClosed.RequireCompositionForPass {
			report.RuleChecksCount++
			if !hasComposition {
				report.MissingFields = append(report.MissingFields, "水洗标 / 真实材质成分表缺失")
				if category == "shoes" {
					addHint("请截取商品参数表中的「帮面材质 / 鞋底厚度」行。")
				} else {
					addHint("请截取详情页底部或吊牌的「水洗标 / 面料成分表」高清局部图。")
				}
				addFinding(Finding{
					Code:     "COMPOSITION_MISSING",
					Severity: "warn",
					Title:    "未识别到真实材质成分表",
					Detail:   "还没看到水洗标或成分百分比，请补一张清晰标签照。",
					RuleRef:  "fail_closed.require_composition_for_pass",
				})
			} else if !confidenceMeets(compConf, rules.FailClosed.MinConfidenceForPass) {
				report.MissingFields = append(report.MissingFields, "材质标签字迹不清")
				addHint("水洗标字迹偏糊，请放大或单独框选「面料成分表」局部重截。")
				addFinding(Finding{
					Code:           "COMPOSITION_LOW_CONF",
					Severity:       "warn",
					Title:          "标签字迹不够清楚",
					Detail:         "识别结果存在不确定性，建议框选放大后的高清成分表补审。",
					RuleRef:        "fail_closed.min_confidence_for_pass",
					EvidenceSlices: ext.Composition.EvidenceSlices,
				})
			}
		}
	} else {
		evaluateNonApparelPack(&report, ext, rules, addFinding, addHint)
	}

	// Determine whether part-level annotations (shell vs lining/trim/filling) exist.
	shellItems, hasShellPart := filterShellItems(items)
	evalItems := items
	partScope := "all"
	if hasShellPart {
		evalItems = shellItems
		partScope = "shell"
	}
	totalEvalPct := sumCompositionPct(evalItems)

	for _, mat := range rules.HighValueMaterials {
		matchedKW, isImitation := matchTitleMaterial(titleLower, mat.TitleKeywords)
		if matchedKW == "" {
			continue
		}
		report.RuleChecksCount++
		minPct := mat.MinPct
		if minPct <= 0 {
			minPct = rules.ConceptAddition.MinPct
		}
		if isImitation {
			report.MaterialSummary.ClaimedHighValue = append(report.MaterialSummary.ClaimedHighValue, MaterialClaimCheck{
				MaterialID:     mat.ID,
				DisplayName:    mat.DisplayName,
				MatchedKeyword: "仿" + matchedKW,
				PartEvaluated:  partScope,
				MinRequiredPct: minPct,
				Status:         "imitation",
			})
			addFinding(Finding{
				Code:     "IMITATION_MATERIAL",
				Severity: "warn",
				Title:    fmt.Sprintf("标题标注仿制材质（仿%s）", mat.DisplayName),
				Detail:   "商品已明示为仿制/合成材质，请按普通化纤或合成材质标准评估性价比。",
				RuleRef:  "high_value_materials." + mat.ID,
			})
			continue
		}

		// Shoes qualitative leather check — report verified material name WITHOUT fabricating ActualPct: 100!
		if mat.ID == "leather" && category == "shoes" && len(items) == 0 && strings.TrimSpace(ext.Composition.UpperMaterial) != "" {
			upper := strings.TrimSpace(ext.Composition.UpperMaterial)
			upperLower := strings.ToLower(upper)
			if containsAny(upperLower, mat.CompositionAliases) {
				report.MaterialSummary.ClaimedHighValue = append(report.MaterialSummary.ClaimedHighValue, MaterialClaimCheck{
					MaterialID:           mat.ID,
					DisplayName:          mat.DisplayName,
					MatchedKeyword:       matchedKW,
					PartEvaluated:        "upper",
					ActualPct:            nil, // 定性材质确认，不臆造 100% 定量占比
					VerifiedMaterialName: upper,
					MinRequiredPct:       minPct,
					Status:               "pass",
				})
				addFinding(Finding{
					Code:           "MATERIAL_VERIFIED",
					Severity:       "pass",
					Title:          fmt.Sprintf("鞋面材质标示核验通过（%s）", upper),
					Detail:         fmt.Sprintf("标题宣称「%s」，详情参数标示为「%s」（定性核对，不含面积百分比）。", matchedKW, upper),
					RuleRef:        "high_value_materials.leather",
					EvidenceSlices: ext.Composition.EvidenceSlices,
				})
			} else {
				sev := normalizeSeverity(rules.ConceptAddition.Severity, "reject")
				report.MaterialSummary.ClaimedHighValue = append(report.MaterialSummary.ClaimedHighValue, MaterialClaimCheck{
					MaterialID:           mat.ID,
					DisplayName:          mat.DisplayName,
					MatchedKeyword:       matchedKW,
					PartEvaluated:        "upper",
					ActualPct:            nil,
					VerifiedMaterialName: upper,
					MinRequiredPct:       minPct,
					Status:               "concept_addition",
				})
				addFinding(Finding{
					Code:           "CONCEPT_ADDITION_LEATHER",
					Severity:       sev,
					Title:          fmt.Sprintf("标题写「%s」，标示实为「%s」", matchedKW, upper),
					Detail:         "鞋面参数标示材质与标题高价值真皮宣称不符，判定为材质虚标/概念性宣传。",
					RuleRef:        "high_value_materials.leather",
					EvidenceSlices: ext.Composition.EvidenceSlices,
				})
			}
			continue
		}

		// GB/T 14272-2021 strict down evaluation (never confuse "90% 白鸭绒" with explicit "绒子含量 90%").
		if mat.ID == "down" {
			checkDownRules(&report, ext, items, rules, matchedKW, addFinding, addHint)
			continue
		}

		// Never yell 0% fraud if no composition table was extracted!
		if len(evalItems) == 0 {
			report.MaterialSummary.ClaimedHighValue = append(report.MaterialSummary.ClaimedHighValue, MaterialClaimCheck{
				MaterialID:     mat.ID,
				DisplayName:    mat.DisplayName,
				MatchedKeyword: matchedKW,
				PartEvaluated:  partScope,
				MinRequiredPct: minPct,
				Status:         "unverified",
			})
			msg := fmt.Sprintf("未核验标题宣称的「%s」真实占比", mat.DisplayName)
			if !slices.Contains(report.MissingFields, msg) {
				report.MissingFields = append(report.MissingFields, msg)
			}
			addHint(fmt.Sprintf("请补截水洗标「面料成分」局部，核验标题宣称的「%s」占比。", mat.DisplayName))
			continue
		}

		actualPct, evidence := sumMaterialAliases(evalItems, mat.CompositionAliases)
		if actualPct == 0 && totalEvalPct < 50 {
			report.MaterialSummary.ClaimedHighValue = append(report.MaterialSummary.ClaimedHighValue, MaterialClaimCheck{
				MaterialID:     mat.ID,
				DisplayName:    mat.DisplayName,
				MatchedKeyword: matchedKW,
				PartEvaluated:  partScope,
				MinRequiredPct: minPct,
				Status:         "unverified",
			})
			report.MissingFields = append(report.MissingFields, fmt.Sprintf("成分表不完整（仅合计 %.1f%%），无法确认「%s」真实占比", totalEvalPct, mat.DisplayName))
			addHint(fmt.Sprintf("当前成分表未完整展示，请补截完整「面料」成分列表以核验「%s」。", mat.DisplayName))
			continue
		}

		partLabel := "水洗标成分"
		if partScope == "shell" {
			partLabel = "主面料（不含里料/辅料）"
		}
		pctCopy := actualPct
		if actualPct < minPct {
			// Guard against triggering a REJECT when composition confidence is low (Fail-Closed -> WARN instead).
			sev := normalizeSeverity(rules.ConceptAddition.Severity, "reject")
			if !confidenceMeets(compConf, rules.FailClosed.MinConfidenceForPass) {
				sev = "warn"
			}
			report.MaterialSummary.ClaimedHighValue = append(report.MaterialSummary.ClaimedHighValue, MaterialClaimCheck{
				MaterialID:     mat.ID,
				DisplayName:    mat.DisplayName,
				MatchedKeyword: matchedKW,
				PartEvaluated:  partScope,
				ActualPct:      &pctCopy,
				MinRequiredPct: minPct,
				Status:         "concept_addition",
			})
			detail := fmt.Sprintf("标题宣称含%s（关键词「%s」），但%s标示的占比只有 %.1f%%，低于家人设定的 %.1f%%。不值得为这个材质多付钱。",
				mat.DisplayName, matchedKW, partLabel, actualPct, minPct)
			addFinding(Finding{
				Code:           "CONCEPT_ADDITION_" + strings.ToUpper(mat.ID),
				Severity:       sev,
				Title:          fmt.Sprintf("标题写%s，%s只有 %.1f%%", mat.DisplayName, shortPart(partScope), actualPct),
				Detail:         detail,
				RuleRef:        "concept_addition.min_pct",
				EvidenceSlices: mergeSlices(evidence, ext.Composition.EvidenceSlices),
			})
		} else {
			report.MaterialSummary.ClaimedHighValue = append(report.MaterialSummary.ClaimedHighValue, MaterialClaimCheck{
				MaterialID:     mat.ID,
				DisplayName:    mat.DisplayName,
				MatchedKeyword: matchedKW,
				PartEvaluated:  partScope,
				ActualPct:      &pctCopy,
				MinRequiredPct: minPct,
				Status:         "pass",
			})
			addFinding(Finding{
				Code:           "MATERIAL_VERIFIED_" + strings.ToUpper(mat.ID),
				Severity:       "pass",
				Title:          fmt.Sprintf("%s标示达标（%s %.1f%%）", mat.DisplayName, shortPart(partScope), actualPct),
				Detail:         fmt.Sprintf("%s标示含%s %.1f%%，达到 ≥ %.1f%% 门槛（仅核对标签标示）。", partLabel, mat.DisplayName, actualPct, minPct),
				RuleRef:        "high_value_materials." + mat.ID,
				EvidenceSlices: mergeSlices(evidence, ext.Composition.EvidenceSlices),
			})
		}
	}

	// 3. Category-specific deterministic checks against active member profile
	switch category {
	case "pants":
		evaluatePants(&report, ext, rules, profile, addFinding, addHint)
	case "tops_midlayer":
		evaluateTops(&report, ext, rules, profile, addFinding, addHint)
	case "shoes":
		evaluateShoes(&report, ext, rules, profile, addFinding, addHint)
	default:
		report.SizeAdvice = SizeAdvice{
			Status:  "not_applicable",
			Unit:    "cm",
			Summary: "这类商品暂无合身建议。",
		}
	}

	// Basic family preferences can be set before the shopper owns a measured garment.
	if report.SizeAdvice.Status == "not_applicable" && (category == "pants" || category == "tops_midlayer") && slices.Contains(rules.FailClosed.RequireSizeChartCats, category) && (len(ext.SizeChart.Rows) == 0 || !confidenceMeets(ext.SizeChart.Confidence, rules.FailClosed.MinConfidenceForPass)) {
		report.MissingFields = append(report.MissingFields, "清晰的商品尺码表")
		addHint("请补一张带尺码、尺寸和单位的表格截图。")
	}
	evaluateFamilyPreferences(&report, ext, profile, compConf, rules, addFinding, addHint)

	// 4. Return protection checks
	evaluateReturnPolicy(&report, ext.ReturnPolicy, rules.ReturnPolicy, addFinding)

	// 5. Laundry habit alerts tailored to member profile (apparel / textile care only)
	if isApparel || len(items) > 0 {
		evaluateLaundry(&report, items, ext, rules, profile, addFinding)
	}

	// 6. Include extractor's own missing notes (sanitized & deduped, no raw JSON field names)
	for _, mn := range ext.MissingNotes {
		mn = sanitizeMissingNote(mn)
		if mn != "" && !slices.Contains(report.MissingFields, mn) {
			report.MissingFields = append(report.MissingFields, mn)
		}
	}

	// 7. Final traffic-light verdict + Fail-Closed capping
	switch {
	case len(report.RedFlags) > 0:
		report.Verdict = VerdictReject
		report.VerdictReason = buildRejectReason(report.RedFlags)
	case len(report.Warnings) > 0:
		report.Verdict = VerdictWarn
		if len(report.MissingFields) > 0 {
			report.FailClosedCapped = true
		}
		report.VerdictReason = buildWarnReason(report.Warnings, report.MissingFields)
	case len(report.MissingFields) > 0:
		report.Verdict = VerdictWarn
		report.FailClosedCapped = true
		report.VerdictReason = fmt.Sprintf("还需核实：%s。", report.MissingFields[0])
	default:
		report.Verdict = VerdictPass
		report.VerdictReason = buildPassReason(report)
	}

	return report
}

// checkDownRules enforces GB/T 14272-2021 without conflating legacy "90% 白鸭绒" (contains down fibers)
// with explicit "绒子含量 90%".
func checkDownRules(
	report *AuditReport,
	ext ExtractedProduct,
	items []MaterialEntry,
	rules config.GlobalRules,
	matchedKW string,
	addFinding func(Finding),
	addHint func(string),
) {
	minCluster := rules.DownRules.MinClusterPct
	if minCluster <= 0 {
		minCluster = 50.0
	}

	clusterPct := ext.Composition.DownClusterPct
	ambiguousDownItem := ""
	if clusterPct == nil {
		for _, it := range items {
			if strings.Contains(it.Name, "绒子") {
				v := it.Percent
				clusterPct = &v
				report.MaterialSummary.DownClusterPct = &v
				break
			}
			if strings.Contains(it.Name, "鹅绒") || strings.Contains(it.Name, "鸭绒") || strings.Contains(it.Name, "羽绒") {
				ambiguousDownItem = fmt.Sprintf("%s %.0f%%", it.Name, it.Percent)
			}
		}
	}

	switch {
	case clusterPct == nil && ambiguousDownItem != "":
		report.MaterialSummary.ClaimedHighValue = append(report.MaterialSummary.ClaimedHighValue, MaterialClaimCheck{
			MaterialID:           "down",
			DisplayName:          "羽绒绒子含量",
			MatchedKeyword:       matchedKW,
			PartEvaluated:        "filling",
			ActualPct:            nil,
			VerifiedMaterialName: ambiguousDownItem,
			MinRequiredPct:       minCluster,
			Status:               "ambiguous",
		})
		report.MissingFields = append(report.MissingFields, fmt.Sprintf("仅标示「%s」，未明确标示「绒子含量」（GB/T 14272-2021 不得将鸭绒/含绒量直接等价于绒子含量）", ambiguousDownItem))
		addHint("请补截水洗标上的「执行标准（如 GB/T 14272-2021）」与明确写着「绒子含量 %」的行。")
		addFinding(Finding{
			Code:           "DOWN_CLUSTER_AMBIGUOUS",
			Severity:       "warn",
			Title:          fmt.Sprintf("仅见「%s」，未明示绒子含量", ambiguousDownItem),
			Detail:         "按现行 GB/T 14272-2021，羽绒服装须明示「绒子含量」（≥ 50%）；看到“90% 白鸭绒”不能自动补全为“绒子含量 90%”，请核对水洗标原文。",
			RuleRef:        "down_rules.min_cluster_pct",
			EvidenceSlices: ext.Composition.EvidenceSlices,
		})
	case clusterPct == nil:
		report.MaterialSummary.ClaimedHighValue = append(report.MaterialSummary.ClaimedHighValue, MaterialClaimCheck{
			MaterialID:     "down",
			DisplayName:    "羽绒绒子含量",
			MatchedKeyword: matchedKW,
			PartEvaluated:  "filling",
			MinRequiredPct: minCluster,
			Status:         "unverified",
		})
		report.MissingFields = append(report.MissingFields, "羽绒绒子含量缺失（GB/T 14272-2021 明示门槛 ≥ 50%）")
		addHint("请补截羽绒服吊牌/水洗标的「执行标准、羽绒种类、绒子含量、对应尺码充绒量」。")
		addFinding(Finding{
			Code:     "DOWN_CLUSTER_MISSING",
			Severity: "warn",
			Title:    "未标明绒子含量",
			Detail:   "标题宣称羽绒，但未识别到明确标注的「绒子含量」百分比，需补传水洗标核验。",
			RuleRef:  "down_rules.min_cluster_pct",
		})
	case *clusterPct < minCluster:
		sev := normalizeSeverity(rules.ConceptAddition.Severity, "reject")
		pctCopy := *clusterPct
		report.MaterialSummary.ClaimedHighValue = append(report.MaterialSummary.ClaimedHighValue, MaterialClaimCheck{
			MaterialID:     "down",
			DisplayName:    "羽绒绒子含量",
			MatchedKeyword: matchedKW,
			PartEvaluated:  "filling",
			ActualPct:      &pctCopy,
			MinRequiredPct: minCluster,
			Status:         "concept_addition",
		})
		addFinding(Finding{
			Code:           "DOWN_CLUSTER_LOW",
			Severity:       sev,
			Title:          fmt.Sprintf("羽绒绒子含量仅 %.1f%%（低于国标 %.0f%%）", *clusterPct, minCluster),
			Detail:         "按 GB/T 14272-2021，绒子含量低于 50% 未达羽绒服装明示门槛，判定为低质/概念性填充。",
			RuleRef:        "down_rules.min_cluster_pct",
			EvidenceSlices: ext.Composition.EvidenceSlices,
		})
	default:
		pctCopy := *clusterPct
		report.MaterialSummary.ClaimedHighValue = append(report.MaterialSummary.ClaimedHighValue, MaterialClaimCheck{
			MaterialID:     "down",
			DisplayName:    "羽绒绒子含量",
			MatchedKeyword: matchedKW,
			PartEvaluated:  "filling",
			ActualPct:      &pctCopy,
			MinRequiredPct: minCluster,
			Status:         "pass",
		})
		stdNote := ""
		if strings.TrimSpace(ext.Composition.StandardCode) != "" {
			stdNote = fmt.Sprintf("（执行标准 %s）", strings.TrimSpace(ext.Composition.StandardCode))
		}
		addFinding(Finding{
			Code:     "DOWN_CLUSTER_OK",
			Severity: "pass",
			Title:    fmt.Sprintf("明示绒子含量 %.1f%% 达标", *clusterPct),
			Detail:   fmt.Sprintf("满足 GB/T 14272-2021 ≥ %.0f%% 明示门槛%s。", minCluster, stdNote),
			RuleRef:  "down_rules.min_cluster_pct",
		})
	}

	if rules.DownRules.RequireFillWeightTitleDown && ext.Composition.DownFillWeightG == nil {
		report.MissingFields = append(report.MissingFields, "对应尺码充绒量（克数）缺失")
		addHint("请补截标注目标尺码「充绒量（g）」的表格或水洗标。")
		addFinding(Finding{
			Code:     "DOWN_FILL_WEIGHT_MISSING",
			Severity: "warn",
			Title:    "未标明充绒量（g）",
			Detail:   "只写绒子含量不写对应尺码充绒克重无法判断冬季保暖度，建议核实具体克数。",
			RuleRef:  "down_rules.require_fill_weight_when_title_down",
		})
	}
}

func evaluatePants(report *AuditReport, ext ExtractedProduct, rules config.GlobalRules, profile config.Profile, addFinding func(Finding), addHint func(string)) {
	pantsRule, hasRule := profile.PantsRule()
	report.SizeAdvice = SizeAdvice{
		Unit:           "cm",
		Confidence:     normalizeConfidence(ext.SizeChart.Confidence),
		EvidenceSlices: ext.SizeChart.EvidenceSlices,
	}
	if !hasRule {
		report.SizeAdvice.Status = "not_applicable"
		report.SizeAdvice.Summary = fmt.Sprintf("当前成员「%s」未配置裤装尺码约束。", profile.ProfileMeta.DisplayName)
		return
	}

	report.RuleChecksCount++
	sizeConf := normalizeConfidence(ext.SizeChart.Confidence)
	if len(ext.SizeChart.Rows) == 0 {
		report.SizeAdvice.Status = "missing"
		report.SizeAdvice.Summary = "未识别到裤装平铺尺码表，无法核对大腿围/裤脚/裤长。"
		if slices.Contains(rules.FailClosed.RequireSizeChartCats, "pants") {
			report.MissingFields = append(report.MissingFields, "裤装平铺尺码表缺失")
			addHint("请滚动到详情页「尺码表」区域，框选包含大腿围/裤脚/裤长的完整表格截图。")
			addFinding(Finding{
				Code:     "SIZE_CHART_MISSING",
				Severity: "warn",
				Title:    "缺失裤装平铺尺码表",
				Detail:   "未在当前图文切片中识别到平铺尺码数据，无法核验大腿围死线，请补传尺码表截图。",
				RuleRef:  "category_constraints.pants",
			})
		}
		return
	}
	if !confidenceMeets(sizeConf, rules.FailClosed.MinConfidenceForPass) {
		report.MissingFields = append(report.MissingFields, "尺码表清晰度/置信度不足（low）")
		addHint("尺码表字迹模糊，请单独框选「尺码表」高清局部补审。")
		addFinding(Finding{
			Code:           "SIZE_CHART_LOW_CONF",
			Severity:       "warn",
			Title:          "尺码表数字看不清",
			Detail:         "建议补传清晰的平铺尺码表局部截图，避免买错尺码。",
			RuleRef:        "fail_closed.min_confidence_for_pass",
			EvidenceSlices: ext.SizeChart.EvidenceSlices,
		})
	}

	isCircumference := ext.SizeChart.IsFlatLay != nil && !*ext.SizeChart.IsFlatLay
	if isCircumference {
		addFinding(Finding{
			Code:     "SIZE_CIRCUMFERENCE_CONVERTED",
			Severity: "warn",
			Title:    "尺码表标注为整圈围度（已折半为单面平铺对照）",
			Detail:   "原图标注非单面平铺，系统已按 ÷2 折算大腿围/腰围/裤脚宽，建议人工复核原图口径。",
			RuleRef:  "category_constraints.pants",
		})
	}

	hardThigh := pantsRule.ThighWidthMinHard
	rows := make([]EvaluatedSizeRow, 0, len(ext.SizeChart.Rows))
	anyThighValue := false
	anyPassHardThigh := false

	for _, r := range ext.SizeChart.Rows {
		ev := EvaluatedSizeRow{Size: strings.TrimSpace(r.Size)}
		if ev.Size == "" {
			ev.Size = "均码"
		}

		if pantsRule.ThighWidthRange.Set || hardThigh != nil {
			val := maybeHalve(r.ThighWidthCM, isCircumference, 48.0)
			if val != nil {
				anyThighValue = true
			}
			mc := checkMetric("thigh_width_cm", "平铺大腿围", val, "cm", pantsRule.ThighWidthRange, hardThigh)
			ev.Metrics = append(ev.Metrics, mc)
			switch mc.Status {
			case "fail":
				ev.FailCount++
				ev.Score += 100
			case "borderline":
				ev.WarnCount++
				ev.Score += 20
				anyPassHardThigh = true
			case "ok":
				anyPassHardThigh = true
				ev.Score += midpointDistance(*val, pantsRule.ThighWidthRange)
			case "missing":
				ev.WarnCount++
				ev.Score += 15
			}
		}

		if pantsRule.LegOpeningRange.Set {
			val := maybeHalve(r.LegOpeningCM, isCircumference, 34.0)
			mc := checkMetric("leg_opening_cm", "平铺裤脚宽", val, "cm", pantsRule.LegOpeningRange, nil)
			ev.Metrics = append(ev.Metrics, mc)
			addMetricScore(&ev, mc, pantsRule.LegOpeningRange)
		}

		if pantsRule.LengthRange.Set {
			mc := checkMetric("length_cm", "裤长", r.LengthCM, "cm", pantsRule.LengthRange, nil)
			ev.Metrics = append(ev.Metrics, mc)
			addMetricScore(&ev, mc, pantsRule.LengthRange)
		}

		if pantsRule.WaistRange.Set {
			val := maybeHalve(r.WaistCM, isCircumference, 58.0)
			mc := checkMetric("waist_cm", "平铺腰围", val, "cm", pantsRule.WaistRange, nil)
			ev.Metrics = append(ev.Metrics, mc)
			addMetricScore(&ev, mc, pantsRule.WaistRange)
		}

		switch {
		case ev.FailCount > 0:
			ev.Status = "veto"
		case ev.WarnCount > 0:
			ev.Status = "borderline"
		default:
			ev.Status = "match"
		}
		rows = append(rows, ev)
	}

	report.RuleChecksCount++
	if len(rows) > 0 && len(rows[0].Metrics) == 0 {
		report.SizeAdvice.Status = "not_applicable"
		report.SizeAdvice.Summary = "家人档案还没有合身衣物的尺寸，暂时无法推荐尺码。"
		return
	}
	bestIdx := pickBestSizeRow(rows)
	if bestIdx >= 0 && rows[bestIdx].Status != "veto" {
		rows[bestIdx].Recommended = true
		report.SizeAdvice.RecommendedSize = rows[bestIdx].Size
	}
	report.SizeAdvice.EvaluatedRows = rows

	if (pantsRule.ThighWidthRange.Set || hardThigh != nil) && !anyThighValue {
		report.SizeAdvice.Status = "missing"
		report.SizeAdvice.Summary = "尺码表缺少「大腿围」列，无法核验大腿围死线。"
		report.MissingFields = append(report.MissingFields, "尺码表缺少大腿围数据")
		addHint("尺码表缺大腿围列，请补截更完整的尺码图或在客服回复后粘贴补充备注。")
		addFinding(Finding{
			Code:           "PANTS_THIGH_MISSING",
			Severity:       "warn",
			Title:          "尺码表未给出大腿围",
			Detail:         "当前成员档案对平铺大腿围有硬约束，建议向客服索要平铺大腿围或补传完整尺码图。",
			RuleRef:        "category_constraints.pants.thigh_width_cm_range",
			EvidenceSlices: ext.SizeChart.EvidenceSlices,
		})
		return
	}

	if hardThigh != nil && anyThighValue && !anyPassHardThigh {
		maxThigh := maxMetricValue(rows, "thigh_width_cm")
		report.SizeAdvice.Status = "veto"
		report.SizeAdvice.Summary = fmt.Sprintf("全尺码淘汰：最大码平铺大腿围仅 %.1f cm，低于 %.1f cm 一票否决死线。", maxThigh, *hardThigh)
		addFinding(Finding{
			Code:           "PANTS_THIGH_VETO",
			Severity:       "reject",
			Title:          fmt.Sprintf("大腿围全码不达标（最大 %.1f cm < %.1f cm 死线）", maxThigh, *hardThigh),
			Detail:         fmt.Sprintf("已遍历全部 %d 个尺码，无一达到「%s」档案设置的 %.1f cm 平铺大腿围一票否决线。", len(rows), profile.ProfileMeta.DisplayName, *hardThigh),
			RuleRef:        "category_constraints.pants.thigh_width_min_hard",
			EvidenceSlices: ext.SizeChart.EvidenceSlices,
		})
		return
	}

	if bestIdx >= 0 {
		best := rows[bestIdx]
		switch best.Status {
		case "match":
			report.SizeAdvice.Status = "match"
			report.SizeAdvice.Summary = fmt.Sprintf("推荐 %s 码：%s", best.Size, formatRowCompact(best.Metrics))
			addFinding(Finding{
				Code:           "SIZE_MATCH",
				Severity:       "pass",
				Title:          fmt.Sprintf("尺码匹配（推荐 %s 码）", best.Size),
				Detail:         formatRowCompact(best.Metrics),
				RuleRef:        "category_constraints.pants",
				EvidenceSlices: ext.SizeChart.EvidenceSlices,
			})
		case "borderline":
			report.SizeAdvice.Status = "borderline"
			report.SizeAdvice.Summary = fmt.Sprintf("最接近 %s 码（存在临界项）：%s", best.Size, formatRowCompact(best.Metrics))
			addFinding(Finding{
				Code:           "SIZE_BORDERLINE",
				Severity:       "warn",
				Title:          fmt.Sprintf("尺码临界（暂参考 %s 码）", best.Size),
				Detail:         fmt.Sprintf("无完全落入理想区间的尺码，最接近 %s 码：%s", best.Size, formatRowCompact(best.Metrics)),
				RuleRef:        "category_constraints.pants",
				EvidenceSlices: ext.SizeChart.EvidenceSlices,
			})
		default:
			report.SizeAdvice.Status = "veto"
			report.SizeAdvice.Summary = fmt.Sprintf("无合身尺码：最接近 %s 码仍有指标超限（%s）。", best.Size, formatRowCompact(best.Metrics))
			addFinding(Finding{
				Code:           "SIZE_VETO",
				Severity:       "reject",
				Title:          "裤装全尺码偏离硬约束",
				Detail:         report.SizeAdvice.Summary,
				RuleRef:        "category_constraints.pants",
				EvidenceSlices: ext.SizeChart.EvidenceSlices,
			})
		}
	}
}

func evaluateTops(report *AuditReport, ext ExtractedProduct, rules config.GlobalRules, profile config.Profile, addFinding func(Finding), addHint func(string)) {
	topsRule, hasRule := profile.TopsRule()
	report.SizeAdvice = SizeAdvice{
		Unit:           "cm",
		Confidence:     normalizeConfidence(ext.SizeChart.Confidence),
		EvidenceSlices: ext.SizeChart.EvidenceSlices,
	}
	if !hasRule {
		report.SizeAdvice.Status = "not_applicable"
		report.SizeAdvice.Summary = fmt.Sprintf("当前成员「%s」未配置上衣/中层约束。", profile.ProfileMeta.DisplayName)
		return
	}

	if topsRule.WeightGSMMin != nil && *topsRule.WeightGSMMin > 0 {
		report.RuleChecksCount++
		if ext.Composition.FabricWeightGSM == nil {
			report.MissingFields = append(report.MissingFields, fmt.Sprintf("面料克重缺失（要求 ≥ %.0f g）", *topsRule.WeightGSMMin))
			addHint("请补截标注「克重（g/m²）」的详情参数图。")
			addFinding(Finding{
				Code:     "TOPS_WEIGHT_MISSING",
				Severity: "warn",
				Title:    "未识别到面料克重（g/m²）",
				Detail:   fmt.Sprintf("当前成员要求克重 ≥ %.0f g，请核对详情页克重标注或补传参数图。", *topsRule.WeightGSMMin),
				RuleRef:  "category_constraints.tops_midlayer.weight_gsm_min",
			})
		} else if *ext.Composition.FabricWeightGSM < *topsRule.WeightGSMMin {
			addFinding(Finding{
				Code:           "TOPS_WEIGHT_LOW",
				Severity:       "reject",
				Title:          fmt.Sprintf("克重偏轻（%.0f g < %.0f g 要求）", *ext.Composition.FabricWeightGSM, *topsRule.WeightGSMMin),
				Detail:         fmt.Sprintf("标称克重 %.0f g/m² 低于「%s」档案硬约束 %.0f g/m²。", *ext.Composition.FabricWeightGSM, profile.ProfileMeta.DisplayName, *topsRule.WeightGSMMin),
				RuleRef:        "category_constraints.tops_midlayer.weight_gsm_min",
				EvidenceSlices: ext.Composition.EvidenceSlices,
			})
		} else {
			addFinding(Finding{
				Code:     "TOPS_WEIGHT_OK",
				Severity: "pass",
				Title:    fmt.Sprintf("重磅克重达标（%.0f g）", *ext.Composition.FabricWeightGSM),
				Detail:   fmt.Sprintf("满足 ≥ %.0f g/m² 要求。", *topsRule.WeightGSMMin),
				RuleRef:  "category_constraints.tops_midlayer.weight_gsm_min",
			})
		}
	}

	report.RuleChecksCount++
	if len(ext.SizeChart.Rows) == 0 {
		report.SizeAdvice.Status = "missing"
		report.SizeAdvice.Summary = "未识别到上衣尺码表，无法核对衣长/胸围。"
		if slices.Contains(rules.FailClosed.RequireSizeChartCats, "tops_midlayer") {
			report.MissingFields = append(report.MissingFields, "上衣尺码表缺失")
			addHint("请滚动并框选详情页「上衣尺码表（衣长/胸围）」截图。")
			addFinding(Finding{
				Code:     "SIZE_CHART_MISSING",
				Severity: "warn",
				Title:    "缺失上衣尺码表",
				Detail:   "请补传详情页尺码表截图以匹配衣长。",
				RuleRef:  "category_constraints.tops_midlayer",
			})
		}
		return
	}
	if !confidenceMeets(normalizeConfidence(ext.SizeChart.Confidence), rules.FailClosed.MinConfidenceForPass) {
		report.MissingFields = append(report.MissingFields, "上衣尺码表置信度不足（low）")
		addHint("上衣尺码表偏糊，请放大框选重截。")
		addFinding(Finding{
			Code:     "SIZE_CHART_LOW_CONF",
			Severity: "warn",
			Title:    "尺码表数字看不清",
			Detail:   "建议补传清晰尺码表局部图。",
			RuleRef:  "fail_closed.min_confidence_for_pass",
		})
	}

	rows := make([]EvaluatedSizeRow, 0, len(ext.SizeChart.Rows))
	for _, r := range ext.SizeChart.Rows {
		ev := EvaluatedSizeRow{Size: strings.TrimSpace(r.Size)}
		if ev.Size == "" {
			ev.Size = "均码"
		}
		if topsRule.LengthRange.Set {
			mc := checkMetric("length_cm", "衣长", r.LengthCM, "cm", topsRule.LengthRange, nil)
			ev.Metrics = append(ev.Metrics, mc)
			addMetricScore(&ev, mc, topsRule.LengthRange)
		}
		if topsRule.ChestWidthRange.Set {
			mc := checkMetric("chest_width_cm", "平铺胸围", r.ChestWidthCM, "cm", topsRule.ChestWidthRange, nil)
			ev.Metrics = append(ev.Metrics, mc)
			addMetricScore(&ev, mc, topsRule.ChestWidthRange)
		}
		switch {
		case ev.FailCount > 0:
			ev.Status = "veto"
		case ev.WarnCount > 0:
			ev.Status = "borderline"
		default:
			ev.Status = "match"
		}
		rows = append(rows, ev)
	}
	if len(rows) > 0 && len(rows[0].Metrics) == 0 {
		report.SizeAdvice.Status = "not_applicable"
		report.SizeAdvice.Summary = "家人档案还没有合身衣物的尺寸，暂时无法推荐尺码。"
		return
	}
	bestIdx := pickBestSizeRow(rows)
	if bestIdx >= 0 && rows[bestIdx].Status != "veto" {
		rows[bestIdx].Recommended = true
		report.SizeAdvice.RecommendedSize = rows[bestIdx].Size
	}
	report.SizeAdvice.EvaluatedRows = rows
	if bestIdx >= 0 {
		best := rows[bestIdx]
		report.SizeAdvice.Status = best.Status
		if best.Status == "match" {
			report.SizeAdvice.Summary = fmt.Sprintf("推荐 %s 码：%s", best.Size, formatRowCompact(best.Metrics))
			addFinding(Finding{
				Code:     "SIZE_MATCH",
				Severity: "pass",
				Title:    fmt.Sprintf("衣长匹配（推荐 %s 码）", best.Size),
				Detail:   formatRowCompact(best.Metrics),
				RuleRef:  "category_constraints.tops_midlayer",
			})
		} else {
			report.SizeAdvice.Summary = fmt.Sprintf("衣长偏离目标区间，最接近 %s 码：%s", best.Size, formatRowCompact(best.Metrics))
			addFinding(Finding{
				Code:     "SIZE_BORDERLINE",
				Severity: "warn",
				Title:    fmt.Sprintf("衣长临界（参考 %s 码）", best.Size),
				Detail:   report.SizeAdvice.Summary,
				RuleRef:  "category_constraints.tops_midlayer",
			})
		}
	}
}

func evaluateShoes(report *AuditReport, ext ExtractedProduct, rules config.GlobalRules, profile config.Profile, addFinding func(Finding), addHint func(string)) {
	shoesRule, hasRule := profile.ShoesRule()
	report.SizeAdvice = SizeAdvice{
		Unit:           "mm",
		Confidence:     normalizeConfidence(ext.SizeChart.Confidence),
		EvidenceSlices: ext.SizeChart.EvidenceSlices,
	}
	if !hasRule {
		report.SizeAdvice.Status = "not_applicable"
		report.SizeAdvice.Summary = fmt.Sprintf("当前成员「%s」未配置鞋履约束。", profile.ProfileMeta.DisplayName)
		return
	}

	upper := strings.TrimSpace(ext.Composition.UpperMaterial)
	if upper == "" && len(ext.Composition.Items) > 0 {
		var parts []string
		for _, it := range ext.Composition.Items {
			if it.Part == "upper" {
				parts = append(parts, it.Name)
			}
		}
		upper = strings.Join(parts, " / ")
		report.MaterialSummary.UpperMaterial = upper
	}

	report.RuleChecksCount++
	if upper == "" {
		report.MissingFields = append(report.MissingFields, "鞋面帮面材质缺失")
		addHint("请截取商品规格参数中的「帮面材质」行以排查 PU/超纤革。")
		addFinding(Finding{
			Code:     "SHOE_UPPER_MISSING",
			Severity: "warn",
			Title:    "未识别到鞋面帮面材质",
			Detail:   "请补传商品规格参数中的「帮面材质」截图以排查 PU/超纤革。",
			RuleRef:  "category_constraints.shoes.upper_material_ban",
		})
	} else {
		upperLower := strings.ToLower(upper)
		bannedHit := firstMatch(upperLower, shoesRule.UpperMaterialBan)
		if bannedHit == "" && containsAny(strings.ToLower(strings.Join(shoesRule.UpperMaterialBan, ",")), []string{"pu", "超纤"}) {
			bannedHit = firstMatch(upperLower, []string{"人造革", "合成革", "二层覆膜"})
		}
		if bannedHit != "" {
			addFinding(Finding{
				Code:           "SHOE_UPPER_BANNED",
				Severity:       "reject",
				Title:          fmt.Sprintf("命中禁用鞋面材质（%s）", bannedHit),
				Detail:         fmt.Sprintf("详情帮面材质标示为「%s」，命中「%s」档案禁用清单（%s）。", upper, profile.ProfileMeta.DisplayName, strings.Join(shoesRule.UpperMaterialBan, " / ")),
				RuleRef:        "category_constraints.shoes.upper_material_ban",
				EvidenceSlices: ext.Composition.EvidenceSlices,
			})
		} else if len(shoesRule.UpperMaterialAllow) > 0 && !containsAny(upperLower, shoesRule.UpperMaterialAllow) {
			addFinding(Finding{
				Code:           "SHOE_UPPER_NOT_IN_ALLOW",
				Severity:       "warn",
				Title:          fmt.Sprintf("鞋面材质「%s」不在优先白名单内", upper),
				Detail:         fmt.Sprintf("档案偏好：%s。", strings.Join(shoesRule.UpperMaterialAllow, " / ")),
				RuleRef:        "category_constraints.shoes.upper_material_allow",
				EvidenceSlices: ext.Composition.EvidenceSlices,
			})
		} else {
			addFinding(Finding{
				Code:     "SHOE_UPPER_OK",
				Severity: "pass",
				Title:    fmt.Sprintf("鞋面材质符合白名单（%s）", upper),
				Detail:   "定性核对未命中 PU/超纤/网面等禁用项。",
				RuleRef:  "category_constraints.shoes.upper_material_allow",
			})
		}
	}

	if shoesRule.SoleThicknessRange.Set {
		report.RuleChecksCount++
		if ext.Composition.SoleThicknessCM == nil {
			report.MissingFields = append(report.MissingFields, "鞋底厚度（cm）缺失")
			addHint("请补截标注「跟高 / 鞋底厚度（cm）」的参数图。")
			addFinding(Finding{
				Code:     "SHOE_SOLE_MISSING",
				Severity: "warn",
				Title:    "未识别到鞋底厚度",
				Detail:   fmt.Sprintf("目标鞋底厚度 %.1f–%.1f cm，建议核实跟高/底厚。", shoesRule.SoleThicknessRange.Min, shoesRule.SoleThicknessRange.Max),
				RuleRef:  "category_constraints.shoes.sole_thickness_cm_range",
			})
		} else {
			sole := *ext.Composition.SoleThicknessCM
			if sole < shoesRule.SoleThicknessRange.Min || sole > shoesRule.SoleThicknessRange.Max {
				addFinding(Finding{
					Code:     "SHOE_SOLE_OUT_OF_RANGE",
					Severity: "warn",
					Title:    fmt.Sprintf("鞋底厚度 %.1f cm 超出目标区间（%.1f–%.1f cm）", sole, shoesRule.SoleThicknessRange.Min, shoesRule.SoleThicknessRange.Max),
					Detail:   "可结合个人增高与脚感偏好决定是否接受。",
					RuleRef:  "category_constraints.shoes.sole_thickness_cm_range",
				})
			} else {
				addFinding(Finding{
					Code:     "SHOE_SOLE_OK",
					Severity: "pass",
					Title:    fmt.Sprintf("鞋底厚度 %.1f cm 符合要求", sole),
					Detail:   fmt.Sprintf("落入目标区间 %.1f–%.1f cm。", shoesRule.SoleThicknessRange.Min, shoesRule.SoleThicknessRange.Max),
					RuleRef:  "category_constraints.shoes.sole_thickness_cm_range",
				})
			}
		}
	}

	if shoesRule.FootLengthMM != nil {
		bestSize := ""
		bestDiff := math.MaxFloat64
		for _, r := range ext.SizeChart.Rows {
			if r.FootLengthMM == nil {
				continue
			}
			diff := math.Abs(*r.FootLengthMM - *shoesRule.FootLengthMM)
			if diff < bestDiff {
				bestDiff = diff
				bestSize = r.Size
			}
		}
		if bestSize != "" && confidenceMeets(ext.SizeChart.Confidence, rules.FailClosed.MinConfidenceForPass) {
			report.SizeAdvice.Status = "match"
			report.SizeAdvice.RecommendedSize = bestSize
			report.SizeAdvice.Summary = fmt.Sprintf("按脚长 %.0f mm 匹配推荐 %s 码。", *shoesRule.FootLengthMM, bestSize)
			return
		}
		report.SizeAdvice.Status = "missing"
		report.SizeAdvice.Summary = "还缺能看清脚长与鞋码对应关系的表格。"
		report.MissingFields = append(report.MissingFields, "鞋码和脚长对照表")
		addHint("请截下鞋码、适合脚长和单位。")
		return
	}
	report.SizeAdvice.Status = "not_applicable"
	report.SizeAdvice.Summary = "鞋履按常规码或实测脚长（mm）选购，建议确认是否偏大半码/偏窄。"
}

func evaluateReturnPolicy(report *AuditReport, in ReturnPolicyInput, rule config.ReturnPolicyRule, addFinding func(Finding)) {
	report.ReturnCheck = ReturnCheck{
		SevenDayReturn:   in.SevenDayReturn,
		FreightInsurance: in.FreightInsurance,
		Notes:            in.Notes,
	}
	var parts []string
	if rule.RequireSevenDayReturn {
		report.RuleChecksCount++
		switch {
		case in.SevenDayReturn == nil:
			parts = append(parts, "7天无理由：未识别")
			addFinding(Finding{
				Code:     "RETURN_7DAY_UNKNOWN",
				Severity: "warn",
				Title:    "未确认是否支持 7 天无理由退货",
				Detail:   "下单前请在商品页服务保障栏确认是否支持 7 天无理由退货。",
				RuleRef:  "return_policy.require_seven_day_return",
			})
		case !*in.SevenDayReturn:
			parts = append(parts, "无7天无理由")
			addFinding(Finding{
				Code:     "RETURN_NO_7DAY",
				Severity: normalizeSeverity(rule.MissingSevenDaySeverity, "warn"),
				Title:    "不支持 7 天无理由退货",
				Detail:   "试穿不合身将面临较高退换货风险。",
				RuleRef:  "return_policy.require_seven_day_return",
			})
		default:
			parts = append(parts, "支持7天无理由")
		}
	}
	if rule.RequireFreightInsurance {
		report.RuleChecksCount++
		switch {
		case in.FreightInsurance == nil:
			parts = append(parts, "运费险：未识别")
			addFinding(Finding{
				Code:     "RETURN_INSURANCE_UNKNOWN",
				Severity: "warn",
				Title:    "未确认是否含退货运费险",
				Detail:   "“退货包运费”/运费险并非必然零成本，以结算页实际承保额度为准；无运费险退换通常需自付邮费。",
				RuleRef:  "return_policy.require_freight_insurance",
			})
		case !*in.FreightInsurance:
			parts = append(parts, "无运费险")
			addFinding(Finding{
				Code:     "RETURN_NO_INSURANCE",
				Severity: normalizeSeverity(rule.MissingFreightInsuranceSev, "warn"),
				Title:    "缺少退货运费险",
				Detail:   "建议留意退换货邮费成本（尤其多件凑单或鞋履试穿）。",
				RuleRef:  "return_policy.require_freight_insurance",
			})
		default:
			parts = append(parts, "含运费险（以承保为准）")
		}
	}
	report.ReturnCheck.Summary = strings.Join(parts, " · ")
}

func evaluateLaundry(report *AuditReport, items []MaterialEntry, ext ExtractedProduct, rules config.GlobalRules, profile config.Profile, addFinding func(Finding)) {
	usesDryer := profile.LaundryHabits.EffectiveUsesDryer()
	machineOnly := profile.LaundryHabits.EffectiveMachineWashOnly()
	careText := strings.ToLower(ext.StyleNotes.CareLabelText)
	seen := make(map[string]bool)

	for _, mat := range rules.HighValueMaterials {
		pct, _ := sumMaterialAliases(items, mat.CompositionAliases)
		inUpper := ext.Composition.UpperMaterial != "" && containsAny(strings.ToLower(ext.Composition.UpperMaterial), mat.CompositionAliases)
		if pct <= 0 && !inUpper {
			continue
		}
		if seen[mat.ID] {
			continue
		}
		seen[mat.ID] = true
		if mat.NoTumbleDry && usesDryer {
			report.LaundryAlerts = append(report.LaundryAlerts, LaundryAlert{
				Severity: "warn",
				Title:    fmt.Sprintf("含%s — 禁止进烘干机", mat.DisplayName),
				Detail:   mat.CareNote,
			})
		} else if mat.CareNote != "" {
			report.LaundryAlerts = append(report.LaundryAlerts, LaundryAlert{
				Severity: "info",
				Title:    fmt.Sprintf("%s护理提示", mat.DisplayName),
				Detail:   mat.CareNote,
			})
		}
	}

	if machineOnly && (strings.Contains(careText, "仅限干洗") || strings.Contains(careText, "不可水洗") || strings.Contains(careText, "不可机洗")) {
		report.RuleChecksCount++
		report.LaundryAlerts = append(report.LaundryAlerts, LaundryAlert{
			Severity: "warn",
			Title:    "洗标限制：不可机洗 / 仅限干洗",
			Detail:   fmt.Sprintf("洗标标注「%s」，与当前成员「%s」的机洗习惯冲突，请评估额外护理成本。", ext.StyleNotes.CareLabelText, profile.ProfileMeta.DisplayName),
		})
		addFinding(Finding{
			Code:     "LAUNDRY_DRY_CLEAN_ONLY",
			Severity: "warn",
			Title:    "洗标要求仅干洗/不可机洗",
			Detail:   fmt.Sprintf("与「%s」全部机洗习惯存在冲突。", profile.ProfileMeta.DisplayName),
			RuleRef:  "laundry_habits.washing",
		})
	}

	if len(report.LaundryAlerts) == 0 && len(items) > 0 && report.IsApparel {
		report.LaundryAlerts = append(report.LaundryAlerts, LaundryAlert{
			Severity: "info",
			Title:    "常规机洗兼容",
			Detail:   "未检出羊毛/羊绒/醋纤/真丝等禁烘干纤维；仍以实物水洗标符号为准。",
		})
	}
}

func normalizeMaterialPart(part string) string {
	switch strings.ToLower(strings.TrimSpace(part)) {
	case "shell", "main", "outer", "面料", "主面料", "大身", "表层":
		return "shell"
	case "lining", "里料", "内里", "里布", "衬里":
		return "lining"
	case "filling", "fill", "填充", "填充物", "胆料":
		return "filling"
	case "trim", "rib", "辅料", "罗纹", "拼接", "配料", "领口":
		return "trim"
	case "upper", "鞋面", "帮面":
		return "upper"
	default:
		return ""
	}
}

func filterShellItems(items []MaterialEntry) ([]MaterialEntry, bool) {
	var shell []MaterialEntry
	for _, it := range items {
		if it.Part == "shell" {
			shell = append(shell, it)
		}
	}
	// Explicit lining or trim cannot stand in for an unseen shell.
	hasParts := slices.ContainsFunc(items, func(it MaterialEntry) bool { return it.Part != "" && it.Part != "unknown" })
	return shell, hasParts
}

func shortPart(scope string) string {
	if scope == "shell" {
		return "面料"
	}
	return "标示"
}

func checkMetric(key, label string, actual *float64, unit string, ideal config.Range, hardMin *float64) MetricCheck {
	mc := MetricCheck{
		Key:    key,
		Label:  label,
		Actual: actual,
		Unit:   unit,
	}
	if ideal.Set {
		minV, maxV := ideal.Min, ideal.Max
		mc.TargetMin = &minV
		mc.TargetMax = &maxV
	}
	if hardMin != nil {
		h := *hardMin
		mc.HardMin = &h
	}
	if actual == nil {
		mc.Status = "missing"
		mc.Note = "未提供"
		return mc
	}
	v := *actual
	if hardMin != nil && v < *hardMin {
		mc.Status = "fail"
		mc.Note = fmt.Sprintf("低于 %.1f %s 死线", *hardMin, unit)
		return mc
	}
	if ideal.Set {
		if v >= ideal.Min && v <= ideal.Max {
			mc.Status = "ok"
			return mc
		}
		if v < ideal.Min {
			if (hardMin != nil && v >= *hardMin) || (ideal.Min-v <= 1.5) {
				mc.Status = "borderline"
				mc.Note = fmt.Sprintf("偏小 %.1f %s", ideal.Min-v, unit)
				return mc
			}
			mc.Status = "fail"
			mc.Note = fmt.Sprintf("偏小 %.1f %s", ideal.Min-v, unit)
			return mc
		}
		if v-ideal.Max <= 2.0 {
			mc.Status = "borderline"
			mc.Note = fmt.Sprintf("偏大 %.1f %s", v-ideal.Max, unit)
			return mc
		}
		mc.Status = "fail"
		mc.Note = fmt.Sprintf("偏大 %.1f %s", v-ideal.Max, unit)
		return mc
	}
	mc.Status = "ok"
	return mc
}

func addMetricScore(ev *EvaluatedSizeRow, mc MetricCheck, ideal config.Range) {
	switch mc.Status {
	case "fail":
		ev.FailCount++
		ev.Score += 60
	case "borderline":
		ev.WarnCount++
		ev.Score += 15
	case "missing":
		ev.WarnCount++
		ev.Score += 10
	case "ok":
		if mc.Actual != nil {
			ev.Score += midpointDistance(*mc.Actual, ideal)
		}
	}
}

func midpointDistance(v float64, r config.Range) float64 {
	if !r.Set {
		return 0
	}
	mid := (r.Min + r.Max) / 2
	return math.Abs(v - mid)
}

func pickBestSizeRow(rows []EvaluatedSizeRow) int {
	if len(rows) == 0 {
		return -1
	}
	best := 0
	for i := 1; i < len(rows); i++ {
		a, b := rows[i], rows[best]
		if a.FailCount != b.FailCount {
			if a.FailCount < b.FailCount {
				best = i
			}
			continue
		}
		if a.WarnCount != b.WarnCount {
			if a.WarnCount < b.WarnCount {
				best = i
			}
			continue
		}
		if a.Score < b.Score {
			best = i
		}
	}
	return best
}

func maxMetricValue(rows []EvaluatedSizeRow, key string) float64 {
	best := 0.0
	for _, r := range rows {
		for _, m := range r.Metrics {
			if m.Key == key && m.Actual != nil && *m.Actual > best {
				best = *m.Actual
			}
		}
	}
	return best
}

func formatRowCompact(metrics []MetricCheck) string {
	parts := make([]string, 0, len(metrics))
	for _, m := range metrics {
		if m.Actual == nil {
			parts = append(parts, fmt.Sprintf("%s 缺失", m.Label))
			continue
		}
		tag := "✓"
		if m.Status == "borderline" {
			tag = "!"
		} else if m.Status == "fail" {
			tag = "✗"
		}
		parts = append(parts, fmt.Sprintf("%s %.1f %s %s", m.Label, *m.Actual, m.Unit, tag))
	}
	return strings.Join(parts, " · ")
}

func maybeHalve(v *float64, isCircumference bool, heuristicThreshold float64) *float64 {
	if v == nil {
		return nil
	}
	if isCircumference && *v >= heuristicThreshold {
		h := math.Round((*v/2)*10) / 10
		return &h
	}
	return v
}

func matchTitleMaterial(titleLower string, keywords []string) (matched string, imitation bool) {
	for _, kw := range keywords {
		kwLower := strings.ToLower(strings.TrimSpace(kw))
		if kwLower == "" {
			continue
		}
		if !strings.Contains(titleLower, kwLower) {
			continue
		}
		if strings.Contains(titleLower, "仿"+kwLower) || strings.Contains(titleLower, "非"+kwLower) || strings.Contains(titleLower, "假"+kwLower) {
			return kw, true
		}
		return kw, false
	}
	return "", false
}

func sumMaterialAliases(items []MaterialEntry, aliases []string) (float64, []int) {
	total := 0.0
	var slicesOut []int
	for _, it := range items {
		nameLower := strings.ToLower(strings.TrimSpace(it.Name))
		if nameLower == "" || strings.HasPrefix(nameLower, "仿") {
			continue
		}
		if containsAny(nameLower, aliases) {
			total += it.Percent
			if it.EvidenceSlice != nil && !slices.Contains(slicesOut, *it.EvidenceSlice) {
				slicesOut = append(slicesOut, *it.EvidenceSlice)
			}
		}
	}
	return math.Round(total*100) / 100, slicesOut
}

func sumCompositionPct(items []MaterialEntry) float64 {
	total := 0.0
	for _, it := range items {
		if it.Percent > 0 {
			total += it.Percent
		}
	}
	return total
}

func containsAny(haystackLower string, needles []string) bool {
	return firstMatch(haystackLower, needles) != ""
}

func firstMatch(haystackLower string, needles []string) string {
	for _, n := range needles {
		nl := strings.ToLower(strings.TrimSpace(n))
		if nl != "" && strings.Contains(haystackLower, nl) {
			return n
		}
	}
	return ""
}

func mergeSlices(a, b []int) []int {
	out := make([]int, 0, len(a)+len(b))
	for _, v := range a {
		if !slices.Contains(out, v) {
			out = append(out, v)
		}
	}
	for _, v := range b {
		if !slices.Contains(out, v) {
			out = append(out, v)
		}
	}
	return out
}

func normalizeCategory(cat string) string {
	c := strings.ToLower(strings.TrimSpace(cat))
	switch c {
	case "pants", "trousers", "jeans", "裤子", "裤装", "西裤", "牛仔裤", "休闲裤":
		return "pants"
	case "tops_midlayer", "tops", "hoodie", "sweatshirt", "tshirt", "卫衣", "上衣", "打底", "t恤":
		return "tops_midlayer"
	case "shoes", "footwear", "sneakers", "鞋", "鞋履", "板鞋", "德训鞋":
		return "shoes"
	case "outerwear", "coat", "jacket", "down_jacket", "外套", "大衣", "羽绒服", "夹克":
		return "outerwear"
	case "food", "supplement", "食品", "保健品", "生鲜", "零食", "饮料":
		return "food"
	case "home", "furniture", "家居", "家装", "家具", "厨具":
		return "home"
	case "pet", "pets", "宠物", "宠物用品", "鸟笼":
		return "pet"
	case "electronics", "digital", "appliance", "3c", "数码", "家电", "数码家电":
		return "electronics"
	case "daily", "consumable", "日用", "日用耗材", "耗材", "清洁":
		return "daily"
	default:
		if c == "" {
			return "other"
		}
		return c
	}
}

func normalizeConfidence(c string) string {
	switch strings.ToLower(strings.TrimSpace(c)) {
	case "high":
		return "high"
	case "medium":
		return "medium"
	case "low":
		return "low"
	default:
		return "missing"
	}
}

func confidenceMeets(actual, minReq string) bool {
	rank := func(s string) int {
		switch s {
		case "high":
			return 3
		case "medium":
			return 2
		case "low":
			return 1
		default:
			return 0
		}
	}
	if minReq == "" {
		minReq = "medium"
	}
	return rank(actual) >= rank(minReq)
}

func normalizeSeverity(s, fallback string) string {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "reject":
		return "reject"
	case "warn":
		return "warn"
	default:
		return fallback
	}
}

func buildRejectReason(flags []Finding) string {
	if len(flags) == 1 {
		return "劝退：" + flags[0].Title
	}
	return fmt.Sprintf("劝退：%s（共命中 %d 条红牌）", flags[0].Title, len(flags))
}

func buildWarnReason(warns []Finding, missing []string) string {
	if len(missing) > 0 && len(warns) > 1 {
		return fmt.Sprintf("待核实：%s（另有 %d 项提醒，建议按指引补图）", warns[0].Title, len(warns)-1)
	}
	if len(warns) == 1 {
		return "注意：" + warns[0].Title
	}
	return fmt.Sprintf("注意：%s（共 %d 项提醒）", warns[0].Title, len(warns))
}

func buildPassReason(r AuditReport) string {
	priceStr := r.Pricing.DirectNetPriceText
	if r.Pricing.BundleApplicable {
		priceStr = fmt.Sprintf("直买 %s / 实篮分摊 %s", r.Pricing.DirectNetPriceText, r.Pricing.BundleNetPriceText)
	}
	if r.Pricing.QuoteStage != QuoteStageUnknown {
		priceStr = fmt.Sprintf("%s %s", r.Pricing.QuoteStageLabel, priceStr)
	}
	if r.SizeAdvice.RecommendedSize != "" {
		return fmt.Sprintf("通过：核心材质与约束全绿，推荐 %s 码，%s。", r.SizeAdvice.RecommendedSize, priceStr)
	}
	if !r.IsApparel {
		return fmt.Sprintf("通过：核心参数、价格与退换货保障核验全绿，%s。", priceStr)
	}
	return fmt.Sprintf("通过：核心材质、退换货保障与规则核验全绿，%s。", priceStr)
}

func evaluateFamilyPreferences(report *AuditReport, ext ExtractedProduct, p config.Profile, confidence string, rules config.GlobalRules, add func(Finding), hint func(string)) {
	prefs := p.CategoryConstraints[report.Category]
	cotton, _ := prefs["pure_cotton_only"].(bool)
	if cotton && (report.Category == "pants" || report.Category == "tops_midlayer") {
		shell, _ := filterShellItems(ext.Composition.Items)
		foundCotton := 0.0
		other := false
		for _, m := range shell {
			switch strings.TrimSpace(m.Name) {
			case "棉", "棉纤维", "纯棉", "长绒棉", "棉花":
				foundCotton += m.Percent
			default:
				other = other || m.Percent > 0
			}
		}
		if len(shell) == 0 || !confidenceMeets(confidence, rules.FailClosed.MinConfidenceForPass) || (!other && foundCotton != 100) {
			report.MissingFields = append(report.MissingFields, "主面料是否为纯棉")
			hint("请截写有面料部位和棉含量的标签。")
		} else if other {
			add(Finding{Code: "PROFILE_COTTON_ONLY", Severity: "reject", Title: "这件是混纺或其他面料，家人只穿纯棉", Detail: "已按洗标上的主面料核对。"})
		}
	}
	noLaces, _ := prefs["no_laces"].(bool)
	if report.Category == "shoes" && noLaces {
		closure := strings.TrimSpace(ext.StyleNotes.ClosureType)
		switch {
		case containsAny(closure, []string{"免系", "不用系", "一脚蹬", "魔术贴", "无鞋带", "松紧带"}):
		case containsAny(closure, []string{"系带", "系鞋带", "绑带"}):
			add(Finding{Code: "PROFILE_LACES", Severity: "reject", Title: "这双鞋需要系鞋带", Detail: "家人档案里选了免系带。"})
		default:
			report.MissingFields = append(report.MissingFields, "鞋子是否需要系带")
			hint("请补截鞋子的闭合方式，例如一脚蹬或系带。")
		}
	}
}
