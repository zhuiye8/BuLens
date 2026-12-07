package discovery

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"buylens/internal/mechanism/config"
	"buylens/internal/mechanism/engine"
)

var (
	priceNumRe    = regexp.MustCompile(`(\d{1,7}(?:\.\d{1,2})?)`)
	salesNumRe    = regexp.MustCompile(`(\d+(?:\.\d+)?)\s*(万)?`)
	accessoryBait = []string{"配件", "替换装", "试用装", "小样", "定金", "补差价", "邮费专拍", "单拍不发"}
)

// BuildSearchLinks attaches deterministic user-clickable search URLs to every planned query.
func BuildSearchLinks(plan *Plan, preferredPlatforms []string) {
	if plan == nil {
		return
	}
	plan.Category = normalizePlanCategory(plan.Category)
	plan.CategoryLabel = engine.CategoryLabel(plan.Category)
	for i := range plan.Queries {
		q := strings.TrimSpace(plan.Queries[i].Query)
		if q == "" {
			continue
		}
		plats := plan.Queries[i].Platforms
		if len(preferredPlatforms) > 0 {
			plats = preferredPlatforms
		}
		if len(plats) == 0 {
			plats = []string{"taobao", "jd", "pdd"}
		}
		seen := map[string]bool{}
		var links []SearchLink
		for _, rawP := range plats {
			p := strings.ToLower(strings.TrimSpace(rawP))
			if seen[p] {
				continue
			}
			seen[p] = true
			enc := url.QueryEscape(q)
			switch p {
			case "taobao":
				links = append(links, SearchLink{
					Platform: "taobao",
					Label:    "淘宝搜这组",
					URL:      "https://s.taobao.com/search?q=" + enc,
				})
			case "tmall":
				links = append(links, SearchLink{
					Platform: "tmall",
					Label:    "天猫搜这组",
					URL:      "https://list.tmall.com/search_product.htm?q=" + enc,
				})
			case "jd":
				links = append(links, SearchLink{
					Platform: "jd",
					Label:    "京东搜这组",
					URL:      "https://search.jd.com/Search?keyword=" + enc + "&enc=utf-8",
				})
			case "pdd":
				links = append(links, SearchLink{
					Platform: "pdd",
					Label:    "拼多多复制词",
					URL:      "https://mobile.yangkeduo.com/search_result.html?search_key=" + enc,
					CopyOnly: true,
					Hint:     "拼多多网页端常限制未登录搜索，建议点复制词到 App 搜（或已登录网页后用侧栏扫）",
				})
			}
		}
		plan.Queries[i].Links = links
	}
}

func normalizePlanCategory(c string) string {
	switch strings.ToLower(strings.TrimSpace(c)) {
	case "pants", "tops_midlayer", "shoes", "outerwear", "food", "home", "pet", "electronics", "daily", "other":
		return strings.ToLower(strings.TrimSpace(c))
	default:
		return "other"
	}
}

// ParsePriceCents parses a messy e-commerce price string like "¥189.90 起" into integer cents.
func ParsePriceCents(raw string) int64 {
	s := strings.ReplaceAll(strings.TrimSpace(raw), ",", "")
	m := priceNumRe.FindStringSubmatch(s)
	if len(m) < 2 {
		return 0
	}
	v, err := strconv.ParseFloat(m[1], 64)
	if err != nil || v <= 0 {
		return 0
	}
	return engine.YuanToCents(v)
}

// CanonicalCandidateKey generates a deterministic deduplication key across repeated scans.
func CanonicalCandidateKey(c CandidateItem) string {
	u := strings.TrimSpace(c.URL)
	if u != "" {
		if parsed, err := url.Parse(u); err == nil {
			host := strings.ToLower(parsed.Host)
			if id := parsed.Query().Get("id"); id != "" && (strings.Contains(host, "taobao.") || strings.Contains(host, "tmall.")) {
				return "tb:" + id
			}
			if strings.Contains(host, "jd.com") && strings.HasSuffix(strings.ToLower(parsed.Path), ".html") {
				return "jd:" + strings.ToLower(parsed.Path)
			}
			if gid := parsed.Query().Get("goods_id"); gid != "" && (strings.Contains(host, "yangkeduo.") || strings.Contains(host, "pinduoduo.")) {
				return "pdd:" + gid
			}
		}
	}
	normTitle := strings.ToLower(strings.Join(strings.Fields(c.Title), ""))
	normShop := strings.ToLower(strings.TrimSpace(c.ShopName))
	acc := strings.ToLower(strings.TrimSpace(c.AccountID))
	sum := sha256.Sum256([]byte(c.Platform + "|" + acc + "|" + normShop + "|" + normTitle))
	return "h:" + hex.EncodeToString(sum[:8])
}

