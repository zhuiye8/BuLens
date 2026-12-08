package discovery

import (
	"crypto/md5"
	"encoding/hex"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
)

// signWrappedMD5Upper implements the standard TOP / JD / PDD signing algorithm:
// secret + sorted(k1+v1+k2+v2...) + secret -> uppercase MD5 hex.
// Empty values and "sign" itself are excluded.
func signWrappedMD5Upper(params map[string]string, secret string) string {
	keys := make([]string, 0, len(params))
	for k, v := range params {
		if k == "sign" || strings.TrimSpace(v) == "" {
			continue
		}
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	b.WriteString(secret)
	for _, k := range keys {
		b.WriteString(k)
		b.WriteString(params[k])
	}
	b.WriteString(secret)
	sum := md5.Sum([]byte(b.String()))
	return strings.ToUpper(hex.EncodeToString(sum[:]))
}

func newAffiliateHTTPClient(timeout time.Duration) *http.Client {
	if timeout <= 0 {
		timeout = 20 * time.Second
	}
	return &http.Client{Timeout: timeout}
}

func beijingLocation() *time.Location {
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		return time.FixedZone("CST", 8*3600)
	}
	return loc
}

var (
	jdSKURegex    = regexp.MustCompile(`(?i)item\.(?:m\.)?jd\.(?:com|hk)/(?:product/)?(\d{5,20})\.html`)
	tbItemIDRegex = regexp.MustCompile(`(?i)(?:[?&]id=|item\.htm\?id=)(\d{6,20})`)
	pddGoodsRegex = regexp.MustCompile(`(?i)(?:[?&]goods_id=)(\d{6,20})`)
)

// ExtractItemIdentifiers parses platform SKU/Item IDs from a product URL when present.
func ExtractItemIdentifiers(rawURL string) (platform, itemID string) {
	u := strings.TrimSpace(rawURL)
	if u == "" {
		return "", ""
	}
	if m := jdSKURegex.FindStringSubmatch(u); len(m) >= 2 {
		return "jd", m[1]
	}
	if m := tbItemIDRegex.FindStringSubmatch(u); len(m) >= 2 {
		low := strings.ToLower(u)
		if strings.Contains(low, "tmall.") {
			return "tmall", m[1]
		}
		return "taobao", m[1]
	}
	if m := pddGoodsRegex.FindStringSubmatch(u); len(m) >= 2 {
		return "pdd", m[1]
	}
	if parsed, err := url.Parse(u); err == nil {
		host := strings.ToLower(parsed.Host)
		switch {
		case strings.Contains(host, "jd.") || strings.Contains(host, "3.cn"):
			return "jd", ""
		case strings.Contains(host, "tmall."):
			return "tmall", ""
		case strings.Contains(host, "taobao.") || strings.Contains(host, "tb.cn"):
			return "taobao", ""
		case strings.Contains(host, "yangkeduo.") || strings.Contains(host, "pinduoduo."):
			return "pdd", ""
		}
	}
	return "", ""
}

func mulDivCentsHalfUp(a, b, c int64) int64 {
	if a <= 0 || b <= 0 || c <= 0 {
		return 0
	}
	return (a*b + c/2) / c
}
