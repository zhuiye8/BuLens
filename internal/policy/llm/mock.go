package llm

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"buylens/internal/mechanism/engine"
)

// MockProvider delivers deterministic zero-cost structured JSON responses for CI,
// offline evaluations, and live UI demo without requiring live API credentials.
type MockProvider struct{}

func NewMock() *MockProvider { return &MockProvider{} }

func (m *MockProvider) Ping(_ context.Context) PingResult {
	return PingResult{
		OK:        true,
		LatencyMS: 1,
		Message:   "离线 Mock 引擎就绪（零 API 消耗）",
		Models:    []string{"mock-deterministic-v1"},
	}
}

func (m *MockProvider) GenerateJSON(ctx context.Context, req GenerateRequest) (GenerateResponse, error) {
	select {
	case <-ctx.Done():
		return GenerateResponse{}, ctx.Err()
	case <-time.After(120 * time.Millisecond):
	}

	switch req.Slot {
	case "buyer_note", "text_audit":
		payload := map[string]string{
			"buyer_note":       "以上结论由确定性规则引擎计算完成（Mock 模式演示），重点核对上方红牌、实测净价与推荐尺码即可 5 秒拍板。",
			"style_match_note": "Mock 模式未接入实时视觉审美判断，切换至 qwen4-max / deepseek-flash 或本地 CLI 后将结合成员衣橱给出搭配建议。",
		}
		b, _ := json.Marshal(payload)
		return GenerateResponse{RawText: string(b), Model: "mock-deterministic-v1", DurationMS: 120}, nil

	case "profile_edit":
		b := mockDraftProfile(req.UserText)
		return GenerateResponse{RawText: string(b), Model: "mock-deterministic-v1", DurationMS: 120}, nil

	default:
		ext := mockExtractProduct(req.UserText, len(req.Images))
		if ext.Composition.Items == nil {
			ext.Composition.Items = []engine.MaterialEntry{}
		}
		if ext.SizeChart.Rows == nil {
			ext.SizeChart.Rows = []engine.SizeRow{}
		}
		b, _ := json.Marshal(ext)
		return GenerateResponse{RawText: string(b), Model: "mock-deterministic-v1", DurationMS: 120}, nil
	}
}

