package engine

import (
	"fmt"
	"math"
	"regexp"
	"strings"

	"buylens/internal/mechanism/config"
)

// IsApparelCategory reports whether clothing/shoe wash-label, size-chart, and laundry rules apply.
func IsApparelCategory(cat string) bool {
	switch normalizeCategory(cat) {
	case "pants", "tops_midlayer", "shoes", "outerwear":
		return true
	default:
		return false
	}
}

// CategoryLabel returns an everyday Chinese label for any normalized category.
func CategoryLabel(cat string) string {
	switch normalizeCategory(cat) {
	case "pants":
		return "裤装"
	case "tops_midlayer":
		return "上衣"
	case "shoes":
		return "鞋履"
	case "outerwear":
		return "外套"
	case "food":
		return "食品生鲜"
	case "home":
		return "家居家装"
	case "pet":
		return "宠物用品"
	case "electronics":
		return "数码家电"
	case "daily":
		return "日用耗材"
	default:
		return "通用商品"
	}
}

// ComputeUnitPrice converts a net price in integer cents into a deterministic unit price string.
func ComputeUnitPrice(spec *UnitSpecInput, priceCents int64) *UnitPriceInfo {
	if spec == nil || priceCents <= 0 || spec.Amount <= 0 || math.IsNaN(spec.Amount) || math.IsInf(spec.Amount, 0) {
		return nil
	}
	packs := spec.PackCount
	if packs <= 0 {
		packs = 1
	}
	unit := strings.ToLower(strings.TrimSpace(spec.Unit))
	total := spec.Amount * float64(packs)
	if total <= 0 {
		return nil
	}
	toMilli := func(v float64) int64 {
		return int64(math.Round(v * 1000))
	}
	formatQty := func(v float64, suffix string) string {
		if math.Abs(v-math.Round(v)) < 0.001 {
			return fmt.Sprintf("%.0f %s", math.Round(v), suffix)
		}
		return fmt.Sprintf("%.1f %s", v, suffix)
	}

	switch unit {
	case "kg", "千克", "公斤":
		grams := total * 1000
		totalM := toMilli(grams)
		if totalM <= 0 {
			return nil
		}
		per500 := mulDivHalfUp(priceCents, toMilli(500), totalM)
		per100 := mulDivHalfUp(priceCents, toMilli(100), totalM)
		return &UnitPriceInfo{
			TotalLabel:     formatQty(total, "kg"),
			BaseLabel:      "500g(斤)",
			UnitPriceCents: per500,
			UnitPriceText:  fmt.Sprintf("%s / 500g", FormatYuan(per500)),
			AltPriceText:   fmt.Sprintf("%s / 100g", FormatYuan(per100)),
		}
	case "g", "克":
		totalM := toMilli(total)
		if totalM <= 0 {
			return nil
		}
		per500 := mulDivHalfUp(priceCents, toMilli(500), totalM)
		per100 := mulDivHalfUp(priceCents, toMilli(100), totalM)
		return &UnitPriceInfo{
			TotalLabel:     formatQty(total, "g"),
			BaseLabel:      "500g(斤)",
			UnitPriceCents: per500,
			UnitPriceText:  fmt.Sprintf("%s / 500g", FormatYuan(per500)),
			AltPriceText:   fmt.Sprintf("%s / 100g", FormatYuan(per100)),
		}
	case "l", "升":
		ml := total * 1000
		totalM := toMilli(ml)
		if totalM <= 0 {
			return nil
		}
		per500 := mulDivHalfUp(priceCents, toMilli(500), totalM)
		perL := mulDivHalfUp(priceCents, toMilli(1000), totalM)
		return &UnitPriceInfo{
			TotalLabel:     formatQty(total, "L"),
			BaseLabel:      "500ml",
			UnitPriceCents: per500,
			UnitPriceText:  fmt.Sprintf("%s / 500ml", FormatYuan(per500)),
			AltPriceText:   fmt.Sprintf("%s / L", FormatYuan(perL)),
		}
	case "ml", "毫升":
		totalM := toMilli(total)
		if totalM <= 0 {
			return nil
		}
		per500 := mulDivHalfUp(priceCents, toMilli(500), totalM)
		perL := mulDivHalfUp(priceCents, toMilli(1000), totalM)
		return &UnitPriceInfo{
			TotalLabel:     formatQty(total, "ml"),
			BaseLabel:      "500ml",
			UnitPriceCents: per500,
			UnitPriceText:  fmt.Sprintf("%s / 500ml", FormatYuan(per500)),
			AltPriceText:   fmt.Sprintf("%s / L", FormatYuan(perL)),
		}
	case "sheet", "抽", "张", "片":
		totalM := toMilli(total)
		if totalM <= 0 {
			return nil
		}
		per100 := mulDivHalfUp(priceCents, toMilli(100), totalM)
		return &UnitPriceInfo{
			TotalLabel:     formatQty(total, "抽"),
			BaseLabel:      "100抽",
			UnitPriceCents: per100,
			UnitPriceText:  fmt.Sprintf("%s / 100抽", FormatYuan(per100)),
		}
	case "roll", "卷":
		totalM := toMilli(total)
		if totalM <= 0 {
			return nil
		}
		per1 := mulDivHalfUp(priceCents, toMilli(1), totalM)
		return &UnitPriceInfo{
			TotalLabel:     formatQty(total, "卷"),
			BaseLabel:      "卷",
			UnitPriceCents: per1,
			UnitPriceText:  fmt.Sprintf("%s / 卷", FormatYuan(per1)),
		}
	case "count", "个", "只", "颗", "粒", "支", "把", "节":
		totalM := toMilli(total)
		if totalM <= 0 {
			return nil
		}
		per1 := mulDivHalfUp(priceCents, toMilli(1), totalM)
		return &UnitPriceInfo{
			TotalLabel:     formatQty(total, "个"),
			BaseLabel:      "个",
			UnitPriceCents: per1,
			UnitPriceText:  fmt.Sprintf("%s / 个", FormatYuan(per1)),
		}
	case "pack", "包", "袋", "盒", "瓶", "罐", "箱", "桶":
		totalM := toMilli(total)
		if totalM <= 0 {
			return nil
		}
		per1 := mulDivHalfUp(priceCents, toMilli(1), totalM)
		return &UnitPriceInfo{
			TotalLabel:     formatQty(total, "份"),
			BaseLabel:      "份",
			UnitPriceCents: per1,
			UnitPriceText:  fmt.Sprintf("%s / 份", FormatYuan(per1)),
		}
	default:
		return nil
	}
}

