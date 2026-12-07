package config

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

// BuyerAccount stores strictly zero-credential membership & active voucher metadata
// for one household shopping account (separate from wearer profiles).
type BuyerAccount struct {
	ID                 string           `yaml:"id" json:"id"`
	Label              string           `yaml:"label" json:"label"`
	Owner              string           `yaml:"owner,omitempty" json:"owner,omitempty"`
	Platform           string           `yaml:"platform" json:"platform"`                                           // taobao | tmall | jd | pdd
	Membership         string           `yaml:"membership" json:"membership"`                                       // none | 88vip | jd_plus | pdd_month_card | pdd_month_card_v3
	MemberDiscountRate float64          `yaml:"member_discount_rate,omitempty" json:"member_discount_rate,omitempty"` // e.g. 0.95 for 88VIP eligible SKUs
	HealthNote         string           `yaml:"health_note,omitempty" json:"health_note,omitempty"`                 // normal | fresh_white | return_sensitive
	HasReturnFreight   bool             `yaml:"has_return_freight,omitempty" json:"has_return_freight,omitempty"`
	Balances           AccountBalances  `yaml:"balances,omitempty" json:"balances"`
	Vouchers           []AccountVoucher `yaml:"vouchers,omitempty" json:"vouchers"`
	Notes              string           `yaml:"notes,omitempty" json:"notes,omitempty"`
}

type AccountBalances struct {
	CoinMaxDiscountCents int64 `yaml:"coin_max_discount_cents,omitempty" json:"coin_max_discount_cents"` // 淘金币 / 京豆近期约可抵扣（分）
	RedPacketCents       int64 `yaml:"red_packet_cents,omitempty" json:"red_packet_cents"`               // 超级红包 / 无门槛红包（分）
}

type AccountVoucher struct {
	ID                          string `yaml:"id" json:"id"`
	Name                        string `yaml:"name" json:"name"`
	Layer                       string `yaml:"layer" json:"layer"` // platform_after_discount | cross_store | jd_jing_quan | jd_dong_quan | jd_plus_subsidy | pdd_month_voucher | store_coupon
	ShopName                    string `yaml:"shop_name,omitempty" json:"shop_name,omitempty"`
	MinSpendCents               int64  `yaml:"min_spend_cents" json:"min_spend_cents"`
	DiscountCents               int64  `yaml:"discount_cents" json:"discount_cents"`
	Repeatable                  bool   `yaml:"repeatable,omitempty" json:"repeatable,omitempty"`
	StackableWithCrossStore     bool   `yaml:"stackable_with_cross_store,omitempty" json:"stackable_with_cross_store"`
	PartialRefundReturnsVoucher bool   `yaml:"partial_refund_returns_voucher,omitempty" json:"partial_refund_returns_voucher"`
	ExpiresAt                   string `yaml:"expires_at,omitempty" json:"expires_at,omitempty"` // YYYY-MM-DD or RFC3339
	Enabled                     bool   `yaml:"enabled" json:"enabled"`
}

// IsExpired reports whether the voucher has strictly passed its expiration moment relative to now.
func (v AccountVoucher) IsExpired(now time.Time) bool {
	raw := strings.TrimSpace(v.ExpiresAt)
	if raw == "" {
		return false
	}
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return now.After(t)
	}
	if t, err := time.ParseInLocation("2006-01-02", raw, now.Location()); err == nil {
		// Treat date-only expiry as valid through 23:59:59 local time.
		endOfDay := t.Add(24*time.Hour - time.Nanosecond)
		return now.After(endOfDay)
	}
	return false
}

type AccountDocument struct {
	Account BuyerAccount `json:"account"`
	RawYAML string       `json:"raw_yaml"`
}

type AccountDiffPreview struct {
	AccountID string            `json:"account_id"`
	IsNew     bool              `json:"is_new"`
	Valid     bool              `json:"valid"`
	Errors    []ValidationError `json:"errors,omitempty"`
	Account   *BuyerAccount     `json:"account,omitempty"`
	RawYAML   string            `json:"raw_yaml"`
	Diff      DiffResult        `json:"diff"`
}

