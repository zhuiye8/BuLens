package discovery

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"buylens/internal/mechanism/engine"
)

// MCPSource bridges BuyLens to any local stdio MCP commerce server (e.g. cn-shop-mcp, taoke-mcp, cn-ecommerce-mcp)
// strictly via exec.CommandContext argv slice (zero shell injection) and standard MCP JSON-RPC 2.0.
type MCPSource struct{}

func NewMCPSource() *MCPSource { return &MCPSource{} }

func (m *MCPSource) config() (cmdBin string, args []string, toolOverride string) {
	cmdBin = strings.TrimSpace(os.Getenv("BUYLENS_COMMERCE_MCP_CMD"))
	rawArgs := strings.TrimSpace(os.Getenv("BUYLENS_COMMERCE_MCP_ARGS"))
	if rawArgs != "" {
		if strings.HasPrefix(rawArgs, "[") {
			_ = json.Unmarshal([]byte(rawArgs), &args)
		} else {
			args = strings.Fields(rawArgs)
		}
	}
	toolOverride = strings.TrimSpace(os.Getenv("BUYLENS_COMMERCE_MCP_TOOL"))
	return
}

func (m *MCPSource) Status() SourceStatus {
	cmdBin, args, _ := m.config()
	ready := false
	hint := "未配置 · 可在 .env 填入 BUYLENS_COMMERCE_MCP_CMD（如 uvx 或 npx）与 BUYLENS_COMMERCE_MCP_ARGS（如 [\"cn-shop-mcp\"]）"
	if cmdBin != "" {
		if _, err := exec.LookPath(cmdBin); err == nil {
			ready = true
			hint = fmt.Sprintf("已配置 · %s %s（标准 stdio MCP JSON-RPC）", cmdBin, strings.Join(args, " "))
		} else {
			hint = fmt.Sprintf("PATH 未找到可执行程序 %q，请先安装或填写绝对路径", cmdBin)
		}
	}
	return SourceStatus{
		ID:         "affiliate_mcp",
		Name:       "外部电商 MCP 桥接（taoke-mcp / cn-shop-mcp 等）",
		Platforms:  []string{"taobao", "tmall", "jd", "pdd"},
		Kind:       "mcp",
		Configured: ready,
		EnvVars:    []string{"BUYLENS_COMMERCE_MCP_CMD", "BUYLENS_COMMERCE_MCP_ARGS", "BUYLENS_COMMERCE_MCP_TOOL"},
		StatusHint: hint,
	}
}

type mcpToolDef struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	InputSchema struct {
		Properties map[string]any `json:"properties"`
	} `json:"inputSchema"`
}

