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

const defaultJDEndpoint = "https://api.jd.com/routerjson"

// JDUnionSource implements DiscoverySource for 京东联盟 (jd.union.open.goods.query).
type JDUnionSource struct {
	client *http.Client
	nowFn  func() time.Time
}

func NewJDUnionSource(client *http.Client) *JDUnionSource {
	if client == nil {
		client = newAffiliateHTTPClient(20 * time.Second)
	}
	return &JDUnionSource{client: client, nowFn: time.Now}
}

func (j *JDUnionSource) creds() (appKey, appSecret, siteID, endpoint string) {
	appKey = strings.TrimSpace(os.Getenv("JD_UNION_APP_KEY"))
	appSecret = strings.TrimSpace(os.Getenv("JD_UNION_APP_SECRET"))
	siteID = strings.TrimSpace(os.Getenv("JD_UNION_SITE_ID"))
	endpoint = strings.TrimSpace(os.Getenv("JD_UNION_ENDPOINT"))
	if endpoint == "" {
		endpoint = defaultJDEndpoint
	}
	return
}

func (j *JDUnionSource) Status() SourceStatus {
	ak, asec, _, _ := j.creds()
	ready := ak != "" && asec != ""
	hint := "未配置 · 前往 union.jd.com 个人实名申请，在 .env 填入 JD_UNION_APP_KEY 与 JD_UNION_APP_SECRET"
	if ready {
		hint = "凭证已就绪 · 支持关键词搜品、SKU 查券与佣金预估"
	}
	return SourceStatus{
		ID:         "jd_union",
		Name:       "京东联盟（京粉）",
		Platforms:  []string{"jd"},
		Kind:       "affiliate_api",
		Configured: ready,
		EnvVars:    []string{"JD_UNION_APP_KEY", "JD_UNION_APP_SECRET", "JD_UNION_SITE_ID"},
		StatusHint: hint,
	}
}

func (j *JDUnionSource) Search(ctx context.Context, req SearchRequest) ([]CandidateItem, error) {
	return j.query(ctx, req, nil)
}

// LookupSKUs directly queries JD Union goods info & hidden coupons for known JD SKU IDs.
func (j *JDUnionSource) LookupSKUs(ctx context.Context, skuIDs []int64) ([]CandidateItem, error) {
	return j.query(ctx, SearchRequest{Limit: len(skuIDs)}, skuIDs)
}

