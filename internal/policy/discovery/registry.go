package discovery

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"
)

// SourceRunReport summarizes one DiscoverySource's live query outcome.
type SourceRunReport struct {
	SourceID   string `json:"source_id"`
	SourceName string `json:"source_name"`
	OK         bool   `json:"ok"`
	Count      int    `json:"count"`
	LatencyMS  int64  `json:"latency_ms"`
	Error      string `json:"error,omitempty"`
}

// Registry orchestrates all configured M3 affiliate APIs and MCP bridge cleanly with parallel fan-out.
type Registry struct {
	pdd    *PDDSource
	jd     *JDUnionSource
	taobao *TaobaoSource
	mcp    *MCPSource
}

func NewRegistry() *Registry {
	return &Registry{
		pdd:    NewPDDSource(nil),
		jd:     NewJDUnionSource(nil),
		taobao: NewTaobaoSource(nil),
		mcp:    NewMCPSource(),
	}
}

func (r *Registry) remoteSources() []DiscoverySource {
	return []DiscoverySource{r.pdd, r.jd, r.taobao, r.mcp}
}

func (r *Registry) GetRemoteSource(id string) DiscoverySource {
	for _, s := range r.remoteSources() {
		if s.Status().ID == id {
			return s
		}
	}
	return nil
}

// Statuses returns live availability of page_scan + all 4 M3 remote connectors.
func (r *Registry) Statuses() []SourceStatus {
	out := []SourceStatus{
		{
			ID:         "page_scan",
			Name:       "浏览器侧栏扫页（只读单页）",
			Platforms:  []string{"taobao", "tmall", "jd", "pdd"},
			Kind:       "browser_scan",
			Configured: true,
			StatusHint: "已就绪 · 零配置、全网店铺覆盖、天然反映当前登录账号价格",
		},
	}
	for _, s := range r.remoteSources() {
		out = append(out, s.Status())
	}
	return out
}

// ConfiguredRemoteCount returns how many M3 live platform connectors are currently ready.
func (r *Registry) ConfiguredRemoteCount() int {
	n := 0
	for _, s := range r.remoteSources() {
		if s.Status().Configured {
			n++
		}
	}
	return n
}

// SearchAll fans out across all configured remote sources matching requested platforms/sourceIDs.
func (r *Registry) SearchAll(ctx context.Context, req SearchRequest, platforms, sourceIDs []string) ([]CandidateItem, []SourceRunReport) {
	var targets []DiscoverySource
	for _, src := range r.remoteSources() {
		st := src.Status()
		if !st.Configured {
			continue
		}
		if len(sourceIDs) > 0 && !slices.Contains(sourceIDs, st.ID) {
			continue
		}
		if len(platforms) > 0 && !platformOverlap(st.Platforms, platforms) {
			continue
		}
		targets = append(targets, src)
	}
	if len(targets) == 0 {
		return nil, nil
	}

	var (
		mu      sync.Mutex
		wg      sync.WaitGroup
		all     []CandidateItem
		reports = make([]SourceRunReport, len(targets))
	)
	for i, src := range targets {
		wg.Add(1)
		go func(idx int, s DiscoverySource) {
			defer wg.Done()
			st := s.Status()
			start := time.Now()
			items, err := s.Search(ctx, req)
			rep := SourceRunReport{
				SourceID:   st.ID,
				SourceName: st.Name,
				OK:         err == nil,
				Count:      len(items),
				LatencyMS:  time.Since(start).Milliseconds(),
			}
			if err != nil {
				rep.Error = err.Error()
			}
			mu.Lock()
			reports[idx] = rep
			all = append(all, items...)
			mu.Unlock()
		}(i, src)
	}
	wg.Wait()
	return all, reports
}

// LookupProductCoupons looks up public hidden coupons & rebate estimates for a single product URL/title
// across configured M3 sources (prioritizing exact JD SKU lookup when a JD item URL is provided).
func (r *Registry) LookupProductCoupons(ctx context.Context, title, rawURL, platform string) ([]CandidateItem, []SourceRunReport) {
	urlPlat, itemID := ExtractItemIdentifiers(rawURL)
	if platform == "" {
		platform = urlPlat
	}
	if platform == "jd" && itemID != "" && r.jd.Status().Configured {
		if sku, ok := parseInt64Safe(itemID); ok {
			start := time.Now()
			items, err := r.jd.LookupSKUs(ctx, []int64{sku})
			rep := SourceRunReport{
				SourceID:   "jd_union",
				SourceName: r.jd.Status().Name,
				OK:         err == nil,
				Count:      len(items),
				LatencyMS:  time.Since(start).Milliseconds(),
			}
			if err != nil {
				rep.Error = err.Error()
			}
			if len(items) > 0 {
				return items, []SourceRunReport{rep}
			}
		}
	}
	q := strings.TrimSpace(title)
	if q == "" {
		return nil, nil
	}
	var plats []string
	if platform != "" && platform != "generic" {
		plats = []string{platform}
	}
	return r.SearchAll(ctx, SearchRequest{Query: q, Platform: platform, Limit: 8}, plats, nil)
}

// TestSource actively runs a tiny probe query against one configured M3 source.
func (r *Registry) TestSource(ctx context.Context, sourceID string) SourceRunReport {
	if sourceID == "page_scan" {
		return SourceRunReport{SourceID: "page_scan", SourceName: "浏览器侧栏扫页", OK: true, Count: 0}
	}
	src := r.GetRemoteSource(sourceID)
	if src == nil {
		return SourceRunReport{SourceID: sourceID, OK: false, Error: fmt.Sprintf("未知数据源 %q", sourceID)}
	}
	st := src.Status()
	if !st.Configured {
		return SourceRunReport{SourceID: st.ID, SourceName: st.Name, OK: false, Error: st.StatusHint}
	}
	start := time.Now()
	items, err := src.Search(ctx, SearchRequest{Query: "纯牛奶", Limit: 3})
	rep := SourceRunReport{
		SourceID:   st.ID,
		SourceName: st.Name,
		OK:         err == nil,
		Count:      len(items),
		LatencyMS:  time.Since(start).Milliseconds(),
	}
	if err != nil {
		rep.Error = err.Error()
	}
	return rep
}

func platformOverlap(a, b []string) bool {
	for _, x := range a {
		if slices.Contains(b, x) {
			return true
		}
	}
	return false
}