func nonApparelSpecHint(cat string) string {
	switch cat {
	case "food":
		return "请截取商品详情或包装背面的「配料表、营养成分表、净含量与保质期」。"
	case "electronics":
		return "请截取商品「型号规格参数表、核心配置与质保说明」。"
	case "pet":
		return "请截取商品「实测尺寸/安全间距、主体材质（或配方成分表）与配件清单」。"
	case "home":
		return "请截取商品「实测长宽高、主体材质/厚度与安装说明」。"
	case "daily":
		return "请截取商品「规格数量（抽数/克重/毫升）与主要成分说明」。"
	default:
		return "请截取商品详情页的「核心规格参数表与材质说明」。"
	}
}

var (
	bulkyKeywords = []string{
		"鸟笼", "别墅笼", "猫爬架", "猫柜", "猫别墅", "狗笼", "鱼缸",
		"书桌", "电脑桌", "升降桌", "餐桌", "茶几", "人体工学椅", "办公椅", "电竞椅",
		"沙发", "衣柜", "鞋柜", "书柜", "床垫", "床架", "置物架",
		"婴儿推车", "宠物推车", "行李箱", "拉杆箱",
		"显示器", "电视机", "冰箱", "洗衣机", "烘干机", "洗碗机", "空调", "跑步机", "自行车", "电动车",
	}
	foodRiskAdditives = []string{"代可可脂", "植脂末", "氢化植物油", "精炼氢化", "人造奶油", "反式脂肪"}
	perishableWords   = []string{"生鲜", "冷鲜", "活鲜", "冰鲜", "鲜奶", "低温奶", "鲜果", "水果", "冻品", "冷冻"}
	elecVariantWords  = []string{"特供版", "电商专供", "青春版", "官翻", "翻新", "展示机", "二手", "准新"}
)

