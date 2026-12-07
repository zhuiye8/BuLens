package discovery

import (
	"strings"
	"testing"

	"buylens/internal/mechanism/config"
)

func TestBuildSearchLinksAndDedupe(t *testing.T) {
	maxB := 200.0
	plan := Plan{
		IntentSummary: "找 200 以内防溅玄凤鸟笼",
		Category:      "pet",
		BudgetMaxYuan: &maxB,
		Queries: []PlannedQuery{
			{Query: "玄凤 鸟笼 防溅 60cm", Angle: "主力", Platforms: []string{"taobao", "jd", "pdd"}},
		},
	}
	BuildSearchLinks(&plan, nil)
	if len(plan.Queries[0].Links) != 3 {
		t.Fatalf("expected 3 platform links, got %d", len(plan.Queries[0].Links))
	}
	if !strings.HasPrefix(plan.Queries[0].Links[0].URL, "https://s.taobao.com/search?q=") {
		t.Fatalf("unexpected taobao search link: %s", plan.Queries[0].Links[0].URL)
	}
	if !plan.Queries[0].Links[2].CopyOnly {
		t.Fatal("expected pdd search link marked CopyOnly")
	}

	c1 := CandidateItem{Platform: "jd", Title: "玄凤鸟笼A", URL: "https://item.jd.com/10001234.html?cu=true", PriceText: "¥169.00", AccountID: "my_jd"}
	c2 := CandidateItem{Platform: "jd", Title: "玄凤鸟笼A", URL: "https://item.jd.com/10001234.html", PriceText: "¥159.00", AccountID: "my_jd"}
	c3 := CandidateItem{Platform: "jd", Title: "玄凤鸟笼A", URL: "https://item.jd.com/10001234.html", PriceText: "¥175.00", AccountID: "mom_jd"}

	merged, added := MergeCandidates(nil, []CandidateItem{c1, c2, c3})
	if added != 2 || len(merged) != 2 {
		t.Fatalf("expected same-account dedupe & cross-account retention (2 items), got len=%d added=%d", len(merged), added)
	}
	if merged[0].PriceCents != 15900 {
		t.Fatalf("expected updated price 15900, got %d", merged[0].PriceCents)
	}
}

func TestRankDeterministic_FiltersAvoidBudgetAndBait(t *testing.T) {
	maxB := 200.0
	plan := Plan{
		IntentSummary: "找 200 以内防溅玄凤鸟笼",
		Category:      "pet",
		BudgetMaxYuan: &maxB,
		MustHave:      []string{"防溅", "60cm"},
		AvoidKeywords: []string{"迷你", "裸笼"},
	}
	cands, _ := MergeCandidates(nil, []CandidateItem{
		{ID: "good", Platform: "jd", Title: "玄凤防溅鸟笼 60cm 加粗烤漆", ShopName: "萌宠自营旗舰店", PriceText: "¥179.00", SalesText: "1.2万+"},
		{ID: "slightly_over", Platform: "tmall", Title: "玄凤防溅鸟笼 60cm 304不锈钢", PriceText: "¥219.00"},
		{ID: "way_over", Platform: "tmall", Title: "豪华实木鸟别墅", PriceText: "¥499.00"},
		{ID: "bait", Platform: "pdd", Title: "玄凤鸟笼防溅围挡", PriceText: "¥12.90"},
		{ID: "avoid_hit", Platform: "taobao", Title: "迷你便携裸笼玄凤", PriceText: "¥89.00"},
		{ID: "accessory", Platform: "taobao", Title: "鸟笼专用站棍配件", PriceText: "¥45.00"},
	})
	ranked := RankDeterministic(plan, config.Profile{ProfileMeta: config.ProfileMeta{ID: "household"}}, cands, nil, nil)
	byID := map[string]RankedCandidate{}
	for _, r := range ranked {
		byID[r.Candidate.ID] = r
	}
	if ranked[0].Candidate.ID != "good" || byID["good"].Status != "shortlist" {
		t.Fatalf("expected 'good' ranked #1 shortlist, got top=%s status=%s", ranked[0].Candidate.ID, byID["good"].Status)
	}
	if byID["slightly_over"].Status != "maybe" {
		t.Fatalf("expected 'slightly_over' (within +15%% grace) as maybe, got %s", byID["slightly_over"].Status)
	}
	for _, fid := range []string{"way_over", "bait", "avoid_hit", "accessory"} {
		if byID[fid].Status != "filtered" {
			t.Fatalf("expected %s to be filtered, got %s (reasons=%v)", fid, byID[fid].Status, byID[fid].Reasons)
		}
	}

	// Stage-2 AI rerank must NEVER resurrect a hard-filtered item into shortlist.
	ai := &TriageBatchResult{
		Summary: "AI 重排完成",
		Items: []TriageAdjustment{
			{ID: "avoid_hit", Verdict: "pick", ScoreAdjust: 30, Reason: "尝试复活"},
		},
	}
	ranked2 := RankDeterministic(plan, config.Profile{}, cands, nil, ai)
	for _, r := range ranked2 {
		if r.Candidate.ID == "avoid_hit" && r.Status != "filtered" {
			t.Fatalf("hard-filtered candidate must remain filtered after AI overlay, got %s", r.Status)
		}
	}
}

func TestParseManualPasteLines(t *testing.T) {
	raw := "手冲咖啡陶瓷滤杯 V60 ¥68.50 https://item.jd.com/12345.html\n304不锈钢手冲壶 129元 天猫\n"
	items := ParseManualPasteLines(raw, "taobao", "my_jd", "我的京东")
	if len(items) != 2 {
		t.Fatalf("expected 2 parsed items, got %d", len(items))
	}
	if items[0].Platform != "jd" || items[0].PriceCents != 6850 {
		t.Fatalf("unexpected item 0: %+v", items[0])
	}
	if items[1].Platform != "tmall" || items[1].PriceCents != 12900 {
		t.Fatalf("unexpected item 1: %+v", items[1])
	}
}
