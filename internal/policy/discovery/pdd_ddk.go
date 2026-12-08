package discovery

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"buylens/internal/mechanism/engine"
)

const defaultPDDEndpoint = "https://gw-api.pinduoduo.com/api/router"

// PDDSource implements DiscoverySource for 多多进宝 (pdd.ddk.goods.search).
type PDDSource struct {
	client *http.Client
	nowFn  func() time.Time
}

func NewPDDSource(client *http.Client) *PDDSource {
	if client == nil {
		client = newAffiliateHTTPClient(20 * time.Second)
	}
	return &PDDSource{client: client, nowFn: time.Now}
}

func (p *PDDSource) creds() (clientID, clientSecret, pid, endpoint string) {
	clientID = strings.TrimSpace(os.Getenv("PDD_DDK_CLIENT_ID"))
	clientSecret = strings.TrimSpace(os.Getenv("PDD_DDK_CLIENT_SECRET"))
	pid = strings.TrimSpace(os.Getenv("PDD_DDK_PID"))
	endpoint = strings.TrimSpace(os.Getenv("PDD_DDK_ENDPOINT"))
	if endpoint == "" {
		endpoint = defaultPDDEndpoint
	}
	return
}

func (p *PDDSource) Status() SourceStatus {
	cid, csec, pid, _ := p.creds()
	ready := cid != "" && csec != ""
	hint := "未配置 · 在 .env 填入 PDD_DDK_CLIENT_ID 与 PDD_DDK_CLIENT_SECRET（可选 PDD_DDK_PID）即可直连"
	if ready {
		if pid != "" {
			hint = "凭证与推广位已就绪 · 可自动搜品与查公开隐藏券"
		} else {
			hint = "凭证已就绪（未填 PDD_DDK_PID 时部分账号可能限制返回，建议补充）"
		}
	}
	return SourceStatus{
		ID:          "pdd_ddk",
		Name:        "多多进宝（拼多多联盟）",
		Platforms:   []string{"pdd"},
		Kind:        "affiliate_api",
		Configured:  ready,
		EnvVars:     []string{"PDD_DDK_CLIENT_ID", "PDD_DDK_CLIENT_SECRET", "PDD_DDK_PID"},
		StatusHint:  hint,
		RiskWarning: "拼多多严打自买自推返利，返利预估仅作参考且单列展示，请勿同设备多号刷佣以防黑号。",
	}
}

