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

const defaultTBEndpoint = "https://eco.taobao.com/router/rest"

// TaobaoSource implements DiscoverySource for 淘宝联盟 (taobao.tbk.dg.material.optional.upgrade).
type TaobaoSource struct {
	client *http.Client
	nowFn  func() time.Time
}

func NewTaobaoSource(client *http.Client) *TaobaoSource {
	if client == nil {
		client = newAffiliateHTTPClient(20 * time.Second)
	}
	return &TaobaoSource{client: client, nowFn: time.Now}
}

func (t *TaobaoSource) creds() (appKey, appSecret, adzoneID, endpoint string) {
	appKey = strings.TrimSpace(os.Getenv("TB_ALIMAMA_APP_KEY"))
	appSecret = strings.TrimSpace(os.Getenv("TB_ALIMAMA_APP_SECRET"))
	adzoneID = strings.TrimSpace(os.Getenv("TB_ALIMAMA_ADZONE_ID"))
	endpoint = strings.TrimSpace(os.Getenv("TB_ALIMAMA_ENDPOINT"))
	if endpoint == "" {
		endpoint = defaultTBEndpoint
	}
	return
}

func (t *TaobaoSource) Status() SourceStatus {
	ak, asec, az, _ := t.creds()
	ready := ak != "" && asec != "" && az != ""
	hint := "未配置 · 在 .env 填入 TB_ALIMAMA_APP_KEY、TB_ALIMAMA_APP_SECRET 与 TB_ALIMAMA_ADZONE_ID（个人需媒体备案；也可通过 MCP 桥接）"
	if ready {
		hint = "凭证与推广位已就绪 · 支持淘宝/天猫物料搜索升级版查券"
	}
	return SourceStatus{
		ID:         "tb_alimama",
		Name:       "淘宝联盟（阿里妈妈）",
		Platforms:  []string{"taobao", "tmall"},
		Kind:       "affiliate_api",
		Configured: ready,
		EnvVars:    []string{"TB_ALIMAMA_APP_KEY", "TB_ALIMAMA_APP_SECRET", "TB_ALIMAMA_ADZONE_ID"},
		StatusHint: hint,
	}
}