func (m *MCPSource) Search(ctx context.Context, req SearchRequest) ([]CandidateItem, error) {
	cmdBin, args, toolOverride := m.config()
	if cmdBin == "" {
		return nil, errors.New("未配置 BUYLENS_COMMERCE_MCP_CMD")
	}
	if _, err := exec.LookPath(cmdBin); err != nil {
		return nil, fmt.Errorf("未找到 MCP 启动程序 %q: %w", cmdBin, err)
	}

	callCtx, cancel := context.WithTimeout(ctx, 35*time.Second)
	defer cancel()

	cmd := exec.CommandContext(callCtx, cmdBin, args...)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	var stderrBuf strings.Builder
	cmd.Stderr = &stderrBuf

	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("启动 MCP 服务失败: %w", err)
	}
	defer func() {
		_ = stdin.Close()
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		_ = cmd.Wait()
	}()

	reader := bufio.NewReader(stdout)
	sendRPC := func(msg any) error {
		b, merr := json.Marshal(msg)
		if merr != nil {
			return merr
		}
		_, werr := stdin.Write(append(b, '\n'))
		return werr
	}
	readRPC := func(expectID int) (json.RawMessage, error) {
		for {
			if callCtx.Err() != nil {
				return nil, callCtx.Err()
			}
			line, rerr := reader.ReadString('\n')
			if rerr != nil && len(line) == 0 {
				return nil, fmt.Errorf("读取 MCP 响应失败: %w (%s)", rerr, strings.TrimSpace(stderrBuf.String()))
			}
			trimmed := strings.TrimSpace(line)
			if trimmed == "" {
				continue
			}
			// Support Content-Length framed JSON-RPC as well as NDJSON stdio.
			if strings.HasPrefix(strings.ToLower(trimmed), "content-length:") {
				clStr := strings.TrimSpace(trimmed[len("content-length:"):])
				n, _ := strconv.Atoi(clStr)
				for {
					hLine, herr := reader.ReadString('\n')
					if herr != nil || strings.TrimSpace(hLine) == "" {
						break
					}
				}
				if n > 0 && n <= 8<<20 {
					buf := make([]byte, n)
					if _, ferr := io.ReadFull(reader, buf); ferr != nil {
						return nil, ferr
					}
					trimmed = strings.TrimSpace(string(buf))
				}
			}
			if !strings.HasPrefix(trimmed, "{") {
				continue
			}
			var env struct {
				ID     *int            `json:"id"`
				Result json.RawMessage `json:"result"`
				Error  *struct {
					Code    int    `json:"code"`
					Message string `json:"message"`
				} `json:"error"`
			}
			if json.Unmarshal([]byte(trimmed), &env) != nil {
				continue
			}
			if env.ID == nil || *env.ID != expectID {
				continue
			}
			if env.Error != nil {
				return nil, fmt.Errorf("MCP 错误 (%d): %s", env.Error.Code, env.Error.Message)
			}
			return env.Result, nil
		}
	}

	// 1. MCP initialize handshake
	if err := sendRPC(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params": map[string]any{
			"protocolVersion": "2024-11-05",
			"capabilities":    map[string]any{},
			"clientInfo":      map[string]any{"name": "BuyLens", "version": "0.1.0"},
		},
	}); err != nil {
		return nil, err
	}
	if _, err := readRPC(1); err != nil {
		return nil, fmt.Errorf("MCP 握手失败: %w", err)
	}
	_ = sendRPC(map[string]any{
		"jsonrpc": "2.0",
		"method":  "notifications/initialized",
	})

	// 2. Discover tools
	if err := sendRPC(map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/list",
		"params":  map[string]any{},
	}); err != nil {
		return nil, err
	}
	toolsRaw, err := readRPC(2)
	if err != nil {
		return nil, fmt.Errorf("MCP tools/list 失败: %w", err)
	}
	var toolsResp struct {
		Tools []mcpToolDef `json:"tools"`
	}
	if err := json.Unmarshal(toolsRaw, &toolsResp); err != nil {
		return nil, err
	}
	if len(toolsResp.Tools) == 0 {
		return nil, errors.New("MCP 服务未暴露任何可用工具")
	}

	chosen := pickMCPSearchTool(toolsResp.Tools, toolOverride, req.Platform)
	if chosen == nil {
		return nil, errors.New("未在 MCP 工具列表中找到商品搜索工具（可在 .env 设置 BUYLENS_COMMERCE_MCP_TOOL 指定工具名）")
	}

	// 3. Build arguments matched to the tool's declared schema properties
	callArgs := buildMCPToolArgs(chosen, req)
	if err := sendRPC(map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      chosen.Name,
			"arguments": callArgs,
		},
	}); err != nil {
		return nil, err
	}
	callRaw, err := readRPC(3)
	if err != nil {
		return nil, fmt.Errorf("MCP 工具 %s 调用失败: %w", chosen.Name, err)
	}
	return parseMCPToolResult(callRaw, req.Platform), nil
}

func pickMCPSearchTool(tools []mcpToolDef, override, platform string) *mcpToolDef {
	if override != "" {
		for i := range tools {
			if tools[i].Name == override {
				return &tools[i]
			}
		}
	}
	bestIdx := -1
	bestScore := -1
	for i, t := range tools {
		low := strings.ToLower(t.Name + " " + t.Description)
		score := 0
		if strings.Contains(low, "search") || strings.Contains(low, "搜索") {
			score += 10
		}
		if strings.Contains(low, "goods") || strings.Contains(low, "product") || strings.Contains(low, "item") || strings.Contains(low, "material") || strings.Contains(low, "商品") {
			score += 6
		}
		if platform != "" && strings.Contains(low, strings.ToLower(platform)) {
			score += 5
		}
		if score > bestScore {
			bestScore = score
			bestIdx = i
		}
	}
	if bestIdx >= 0 && bestScore > 0 {
		return &tools[bestIdx]
	}
	return &tools[0]
}

func buildMCPToolArgs(tool *mcpToolDef, req SearchRequest) map[string]any {
	args := map[string]any{}
	props := tool.InputSchema.Properties
	setIfPresent := func(val any, keys ...string) bool {
		for _, k := range keys {
			if _, ok := props[k]; ok {
				args[k] = val
				return true
			}
		}
		return false
	}
	if !setIfPresent(strings.TrimSpace(req.Query), "keyword", "query", "q", "keywords", "search_key") {
		args["keyword"] = strings.TrimSpace(req.Query)
	}
	if req.Platform != "" {
		setIfPresent(req.Platform, "platform", "source", "site")
	}
	if req.Limit > 0 {
		setIfPresent(req.Limit, "limit", "page_size", "pageSize", "count")
	}
	if req.BudgetMaxCents > 0 {
		setIfPresent(float64(req.BudgetMaxCents)/100.0, "max_price", "price_max", "end_price")
	}
	if req.BudgetMinCents > 0 {
		setIfPresent(float64(req.BudgetMinCents)/100.0, "min_price", "price_min", "start_price")
	}
	return args
}