func mockExtractProduct(userText string, imgCount int) engine.ExtractedProduct {
	lower := strings.ToLower(userText)
	title := extractField(userText, "标题：")
	if title == "" {
		title = "Mock 示例商品"
	}
	urlStr := extractField(userText, "链接：")
	platform := extractField(userText, "平台：")
	if platform == "" {
		platform = "taobao"
	}
	boolT := true
	boolF := false
	f := func(v float64) *float64 { return &v }
	slice0 := 0
	var evSlices []int
	if imgCount > 0 {
		evSlices = []int{0}
	}

	// 1. Blurry / missing evidence Fail-Closed scenario
	if strings.Contains(userText, "模糊") || strings.Contains(userText, "缺图") || strings.Contains(userText, "无水洗标") {
		return engine.ExtractedProduct{
			Title:    title,
			URL:      urlStr,
			Platform: platform,
			Category: "pants",
			Pricing: engine.PricingInput{
				ListedPriceYuan: 199,
				PromoConfidence: "medium",
			},
			Composition: engine.CompositionInput{
				Items:      []engine.MaterialEntry{},
				Confidence: "missing",
				SourceNote: "未在上传图文中发现水洗标或成分表",
			},
			SizeChart: engine.SizeChartInput{
				Rows:       []engine.SizeRow{},
				Confidence: "low",
				SourceNote: "尺码表区域模糊无法辨认",
			},
			ReturnPolicy: engine.ReturnPolicyInput{SevenDayReturn: &boolT, FreightInsurance: &boolT},
			MissingNotes: []string{"请补传高清吊牌/水洗标与平铺尺码表截图"},
		}
	}

	// 2. Concept-addition wool trap (2.8% sheep wool)
	if strings.Contains(userText, "羊毛") && !strings.Contains(userText, "真羊毛35") && !strings.Contains(userText, "纯羊毛") {
		return engine.ExtractedProduct{
			Title:      title,
			URL:        urlStr,
			Platform:   platform,
			Category:   "pants",
			ColorOrSKU: "炭黑色 / XL",
			Pricing: engine.PricingInput{
				QuoteStage:              engine.QuoteStageDetailDisplay,
				ListedPriceYuan:         269,
				OriginalStrikePriceYuan: f(599),
				ItemDiscountYuan:        20,
				StoreCouponYuan:         10,
				CrossStoreThresholdYuan: 300,
				CrossStoreDiscountYuan:  50,
				CrossStoreRepeatable:    true,
				RawPromoTexts:           []string{"官方立减20元", "店铺无门槛券10元", "跨店每满300减50"},
				PromoConfidence:         "high",
			},
			Composition: engine.CompositionInput{
				Items: []engine.MaterialEntry{
					{Name: "聚酯纤维", Percent: 78.2, Part: "shell", EvidenceSlice: ptrIf(imgCount > 0, slice0)},
					{Name: "粘胶纤维", Percent: 19.0, Part: "shell", EvidenceSlice: ptrIf(imgCount > 0, slice0)},
					{Name: "绵羊毛", Percent: 2.8, Part: "shell", EvidenceSlice: ptrIf(imgCount > 0, slice0)},
				},
				Confidence:     "high",
				SourceNote:     "Mock 详情水洗标（演示 2.8% 概念性添加排雷）",
				EvidenceSlices: evSlices,
			},
			SizeChart: engine.SizeChartInput{
				Unit:      "cm",
				IsFlatLay: &boolT,
				Rows: []engine.SizeRow{
					{Size: "M", ThighWidthCM: f(31.5), LegOpeningCM: f(21.5), LengthCM: f(99.0)},
					{Size: "L", ThighWidthCM: f(32.5), LegOpeningCM: f(22.0), LengthCM: f(101.0)},
					{Size: "XL", ThighWidthCM: f(35.0), LegOpeningCM: f(23.2), LengthCM: f(102.0)},
				},
				Confidence:     "high",
				EvidenceSlices: evSlices,
			},
			ReturnPolicy: engine.ReturnPolicyInput{SevenDayReturn: &boolT, FreightInsurance: &boolF},
			StyleNotes:   engine.StyleNotesInput{FitDescription: "双褶宽松直筒", Colors: []string{"浅花灰", "炭黑"}},
		}
	}

	// 3. Shoes (PU banned vs genuine leather)
	if strings.Contains(userText, "鞋") || strings.Contains(lower, "shoe") {
		upper := "头层牛皮 + 牛反绒拼接"
		sole := 3.4
		if strings.Contains(lower, "pu") || strings.Contains(userText, "超纤") || strings.Contains(userText, "网面") {
			upper = "超纤革 / PU 合成革"
		}
		return engine.ExtractedProduct{
			Title:    title,
			URL:      urlStr,
			Platform: platform,
			Category: "shoes",
			Pricing: engine.PricingInput{
				ListedPriceYuan:         329,
				StoreCouponYuan:         30,
				CrossStoreThresholdYuan: 300,
				CrossStoreDiscountYuan:  50,
				RawPromoTexts:           []string{"店铺券满199减30", "跨店满300减50"},
				PromoConfidence:         "high",
			},
			Composition: engine.CompositionInput{
				UpperMaterial:   upper,
				SoleThicknessCM: &sole,
				Confidence:      "high",
				EvidenceSlices:  evSlices,
			},
			SizeChart:    engine.SizeChartInput{Unit: "mm", Confidence: "high"},
			ReturnPolicy: engine.ReturnPolicyInput{SevenDayReturn: &boolT, FreightInsurance: &boolT},
			StyleNotes:   engine.StyleNotesInput{Colors: []string{"燕麦米白", "生胶底"}},
		}
	}

	// 4. Heavyweight hoodie
	if strings.Contains(userText, "卫衣") || strings.Contains(userText, "T恤") {
		gsm := 460.0
		if strings.Contains(userText, "薄") || strings.Contains(userText, "320") {
			gsm = 320.0
		}
		return engine.ExtractedProduct{
			Title:    title,
			URL:      urlStr,
			Platform: platform,
			Category: "tops_midlayer",
			Pricing: engine.PricingInput{
				ListedPriceYuan:         189,
				ItemDiscountYuan:        20,
				CrossStoreThresholdYuan: 200,
				CrossStoreDiscountYuan:  30,
				CrossStoreRepeatable:    true,
				RawPromoTexts:           []string{"立减20元", "每满200减30"},
				PromoConfidence:         "high",
			},
			Composition: engine.CompositionInput{
				Items: []engine.MaterialEntry{
					{Name: "棉", Percent: 100.0},
				},
				FabricWeightGSM: &gsm,
				Confidence:      "high",
				EvidenceSlices:  evSlices,
			},
			SizeChart: engine.SizeChartInput{
				Unit:      "cm",
				IsFlatLay: &boolT,
				Rows: []engine.SizeRow{
					{Size: "M", LengthCM: f(66.0), ChestWidthCM: f(59.0)},
					{Size: "L", LengthCM: f(68.5), ChestWidthCM: f(61.5)},
					{Size: "XL", LengthCM: f(71.0), ChestWidthCM: f(64.0)},
				},
				Confidence:     "high",
				EvidenceSlices: evSlices,
			},
			ReturnPolicy: engine.ReturnPolicyInput{SevenDayReturn: &boolT, FreightInsurance: &boolT},
			StyleNotes:   engine.StyleNotesInput{FitDescription: "落肩宽松纯色", Colors: []string{"燕麦米白", "浅花灰"}},
		}
	}

	// 5. Tight pants veto
	if strings.Contains(userText, "修身") || strings.Contains(userText, "小脚") {
		return engine.ExtractedProduct{
			Title:    title,
			URL:      urlStr,
			Platform: platform,
			Category: "pants",
			Pricing:  engine.PricingInput{ListedPriceYuan: 159, PromoConfidence: "high"},
			Composition: engine.CompositionInput{
				Items:      []engine.MaterialEntry{{Name: "棉", Percent: 98}, {Name: "氨纶", Percent: 2}},
				Confidence: "high",
			},
			SizeChart: engine.SizeChartInput{
				Unit:      "cm",
				IsFlatLay: &boolT,
				Rows: []engine.SizeRow{
					{Size: "L", ThighWidthCM: f(30.5), LegOpeningCM: f(17.5), LengthCM: f(98.0)},
					{Size: "XL", ThighWidthCM: f(32.0), LegOpeningCM: f(18.5), LengthCM: f(100.0)},
				},
				Confidence: "high",
			},
			ReturnPolicy: engine.ReturnPolicyInput{SevenDayReturn: &boolT, FreightInsurance: &boolT},
		}
	}

	// 6. Default clean passing wide-straight pants
	return engine.ExtractedProduct{
		Title:      title,
		URL:        urlStr,
		Platform:   platform,
		Category:   "pants",
		ColorOrSKU: "藏青色 / XL",
		Pricing: engine.PricingInput{
			QuoteStage:              engine.QuoteStageCheckoutPreview,
			ListedPriceYuan:         239,
			OriginalStrikePriceYuan: f(399),
			ItemDiscountYuan:        20,
			OfficialInstantOff:      true,
			RawPromoTexts:           []string{"官方立减20元"},
			PromoConfidence:         "high",
		},
		Composition: engine.CompositionInput{
			Items: []engine.MaterialEntry{
				{Name: "聚酯纤维", Percent: 68.0, Part: "shell"},
				{Name: "粘胶纤维", Percent: 29.0, Part: "shell"},
				{Name: "氨纶", Percent: 3.0, Part: "shell"},
			},
			Confidence:     "high",
			SourceNote:     "Mock 垂感粘胶混纺微磨毛西裤（全绿通过示例）",
			EvidenceSlices: evSlices,
		},
		SizeChart: engine.SizeChartInput{
			Unit:      "cm",
			IsFlatLay: &boolT,
			Rows: []engine.SizeRow{
				{Size: "M", ThighWidthCM: f(33.0), LegOpeningCM: f(22.0), LengthCM: f(99.5)},
				{Size: "L", ThighWidthCM: f(34.2), LegOpeningCM: f(22.8), LengthCM: f(101.0)},
				{Size: "XL", ThighWidthCM: f(35.6), LegOpeningCM: f(23.5), LengthCM: f(102.0)},
			},
			Confidence:     "high",
			EvidenceSlices: evSlices,
		},
		ReturnPolicy: engine.ReturnPolicyInput{SevenDayReturn: &boolT, FreightInsurance: &boolT},
		StyleNotes:   engine.StyleNotesInput{FitDescription: "双褶宽直筒垂感", Colors: []string{"藏青", "浅花灰"}},
	}
}