func evaluateNonApparelPack(
	report *AuditReport,
	ext ExtractedProduct,
	_ config.GlobalRules,
	addFinding func(Finding),
	addHint func(string),
) {
	cat := report.Category
	titleLower := strings.ToLower(report.Title)

	// Normalize & store key specs and domain checks.
	cleanSpecs := make([]SpecEntry, 0, len(ext.KeySpecs))
	for _, sp := range ext.KeySpecs {
		k := strings.TrimSpace(sp.Key)
		v := strings.TrimSpace(sp.Value)
		if k == "" && v == "" {
			continue
		}
		sp.Key = k
		sp.Value = v
		sp.Unit = strings.TrimSpace(sp.Unit)
		sp.Confidence = normalizeConfidence(sp.Confidence)
		cleanSpecs = append(cleanSpecs, sp)
	}
	report.KeySpecs = cleanSpecs

	cleanChecks := make([]DomainCheck, 0, len(ext.DomainChecks))
	for _, dc := range ext.DomainChecks {
		item := strings.TrimSpace(dc.Item)
		if item == "" {
			continue
		}
		st := strings.ToLower(strings.TrimSpace(dc.Status))
		switch st {
		case "verified", "missing", "risk", "info":
		default:
			st = "info"
		}
		dc.Item = item
		dc.Status = st
		dc.Detail = strings.TrimSpace(dc.Detail)
		cleanChecks = append(cleanChecks, dc)
	}
	report.DomainChecks = cleanChecks

	// 1. Fail-Closed check on core specifications instead of clothing wash labels.
	hasSpecs := len(cleanSpecs) > 0 || len(ext.Composition.Items) > 0 || strings.TrimSpace(ext.Composition.UpperMaterial) != ""
	report.RuleChecksCount++
	if !hasSpecs {
		report.MissingFields = append(report.MissingFields, "核心规格参数与材质说明缺失")
		addHint(nonApparelSpecHint(cat))
		addFinding(Finding{
			Code:    "SPECS_MISSING",
			Severity: "warn",
			Title:   "未识别到核心参数与材质说明",
			Detail:  nonApparelSpecHint(cat),
			RuleRef: "universal.require_specs_for_pass",
		})
	} else {
		allLow := len(cleanSpecs) > 0
		for _, sp := range cleanSpecs {
			if sp.Confidence == "high" || sp.Confidence == "medium" {
				allLow = false
				break
			}
		}
		if allLow && len(ext.Composition.Items) == 0 {
			report.MissingFields = append(report.MissingFields, "规格参数字迹不清")
			addHint("参数表字迹偏糊，请放大或框选高清规格表补审。")
			addFinding(Finding{
				Code:     "SPECS_LOW_CONF",
				Severity: "warn",
				Title:    "规格参数表清晰度不足",
				Detail:   "当前提取的参数置信度偏低，建议补一张清晰的规格参数截图。",
				RuleRef:  "universal.min_confidence_for_pass",
			})
		}
	}

	// Build searchable text from title + key specs + composition names for deterministic pack rules.
	var specBuf strings.Builder
	specBuf.WriteString(titleLower)
	for _, sp := range cleanSpecs {
		specBuf.WriteByte(' ')
		specBuf.WriteString(strings.ToLower(sp.Key + " " + sp.Value))
	}
	for _, it := range ext.Composition.Items {
		specBuf.WriteByte(' ')
		specBuf.WriteString(strings.ToLower(it.Name))
	}
	combined := specBuf.String()

	// 2. Category-specific deterministic guards.
	if cat == "food" {
		report.RuleChecksCount++
		if hit := firstMatch(combined, foodRiskAdditives); hit != "" {
			addFinding(Finding{
				Code:     "FOOD_ADDITIVE_WARN",
				Severity: "warn",
				Title:    fmt.Sprintf("配料含「%s」，留意原料品质", hit),
				Detail:   "建议对照配料表前三位与营养成分表，避免高溢价买到替代油脂/植脂末产品。",
				RuleRef:  "pack.food.additives",
			})
		}
		if strings.Contains(combined, "临期") {
			addFinding(Finding{
				Code:     "FOOD_NEAR_EXPIRY_WARN",
				Severity: "warn",
				Title:    "标注临期商品，先确认到期日与消耗速度",
				Detail:   "临期商品通常不支持退换或保质期较短，按家庭实际消耗量购买。",
				RuleRef:  "pack.food.expiry",
			})
		}
		if hit := firstMatch(titleLower, perishableWords); hit != "" {
			addFinding(Finding{
				Code:     "RETURN_PERISHABLE_NOTE",
				Severity: "warn",
				Title:    fmt.Sprintf("生鲜/低温品类（%s），通常不支持 7 天无理由", hit),
				Detail:   "下单前确认冷链赔付、坏果包赔时效及签收验货要求。",
				RuleRef:  "pack.food.return",
			})
		}
	}

	if cat == "electronics" {
		report.RuleChecksCount++
		if hit := firstMatch(combined, elecVariantWords); hit != "" {
			addFinding(Finding{
				Code:     "ELECTRONICS_VARIANT_WARN",
				Severity: "warn",
				Title:    fmt.Sprintf("留意型号版本（%s），核对是否缩水", hit),
				Detail:   "对比标准版核心参数（芯片/屏幕/接口/保修年限），确认没有暗减配置。",
				RuleRef:  "pack.electronics.variant",
			})
		}
		if ext.ReturnPolicy.OpenedNonReturnable != nil && *ext.ReturnPolicy.OpenedNonReturnable {
			addFinding(Finding{
				Code:     "RETURN_ACTIVATION_LIMIT",
				Severity: "warn",
				Title:    "拆封/激活后可能不支持 7 天无理由退货",
				Detail:   "数码家电签收后先核对型号与外观，确认无误再撕膜或联网激活。",
				RuleRef:  "pack.electronics.return",
			})
		}
	}

	// 3. Bulky / assembly return freight guard (e.g., birdcages, cat trees, furniture, monitors).
	isBulky := ext.ReturnPolicy.BulkyOrAssembly != nil && *ext.ReturnPolicy.BulkyOrAssembly
	bulkyMatch := firstMatch(titleLower, bulkyKeywords)
	if isBulky || bulkyMatch != "" {
		report.RuleChecksCount++
		label := "大件/需组装商品"
		if bulkyMatch != "" {
			label = fmt.Sprintf("大件/需组装商品（%s）", bulkyMatch)
		}
		addFinding(Finding{
			Code:     "RETURN_BULKY_FREIGHT_WARN",
			Severity: "warn",
			Title:    "大件/组装退货运费风险",
			Detail:   label + "的运费险通常只赔付首重（常见约 ¥8–12），退货实付运费可能偏高；且组装或使用痕迹可能影响二次销售，下单前先量好摆放尺寸。",
			RuleRef:  "universal.bulky_return",
		})
	} else if ext.ReturnPolicy.OpenedNonReturnable != nil && *ext.ReturnPolicy.OpenedNonReturnable && cat != "electronics" {
		report.RuleChecksCount++
		addFinding(Finding{
			Code:     "RETURN_OPENED_LIMIT",
			Severity: "warn",
			Title:    "拆封/使用后可能不支持无理由退换",
			Detail:   "签收后先对照外包装与规格参数，确认无误再拆封使用。",
			RuleRef:  "universal.opened_return",
		})
	}

	// 4. Surface dynamic domain check risks into deterministic warnings.
	for _, dc := range cleanChecks {
		if dc.Status == "risk" {
			report.RuleChecksCount++
			addFinding(Finding{
				Code:           "DOMAIN_CHECK_RISK",
				Severity:       "warn",
				Title:          "避坑项提醒：" + dc.Item,
				Detail:         dc.Detail,
				RuleRef:        "universal.domain_check",
				EvidenceSlices: dc.EvidenceSlices,
			})
		}
	}
}

