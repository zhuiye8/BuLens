package api

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"gopkg.in/yaml.v3"

	"buylens/internal/mechanism/config"
	"buylens/internal/mechanism/engine"
	"buylens/internal/mechanism/store"
)

// --- Zero-Credential Buyer Accounts ---

func (s *Server) handleListAccounts(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"accounts": s.cfg.ListAccounts(),
	})
}

func (s *Server) handleGetAccount(w http.ResponseWriter, r *http.Request) {
	doc, err := s.cfg.GetAccount(r.PathValue("id"))
	if err != nil {
		writeConfigError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, doc)
}

func accountPayloadToYAML(rawYAML string, acc *config.BuyerAccount) (string, error) {
	if strings.TrimSpace(rawYAML) != "" {
		return rawYAML, nil
	}
	if acc == nil {
		return "", fmt.Errorf("请提供账号内容")
	}
	b, err := yaml.Marshal(acc)
	if err != nil {
		return "", err
	}
	return "# 零凭据下单账号钱包（绝不存 Cookie、密码或登录 Token）\n" + string(b), nil
}

func (s *Server) handlePreviewAccount(w http.ResponseWriter, r *http.Request) {
	var body struct {
		AccountID string               `json:"account_id"`
		RawYAML   string               `json:"raw_yaml"`
		Account   *config.BuyerAccount `json:"account"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 512<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "请求体 JSON 格式错误", "")
		return
	}
	raw, err := accountPayloadToYAML(body.RawYAML, body.Account)
	if err != nil {
		writeError(w, http.StatusBadRequest, "BAD_ACCOUNT", err.Error(), "")
		return
	}
	targetID := strings.TrimSpace(body.AccountID)
	if targetID == "" && body.Account != nil {
		targetID = strings.TrimSpace(body.Account.ID)
	}
	writeJSON(w, http.StatusOK, s.cfg.PreviewAccountDiff(targetID, raw))
}

func (s *Server) handleSaveAccount(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	var body struct {
		RawYAML string               `json:"raw_yaml"`
		Account *config.BuyerAccount `json:"account"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 512<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "请求体 JSON 格式错误", "")
		return
	}
	if body.Account != nil && strings.TrimSpace(body.Account.ID) == "" {
		body.Account.ID = id
	}
	raw, err := accountPayloadToYAML(body.RawYAML, body.Account)
	if err != nil {
		writeError(w, http.StatusBadRequest, "BAD_ACCOUNT", err.Error(), "")
		return
	}
	doc, err := s.cfg.SaveAccount(id, raw)
	if err != nil {
		writeConfigError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, doc)
}