var (
	forbiddenCredKeyRe = regexp.MustCompile(`(?i)(cookie|password|passwd|secret|token|session|auth_header|credential)`)
	forbiddenCredValRe = regexp.MustCompile(`(?i)(\bsk-[a-z0-9._-]{12,}\b|bearer\s+[a-z0-9._-]{16,}|_tb_token_=|cookie2=|pt_key=|PDDAccessToken=)`)
)

func ValidateAccountID(id string) error {
	id = strings.TrimSpace(id)
	if id == "" {
		return ValidationError{Field: "id", Message: "账号 ID 不能为空"}
	}
	if strings.HasPrefix(id, "_") || id == "public" || id == "template" {
		return ValidationError{Field: "id", Message: "账号 ID 不能使用保留名或以下划线开头"}
	}
	if !profileIDPattern.MatchString(id) {
		return ValidationError{Field: "id", Message: "账号 ID 仅允许小写字母、数字、下划线或连字符（1-32 位）"}
	}
	return nil
}

func checkNoCredentialsYAML(rawYAML string) []ValidationError {
	var errs []ValidationError
	if forbiddenCredValRe.MatchString(rawYAML) {
		errs = append(errs, ValidationError{
			Field:   "$",
			Message: "出于账号防风控与安全红线，禁止在账号钱包中保存 Cookie、Token、密钥或登录凭据",
		})
	}
	var root yaml.Node
	if yaml.Unmarshal([]byte(rawYAML), &root) == nil {
		var walk func(n *yaml.Node)
		walk = func(n *yaml.Node) {
			if n == nil {
				return
			}
			if n.Kind == yaml.MappingNode {
				for i := 0; i+1 < len(n.Content); i += 2 {
					k := n.Content[i].Value
					if forbiddenCredKeyRe.MatchString(k) {
						errs = append(errs, ValidationError{
							Field:   k,
							Message: fmt.Sprintf("禁止包含凭据类字段 %q（账号钱包严格零 Cookie/零密码）", k),
						})
					}
					walk(n.Content[i+1])
				}
				return
			}
			for _, ch := range n.Content {
				walk(ch)
			}
		}
		walk(&root)
	}
	return errs
}

