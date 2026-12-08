package discovery

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestPDDSource_SignAndParse(t *testing.T) {
	var gotSign, gotType, gotKeyword string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		gotSign = r.Form.Get("sign")
		gotType = r.Form.Get("type")
		gotKeyword = r.Form.Get("keyword")
		params := map[string]string{}
		for k, vals := range r.Form {
			if len(vals) > 0 {
				params[k] = vals[0]
			}
		}
		want := signWrappedMD5Upper(params, "pdd_secret_xyz")
		if gotSign != want {
			http.Error(w, "bad sign", http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{
			"goods_search_response": {
				"goods_list": [{
					"goods_id": 99887766,
					"goods_sign": "E9_mock_sign",
					"goods_name": "玄凤鹦鹉防溅鸟笼 60cm",
					"mall_name": "萌宠官方店",
					"goods_thumbnail_url": "https://img.example.com/cage.jpg",
					"min_group_price": 17900,
					"coupon_discount": 2000,
					"coupon_min_order_amount": 10000,
					"promotion_rate": 100,
					"sales_tip": "已拼2.3万件",
					"has_coupon": true
				}]
			}
		}`))
	}))
	defer srv.Close()

	t.Setenv("PDD_DDK_CLIENT_ID", "pdd_cid_1")
	t.Setenv("PDD_DDK_CLIENT_SECRET", "pdd_secret_xyz")
	t.Setenv("PDD_DDK_PID", "12345_67890")
	t.Setenv("PDD_DDK_ENDPOINT", srv.URL)

	src := NewPDDSource(srv.Client())
	src.nowFn = func() time.Time { return time.Unix(1765123456, 0) }
	if !src.Status().Configured {
		t.Fatal("expected PDDSource configured")
	}
	items, err := src.Search(context.Background(), SearchRequest{Query: "玄凤鸟笼", BudgetMaxCents: 20000})
	if err != nil {
		t.Fatalf("PDD Search failed: %v", err)
	}
	if gotType != "pdd.ddk.goods.search" || gotKeyword != "玄凤鸟笼" || len(items) != 1 {
		t.Fatalf("unexpected request/results: type=%s kw=%s len=%d", gotType, gotKeyword, len(items))
	}
	it := items[0]
	// 17900 - 2000 = 15900 cents net; 10% (100‰) rebate = 1590 cents; SelfPurchaseRisk MUST be true!
	if it.PriceCents != 17900 || it.CouponCents != 2000 || it.NetEstimateCents != 15900 || it.RebateEstimateCents != 1590 || !it.SelfPurchaseRisk {
		t.Fatalf("unexpected PDD parsed cents/risk: %+v", it)
	}
}

func TestJDUnionSource_SignResponceAndSKULookup(t *testing.T) {
	var gotMethod, gotParamJSON string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		gotMethod = r.Form.Get("method")
		gotParamJSON = r.Form.Get("360buy_param_json")
		params := map[string]string{}
		for k, vals := range r.Form {
			if len(vals) > 0 {
				params[k] = vals[0]
			}
		}
		if r.Form.Get("sign") != signWrappedMD5Upper(params, "jd_secret_abc") {
			http.Error(w, "bad sign", http.StatusUnauthorized)
			return
		}
		// JD's real envelope uses "responce" spelling + JSON-encoded string queryResult!
		inner := `{"code":200,"data":[{"skuId":100012345,"skuName":"MF8335 鸟笼子防溅玄凤虎皮别墅款","materialUrl":"item.jd.com/100012345.html","owner":"g","inOrderCount30Days":420,"shopInfo":{"shopName":"京东自营宠物店"},"imageInfo":{"imageList":[{"url":"https://img.jd.com/a.jpg"}]},"priceInfo":{"price":189.0,"lowestPrice":189.0,"lowestCouponPrice":169.0},"couponInfo":{"couponList":[{"discount":20.0,"quota":150.0,"isBest":1}]},"commissionInfo":{"commission":9.45,"couponCommission":8.45,"commissionShare":5.0}}]}`
		payload, _ := json.Marshal(map[string]any{
			"jd_union_open_goods_query_responce": map[string]any{
				"queryResult": inner,
			},
		})
		_, _ = w.Write(payload)
	}))
	defer srv.Close()

	t.Setenv("JD_UNION_APP_KEY", "jd_ak_1")
	t.Setenv("JD_UNION_APP_SECRET", "jd_secret_abc")
	t.Setenv("JD_UNION_ENDPOINT", srv.URL)

	src := NewJDUnionSource(srv.Client())
	items, err := src.LookupSKUs(context.Background(), []int64{100012345})
	if err != nil {
		t.Fatalf("JD LookupSKUs failed: %v", err)
	}
	if gotMethod != "jd.union.open.goods.query" || !strings.Contains(gotParamJSON, "100012345") || len(items) != 1 {
		t.Fatalf("unexpected JD call: method=%s json=%s len=%d", gotMethod, gotParamJSON, len(items))
	}
	it := items[0]
	if it.PriceCents != 18900 || it.CouponCents != 2000 || it.NetEstimateCents != 16900 || it.RebateEstimateCents != 845 || it.SelfPurchaseRisk {
		t.Fatalf("unexpected JD parsed item: %+v", it)
	}
}

func TestTaobaoSource_SignAndParseUpgrade(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		params := map[string]string{}
		for k, vals := range r.Form {
			if len(vals) > 0 {
				params[k] = vals[0]
			}
		}
		if r.Form.Get("sign") != signWrappedMD5Upper(params, "tb_secret_999") {
			http.Error(w, "bad sign", http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{
			"result_list": [{
				"item_id": "7788990011",
				"item_basic_info": {
					"title": "有田烧 V60 陶瓷咖啡滤杯",
					"shop_title": "手冲器具天猫旗舰店",
					"pict_url": "//img.alicdn.com/cup.jpg",
					"volume": 1200,
					"user_type": 1
				},
				"price_promotion_info": {
					"zk_final_price": "99.00",
					"final_promotion_price": "79.00",
					"coupon_amount": "20"
				},
				"publish_info": {
					"income_rate": "6.00",
					"coupon_share_url": "//uland.taobao.com/coupon/edetail?e=test"
				}
			}]
		}`))
	}))
	defer srv.Close()

	t.Setenv("TB_ALIMAMA_APP_KEY", "tb_ak_1")
	t.Setenv("TB_ALIMAMA_APP_SECRET", "tb_secret_999")
	t.Setenv("TB_ALIMAMA_ADZONE_ID", "11223344")
	t.Setenv("TB_ALIMAMA_ENDPOINT", srv.URL)

	src := NewTaobaoSource(srv.Client())
	items, err := src.Search(context.Background(), SearchRequest{Query: "V60 陶瓷滤杯"})
	if err != nil {
		t.Fatalf("Taobao Search failed: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("expected 1 taobao item, got %d", len(items))
	}
	it := items[0]
	// user_type=1 -> tmall; 79.00 * 6% = 4.74 -> 474 cents
	if it.Platform != "tmall" || it.PriceCents != 9900 || it.CouponCents != 2000 || it.NetEstimateCents != 7900 || it.RebateEstimateCents != 474 {
		t.Fatalf("unexpected Taobao item: %+v", it)
	}
	if !strings.HasPrefix(it.URL, "https://uland.taobao.com/") {
		t.Fatalf("expected normalized https url, got %q", it.URL)
	}
}