func (s *Server) handleDeleteAccount(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if err := s.cfg.DeleteAccount(id); err != nil {
		writeConfigError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": id})
}

// --- Same-Item Multi-Account Observed Quotes (zero LLM tokens) ---

func (s *Server) handleAddAuditQuote(w http.ResponseWriter, r *http.Request) {
	var body struct {
		QuoteID             string  `json:"id"`
		AccountID           string  `json:"account_id"`
		AccountLabel        string  `json:"account_label"`
		Platform            string  `json:"platform"`
		SKU                 string  `json:"sku"`
		ChannelEntry        string  `json:"channel_entry"`
		QuoteStage          string  `json:"quote_stage"`
		ObservedTotalCents  *int64  `json:"observed_total_cents"`
		ObservedTotalYuan   string  `json:"observed_total_yuan"`
		ShippingCents       *int64  `json:"shipping_cents"`
		ShippingYuan        string  `json:"shipping_yuan"`
		PublicCouponCents   *int64  `json:"public_coupon_cents"`
		PublicCouponYuan    string  `json:"public_coupon_yuan"`
		RebateEstimateCents *int64  `json:"rebate_estimate_cents"`
		RebateEstimateYuan  string  `json:"rebate_estimate_yuan"`
		Note                string  `json:"note"`
		ExpiresAt           string  `json:"expires_at"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 128<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "请求体 JSON 格式错误", "")
		return
	}
	parseMoneyCents := func(ptr *int64, yuanStr string) (int64, error) {
		if ptr != nil {
			if *ptr < 0 {
				return 0, fmt.Errorf("金额不能为负数")
			}
			return *ptr, nil
		}
		trimmed := strings.TrimSpace(yuanStr)
		if trimmed == "" {
			return 0, nil
		}
		v, err := moneyField(trimmed)
		if err != nil {
			return 0, err
		}
		return engine.YuanToCents(v), nil
	}
	obsCents, err := parseMoneyCents(body.ObservedTotalCents, body.ObservedTotalYuan)
	if err != nil || obsCents <= 0 {
		writeError(w, http.StatusBadRequest, "BAD_QUOTE", "请填写大于 0 的账号实付或券后金额（精确到分，例如 149.90）", "")
		return
	}
	shipCents, err := parseMoneyCents(body.ShippingCents, body.ShippingYuan)
	if err != nil {
		writeError(w, http.StatusBadRequest, "BAD_QUOTE", "运费"+err.Error(), "")
		return
	}
	pubCoupCents, err := parseMoneyCents(body.PublicCouponCents, body.PublicCouponYuan)
	if err != nil {
		writeError(w, http.StatusBadRequest, "BAD_QUOTE", "隐藏券"+err.Error(), "")
		return
	}
	rebateCents, err := parseMoneyCents(body.RebateEstimateCents, body.RebateEstimateYuan)
	if err != nil {
		writeError(w, http.StatusBadRequest, "BAD_QUOTE", "返利预估"+err.Error(), "")
		return
	}

	s.editMu.Lock()
	defer s.editMu.Unlock()
	run, err := s.store.GetRun(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "找不到这件商品", "")
		return
	}

	accID := strings.TrimSpace(body.AccountID)
	if accID == "" {
		accID = "public"
	}
	accLabel := strings.TrimSpace(body.AccountLabel)
	plat := strings.ToLower(strings.TrimSpace(body.Platform))
	if accID != "public" {
		if doc, aerr := s.cfg.GetAccount(accID); aerr == nil {
			if accLabel == "" {
				accLabel = doc.Account.Label
			}
			if plat == "" {
				plat = doc.Account.Platform
			}
		}
	} else if accLabel == "" {
		accLabel = "公开基准价"
	}
	if plat == "" && run.Report != nil {
		plat = run.Report.Platform
	}
	if plat == "" {
		plat = run.Input.Platform
	}

	stage := engine.QuoteStage(strings.TrimSpace(body.QuoteStage))
	switch stage {
	case engine.QuoteStageDetailDisplay, engine.QuoteStagePromoPopup, engine.QuoteStageCartSubtotal, engine.QuoteStageCheckoutPreview, engine.QuoteStagePaidActual:
	default:
		stage = engine.QuoteStageCheckoutPreview
	}

	q := store.AccountQuote{
		ID:                  defaultStr(body.QuoteID, store.NewID("qt")),
		AccountID:           accID,
		AccountLabel:        defaultStr(accLabel, accID),
		Platform:            plat,
		SKU:                 strings.TrimSpace(body.SKU),
		ChannelEntry:        defaultStr(body.ChannelEntry, "普通搜索"),
		QuoteStage:          stage,
		ObservedTotalCents:  obsCents,
		ShippingCents:       shipCents,
		PublicCouponCents:   pubCoupCents,
		RebateEstimateCents: rebateCents,
		SelfPurchaseRisk:    plat == "pdd" && rebateCents > 0,
		Note:                store.RedactSecrets(strings.TrimSpace(body.Note)),
		CapturedAt:          time.Now(),
		ExpiresAt:           strings.TrimSpace(body.ExpiresAt),
	}

	quotes := append([]store.AccountQuote(nil), run.AccountQuotes...)
	replaced := false
	for i := range quotes {
		if quotes[i].ID == q.ID {
			quotes[i] = q
			replaced = true
			break
		}
	}
	if !replaced {
		quotes = append(quotes, q)
	}
	run.AccountQuotes = quotes
	run.Stages = append(append([]store.StageEvent(nil), run.Stages...), store.StageEvent{
		Stage:   run.Status,
		Message: fmt.Sprintf("记录账号报价 · %s（%s）%s", q.AccountLabel, q.ChannelEntry, engine.FormatYuan(q.ObservedTotalCents)),
		At:      time.Now(),
	})
	if err := s.store.SaveRun(run); err != nil {
		writeError(w, http.StatusInternalServerError, "SAVE_FAILED", "保存报价失败", "")
		return
	}
	run, _ = s.store.GetRun(run.ID)
	writeJSON(w, http.StatusOK, map[string]any{"run": run, "quote": q})
}

func (s *Server) handleDeleteAuditQuote(w http.ResponseWriter, r *http.Request) {
	s.editMu.Lock()
	defer s.editMu.Unlock()
	run, err := s.store.GetRun(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "找不到这件商品", "")
		return
	}
	qid := strings.TrimSpace(r.PathValue("quoteId"))
	filtered := make([]store.AccountQuote, 0, len(run.AccountQuotes))
	found := false
	for _, q := range run.AccountQuotes {
		if q.ID == qid {
			found = true
			continue
		}
		filtered = append(filtered, q)
	}
	if !found {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "未找到该账号报价", "")
		return
	}
	run.AccountQuotes = filtered
	if err := s.store.SaveRun(run); err != nil {
		writeError(w, http.StatusInternalServerError, "SAVE_FAILED", "删除报价失败", "")
		return
	}
	run, _ = s.store.GetRun(run.ID)
	writeJSON(w, http.StatusOK, map[string]any{"run": run})
}

// --- Deterministic Multi-Item x Multi-Account Basket Optimizer (zero LLM tokens) ---

func (s *Server) handleOptimizeBasket(w http.ResponseWriter, r *http.Request) {
	var body struct {
		RunIDs     []string                     `json:"run_ids"`
		Items      []engine.BasketItemInput     `json:"items"`
		AccountIDs []string                     `json:"account_ids"`
		Accounts   []config.BuyerAccount        `json:"accounts"`
		Campaigns  []engine.BasketCampaignPromo `json:"campaigns"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_JSON", "请求体 JSON 格式错误", "")
		return
	}

	items := append([]engine.BasketItemInput(nil), body.Items...)
	for _, rid := range body.RunIDs {
		run, err := s.store.GetRun(strings.TrimSpace(rid))
		if err != nil {
			continue
		}
		items = append(items, basketItemFromRun(run))
	}

	accounts := body.Accounts
	if len(accounts) == 0 {
		allDocs := s.cfg.ListAccounts()
		for _, doc := range allDocs {
			if len(body.AccountIDs) > 0 && !slices.Contains(body.AccountIDs, doc.Account.ID) {
				continue
			}
			accounts = append(accounts, doc.Account)
		}
	}

	res, err := engine.OptimizeBasket(engine.BasketOptimizeRequest{
		Items:     items,
		Accounts:  accounts,
		Campaigns: body.Campaigns,
		Now:       time.Now(),
	})
	if err != nil {
		writeError(w, http.StatusBadRequest, "BAD_BASKET", err.Error(), "")
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func basketItemFromRun(run store.AuditRun) engine.BasketItemInput {
	it := engine.BasketItemInput{
		ID:                 run.ID,
		RunID:              run.ID,
		Title:              defaultStr(run.Input.Title, "已审商品"),
		Platform:           defaultStr(run.Input.Platform, "generic"),
		Qty:                1,
		CrossStoreEligible: true,
	}
	if run.Extracted != nil {
		ext := run.Extracted
		it.Title = defaultStr(ext.Title, it.Title)
		it.Platform = defaultStr(ext.Platform, it.Platform)
		it.ShopName = ext.ShopName
		it.SKU = ext.ColorOrSKU
		if ext.Quantity > 0 {
			it.Qty = ext.Quantity
		}
		it.UnitPriceCents = engine.YuanToCents(ext.Pricing.ListedPriceYuan)
		it.ItemDiscountCents = engine.YuanToCents(ext.Pricing.ItemDiscountYuan)
		it.OfficialInstantOff = ext.Pricing.OfficialInstantOff
		it.StoreCouponCents = engine.YuanToCents(ext.Pricing.StoreCouponYuan)
		it.StoreCouponMinSpendCents = engine.YuanToCents(ext.Pricing.StoreCouponMinSpendYuan)
		it.MultiPieceQty = ext.Pricing.MultiPieceQty
		it.MultiPieceDiscountRate = ext.Pricing.MultiPieceDiscountRate
		it.MemberDiscountEligible = ext.Pricing.MemberDiscountRate > 0 && ext.Pricing.MemberDiscountRate < 1
		it.CrossStoreEligible = !ext.Pricing.OfficialInstantOff
		if it.UnitPriceCents == 0 && ext.Pricing.PlatformObservedTotalYuan != nil && *ext.Pricing.PlatformObservedTotalYuan > 0 {
			it.UnitPriceCents = engine.YuanToCents(*ext.Pricing.PlatformObservedTotalYuan)
		}
	}
	if run.Report != nil {
		it.Title = defaultStr(run.Report.Title, it.Title)
		it.Platform = defaultStr(run.Report.Platform, it.Platform)
		it.Verdict = run.Report.Verdict
		if run.Report.Verdict == engine.VerdictWarn {
			it.ReturnUncertain = true
		}
		if it.UnitPriceCents == 0 && run.Report.Pricing.DirectNetPriceCents > 0 {
			it.UnitPriceCents = run.Report.Pricing.DirectNetPriceCents
		}
	}
	for _, q := range run.AccountQuotes {
		it.AccountOverrides = append(it.AccountOverrides, engine.BasketAccountQuote{
			AccountID:           q.AccountID,
			Platform:            q.Platform,
			ChannelEntry:        q.ChannelEntry,
			QuoteStage:          q.QuoteStage,
			ObservedTotalCents:  q.ObservedTotalCents,
			ShippingCents:       q.ShippingCents,
			PublicCouponCents:   q.PublicCouponCents,
			RebateEstimateCents: q.RebateEstimateCents,
		})
	}
	return it
}