func ValidateAccount(a *BuyerAccount, expectedID, rawYAML string) []ValidationError {
	var errs []ValidationError
	if rawYAML != "" {
		errs = append(errs, checkNoCredentialsYAML(rawYAML)...)
	}
	if a == nil {
		return append(errs, ValidationError{Field: "$", Message: "账号配置为空"})
	}
	if err := ValidateAccountID(a.ID); err != nil {
		errs = append(errs, err.(ValidationError))
	}
	if expectedID != "" && a.ID != expectedID {
		errs = append(errs, ValidationError{
			Field:   "id",
			Message: fmt.Sprintf("id (%q) 必须与目标账号 ID (%q) 一致", a.ID, expectedID),
		})
	}
	if strings.TrimSpace(a.Label) == "" {
		errs = append(errs, ValidationError{Field: "label", Message: "请填写账号昵称（如“我的淘宝”）"})
	}
	switch strings.ToLower(strings.TrimSpace(a.Platform)) {
	case "taobao", "tmall", "jd", "pdd":
		a.Platform = strings.ToLower(strings.TrimSpace(a.Platform))
	default:
		errs = append(errs, ValidationError{Field: "platform", Message: "平台仅支持 taobao、tmall、jd 或 pdd"})
	}
	switch strings.ToLower(strings.TrimSpace(a.Membership)) {
	case "", "none", "88vip", "jd_plus", "pdd_month_card", "pdd_month_card_v3":
		if a.Membership == "" {
			a.Membership = "none"
		} else {
			a.Membership = strings.ToLower(strings.TrimSpace(a.Membership))
		}
	default:
		errs = append(errs, ValidationError{Field: "membership", Message: "未知会员类型"})
	}
	if a.MemberDiscountRate != 0 && (a.MemberDiscountRate <= 0.1 || a.MemberDiscountRate > 1.0) {
		errs = append(errs, ValidationError{Field: "member_discount_rate", Message: "会员折扣率需在 0.1–1.0 之间（如 0.95 代表 95 折）"})
	}
	switch strings.ToLower(strings.TrimSpace(a.HealthNote)) {
	case "", "normal", "fresh_white", "return_sensitive":
		if a.HealthNote == "" {
			a.HealthNote = "normal"
		} else {
			a.HealthNote = strings.ToLower(strings.TrimSpace(a.HealthNote))
		}
	default:
		errs = append(errs, ValidationError{Field: "health_note", Message: "账号健康状态仅支持 normal、fresh_white 或 return_sensitive"})
	}
	if a.Balances.CoinMaxDiscountCents < 0 || a.Balances.RedPacketCents < 0 {
		errs = append(errs, ValidationError{Field: "balances", Message: "积分/红包抵扣金额不能为负数"})
	}
	seenV := map[string]bool{}
	for i := range a.Vouchers {
		v := &a.Vouchers[i]
		p := fmt.Sprintf("vouchers[%d]", i)
		if strings.TrimSpace(v.ID) == "" {
			v.ID = fmt.Sprintf("v_%d", i+1)
		}
		if seenV[v.ID] {
			errs = append(errs, ValidationError{Field: p + ".id", Message: fmt.Sprintf("优惠券 ID %q 重复", v.ID)})
		}
		seenV[v.ID] = true
		if strings.TrimSpace(v.Name) == "" {
			errs = append(errs, ValidationError{Field: p + ".name", Message: "优惠券名称不能为空"})
		}
		switch v.Layer {
		case "platform_after_discount", "cross_store", "jd_jing_quan", "jd_dong_quan", "jd_plus_subsidy", "pdd_month_voucher", "store_coupon":
		default:
			errs = append(errs, ValidationError{Field: p + ".layer", Message: fmt.Sprintf("不支持的优惠券层级 %q", v.Layer)})
		}
		if v.MinSpendCents < 0 || v.DiscountCents <= 0 {
			errs = append(errs, ValidationError{Field: p, Message: "满减门槛不能为负，且优惠金额必须大于 0"})
		}
		if v.MinSpendCents > 0 && v.DiscountCents > v.MinSpendCents {
			errs = append(errs, ValidationError{Field: p, Message: "优惠金额不能高于使用门槛"})
		}
		if rawExp := strings.TrimSpace(v.ExpiresAt); rawExp != "" {
			if _, err1 := time.Parse(time.RFC3339, rawExp); err1 != nil {
				if _, err2 := time.Parse("2006-01-02", rawExp); err2 != nil {
					errs = append(errs, ValidationError{Field: p + ".expires_at", Message: "过期时间请使用 YYYY-MM-DD 或 RFC3339 格式"})
				}
			}
		}
	}
	if a.Vouchers == nil {
		a.Vouchers = []AccountVoucher{}
	}
	return errs
}

func loadAccountsDir(rootDir string) (map[string]AccountDocument, error) {
	out := make(map[string]AccountDocument)
	dir := filepath.Join(rootDir, "accounts")
	entries, err := os.ReadDir(dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return out, nil
		}
		return nil, fmt.Errorf("read accounts dir: %w", err)
	}
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if strings.HasPrefix(name, "_") || (!strings.HasSuffix(name, ".yaml") && !strings.HasSuffix(name, ".yml")) {
			continue
		}
		data, rerr := os.ReadFile(filepath.Join(dir, name))
		if rerr != nil {
			return nil, fmt.Errorf("read account %s: %w", name, rerr)
		}
		id := strings.TrimSuffix(strings.TrimSuffix(name, ".yaml"), ".yml")
		var acc BuyerAccount
		if uerr := yaml.Unmarshal(data, &acc); uerr != nil {
			return nil, fmt.Errorf("parse account %s: %w", name, uerr)
		}
		if errs := ValidateAccount(&acc, id, string(data)); len(errs) > 0 {
			return nil, fmt.Errorf("invalid account %s: %w", name, ValidationFailedError{Errors: errs})
		}
		out[id] = AccountDocument{Account: acc, RawYAML: string(data)}
	}
	return out, nil
}