var devFieldTokenRe = regexp.MustCompile(`(?i)\b(listed_price_yuan|platform_observed_total_yuan|quote_stage|raw_promo_texts|color_or_sku|channel_entry|composition\.items|size_chart\.rows|evidence_slices|missing_notes|unit_spec|key_specs|domain_checks|seven_day_return|freight_insurance|has_real_basket|has_refund_evidence|is_flat_lay|down_cluster_pct|upper_material)\b`)

// sanitizeMissingNote keeps shopper-facing missing hints in plain Chinese without leaking JSON keys.
func sanitizeMissingNote(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if strings.Contains(s, "切片数为 0") || strings.Contains(s, "无任何图片证据") {
		return "尚未上传商品截图"
	}
	if devFieldTokenRe.MatchString(s) {
		// Drop verbose schema-echo notes; structured MissingFields already state what is missing cleanly.
		return ""
	}
	return s
}

// ShareLinkProbe carries raw submission text so the zero-token fast-path stays decoupled from store.
type ShareLinkProbe struct {
	Title          string
	URL            string
	Platform       string
	CategoryHint   string
	PriceText      string
	PromoTexts     []string
	AttributesText string
	UserNote       string
	SliceCount     int
}

var (
	anyURLRe        = regexp.MustCompile(`https?://[^\s<>，。"'）)】]+`)
	bracketTitleRe  = regexp.MustCompile(`「([^」]{2,120})」|《([^》]{2,120})》`)
	priceInTextRe   = regexp.MustCompile(`(?:[¥￥]\s*\d+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?\s*元|(?:到手价?|券后价?|实付|标价|售价|活动价|预估价)\s*[:：]?\s*\d+)`)
	shareCodeNoise  = regexp.MustCompile(`(?i)(?:【(?:京东|淘宝|天猫|拼多多|抖音|小红书)】|点击链接直接打开.*|或者复制文案.*|复制.*打开(?:淘宝|京东|拼多多).*|fu致.*|₴[A-Za-z0-9]+₴|￥[A-Za-z0-9]{6,}￥|\b[A-Z]{2}\d{4}\b|\?jkl=@[^@\s]+@)`)
	shareTokenHints = []string{"3.cn/", "u.jd.com/", "item.jd.com", "jd.com/", "e.tb.cn/", "m.tb.cn/", "tb.cn/", "taobao.com", "tmall.com", "yangkeduo.com", "pinduoduo.com", "jkl=@", "复制文案打开", "点击链接直接打开"}
)