// MergeCandidates normalizes and deduplicates incoming candidates into existing ones (updating price if newer).
func MergeCandidates(existing, incoming []CandidateItem) ([]CandidateItem, int) {
	byKey := make(map[string]int, len(existing)+len(incoming))
	out := make([]CandidateItem, 0, len(existing)+len(incoming))
	for _, c := range existing {
		k := CanonicalCandidateKey(c)
		byKey[k] = len(out)
		out = append(out, c)
	}
	added := 0
	for _, c := range incoming {
		c.Title = strings.TrimSpace(c.Title)
		if c.Title == "" {
			continue
		}
		if c.Platform == "" {
			c.Platform = "generic"
		}
		if c.Source == "" {
			c.Source = "page_scan"
		}
		if c.PriceCents <= 0 && c.PriceText != "" {
			c.PriceCents = ParsePriceCents(c.PriceText)
		}
		if c.PriceCents > 0 && c.PriceText == "" {
			c.PriceText = engine.FormatYuan(c.PriceCents)
		}
		net := c.PriceCents - c.CouponCents
		if net < 0 {
			net = 0
		}
		if c.NetEstimateCents <= 0 && c.PriceCents > 0 {
			c.NetEstimateCents = net
		}
		if c.NetEstimateCents > 0 {
			c.NetEstimateText = engine.FormatYuan(c.NetEstimateCents)
		}
		if c.CouponCents > 0 && c.CouponText == "" {
			c.CouponText = engine.FormatYuan(c.CouponCents)
		}
		if c.RebateEstimateCents > 0 {
			c.RebateEstimateText = engine.FormatYuan(c.RebateEstimateCents)
			if c.Platform == "pdd" {
				c.SelfPurchaseRisk = true
			}
		}
		k := CanonicalCandidateKey(c)
		if c.ID == "" {
			sum := sha256.Sum256([]byte(k + "|" + c.AccountID))
			c.ID = "cand_" + hex.EncodeToString(sum[:5])
		}
		if idx, exists := byKey[k]; exists {
			// Same item re-scanned on same account updates snapshot; different account kept separately for multi-account gap awareness.
			if out[idx].AccountID == c.AccountID {
				c.ID = out[idx].ID
				out[idx] = c
				continue
			}
		}
		byKey[k] = len(out)
		out = append(out, c)
		added++
	}
	return out, added
}

// ParseManualPasteLines converts quick shopper-pasted text lines (e.g. "玄凤防溅鸟笼 169元 京东 https://...")
// into CandidateItems so discovery works even without the Chrome/Edge extension installed.
func ParseManualPasteLines(raw string, defaultPlatform, accountID, accountLabel string) []CandidateItem {
	urlRe := regexp.MustCompile(`https?://[^\s<>，。]+`)
	var out []CandidateItem
	for _, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		link := urlRe.FindString(line)
		clean := strings.TrimSpace(urlRe.ReplaceAllString(line, " "))
		priceCents := int64(0)
		priceHintRe := regexp.MustCompile(`(?:[¥￥]\s*(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s*元)`)
		if m := priceHintRe.FindStringSubmatch(clean); len(m) >= 3 {
			num := m[1]
			if num == "" {
				num = m[2]
			}
			priceCents = ParsePriceCents(num)
			clean = strings.TrimSpace(strings.Replace(clean, m[0], " ", 1))
		}
		plat := strings.ToLower(strings.TrimSpace(defaultPlatform))
		low := strings.ToLower(line)
		switch {
		case strings.Contains(low, "tmall") || strings.Contains(line, "天猫"):
			plat = "tmall"
		case strings.Contains(low, "jd.com") || strings.Contains(low, "3.cn") || strings.Contains(line, "京东"):
			plat = "jd"
		case strings.Contains(low, "yangkeduo") || strings.Contains(low, "pinduoduo") || strings.Contains(line, "拼多多"):
			plat = "pdd"
		case strings.Contains(low, "taobao") || strings.Contains(low, "tb.cn") || strings.Contains(line, "淘宝"):
			plat = "taobao"
		case plat == "":
			plat = "generic"
		}
		title := strings.Join(strings.Fields(clean), " ")
		if title == "" {
			continue
		}
		out = append(out, CandidateItem{
			Source:       "manual_paste",
			Platform:     plat,
			Title:        title,
			URL:          link,
			PriceCents:   priceCents,
			AccountID:    accountID,
			AccountLabel: accountLabel,
			ChannelEntry: "手动粘贴",
		})
	}
	return out
}