func (p *PDDSource) Search(ctx context.Context, req SearchRequest) ([]CandidateItem, error) {
	cid, csec, pid, endpoint := p.creds()
	if cid == "" || csec == "" {
		return nil, errors.New("未配置多多进宝凭证（PDD_DDK_CLIENT_ID / PDD_DDK_CLIENT_SECRET）")
	}
	limit := req.Limit
	if limit <= 0 || limit > 40 {
		limit = 20
	}

	params := map[string]string{
		"type":      "pdd.ddk.goods.search",
		"client_id": cid,
		"timestamp": strconv.FormatInt(p.nowFn().Unix(), 10),
		"data_type": "JSON",
		"keyword":   strings.TrimSpace(req.Query),
		"page":      "1",
		"page_size": strconv.Itoa(limit),
	}
	if pid != "" {
		params["pid"] = pid
	}
	// Apply price range filter when provided (PDD range_id=1 is coupon-after price in cents).
	if req.BudgetMinCents > 0 || req.BudgetMaxCents > 0 {
		rl := map[string]any{"range_id": 1}
		if req.BudgetMinCents > 0 {
			rl["range_from"] = req.BudgetMinCents
		}
		if req.BudgetMaxCents > 0 {
			// Include +15% grace so borderline coupon items aren't prematurely dropped.
			rl["range_to"] = req.BudgetMaxCents + req.BudgetMaxCents*15/100
		}
		if rb, err := json.Marshal([]map[string]any{rl}); err == nil {
			params["range_list"] = string(rb)
		}
	}
	params["sign"] = signWrappedMD5Upper(params, csec)

	form := url.Values{}
	for k, v := range params {
		form.Set(k, v)
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	httpReq.Header.Set("Content-Type", "application/x-www-form-urlencoded; charset=utf-8")

	resp, err := p.client.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("多多进宝请求失败: %w", err)
	}
	defer resp.Body.Close()
	rawBody, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("多多进宝 HTTP %d", resp.StatusCode)
	}

	var env struct {
		ErrorResponse *struct {
			ErrorCode int    `json:"error_code"`
			ErrorMsg  string `json:"error_msg"`
			SubMsg    string `json:"sub_msg"`
		} `json:"error_response"`
		GoodsSearchResponse *struct {
			GoodsList []struct {
				GoodsID              int64  `json:"goods_id"`
				GoodsSign            string `json:"goods_sign"`
				GoodsName            string `json:"goods_name"`
				MallName             string `json:"mall_name"`
				GoodsThumbnailURL    string `json:"goods_thumbnail_url"`
				MinGroupPrice        int64  `json:"min_group_price"`
				CouponDiscount       int64  `json:"coupon_discount"`
				CouponMinOrderAmount int64  `json:"coupon_min_order_amount"`
				PromotionRate        int64  `json:"promotion_rate"` // per mille (‰)
				SalesTip             string `json:"sales_tip"`
				HasCoupon            bool   `json:"has_coupon"`
				BrandName            string `json:"brand_name"`
			} `json:"goods_list"`
		} `json:"goods_search_response"`
	}
	if err := json.Unmarshal(rawBody, &env); err != nil {
		return nil, fmt.Errorf("解析多多进宝响应失败: %w", err)
	}
	if env.ErrorResponse != nil && env.ErrorResponse.ErrorCode != 0 {
		msg := strings.TrimSpace(env.ErrorResponse.SubMsg)
		if msg == "" {
			msg = strings.TrimSpace(env.ErrorResponse.ErrorMsg)
		}
		return nil, fmt.Errorf("多多进宝接口错误 (%d): %s", env.ErrorResponse.ErrorCode, msg)
	}
	if env.GoodsSearchResponse == nil {
		return nil, nil
	}

	out := make([]CandidateItem, 0, len(env.GoodsSearchResponse.GoodsList))
	for _, g := range env.GoodsSearchResponse.GoodsList {
		title := strings.TrimSpace(g.GoodsName)
		if title == "" {
			continue
		}
		priceCents := g.MinGroupPrice
		couponCents := int64(0)
		if g.CouponDiscount > 0 && (g.CouponMinOrderAmount == 0 || priceCents >= g.CouponMinOrderAmount) {
			couponCents = g.CouponDiscount
		}
		netCents := priceCents - couponCents
		if netCents < 0 {
			netCents = 0
		}
		// PDD promotion_rate is per mille (e.g., 100 = 10%).
		rebateCents := mulDivCentsHalfUp(netCents, g.PromotionRate, 1000)
		itemURL := ""
		if g.GoodsID > 0 {
			itemURL = fmt.Sprintf("https://mobile.yangkeduo.com/goods.html?goods_id=%d", g.GoodsID)
		}
		var tags []string
		if couponCents > 0 {
			tags = append(tags, "联盟隐藏券")
		}
		if strings.TrimSpace(g.BrandName) != "" {
			tags = append(tags, g.BrandName)
		}
		out = append(out, CandidateItem{
			Source:              "pdd_ddk",
			Platform:            "pdd",
			Title:               title,
			URL:                 itemURL,
			ImageURL:            strings.TrimSpace(g.GoodsThumbnailURL),
			ShopName:            strings.TrimSpace(g.MallName),
			PriceCents:          priceCents,
			PriceText:           engine.FormatYuan(priceCents),
			CouponCents:         couponCents,
			CouponText:          formatOptionalYuan(couponCents),
			NetEstimateCents:    netCents,
			NetEstimateText:     engine.FormatYuan(netCents),
			RebateEstimateCents: rebateCents,
			RebateEstimateText:  formatOptionalYuan(rebateCents),
			SelfPurchaseRisk:    rebateCents > 0,
			SalesText:           strings.TrimSpace(g.SalesTip),
			Tags:                tags,
			ChannelEntry:        "多多进宝",
		})
	}
	return out, nil
}

func formatOptionalYuan(cents int64) string {
	if cents <= 0 {
		return ""
	}
	return engine.FormatYuan(cents)
}