// InspectShareLinkFastPath detects a bare e-commerce share link/copy without images or price/spec evidence
// so BuyLens responds instantaneously at zero LLM token cost instead of burning multimodal calls.
func InspectShareLinkFastPath(in ShareLinkProbe) (ExtractedProduct, bool) {
	if in.SliceCount > 0 {
		return ExtractedProduct{}, false
	}
	if strings.TrimSpace(in.PriceText) != "" || len(in.PromoTexts) > 0 {
		return ExtractedProduct{}, false
	}
	combined := strings.TrimSpace(strings.Join([]string{in.Title, in.URL, in.AttributesText, in.UserNote}, "\n"))
	if combined == "" {
		return ExtractedProduct{}, false
	}
	foundURL := strings.TrimSpace(in.URL)
	if foundURL == "" {
		foundURL = anyURLRe.FindString(combined)
	}
	hasShareHint := foundURL != ""
	if !hasShareHint {
		low := strings.ToLower(combined)
		for _, h := range shareTokenHints {
			if strings.Contains(low, h) {
				hasShareHint = true
				break
			}
		}
	}
	if !hasShareHint {
		return ExtractedProduct{}, false
	}
	// If user already pasted real price numbers (e.g. "券后 199" / "¥168"), let extraction inspect it.
	// Mask out Taobao password tokens like ￥AbCd1234￥ before checking price digits.
	noTokens := shareCodeNoise.ReplaceAllString(combined, " ")
	noURL := anyURLRe.ReplaceAllString(noTokens, " ")
	if priceInTextRe.MatchString(noURL) {
		return ExtractedProduct{}, false
	}
	// Extract clean title from 「...」 or cleaned single line.
	cleanTitle := ""
	if m := bracketTitleRe.FindStringSubmatch(combined); len(m) >= 3 {
		cleanTitle = strings.TrimSpace(m[1])
		if cleanTitle == "" {
			cleanTitle = strings.TrimSpace(m[2])
		}
	}
	residual := strings.TrimSpace(noURL)
	if cleanTitle != "" {
		residual = strings.TrimSpace(strings.ReplaceAll(residual, "「"+cleanTitle+"」", ""))
		residual = strings.TrimSpace(strings.ReplaceAll(residual, "《"+cleanTitle+"》", ""))
		residual = strings.TrimSpace(strings.ReplaceAll(residual, cleanTitle, ""))
	}
	// Strip punctuation/whitespace from residual to see if substantial specs were pasted.
	residualCompact := strings.Map(func(r rune) rune {
		if r <= ' ' || strings.ContainsRune("，。！？、；：（）()【】[]「」《》-_/|·.,!?;:'\"", r) {
			return -1
		}
		return r
	}, residual)
	if len([]rune(residualCompact)) > 36 {
		return ExtractedProduct{}, false
	}
	if cleanTitle == "" {
		firstLine := strings.TrimSpace(strings.Split(noURL, "\n")[0])
		cleanTitle = strings.Join(strings.Fields(firstLine), " ")
	}
	if cleanTitle == "" {
		cleanTitle = strings.TrimSpace(in.Title)
	}
	if cleanTitle == "" {
		cleanTitle = "待补图商品链接"
	}

	platform := detectPlatform(in.Platform, foundURL, combined)
	cat, subcat := inferCategoryFromTitle(cleanTitle, in.CategoryHint)
	checks := starterDomainChecks(cat, subcat, cleanTitle)

	return ExtractedProduct{
		Title:          cleanTitle,
		URL:            foundURL,
		Platform:       platform,
		Category:       cat,
		Subcategory:    subcat,
		Currency:       "CNY",
		FastPathReason: "share_link_only",
		DomainChecks:   checks,
		Pricing: PricingInput{
			QuoteStage:      QuoteStageUnknown,
			ListedPriceYuan: 0,
			PromoUncertain:  true,
			PromoConfidence: "missing",
		},
		Composition: CompositionInput{
			Items:      []MaterialEntry{},
			Confidence: "missing",
			SourceNote: "仅收到分享链接，尚未获取商品页面或截图。",
		},
		SizeChart: SizeChartInput{
			Rows:       []SizeRow{},
			Confidence: "missing",
		},
		ReturnPolicy: ReturnPolicyInput{
			Notes: "仅收到分享链接，尚未读取服务保障栏。",
		},
	}, true
}