func parseMCPToolResult(raw json.RawMessage, defaultPlatform string) []CandidateItem {
	var resp struct {
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil
	}
	var out []CandidateItem
	for _, block := range resp.Content {
		txt := strings.TrimSpace(block.Text)
		if txt == "" {
			continue
		}
		var parsed any
		if err := json.Unmarshal([]byte(txt), &parsed); err != nil {
			continue
		}
		items := extractGenericCandidateArray(parsed)
		for _, obj := range items {
			title := firstStrField(obj, "title", "goods_name", "skuName", "name", "item_title")
			if title == "" {
				continue
			}
			plat := strings.ToLower(firstStrField(obj, "platform", "source", "site"))
			if plat == "" {
				plat = defaultPlatform
			}
			if plat == "" {
				plat = "generic"
			}
			priceCents := firstPriceCents(obj, "price_cents", "min_group_price", "price", "zk_final_price", "original_price")
			couponCents := firstPriceCents(obj, "coupon_cents", "coupon_discount", "coupon_amount", "coupon")
			netCents := firstPriceCents(obj, "net_cents", "final_price", "coupon_price", "lowestCouponPrice", "actual_price")
			if netCents <= 0 && priceCents > 0 {
				netCents = priceCents - couponCents
				if netCents < 0 {
					netCents = 0
				}
			}
			if priceCents <= 0 && netCents > 0 {
				priceCents = netCents + couponCents
			}
			rebateCents := firstPriceCents(obj, "rebate_cents", "commission_cents", "commission", "rebate")
			out = append(out, CandidateItem{
				Source:              "affiliate_mcp",
				Platform:            plat,
				Title:               title,
				URL:                 firstStrField(obj, "url", "click_url", "coupon_share_url", "materialUrl", "link"),
				ImageURL:            firstStrField(obj, "image_url", "pict_url", "goods_thumbnail_url", "image"),
				ShopName:            firstStrField(obj, "shop_name", "shop_title", "mall_name", "shopName"),
				PriceCents:          priceCents,
				PriceText:           engine.FormatYuan(priceCents),
				CouponCents:         couponCents,
				CouponText:          formatOptionalYuan(couponCents),
				NetEstimateCents:    netCents,
				NetEstimateText:     engine.FormatYuan(netCents),
				RebateEstimateCents: rebateCents,
				RebateEstimateText:  formatOptionalYuan(rebateCents),
				SelfPurchaseRisk:    plat == "pdd" && rebateCents > 0,
				SalesText:           firstStrField(obj, "sales_text", "sales_tip", "volume", "sales"),
				ChannelEntry:        "MCP 联盟源",
			})
		}
	}
	return out
}

func extractGenericCandidateArray(v any) []map[string]any {
	switch x := v.(type) {
	case []any:
		var out []map[string]any
		for _, el := range x {
			if m, ok := el.(map[string]any); ok {
				out = append(out, m)
			}
		}
		return out
	case map[string]any:
		for _, key := range []string{"items", "data", "goods_list", "products", "results", "list"} {
			if sub, ok := x[key]; ok {
				if arr := extractGenericCandidateArray(sub); len(arr) > 0 {
					return arr
				}
			}
		}
		return []map[string]any{x}
	default:
		return nil
	}
}

func firstStrField(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, ok := m[k]; ok && v != nil {
			switch s := v.(type) {
			case string:
				if t := strings.TrimSpace(s); t != "" {
					return t
				}
			case float64:
				return strconv.FormatFloat(s, 'f', -1, 64)
			}
		}
	}
	return ""
}

func firstPriceCents(m map[string]any, keys ...string) int64 {
	for _, k := range keys {
		v, ok := m[k]
		if !ok || v == nil {
			continue
		}
		isCentKey := strings.HasSuffix(k, "_cents") || k == "min_group_price" || k == "coupon_discount"
		switch n := v.(type) {
		case float64:
			if n <= 0 {
				continue
			}
			if isCentKey {
				return int64(n)
			}
			return engine.YuanToCents(n)
		case string:
			if c := ParsePriceCents(n); c > 0 {
				return c
			}
		}
	}
	return 0
}