func (j *JDUnionSource) query(ctx context.Context, req SearchRequest, skuIDs []int64) ([]CandidateItem, error) {
	ak, asec, _, endpoint := j.creds()
	if ak == "" || asec == "" {
		return nil, errors.New("未配置京东联盟凭证（JD_UNION_APP_KEY / JD_UNION_APP_SECRET）")
	}
	limit := req.Limit
	if limit <= 0 || limit > 30 {
		limit = 20
	}

	dto := map[string]any{
		"pageIndex": 1,
		"pageSize":  limit,
	}
	if len(skuIDs) > 0 {
		dto["skuIds"] = skuIDs
	} else {
		dto["keyword"] = strings.TrimSpace(req.Query)
		if req.BudgetMinCents > 0 {
			dto["pricefrom"] = float64(req.BudgetMinCents) / 100.0
		}
		if req.BudgetMaxCents > 0 {
			dto["priceto"] = float64(req.BudgetMaxCents+req.BudgetMaxCents*15/100) / 100.0
		}
	}
	bizBytes, err := json.Marshal(map[string]any{"goodsReqDTO": dto})
	if err != nil {
		return nil, err
	}

	ts := j.nowFn().In(beijingLocation()).Format("2006-01-02 15:04:05")
	params := map[string]string{
		"method":            "jd.union.open.goods.query",
		"app_key":           ak,
		"timestamp":         ts,
		"format":            "json",
		"v":                 "1.0",
		"sign_method":       "md5",
		"360buy_param_json": string(bizBytes),
	}
	params["sign"] = signWrappedMD5Upper(params, asec)

	form := url.Values{}
	for k, v := range params {
		form.Set(k, v)
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	httpReq.Header.Set("Content-Type", "application/x-www-form-urlencoded; charset=utf-8")

	resp, err := j.client.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("京东联盟请求失败: %w", err)
	}
	defer resp.Body.Close()
	rawBody, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("京东联盟 HTTP %d", resp.StatusCode)
	}

	// JD famously uses "jd_union_open_goods_query_responce" (spelled with 'c'), or sometimes 'response'.
	var top map[string]json.RawMessage
	if err := json.Unmarshal(rawBody, &top); err != nil {
		return nil, fmt.Errorf("解析京东联盟响应失败: %w", err)
	}
	if errRaw, ok := top["error_response"]; ok && len(errRaw) > 0 {
		var er struct {
			Code   string `json:"code"`
			ZhDesc string `json:"zh_desc"`
			EnDesc string `json:"en_desc"`
		}
		_ = json.Unmarshal(errRaw, &er)
		msg := strings.TrimSpace(er.ZhDesc)
		if msg == "" {
			msg = strings.TrimSpace(er.EnDesc)
		}
		return nil, fmt.Errorf("京东联盟接口错误 (%s): %s", er.Code, msg)
	}

	rawWrap := top["jd_union_open_goods_query_responce"]
	if len(rawWrap) == 0 {
		rawWrap = top["jd_union_open_goods_query_response"]
	}
	if len(rawWrap) == 0 {
		return nil, nil
	}
	var wrap struct {
		QueryResult json.RawMessage `json:"queryResult"`
	}
	if err := json.Unmarshal(rawWrap, &wrap); err != nil || len(wrap.QueryResult) == 0 {
		return nil, fmt.Errorf("京东联盟缺少 queryResult 字段")
	}

	// queryResult is normally a JSON-encoded string, occasionally an object.
	innerBytes := wrap.QueryResult
	var asString string
	if json.Unmarshal(wrap.QueryResult, &asString) == nil && strings.TrimSpace(asString) != "" {
		innerBytes = []byte(asString)
	}

	var qr struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Data    []struct {
			SkuID       int64  `json:"skuId"`
			SkuName     string `json:"skuName"`
			MaterialURL string `json:"materialUrl"`
			Owner       string `json:"owner"` // g = 自营, p = POP
			Comments    int64  `json:"comments"`
			InOrder30d  int64  `json:"inOrderCount30Days"`
			ShopInfo    struct {
				ShopName string `json:"shopName"`
			} `json:"shopInfo"`
			ImageInfo struct {
				ImageList []struct {
					URL string `json:"url"`
				} `json:"imageList"`
			} `json:"imageInfo"`
			PriceInfo struct {
				Price             float64 `json:"price"`
				LowestPrice       float64 `json:"lowestPrice"`
				LowestCouponPrice float64 `json:"lowestCouponPrice"`
			} `json:"priceInfo"`
			CouponInfo struct {
				CouponList []struct {
					Discount float64 `json:"discount"`
					Quota    float64 `json:"quota"`
					IsBest   int     `json:"isBest"`
				} `json:"couponList"`
			} `json:"couponInfo"`
			CommissionInfo struct {
				Commission      float64 `json:"commission"`
				CommissionShare float64 `json:"commissionShare"` // percentage e.g. 5.0 = 5%
				CouponComm      float64 `json:"couponCommission"`
			} `json:"commissionInfo"`
		} `json:"data"`
	}
	if err := json.Unmarshal(innerBytes, &qr); err != nil {
		return nil, fmt.Errorf("解析京东联盟 queryResult 失败: %w", err)
	}
	if qr.Code != 200 && qr.Code != 0 {
		return nil, fmt.Errorf("京东联盟返回错误 (%d): %s", qr.Code, qr.Message)
	}

	out := make([]CandidateItem, 0, len(qr.Data))
	for _, g := range qr.Data {
		title := strings.TrimSpace(g.SkuName)
		if title == "" {
			continue
		}
		basePrice := g.PriceInfo.LowestPrice
		if basePrice <= 0 {
			basePrice = g.PriceInfo.Price
		}
		priceCents := engine.YuanToCents(basePrice)
		var bestCouponCents int64
		for _, cp := range g.CouponInfo.CouponList {
			dc := engine.YuanToCents(cp.Discount)
			qc := engine.YuanToCents(cp.Quota)
			if dc > 0 && (qc == 0 || priceCents >= qc) && (dc > bestCouponCents || cp.IsBest == 1 && bestCouponCents == 0) {
				bestCouponCents = dc
			}
		}
		netCents := priceCents - bestCouponCents
		if g.PriceInfo.LowestCouponPrice > 0 {
			lcp := engine.YuanToCents(g.PriceInfo.LowestCouponPrice)
			if lcp > 0 && (netCents <= 0 || lcp < netCents) {
				netCents = lcp
			}
		}
		if netCents < 0 {
			netCents = 0
		}

		rebateCents := engine.YuanToCents(g.CommissionInfo.CouponComm)
		if rebateCents == 0 {
			rebateCents = engine.YuanToCents(g.CommissionInfo.Commission)
		}
		if rebateCents == 0 && g.CommissionInfo.CommissionShare > 0 && netCents > 0 {
			bps := int64(g.CommissionInfo.CommissionShare * 100)
			rebateCents = mulDivCentsHalfUp(netCents, bps, 10000)
		}

		itemURL := strings.TrimSpace(g.MaterialURL)
		if itemURL != "" && !strings.HasPrefix(itemURL, "http") {
			itemURL = "https://" + strings.TrimPrefix(itemURL, "//")
		}
		if itemURL == "" && g.SkuID > 0 {
			itemURL = fmt.Sprintf("https://item.jd.com/%d.html", g.SkuID)
		}
		imgURL := ""
		if len(g.ImageInfo.ImageList) > 0 {
			imgURL = strings.TrimSpace(g.ImageInfo.ImageList[0].URL)
		}
		var tags []string
		if g.Owner == "g" {
			tags = append(tags, "自营")
		}
		if bestCouponCents > 0 {
			tags = append(tags, "联盟券")
		}
		sales := ""
		if g.InOrder30d > 0 {
			sales = fmt.Sprintf("30天售 %d+", g.InOrder30d)
		} else if g.Comments > 0 {
			sales = fmt.Sprintf("%d 评价", g.Comments)
		}

		out = append(out, CandidateItem{
			Source:              "jd_union",
			Platform:            "jd",
			Title:               title,
			URL:                 itemURL,
			ImageURL:            imgURL,
			ShopName:            strings.TrimSpace(g.ShopInfo.ShopName),
			PriceCents:          priceCents,
			PriceText:           engine.FormatYuan(priceCents),
			CouponCents:         bestCouponCents,
			CouponText:          formatOptionalYuan(bestCouponCents),
			NetEstimateCents:    netCents,
			NetEstimateText:     engine.FormatYuan(netCents),
			RebateEstimateCents: rebateCents,
			RebateEstimateText:  formatOptionalYuan(rebateCents),
			SalesText:           sales,
			Tags:                tags,
			ChannelEntry:        "京东联盟",
		})
	}
	return out, nil
}

func parseInt64Safe(s string) (int64, bool) {
	v, err := strconv.ParseInt(strings.TrimSpace(s), 10, 64)
	if err != nil || v <= 0 {
		return 0, false
	}
	return v, true
}