// BuildFastPathBuyerNote produces an instant, zero-token actionable hint for share-link-only inputs.
func BuildFastPathBuyerNote(rep AuditReport) string {
	kind := rep.Subcategory
	if kind == "" {
		kind = CategoryLabel(rep.Category)
	}
	if rep.IsApparel {
		return fmt.Sprintf("已识别为%s分享链接，但当前没有截图；本地不会自动爬平台网页，已跳过模型调用（0 消耗）。请点下方「打开原链接」后用浏览器侧栏一键抓取，或把结算预览价、水洗标和尺码表截图直接粘贴进来补审。", kind)
	}
	return fmt.Sprintf("已识别为%s分享链接，但当前没有截图；本地不会自动爬平台网页，已跳过模型调用（0 消耗）。请点下方「打开原链接」后用浏览器侧栏一键抓取，或把价格/结算页和参数详情图直接粘贴进来补审。", kind)
}

func detectPlatform(hint, urlStr, text string) string {
	h := strings.ToLower(strings.TrimSpace(hint))
	if h == "taobao" || h == "tmall" || h == "jd" || h == "pdd" {
		return h
	}
	low := strings.ToLower(urlStr + " " + text)
	switch {
	case strings.Contains(low, "tmall.com") || strings.Contains(low, "【天猫】"):
		return "tmall"
	case strings.Contains(low, "jd.com") || strings.Contains(low, "3.cn/") || strings.Contains(low, "jd.hk") || strings.Contains(low, "【京东】"):
		return "jd"
	case strings.Contains(low, "yangkeduo") || strings.Contains(low, "pinduoduo") || strings.Contains(low, "【拼多多】"):
		return "pdd"
	case strings.Contains(low, "taobao.com") || strings.Contains(low, "tb.cn/") || strings.Contains(low, "【淘宝】"):
		return "taobao"
	default:
		return "generic"
	}
}