// TestMCPHelperProcess acts as a real stdio JSON-RPC 2.0 MCP server when GO_WANT_MCP_HELPER=1.
func TestMCPHelperProcess(t *testing.T) {
	if os.Getenv("GO_WANT_MCP_HELPER") != "1" {
		return
	}
	sc := bufio.NewScanner(os.Stdin)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var req struct {
			ID     *int   `json:"id"`
			Method string `json:"method"`
		}
		if json.Unmarshal([]byte(line), &req) != nil || req.ID == nil {
			continue
		}
		var result any
		switch req.Method {
		case "initialize":
			result = map[string]any{"protocolVersion": "2024-11-05", "serverInfo": map[string]string{"name": "fake-taoke-mcp"}}
		case "tools/list":
			result = map[string]any{
				"tools": []map[string]any{{
					"name":        "search_commerce_goods",
					"description": "Search Taobao/JD/PDD coupons",
					"inputSchema": map[string]any{
						"properties": map[string]any{
							"keyword": map[string]string{"type": "string"},
						},
					},
				}},
			}
		case "tools/call":
			textPayload := `{"items":[{"title":"MCP查券三模机械键盘","platform":"jd","price":399,"coupon":50,"final_price":349,"commission":12.5,"shop_name":"外设自营店","url":"https://item.jd.com/555666.html"}]}`
			result = map[string]any{
				"content": []map[string]string{{"type": "text", "text": textPayload}},
			}
		}
		resp, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": *req.ID, "result": result})
		fmt.Println(string(resp))
	}
	os.Exit(0)
}

func TestMCPSource_RealStdioJSONRPC(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	t.Setenv("GO_WANT_MCP_HELPER", "1")
	t.Setenv("BUYLENS_COMMERCE_MCP_CMD", exe)
	t.Setenv("BUYLENS_COMMERCE_MCP_ARGS", `["-test.run=TestMCPHelperProcess"]`)

	src := NewMCPSource()
	if !src.Status().Configured {
		t.Fatalf("expected MCPSource configured, got %+v", src.Status())
	}
	items, err := src.Search(context.Background(), SearchRequest{Query: "机械键盘", Platform: "jd", Limit: 5})
	if err != nil {
		t.Fatalf("MCPSource.Search failed: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("expected 1 MCP item, got %d", len(items))
	}
	it := items[0]
	if it.Source != "affiliate_mcp" || it.Platform != "jd" || it.NetEstimateCents != 34900 || it.CouponCents != 5000 || it.RebateEstimateCents != 1250 {
		t.Fatalf("unexpected MCP item: %+v", it)
	}
}