// RankDeterministic runs Stage-1 exact int64-cent rule filtering and scoring across all candidates,
// optionally overlaying Stage-2 lightweight LLM adjustments without ever hiding hard budget/avoid flags.
func RankDeterministic(
	plan Plan,
	profile config.Profile,
	candidates []CandidateItem,
	prevRanked []RankedCandidate,
	aiBatch *TriageBatchResult,
) []RankedCandidate {
	linked := map[string]string{}
	for _, pr := range prevRanked {
		if pr.LinkedRunID != "" {
			linked[pr.Candidate.ID] = pr.LinkedRunID
		}
	}
	aiMap := map[string]TriageAdjustment{}
	if aiBatch != nil {
		for _, it := range aiBatch.Items {
			aiMap[it.ID] = it
		}
	}

	var minCents, maxCents int64
	if plan.BudgetMinYuan != nil && *plan.BudgetMinYuan > 0 {
		minCents = engine.YuanToCents(*plan.BudgetMinYuan)
	}
	if plan.BudgetMaxYuan != nil && *plan.BudgetMaxYuan > 0 {
		maxCents = engine.YuanToCents(*plan.BudgetMaxYuan)
	}
	// If user gave max budget >= ¥60 without explicit min, flag ultra-low (< 18% of max) prices as accessory bait.
	baitFloorCents := minCents
	if baitFloorCents == 0 && maxCents >= 6000 {
		baitFloorCents = maxCents * 18 / 100
	}

	isApparel := engine.IsApparelCategory(plan.Category)
	promptLower := strings.ToLower(plan.IntentSummary)

	ranked := make([]RankedCandidate, 0, len(candidates))
	for _, c := range candidates {
		score := 50
		status := "shortlist"
		var reasons []string
		var riskParts []string
		var matchedMust []string
		var matchedAvoid []string

		titleLower := strings.ToLower(c.Title)
		effPrice := c.NetEstimateCents
		if effPrice <= 0 {
			effPrice = c.PriceCents
		}

		// 1. Planned avoid keywords
		for _, kw := range plan.AvoidKeywords {
			k := strings.TrimSpace(kw)
			if k == "" {
				continue
			}
			if strings.Contains(titleLower, strings.ToLower(k)) {
				matchedAvoid = append(matchedAvoid, k)
			}
		}
		if len(matchedAvoid) > 0 {
			status = "filtered"
			score -= 35 * len(matchedAvoid)
			reasons = append(reasons, fmt.Sprintf("命中排雷词：%s", strings.Join(matchedAvoid, "、")))
		}

		// 2. Built-in accessory/deposit bait check (unless shopper asked for accessories!)
		for _, bw := range accessoryBait {
			if strings.Contains(titleLower, bw) && !strings.Contains(promptLower, bw) {
				if !slices.Contains(matchedAvoid, bw) {
					matchedAvoid = append(matchedAvoid, bw)
				}
				status = "filtered"
				score -= 25
				reasons = append(reasons, fmt.Sprintf("疑似%s/非整件商品", bw))
				break
			}
		}

		// 3. Budget range checks (strict int64 cents)
		if effPrice > 0 {
			if maxCents > 0 {
				graceMax := maxCents + maxCents*15/100
				if effPrice > graceMax {
					status = "filtered"
					score -= 30
					reasons = append(reasons, fmt.Sprintf("超出预算（%s > 上限 %s）", engine.FormatYuan(effPrice), engine.FormatYuan(maxCents)))
				} else if effPrice > maxCents {
					if status == "shortlist" {
						status = "maybe"
					}
					score -= 8
					reasons = append(reasons, fmt.Sprintf("略超预算 %s（用券/凑单后可能达标）", engine.FormatYuan(effPrice-maxCents)))
				} else {
					score += 12
					reasons = append(reasons, "符合预算")
				}
			}
			if baitFloorCents > 0 && effPrice < baitFloorCents {
				status = "filtered"
				score -= 28
				reasons = append(reasons, fmt.Sprintf("标价 %s 明显偏低，疑似配件或引流起售价", engine.FormatYuan(effPrice)))
			}
		} else {
			score -= 6
			riskParts = append(riskParts, "搜索页未抓到价格")
		}

		// 4. Must-have keyword coverage
		for _, mh := range plan.MustHave {
			m := strings.TrimSpace(mh)
			if m == "" {
				continue
			}
			if containsToken(titleLower, strings.ToLower(m)) {
				matchedMust = append(matchedMust, m)
				score += 10
			}
		}
		if len(matchedMust) > 0 {
			reasons = append(reasons, fmt.Sprintf("命中需求：%s", strings.Join(matchedMust, "、")))
		}

		// 5. Apparel-only member preference hints (never applied to non-apparel!)
		if isApparel && profile.ProfileMeta.ID != "household" && profile.ProfileMeta.Kind != "household" {
			for _, badColor := range profile.StyleConstraints.AvoidColors {
				bc := strings.TrimSpace(badColor)
				if bc != "" && strings.Contains(titleLower, strings.ToLower(bc)) {
					status = "maybe"
					score -= 12
					riskParts = append(riskParts, "含成员避开颜色："+bc)
				}
			}
			if plan.Category == "shoes" {
				if sr, ok := profile.ShoesRule(); ok {
					for _, ban := range sr.UpperMaterialBan {
						b := strings.TrimSpace(ban)
						if b != "" && strings.Contains(titleLower, strings.ToLower(b)) {
							status = "filtered"
							score -= 30
							reasons = append(reasons, "鞋面命中禁用材质："+b)
						}
					}
				}
			}
		}

		// 6. Store & coupon/sales signals (mild bonuses)
		if strings.Contains(c.ShopName, "旗舰") || strings.Contains(c.ShopName, "自营") || slices.Contains(c.Tags, "自营") {
			score += 6
			reasons = append(reasons, "官方/自营店")
		}
		if c.CouponCents > 0 {
			score += 5
			reasons = append(reasons, "有公开券 -"+engine.FormatYuan(c.CouponCents))
		}
		if parseSalesCount(c.SalesText) >= 500 {
			score += 4
		}

		// 7. Optional Stage-2 LLM rerank overlay (never resurrects hard-filtered items into shortlist)
		aiUsed := false
		if adj, ok := aiMap[c.ID]; ok {
			aiUsed = true
			delta := adj.ScoreAdjust
			if delta > 30 {
				delta = 30
			} else if delta < -30 {
				delta = -30
			}
			score += delta
			if strings.TrimSpace(adj.Reason) != "" {
				reasons = append([]string{strings.TrimSpace(adj.Reason)}, reasons...)
			}
			if strings.TrimSpace(adj.RiskNote) != "" {
				riskParts = append(riskParts, strings.TrimSpace(adj.RiskNote))
			}
			if status != "filtered" {
				switch adj.Verdict {
				case "skip":
					status = "filtered"
				case "maybe":
					status = "maybe"
				case "pick":
					if status == "maybe" && score >= 55 {
						status = "shortlist"
					}
				}
			}
		}

		if len(reasons) == 0 {
			reasons = []string{"待点开详情页核对实表参数与结算价"}
		}

		ranked = append(ranked, RankedCandidate{
			Candidate:    c,
			Status:       status,
			Score:        score,
			Reasons:      reasons,
			RiskNote:     strings.Join(riskParts, " · "),
			MatchedMust:  matchedMust,
			MatchedAvoid: matchedAvoid,
			AIReranked:   aiUsed,
			LinkedRunID:  linked[c.ID],
		})
	}

	// Stable deterministic sort: shortlist -> maybe -> filtered, score desc, effective price asc, id asc.
	rankOrder := func(st string) int {
		switch st {
		case "shortlist":
			return 0
		case "maybe":
			return 1
		default:
			return 2
		}
	}
	sort.SliceStable(ranked, func(i, j int) bool {
		ri, rj := rankOrder(ranked[i].Status), rankOrder(ranked[j].Status)
		if ri != rj {
			return ri < rj
		}
		if ranked[i].Score != ranked[j].Score {
			return ranked[i].Score > ranked[j].Score
		}
		pi, pj := effectivePrice(ranked[i].Candidate), effectivePrice(ranked[j].Candidate)
		if pi > 0 && pj > 0 && pi != pj {
			return pi < pj
		}
		return ranked[i].Candidate.ID < ranked[j].Candidate.ID
	})

	// Keep shortlist focused on Top 8; demote lower-ranked shortlist items to maybe for scannability.
	shortCount := 0
	for i := range ranked {
		if ranked[i].Status == "shortlist" {
			shortCount++
			if shortCount > 8 {
				ranked[i].Status = "maybe"
			}
		}
	}

	return ranked
}

func effectivePrice(c CandidateItem) int64 {
	if c.NetEstimateCents > 0 {
		return c.NetEstimateCents
	}
	return c.PriceCents
}

func containsToken(haystackLower, tokenLower string) bool {
	if strings.Contains(haystackLower, tokenLower) {
		return true
	}
	// Check sub-tokens separated by spaces or slashes for multi-word requirements.
	parts := strings.FieldsFunc(tokenLower, func(r rune) bool {
		return r == ' ' || r == '/' || r == '、' || r == '或'
	})
	if len(parts) <= 1 {
		return false
	}
	for _, p := range parts {
		if len([]rune(p)) >= 2 && strings.Contains(haystackLower, p) {
			return true
		}
	}
	return false
}

func parseSalesCount(s string) int64 {
	m := salesNumRe.FindStringSubmatch(strings.TrimSpace(s))
	if len(m) < 2 {
		return 0
	}
	v, err := strconv.ParseFloat(m[1], 64)
	if err != nil || v <= 0 {
		return 0
	}
	if len(m) >= 3 && m[2] == "万" {
		v *= 10000
	}
	return int64(v)
}