func inferCategoryFromTitle(title, hint string) (category, subcategory string) {
	if strings.TrimSpace(hint) != "" {
		c := normalizeCategory(hint)
		return c, ""
	}
	low := strings.ToLower(title)
	switch {
	case containsAny(low, []string{"鸟笼", "鹦鹉笼", "玄凤", "虎皮", "牡丹鹦鹉"}):
		return "pet", "鹦鹉鸟笼"
	case containsAny(low, []string{"猫砂", "猫粮", "狗粮", "猫爬架", "猫窝", "狗窝", "宠物", "鱼缸", "仓鼠", "兔笼"}):
		return "pet", "宠物用品"
	case containsAny(low, []string{"显示器", "键盘", "鼠标", "耳机", "音箱", "手机", "平板", "笔记本", "路由器", "充电宝", "充电器", "数据线", "ssd", "固态硬盘", "内存条", "显卡", "相机", "电饭煲", "空气炸锅", "咖啡机", "吸尘器", "扫地机", "吹风机", "净水器", "除湿机", "加湿器", "电动牙刷", "剃须刀"}):
		return "electronics", "数码家电"
	case containsAny(low, []string{"牛奶", "酸奶", "咖啡豆", "茶叶", "坚果", "巧克力", "零食", "饼干", "麦片", "食用油", "大米", "面粉", "酱油", "蜂蜜", "牛肉", "鸡胸肉", "蛋白粉", "鱼油", "维生素", "益生菌", "水果", "生鲜"}):
		return "food", "食品饮料"
	case containsAny(low, []string{"抽纸", "卷纸", "湿巾", "洗脸巾", "洗衣液", "洗衣凝珠", "洗洁精", "垃圾袋", "保鲜膜", "牙膏", "洗发水", "沐浴露", "电池"}):
		return "daily", "日用耗材"
	case containsAny(low, []string{"书桌", "电脑桌", "办公椅", "人体工学椅", "沙发", "床垫", "四件套", "被子", "枕头", "收纳箱", "置物架", "晾衣架", "台灯", "保温杯", "炒锅", "不粘锅", "菜板", "花洒", "行李箱"}):
		return "home", "家居用品"
	case containsAny(low, []string{"西裤", "牛仔裤", "休闲裤", "卫裤", "工装裤", "运动裤", "阔腿裤", "短裤", "长裤"}):
		return "pants", ""
	case containsAny(low, []string{"羽绒服", "大衣", "风衣", "冲锋衣", "夹克", "棉服", "皮衣", "外套"}):
		return "outerwear", ""
	case containsAny(low, []string{"德训鞋", "板鞋", "运动鞋", "跑鞋", "皮鞋", "靴子", "乐福鞋", "拖鞋", "凉鞋", "帆布鞋"}):
		return "shoes", ""
	case containsAny(low, []string{"卫衣", "t恤", "衬衫", "毛衣", "针织衫", "polo", "打底衫", "背心", "开衫"}):
		return "tops_midlayer", ""
	default:
		return "other", ""
	}
}

