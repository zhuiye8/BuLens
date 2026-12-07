package api

import (
	"crypto/subtle"
	"net/http"
	"net/url"
	"strings"
)

func (s *Server) withSecurity(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := strings.TrimSpace(r.Header.Get("Origin"))
		if origin != "" {
			if !isAllowedOrigin(origin) {
				writeError(w, http.StatusForbidden, "FORBIDDEN_ORIGIN", "拒绝来自未授权 Origin 的跨站请求", "BuyLens 仅允许本地工作台与浏览器扩展访问。")
				return
			}
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-BuyLens-Token, Idempotency-Key")
			w.Header().Set("Access-Control-Max-Age", "600")
		}

		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}

		// Protect API endpoints from cross-site localhost CSRF (especially CLI harness triggers).
		if strings.HasPrefix(r.URL.Path, "/api/") && !isPublicEndpoint(r) {
			if r.URL.Path == "/api/bootstrap" {
				sfs := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")))
				if sfs == "cross-site" || (origin != "" && !isLoopbackOrigin(origin)) {
					writeError(w, http.StatusForbidden, "FORBIDDEN_BOOTSTRAP", "仅允许同源本地页面读取会话令牌", "")
					return
				}
			} else if requiresToken(r) {
				tok := strings.TrimSpace(r.Header.Get("X-BuyLens-Token"))
				if tok == "" && r.Method == http.MethodGet {
					// Support EventSource / <img> query token if explicitly attached.
					tok = strings.TrimSpace(r.URL.Query().Get("token"))
				}
				if subtle.ConstantTimeCompare([]byte(tok), []byte(s.localToken)) != 1 {
					writeError(w, http.StatusUnauthorized, "INVALID_LOCAL_TOKEN", "配对码无效，请重新连接", "请在 BuyLens Web 面板「设置」复制配对码并粘贴到浏览器扩展设置中。")
					return
				}
			}
		}

		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}

func isPublicEndpoint(r *http.Request) bool {
	return r.Method == http.MethodGet && r.URL.Path == "/api/health"
}

func requiresToken(r *http.Request) bool {
	if r.Method == http.MethodPost || r.Method == http.MethodPut || r.Method == http.MethodPatch || r.Method == http.MethodDelete {
		return true
	}
	// Protect sensitive GET routes when accessed from non-same-origin extension contexts as well.
	if strings.HasPrefix(r.Header.Get("Origin"), "chrome-extension://") || strings.HasPrefix(r.Header.Get("Origin"), "edge-extension://") {
		return r.URL.Path != "/api/health"
	}
	return false
}

func isAllowedOrigin(origin string) bool {
	return isLoopbackOrigin(origin) ||
		strings.HasPrefix(origin, "chrome-extension://") ||
		strings.HasPrefix(origin, "edge-extension://") ||
		strings.HasPrefix(origin, "moz-extension://")
}

func isLoopbackOrigin(origin string) bool {
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "http" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return false
	}
	switch strings.ToLower(u.Hostname()) {
	case "localhost", "127.0.0.1", "::1":
		return true
	}
	return false
}