var (
	heightRe = regexp.MustCompile(`(\d{3}(?:\.\d+)?)\s*(?:cm|厘米)`)
	weightRe = regexp.MustCompile(`(\d{2,3}(?:\.\d+)?)\s*(?:kg|公斤)`)
)

func mockDraftProfile(text string) []byte {
	id, name := "member", "新家人"
	switch {
	case strings.Contains(text, "爸") || strings.Contains(text, "父"):
		id, name = "dad", "老爸"
	case strings.Contains(text, "妈") || strings.Contains(text, "母"):
		id, name = "mom", "老妈"
	case strings.Contains(text, "伴侣") || strings.Contains(text, "老婆") || strings.Contains(text, "女友"):
		id, name = "partner", "伴侣"
	}
	height := 170.0
	if m := heightRe.FindStringSubmatch(text); len(m) == 2 {
		if v, err := strconv.ParseFloat(m[1], 64); err == nil {
			height = v
		}
	}
	weight := 70.0
	if m := weightRe.FindStringSubmatch(text); len(m) == 2 {
		if v, err := strconv.ParseFloat(m[1], 64); err == nil {
			weight = v
		}
	}
	bodyType := "标准体型"
	if strings.Contains(text, "肚子") {
		bodyType = "腹部/肚子偏大，偏好腰部宽松不勒"
	}
	extraShoes := "防滑软底"
	if strings.Contains(text, "一脚蹬") || strings.Contains(text, "系鞋带") {
		extraShoes = "防滑软底一脚蹬，不喜欢系鞋带"
	}
	yamlBody := fmt.Sprintf(`profile_meta:
  id: "%s"
  display_name: "%s"
  active: false

demographics:
  description: "由自然语言生成的家庭成员档案（Mock 演示，请按需微调）"
  height_cm: %.0f
  weight_kg: %.0f
  body_type: "%s"

laundry_habits:
  washing: "只能洗衣机水洗，冷水常规/轻柔模式"
  drying: "自然晾干"
  uses_dryer: false
  machine_wash_only: true

style_constraints:
  existing_items: []
  target_vibe: "宽松舒适、耐穿好打理"
  preferred_colors: ["藏青", "深灰", "卡其"]
  avoid_colors: []

category_constraints:
  outerwear:
    style: "宽松纯棉夹克 / 休闲外套"
    fabric_rule: "高支纯棉为主，透气耐磨可机洗"
  shoes:
    style: "防滑软底一脚蹬休闲鞋"
    upper_material_allow: ["头层牛皮", "透气纯棉帆布"]
    upper_material_ban: ["硬质PU"]
    extra_notes: "%s"
`, id, name, height, weight, bodyType, extraShoes)

	resp := map[string]string{
		"profile_id":   id,
		"display_name": name,
		"summary":      fmt.Sprintf("已为「%s」生成初始档案（%.0f cm / %.0f kg），确认 Diff 后即可保存为 config/profiles/%s.yaml。", name, height, weight, id),
		"yaml":         yamlBody,
	}
	b, _ := json.Marshal(resp)
	return b
}

func extractField(text, prefix string) string {
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, prefix) {
			return strings.TrimSpace(strings.TrimPrefix(line, prefix))
		}
	}
	return ""
}

func ptrIf(cond bool, v int) *int {
	if !cond {
		return nil
	}
	return &v
}