func starterDomainChecks(cat, subcat, title string) []DomainCheck {
	low := strings.ToLower(title)
	if subcat == "鹦鹉鸟笼" || containsAny(low, []string{"鸟笼", "鹦鹉笼"}) {
		return []DomainCheck{
			{Item: "笼体净尺寸 vs 含架虚标", Status: "missing", Detail: "玄凤/虎皮日常活动建议重点核对笼内可用长宽高（区分是否含屋顶/外挂架/底轮）。"},
			{Item: "铁丝栅距（防卡头与越狱）", Status: "missing", Detail: "虎皮/玄凤常见安全栅距约 1.0–1.5 cm，过宽易卡头或钻出。"},
			{Item: "主体材质、丝径与防啃咬涂层", Status: "missing", Detail: "核对是低碳钢烤漆、镀锌还是 304 不锈钢，鹦鹉爱啃咬需留意涂层脱落风险。"},
			{Item: "防溅板与抽屉底网间距", Status: "missing", Detail: "核对底网能否抽出清洗、与托盘间距是否防踩粪，以及亚克力防溅板是否易拆洗。"},
			{Item: "标配配件是否另购", Status: "missing", Detail: "确认当前 SKU 报价是否含站棍、食盒、防溅围挡与底轮，避免“裸笼起售价”套路。"},
		}
	}
	switch cat {
	case "pet":
		return []DomainCheck{
			{Item: "适用体型 / 品种规格", Status: "missing", Detail: "核对实测尺寸或喂养建议是否匹配家里宠物。"},
			{Item: "材质安全 / 配方前三位", Status: "missing", Detail: "用品看无毒易清洗材质；粮/零食看配料表前三位与执行标准。"},
			{Item: "当前 SKU 是否含完整配件", Status: "missing", Detail: "避免被详情页满配图误导，核对所选规格实际发货清单。"},
		}
	case "electronics":
		return []DomainCheck{
			{Item: "完整型号与版本后缀", Status: "missing", Detail: "核对是否为标准版，避免电商特供/缩水版混淆。"},
			{Item: "核心硬参数实表", Status: "missing", Detail: "截图核对官方规格表（如功率/接口/分辨率/容量/保修）。"},
			{Item: "质保、价保与激活退货规则", Status: "missing", Detail: "确认是否支持拆封退货及官方联保年限。"},
		}
	case "food":
		return []DomainCheck{
			{Item: "配料表前三位与添加剂", Status: "missing", Detail: "补拍包装背面配料表，留意代可可脂、植脂末、糖钠含量。"},
			{Item: "净含量与单位单价", Status: "missing", Detail: "核对真实净重/毫升与包数，换算每斤或每 100g 成本。"},
			{Item: "生产日期与保质期", Status: "missing", Detail: "确认非临期库存及储存条件。"},
		}
	case "home":
		return []DomainCheck{
			{Item: "实测长宽高与摆放空间", Status: "missing", Detail: "对比家里预留尺寸，注意是否含把手/支架/外延。"},
			{Item: "主体材质、厚度与承重", Status: "missing", Detail: "核对关键承重部位材质，避免仅看表面贴皮。"},
			{Item: "安装方式与大件退货运费", Status: "missing", Detail: "确认是否需自行组装及拆装后退货规则。"},
		}
	case "daily":
		return []DomainCheck{
			{Item: "真实规格数量与单价", Status: "missing", Detail: "核对单包抽数/克重/层数/尺寸，防止“大包缩水”。"},
			{Item: "主要成分与执行标准", Status: "missing", Detail: "如纸巾看原生木浆/国标，清洁剂看活性物含量。"},
		}
	default:
		if IsApparelCategory(cat) {
			return nil
		}
		return []DomainCheck{
			{Item: "当前规格发货清单", Status: "missing", Detail: "核对所选 SKU 实际包含内容，避开低价引流款。"},
			{Item: "核心参数与材质实表", Status: "missing", Detail: "补截商品参数表与关键尺寸/材质说明。"},
		}
	}
}
