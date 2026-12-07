package llm

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// ImageInput points to a staged local JPEG slice.
type ImageInput struct {
	Index    int
	Filename string
	Path     string
	MimeType string // image/jpeg
}

// GenerateRequest carries prefix-cache-ordered static instructions + dynamic user payload.
type GenerateRequest struct {
	RunID           string
	Slot            string // vision_extract | text_audit | profile_edit
	SystemPrompt    string // Static prefix (cached across requests)
	SchemaName      string
	SchemaJSON      string // Strict JSON Schema
	UserText        string // Dynamic per-request payload (strictly last!)
	Images          []ImageInput
	SliceDir        string
	MaxTokens       int
	ReasoningEffort string
}

// GenerateResponse contains extracted JSON text plus observability metadata.
type GenerateResponse struct {
	RawText       string
	ReasoningText string
	Model         string
	InputTokens   int
	OutputTokens  int
	CachedTokens  int
	DurationMS    int64
}

// PingResult summarizes provider connectivity / binary health.
type PingResult struct {
	OK        bool     `json:"ok"`
	LatencyMS int64    `json:"latency_ms"`
	Message   string   `json:"message"`
	Hint      string   `json:"hint,omitempty"`
	Models    []string `json:"models,omitempty"`
}

// Provider is the unified interface for HTTP APIs, local CLI harnesses, and offline mock.
type Provider interface {
	GenerateJSON(ctx context.Context, req GenerateRequest) (GenerateResponse, error)
	Ping(ctx context.Context) PingResult
}

// HintedError wraps an error with a user-actionable recovery hint (displayed in UI).
type HintedError struct {
	Err  error
	hint string
}

func WithHint(err error, hint string) error {
	if err == nil {
		return nil
	}
	return HintedError{Err: err, hint: hint}
}

func (e HintedError) Error() string { return e.Err.Error() }
func (e HintedError) Unwrap() error { return e.Err }
func (e HintedError) Hint() string  { return e.hint }

// ExtractJSONObject strips optional Markdown fences and isolates the top-level JSON object.
func ExtractJSONObject(raw string) ([]byte, error) {
	s := strings.TrimSpace(raw)
	// Some reasoning endpoints inline their private scratchpad before the final JSON.
	if strings.HasPrefix(s, "<think>") {
		if _, body, ok := strings.Cut(s, "</think>"); ok {
			s = strings.TrimSpace(body)
		} else {
			return nil, errors.New("识别服务没有给出完整结果，请重试")
		}
	}
	if s == "" {
		return nil, errors.New("模型返回空正文（若开启深度思考，请检查 max_tokens 是否足够 ≥ 4096）")
	}

	// Direct valid JSON fast-path.
	if json.Valid([]byte(s)) {
		if strings.HasPrefix(s, "{") {
			return []byte(s), nil
		}
	}

	// Strip ```json ... ``` fences if present.
	if strings.Contains(s, "```") {
		lines := strings.Split(s, "\n")
		var inside bool
		var buf []string
		for _, line := range lines {
			t := strings.TrimSpace(line)
			if strings.HasPrefix(t, "```") {
				if inside {
					candidate := strings.TrimSpace(strings.Join(buf, "\n"))
					if strings.HasPrefix(candidate, "{") && json.Valid([]byte(candidate)) {
						return []byte(candidate), nil
					}
					inside = false
					buf = nil
					continue
				}
				inside = true
				buf = nil
				continue
			}
			if inside {
				buf = append(buf, line)
			}
		}
	}

	// Balanced brace scan respecting JSON string literals.
	start := strings.IndexByte(s, '{')
	if start < 0 {
		return nil, fmt.Errorf("未在模型返回中找到 JSON 对象（前 120 字：%s）", preview(s, 120))
	}
	depth := 0
	inStr := false
	escaped := false
	for i := start; i < len(s); i++ {
		c := s[i]
		if inStr {
			if escaped {
				escaped = false
			} else if c == '\\' {
				escaped = true
			} else if c == '"' {
				inStr = false
			}
			continue
		}
		switch c {
		case '"':
			inStr = true
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				candidate := s[start : i+1]
				if json.Valid([]byte(candidate)) {
					return []byte(candidate), nil
				}
				return nil, fmt.Errorf("JSON 语法校验失败（前 120 字：%s）", preview(candidate, 120))
			}
		}
	}
	return nil, fmt.Errorf("JSON 对象未闭合，可能触发输出截断（当前长度 %d 字节）", len(s))
}

func preview(s string, maxRunes int) string {
	rs := []rune(strings.ReplaceAll(s, "\n", " "))
	if len(rs) <= maxRunes {
		return string(rs)
	}
	return string(rs[:maxRunes]) + "…"
}