func (t *TaobaoSource) Search(ctx context.Context, req SearchRequest) ([]CandidateItem, error) {
	ak, asec, az, endpoint := t.creds()
	if ak == "" || asec == "" || az == "" {
		return nil, errors.New("未配置淘宝联盟凭证（TB_ALIMAMA_APP_KEY / TB_ALIMAMA_APP_SECRET / TB_ALIMAMA_ADZONE_ID）")
	}
	limit := req.Limit
	if limit <= 0 || limit > 40 {
		limit = 20
	}

	ts := t.nowFn().In(beijingLocation()).Format("2006-01-02 15:04:05")
	params := map[string]string{
		"method":      "taobao.tbk.dg.material.optional.upgrade",
		"app_key":     ak,
		"timestamp":   ts,
		"format":      "json",
		"v":           "2.0",
		"sign_method": "md5",
		"simplify":    "true",
		"adzone_id":   az,
		"q":           strings.TrimSpace(req.Query),
		"page_no":     "1",
		"page_size":   strconv.Itoa(limit),
	}
	if req.BudgetMinCents > 0 {
		params["start_price"] = strconv.FormatInt(req.BudgetMinCents/100, 10)
	}
	if req.BudgetMaxCents > 0 {
		graceYuan := (req.BudgetMaxCents + req.BudgetMaxCents*15/100 + 99) / 100
		params["end_price"] = strconv.FormatInt(graceYuan, 10)
	}
	if req.Platform == "tmall" {
		params["is_tmall"] = "true"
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

	resp, err := t.client.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("淘宝联盟请求失败: %w", err)
	}
	defer resp.Body.Close()
	rawBody, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("淘宝联盟 HTTP %d", resp.StatusCode)
	}

	var top map[string]json.RawMessage
	if err := json.Unmarshal(rawBody, &top); err != nil {
		return nil, fmt.Errorf("解析淘宝联盟响应失败: %w", err)
	}
	if errRaw, ok := top["error_response"]; ok && len(errRaw) > 0 {
		var er struct {
			Code   int    `json:"code"`
			Msg    string `json:"msg"`
			SubMsg string `json:"sub_msg"`
		}
		_ = json.Unmarshal(errRaw, &er)
		msg := strings.TrimSpace(er.SubMsg)
		if msg == "" {
			msg = strings.TrimSpace(er.Msg)
		}
		return nil, fmt.Errorf("淘宝联盟接口错误 (%d): %s", er.Code, msg)
	}

	// Handle both simplify=true (top-level result_list) and non-simplified wrapper.
	listRaw := top["result_list"]
	if len(listRaw) == 0 {
		if wrapRaw, ok := top["tbk_dg_material_optional_upgrade_response"]; ok {
			var wrap struct {
				ResultList json.RawMessage `json:"result_list"`
			}
			if json.Unmarshal(wrapRaw, &wrap) == nil {
				listRaw = wrap.ResultList
			}
		}
	}
	if len(listRaw) == 0 {
		return nil, nil
	}

	type tbItem struct {
		ItemID        string `json:"item_id"`
		ItemBasicInfo struct {
			Title      string `json:"title"`
			ShortTitle string `json:"short_title"`
			ShopTitle  string `json:"shop_title"`
			PictURL    string `json:"pict_url"`
			Volume     int64  `json:"volume"`
			UserType   int    `json:"user_type"` // 1 = 天猫, 0 = 淘宝
		} `json:"item_basic_info"`
		PricePromotionInfo struct {
			ReservePrice        string `json:"reserve_price"`
			ZkFinalPrice        string `json:"zk_final_price"`
			FinalPromotionPrice string `json:"final_promotion_price"`
			CouponAmount        string `json:"coupon_amount"`
		} `json:"price_promotion_info"`
		PublishInfo struct {
			IncomeRate     string `json:"income_rate"` // e.g. "5.00" (percent)
			ClickURL       string `json:"click_url"`
			CouponShareURL string `json:"coupon_share_url"`
		} `json:"publish_info"`
	}

	var rows []tbItem
	if err := json.Unmarshal(listRaw, &rows); err != nil {
		var nested struct {
			MapData []tbItem `json:"map_data"`
		}
		if err2 := json.Unmarshal(listRaw, &nested); err2 != nil {
			return nil, fmt.Errorf("解析淘宝联盟商品列表失败: %w", err2)
		}
		rows = nested.MapData
	}

	out := make([]CandidateItem, 0, len(rows))
	for _, row := range rows {
		title := strings.TrimSpace(row.ItemBasicInfo.Title)
		if title == "" {
			title = strings.TrimSpace(row.ItemBasicInfo.ShortTitle)
		}
		if title == "" {
			continue
		}
		plat := "taobao"
		if row.ItemBasicInfo.UserType == 1 {
			plat = "tmall"
		}
		priceCents := ParsePriceCents(row.PricePromotionInfo.ZkFinalPrice)
		finalCents := ParsePriceCents(row.PricePromotionInfo.FinalPromotionPrice)
		couponCents := ParsePriceCents(row.PricePromotionInfo.CouponAmount)
		if priceCents == 0 && finalCents > 0 {
			priceCents = finalCents
		}
		netCents := finalCents
		if netCents <= 0 {
			netCents = priceCents - couponCents
		}
		if couponCents == 0 && priceCents > netCents && netCents > 0 {
			couponCents = priceCents - netCents
		}
		if netCents < 0 {
			netCents = 0
		}

		var rebateCents int64
		if rateF, err := strconv.ParseFloat(strings.TrimSpace(row.PublishInfo.IncomeRate), 64); err == nil && rateF > 0 && netCents > 0 {
			bps := int64(rateF * 100)
			rebateCents = mulDivCentsHalfUp(netCents, bps, 10000)
		}

		itemURL := strings.TrimSpace(row.PublishInfo.CouponShareURL)
		if itemURL == "" {
			itemURL = strings.TrimSpace(row.PublishInfo.ClickURL)
		}
		if strings.HasPrefix(itemURL, "//") {
			itemURL = "https:" + itemURL
		}
		if itemURL == "" && strings.TrimSpace(row.ItemID) != "" {
			if plat == "tmall" {
				itemURL = "https://detail.tmall.com/item.htm?id=" + url.QueryEscape(row.ItemID)
			} else {
				itemURL = "https://item.taobao.com/item.htm?id=" + url.QueryEscape(row.ItemID)
			}
		}
		imgURL := strings.TrimSpace(row.ItemBasicInfo.PictURL)
		if strings.HasPrefix(imgURL, "//") {
			imgURL = "https:" + imgURL
		}
		sales := ""
		if row.ItemBasicInfo.Volume > 0 {
			sales = fmt.Sprintf("月销 %d+", row.ItemBasicInfo.Volume)
		}
		var tags []string
		if couponCents > 0 {
			tags = append(tags, "联盟隐藏券")
		}

		out = append(out, CandidateItem{
			Source:              "tb_alimama",
			Platform:            plat,
			Title:               title,
			URL:                 itemURL,
			ImageURL:            imgURL,
			ShopName:            strings.TrimSpace(row.ItemBasicInfo.ShopTitle),
			PriceCents:          priceCents,
			PriceText:           engine.FormatYuan(priceCents),
			CouponCents:         couponCents,
			CouponText:          formatOptionalYuan(couponCents),
			NetEstimateCents:    netCents,
			NetEstimateText:     engine.FormatYuan(netCents),
			RebateEstimateCents: rebateCents,
			RebateEstimateText:  formatOptionalYuan(rebateCents),
			SalesText:           sales,
			Tags:                tags,
			ChannelEntry:        "淘宝联盟",
		})
	}
	return out, nil
}