func (m *Manager) ListAccounts() []AccountDocument {
	m.mu.RLock()
	defer m.mu.RUnlock()
	ids := make([]string, 0, len(m.accounts))
	for id := range m.accounts {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	out := make([]AccountDocument, 0, len(ids))
	for _, id := range ids {
		out = append(out, m.accounts[id])
	}
	return out
}

func (m *Manager) GetAccount(id string) (AccountDocument, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	doc, ok := m.accounts[id]
	if !ok {
		return AccountDocument{}, ErrNotFound
	}
	return doc, nil
}

func (m *Manager) PreviewAccountDiff(targetID, rawYAML string) AccountDiffPreview {
	normalized := normalizeNewline(rawYAML)
	var parsed BuyerAccount
	if err := yaml.Unmarshal([]byte(normalized), &parsed); err != nil {
		return AccountDiffPreview{
			AccountID: targetID,
			Valid:     false,
			Errors:    []ValidationError{{Field: "$", Message: "YAML 语法错误: " + err.Error()}},
			RawYAML:   normalized,
		}
	}
	if strings.TrimSpace(targetID) == "" {
		targetID = strings.TrimSpace(parsed.ID)
	}
	errs := ValidateAccount(&parsed, targetID, normalized)

	m.mu.RLock()
	existing, exists := m.accounts[targetID]
	m.mu.RUnlock()

	oldLabel := fmt.Sprintf("a/config/accounts/%s.yaml (新建)", targetID)
	oldText := ""
	if exists {
		oldLabel = fmt.Sprintf("a/config/accounts/%s.yaml", targetID)
		oldText = existing.RawYAML
	}
	diff := UnifiedDiff(oldLabel, fmt.Sprintf("b/config/accounts/%s.yaml", targetID), oldText, normalized)
	return AccountDiffPreview{
		AccountID: targetID,
		IsNew:     !exists,
		Valid:     len(errs) == 0,
		Errors:    errs,
		Account:   &parsed,
		RawYAML:   normalized,
		Diff:      diff,
	}
}

func (m *Manager) SaveAccount(targetID, rawYAML string) (AccountDocument, error) {
	if err := ValidateAccountID(targetID); err != nil {
		return AccountDocument{}, ValidationFailedError{Errors: []ValidationError{err.(ValidationError)}}
	}
	normalized := normalizeNewline(rawYAML)
	var parsed BuyerAccount
	if err := yaml.Unmarshal([]byte(normalized), &parsed); err != nil {
		return AccountDocument{}, ValidationFailedError{Errors: []ValidationError{{Field: "$", Message: "YAML 语法错误: " + err.Error()}}}
	}
	if errs := ValidateAccount(&parsed, targetID, normalized); len(errs) > 0 {
		return AccountDocument{}, ValidationFailedError{Errors: errs}
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	path := filepath.Join(m.rootDir, "accounts", targetID+".yaml")
	if err := atomicWriteFile(path, []byte(normalized)); err != nil {
		return AccountDocument{}, err
	}
	if m.accounts == nil {
		m.accounts = make(map[string]AccountDocument)
	}
	doc := AccountDocument{Account: parsed, RawYAML: normalized}
	m.accounts[targetID] = doc
	return doc, nil
}

func (m *Manager) DeleteAccount(targetID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.accounts[targetID]; !ok {
		return ErrNotFound
	}
	path := filepath.Join(m.rootDir, "accounts", targetID+".yaml")
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	delete(m.accounts, targetID)
	return nil
}
