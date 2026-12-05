package llm

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"buylens/internal/mechanism/config"
	"buylens/internal/mechanism/store"
)

// OpenAICompatProvider supports three wire modes cleanly over net/http:
//   - chat_completions   : POST .../chat/completions (Bailian/Token Plan, DeepSeek, Ollama, gateways)
//   - responses          : POST .../responses (DeepSeek V4 / OpenAI 2026 native Responses API)
//   - anthropic_messages : POST .../v1/messages (Anthropic-compatible endpoints)
//
// Zero header spoofing: uses only standard Content-Type and auth headers.
type OpenAICompatProvider struct {
	res    config.ResolvedProvider
	client *http.Client
}

func NewOpenAICompat(res config.ResolvedProvider) *OpenAICompatProvider {
	timeout := time.Duration(res.Config.TimeoutSeconds) * time.Second
	if timeout <= 0 {
		timeout = 120 * time.Second
	}
	return &OpenAICompatProvider{
		res: res,
		client: &http.Client{
			Timeout: timeout,
		},
	}
}

func (p *OpenAICompatProvider) wireMode() string {
	switch strings.ToLower(strings.TrimSpace(p.res.Config.Wire)) {
	case "responses":
		return "responses"
	case "anthropic_messages":
		return "anthropic_messages"
	default:
		return "chat_completions"
	}
}

func (p *OpenAICompatProvider) ensureReady() error {
	if p.res.BaseURL == "" {
		return WithHint(
			fmt.Errorf("Provider %q 未配置 Base URL", p.res.ID),
			fmt.Sprintf("请在 .env 设置 %s 或在「模型与扩展」中填写端点地址。", p.res.Config.BaseURLEnv),
		)
	}
	if p.res.Model == "" {
		return WithHint(
			fmt.Errorf("Provider %q 未配置模型名称", p.res.ID),
			"请在「模型与扩展」或 .env 中填写有效模型 ID（如 qwen4-max / deepseek-flash）。",
		)
	}
	isLocal := strings.Contains(p.res.BaseURL, "127.0.0.1") || strings.Contains(p.res.BaseURL, "localhost")
	if p.res.APIKey == "" && !isLocal {
		return WithHint(
			fmt.Errorf("Provider %q 缺少 API Key", p.res.ID),
			fmt.Sprintf("请在项目根目录 .env 中设置 %s 后重启，或切换至 cli_agy / cli_codex / cli_claude / mock。", p.res.Config.APIKeyEnv),
		)
	}
	return nil
}

func (p *OpenAICompatProvider) effectiveMaxTokens(req GenerateRequest) int {
	mt := req.MaxTokens
	if mt <= 0 {
		mt = p.res.Config.MaxTokens
	}
	if mt <= 0 {
		mt = 8192
	}
	// Playbook §3.2 #3: guard against empty-body truncation when thinking mode consumes output tokens.
	effort := p.effectiveEffort(req)
	if effort != "" && effort != "none" && effort != "off" && mt < 4096 {
		mt = 4096
	}
	return mt
}

func (p *OpenAICompatProvider) effectiveEffort(req GenerateRequest) string {
	if strings.TrimSpace(req.ReasoningEffort) != "" {
		return strings.TrimSpace(req.ReasoningEffort)
	}
	return strings.TrimSpace(p.res.Config.ReasoningEffort)
}

func (p *OpenAICompatProvider) GenerateJSON(ctx context.Context, req GenerateRequest) (GenerateResponse, error) {
	if err := p.ensureReady(); err != nil {
		return GenerateResponse{}, err
	}
	if len(req.Images) > 0 && !p.res.Config.SupportsVision {
		return GenerateResponse{}, WithHint(
			fmt.Errorf("模型 %s (%s) 不支持图片输入", p.res.Model, p.res.ID),
			"请将 vision_extract 槽位切换为支持视觉的模型（如 qwen4-max / deepseek-v4.1-flash / deepseek-flash / cli_codex / cli_agy）。",
		)
	}

	var lastErr error
	for attempt := range 3 {
		if attempt > 0 {
			backoff := time.Duration(attempt) * 1200 * time.Millisecond
			select {
			case <-ctx.Done():
				return GenerateResponse{}, ctx.Err()
			case <-time.After(backoff):
			}
		}
		var (
			resp      GenerateResponse
			retryable bool
			err       error
		)
		switch p.wireMode() {
		case "responses":
			resp, retryable, err = p.callResponses(ctx, req)
		case "anthropic_messages":
			resp, retryable, err = p.callAnthropic(ctx, req)
		default:
			resp, retryable, err = p.callChatCompletions(ctx, req)
		}
		if err == nil {
			return resp, nil
		}
		lastErr = err
		if !retryable || ctx.Err() != nil {
			break
		}
	}
	return GenerateResponse{}, lastErr
}

func (p *OpenAICompatProvider) callChatCompletions(ctx context.Context, req GenerateRequest) (GenerateResponse, bool, error) {
	endpoint := joinEndpoint(p.res.BaseURL, "/chat/completions")
	systemText := buildStaticSystemWithSchema(req.SystemPrompt, req.SchemaJSON, !p.res.Config.SupportsJSONSchema)

	userContent, err := buildOpenAIUserContent(req.UserText, req.Images)
	if err != nil {
		return GenerateResponse{}, false, err
	}

	payload := map[string]any{
		"model": p.res.Model,
		"messages": []map[string]any{
			{"role": "system", "content": systemText},
			{"role": "user", "content": userContent},
		},
		"max_tokens": p.effectiveMaxTokens(req),
	}
	if p.res.Config.Temperature != nil {
		payload["temperature"] = *p.res.Config.Temperature
	}
	if eff := p.effectiveEffort(req); eff != "" && eff != "none" && eff != "off" {
		// Only include reasoning_effort for models explicitly accepting it; fallback retry strips on 400 if rejected.
		if strings.Contains(strings.ToLower(p.res.Model), "deepseek") || strings.Contains(strings.ToLower(p.res.BaseURL), "openai.com") {
			payload["reasoning_effort"] = eff
		}
	}
	if req.SchemaJSON != "" {
		if p.res.Config.SupportsJSONSchema {
			var schemaObj any
			if json.Unmarshal([]byte(req.SchemaJSON), &schemaObj) == nil {
				payload["response_format"] = map[string]any{
					"type": "json_schema",
					"json_schema": map[string]any{
						"name":   defaultStr(req.SchemaName, "buylens_output"),
						"schema": schemaObj,
					},
				}
			}
		} else {
			payload["response_format"] = map[string]any{"type": "json_object"}
		}
	}

	start := time.Now()
	bodyBytes, status, err := p.doJSONPost(ctx, endpoint, payload, false)
	if err != nil {
		return GenerateResponse{}, isNetRetryable(err), err
	}
	// Graceful downgrade if gateway rejects response_format json_schema / json_object with HTTP 400.
	if status == http.StatusBadRequest && (bytes.Contains(bodyBytes, []byte("response_format")) || bytes.Contains(bodyBytes, []byte("reasoning_effort"))) {
		delete(payload, "response_format")
		delete(payload, "reasoning_effort")
		bodyBytes, status, err = p.doJSONPost(ctx, endpoint, payload, false)
		if err != nil {
			return GenerateResponse{}, isNetRetryable(err), err
		}
	}
	if status < 200 || status >= 300 {
		return GenerateResponse{}, isStatusRetryable(status), formatHTTPError(p.res, status, bodyBytes)
	}

	var parsed struct {
		Model   string `json:"model"`
		Choices []struct {
			Message struct {
				Content          any    `json:"content"`
				ReasoningContent string `json:"reasoning_content"`
				Reasoning        string `json:"reasoning"`
			} `json:"message"`
			FinishReason string `json:"finish_reason"`
		} `json:"choices"`
		Usage struct {
			PromptTokens        int `json:"prompt_tokens"`
			CompletionTokens    int `json:"completion_tokens"`
			PromptTokensDetails struct {
				CachedTokens int `json:"cached_tokens"`
			} `json:"prompt_tokens_details"`
			PromptCacheHitTokens int `json:"prompt_cache_hit_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(bodyBytes, &parsed); err != nil {
		return GenerateResponse{}, false, fmt.Errorf("解析接口响应失败: %w", err)
	}
	if len(parsed.Choices) == 0 {
		return GenerateResponse{}, false, errors.New("接口返回空 choices")
	}

	rawText := extractMessageContent(parsed.Choices[0].Message.Content)
	reasoning := parsed.Choices[0].Message.ReasoningContent
	if reasoning == "" {
		reasoning = parsed.Choices[0].Message.Reasoning
	}
	cached := parsed.Usage.PromptTokensDetails.CachedTokens
	if cached == 0 {
		cached = parsed.Usage.PromptCacheHitTokens
	}
	modelName := defaultStr(parsed.Model, p.res.Model)
	if strings.TrimSpace(rawText) == "" && parsed.Choices[0].FinishReason == "length" {
		return GenerateResponse{}, false, WithHint(
			errors.New("模型在思考阶段耗尽 max_tokens 导致正文为空"),
			"请在 config/models.yaml 中调高 max_tokens（建议 8192+）或降低 reasoning_effort。",
		)
	}
	return GenerateResponse{
		RawText:       rawText,
		ReasoningText: reasoning,
		Model:         modelName,
		InputTokens:   parsed.Usage.PromptTokens,
		OutputTokens:  parsed.Usage.CompletionTokens,
		CachedTokens:  cached,
		DurationMS:    time.Since(start).Milliseconds(),
	}, false, nil
}

func (p *OpenAICompatProvider) callResponses(ctx context.Context, req GenerateRequest) (GenerateResponse, bool, error) {
	endpoint := joinEndpoint(p.res.BaseURL, "/responses")
	instructions := buildStaticSystemWithSchema(req.SystemPrompt, req.SchemaJSON, !p.res.Config.SupportsJSONSchema)

	parts := []map[string]any{
		{"type": "input_text", "text": req.UserText},
	}
	for _, img := range req.Images {
		dataURL, err := readImageDataURL(img)
		if err != nil {
			return GenerateResponse{}, false, err
		}
		parts = append(parts, map[string]any{
			"type":      "input_image",
			"image_url": dataURL,
		})
	}

	payload := map[string]any{
		"model":        p.res.Model,
		"instructions": instructions,
		"input": []map[string]any{
			{"role": "user", "content": parts},
		},
		"max_output_tokens": p.effectiveMaxTokens(req),
	}
	if eff := p.effectiveEffort(req); eff != "" {
		payload["reasoning"] = map[string]any{"effort": eff}
	}
	if req.SchemaJSON != "" && p.res.Config.SupportsJSONSchema {
		var schemaObj any
		if json.Unmarshal([]byte(req.SchemaJSON), &schemaObj) == nil {
			payload["text"] = map[string]any{
				"format": map[string]any{
					"type":   "json_schema",
					"name":   defaultStr(req.SchemaName, "buylens_output"),
					"schema": schemaObj,
				},
			}
		}
	}

	start := time.Now()
	bodyBytes, status, err := p.doJSONPost(ctx, endpoint, payload, false)
	if err != nil {
		return GenerateResponse{}, isNetRetryable(err), err
	}
	if status < 200 || status >= 300 {
		return GenerateResponse{}, isStatusRetryable(status), formatHTTPError(p.res, status, bodyBytes)
	}

	var parsed struct {
		Model      string `json:"model"`
		OutputText string `json:"output_text"`
		Output     []struct {
			Type    string `json:"type"`
			Summary []struct {
				Text string `json:"text"`
			} `json:"summary"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"output"`
		Usage struct {
			InputTokens        int `json:"input_tokens"`
			OutputTokens       int `json:"output_tokens"`
			InputTokensDetails struct {
				CachedTokens int `json:"cached_tokens"`
			} `json:"input_tokens_details"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(bodyBytes, &parsed); err != nil {
		return GenerateResponse{}, false, fmt.Errorf("解析 Responses API 响应失败: %w", err)
	}

	var textBuf, reasonBuf strings.Builder
	if parsed.OutputText != "" {
		textBuf.WriteString(parsed.OutputText)
	} else {
		for _, item := range parsed.Output {
			if item.Type == "reasoning" {
				for _, s := range item.Summary {
					reasonBuf.WriteString(s.Text)
				}
				continue
			}
			for _, c := range item.Content {
				if c.Type == "output_text" || c.Type == "text" {
					textBuf.WriteString(c.Text)
				}
			}
		}
	}
	return GenerateResponse{
		RawText:       textBuf.String(),
		ReasoningText: reasonBuf.String(),
		Model:         defaultStr(parsed.Model, p.res.Model),
		InputTokens:   parsed.Usage.InputTokens,
		OutputTokens:  parsed.Usage.OutputTokens,
		CachedTokens:  parsed.Usage.InputTokensDetails.CachedTokens,
		DurationMS:    time.Since(start).Milliseconds(),
	}, false, nil
}

func (p *OpenAICompatProvider) callAnthropic(ctx context.Context, req GenerateRequest) (GenerateResponse, bool, error) {
	endpoint := joinEndpoint(p.res.BaseURL, "/messages")
	systemText := buildStaticSystemWithSchema(req.SystemPrompt, req.SchemaJSON, true)

	content := make([]map[string]any, 0, len(req.Images)+1)
	for _, img := range req.Images {
		b, err := os.ReadFile(img.Path)
		if err != nil {
			return GenerateResponse{}, false, err
		}
		mime := defaultStr(img.MimeType, "image/jpeg")
		content = append(content, map[string]any{
			"type": "image",
			"source": map[string]any{
				"type":       "base64",
				"media_type": mime,
				"data":       base64.StdEncoding.EncodeToString(b),
			},
		})
	}
	content = append(content, map[string]any{"type": "text", "text": req.UserText})

	payload := map[string]any{
		"model":      p.res.Model,
		"system":     systemText,
		"max_tokens": p.effectiveMaxTokens(req),
		"messages": []map[string]any{
			{"role": "user", "content": content},
		},
	}

	start := time.Now()
	bodyBytes, status, err := p.doJSONPost(ctx, endpoint, payload, true)
	if err != nil {
		return GenerateResponse{}, isNetRetryable(err), err
	}
	if status < 200 || status >= 300 {
		return GenerateResponse{}, isStatusRetryable(status), formatHTTPError(p.res, status, bodyBytes)
	}

	var parsed struct {
		Model   string `json:"model"`
		Content []struct {
			Type     string `json:"type"`
			Text     string `json:"text"`
			Thinking string `json:"thinking"`
		} `json:"content"`
		Usage struct {
			InputTokens          int `json:"input_tokens"`
			OutputTokens         int `json:"output_tokens"`
			CacheReadInputTokens int `json:"cache_read_input_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(bodyBytes, &parsed); err != nil {
		return GenerateResponse{}, false, fmt.Errorf("解析 Anthropic 兼容响应失败: %w", err)
	}
	var textBuf, reasonBuf strings.Builder
	for _, blk := range parsed.Content {
		switch blk.Type {
		case "text":
			textBuf.WriteString(blk.Text)
		case "thinking":
			reasonBuf.WriteString(blk.Thinking)
		}
	}
	return GenerateResponse{
		RawText:       textBuf.String(),
		ReasoningText: reasonBuf.String(),
		Model:         defaultStr(parsed.Model, p.res.Model),
		InputTokens:   parsed.Usage.InputTokens,
		OutputTokens:  parsed.Usage.OutputTokens,
		CachedTokens:  parsed.Usage.CacheReadInputTokens,
		DurationMS:    time.Since(start).Milliseconds(),
	}, false, nil
}

func (p *OpenAICompatProvider) Ping(ctx context.Context) PingResult {
	if err := p.ensureReady(); err != nil {
		hint := ""
		var h interface{ Hint() string }
		if errors.As(err, &h) {
			hint = h.Hint()
		}
		return PingResult{OK: false, Message: err.Error(), Hint: hint}
	}
	start := time.Now()
	pCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	// Try zero-cost GET /models first.
	endpoint := joinEndpoint(p.res.BaseURL, "/models")
	httpReq, err := http.NewRequestWithContext(pCtx, http.MethodGet, endpoint, nil)
	if err != nil {
		return PingResult{OK: false, Message: err.Error()}
	}
	if p.wireMode() == "anthropic_messages" {
		if p.res.APIKey != "" {
			httpReq.Header.Set("x-api-key", p.res.APIKey)
		}
		httpReq.Header.Set("anthropic-version", "2023-06-01")
	} else if p.res.APIKey != "" {
		httpReq.Header.Set("Authorization", "Bearer "+p.res.APIKey)
	}
	resp, err := p.client.Do(httpReq)
	if err != nil {
		return PingResult{
			OK:        false,
			LatencyMS: time.Since(start).Milliseconds(),
			Message:   store.RedactSecrets(err.Error()),
			Hint:      "请检查本机网络连通性或 Base URL 是否正确。",
		}
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	latency := time.Since(start).Milliseconds()

	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		var list struct {
			Data []struct {
				ID string `json:"id"`
			} `json:"data"`
		}
		var models []string
		foundTarget := false
		if json.Unmarshal(body, &list) == nil {
			for _, m := range list.Data {
				models = append(models, m.ID)
				if m.ID == p.res.Model {
					foundTarget = true
				}
			}
		}
		msg := fmt.Sprintf("连通正常（%d ms，返回 %d 个可用模型）", latency, len(models))
		hint := ""
		if len(models) > 0 && !foundTarget {
			hint = fmt.Sprintf("注意：当前配置模型 %q 未出现在 /models 列表中，可在下方模型列表核对。", p.res.Model)
		}
		return PingResult{OK: true, LatencyMS: latency, Message: msg, Hint: hint, Models: models}
	}

	herr := formatHTTPError(p.res, resp.StatusCode, body)
	hint := ""
	var h interface{ Hint() string }
	if errors.As(herr, &h) {
		hint = h.Hint()
	}
	return PingResult{OK: false, LatencyMS: latency, Message: herr.Error(), Hint: hint}
}

func (p *OpenAICompatProvider) doJSONPost(ctx context.Context, endpoint string, payload any, anthropic bool) ([]byte, int, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(raw))
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	if anthropic {
		if p.res.APIKey != "" {
			req.Header.Set("x-api-key", p.res.APIKey)
		}
		req.Header.Set("anthropic-version", "2023-06-01")
	} else if p.res.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+p.res.APIKey)
	}
	resp, err := p.client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	if err != nil {
		return nil, resp.StatusCode, err
	}
	return body, resp.StatusCode, nil
}

func buildOpenAIUserContent(text string, images []ImageInput) (any, error) {
	if len(images) == 0 {
		return text, nil
	}
	parts := make([]map[string]any, 0, len(images)*2+1)
	for _, img := range images {
		dataURL, err := readImageDataURL(img)
		if err != nil {
			return nil, err
		}
		parts = append(parts, map[string]any{
			"type": "text",
			"text": fmt.Sprintf("[slice_%02d | index=%d]", img.Index, img.Index),
		})
		parts = append(parts, map[string]any{
			"type": "image_url",
			"image_url": map[string]any{
				"url": dataURL,
			},
		})
	}
	parts = append(parts, map[string]any{
		"type": "text",
		"text": text,
	})
	return parts, nil
}

func readImageDataURL(img ImageInput) (string, error) {
	b, err := os.ReadFile(img.Path)
	if err != nil {
		return "", fmt.Errorf("读取切片 %s 失败: %w", img.Filename, err)
	}
	mime := defaultStr(img.MimeType, "image/jpeg")
	return fmt.Sprintf("data:%s;base64,%s", mime, base64.StdEncoding.EncodeToString(b)), nil
}

func buildStaticSystemWithSchema(system, schemaJSON string, inline bool) string {
	if !inline || strings.TrimSpace(schemaJSON) == "" {
		return system
	}
	return system + "\n\n## 输出 JSON Schema（必须严格遵循字段名与类型，仅返回单个 JSON 对象）\n" + strings.TrimSpace(schemaJSON)
}

func joinEndpoint(base, suffix string) string {
	b := strings.TrimRight(strings.TrimSpace(base), "/")
	if strings.HasSuffix(b, "/v1") || strings.Contains(b, "/compatible-mode/v1") {
		return b + suffix
	}
	return b + "/v1" + suffix
}

func extractMessageContent(content any) string {
	switch c := content.(type) {
	case string:
		return c
	case []any:
		var b strings.Builder
		for _, item := range c {
			if m, ok := item.(map[string]any); ok {
				if t, ok := m["text"].(string); ok {
					b.WriteString(t)
				}
			}
		}
		return b.String()
	default:
		return ""
	}
}

func formatHTTPError(res config.ResolvedProvider, status int, body []byte) error {
	snippet := store.TruncateRunes(store.RedactSecrets(strings.TrimSpace(string(body))), 280)
	baseErr := fmt.Errorf("Provider %s (%s) 返回 HTTP %d: %s", res.ID, res.Model, status, snippet)

	lower := strings.ToLower(snippet)
	if (status == http.StatusForbidden || status == http.StatusBadRequest || status == http.StatusUnauthorized) &&
		(strings.Contains(lower, "coding") || strings.Contains(lower, "token plan") || strings.Contains(lower, "token-plan") || strings.Contains(lower, "client") || strings.Contains(lower, "user-agent") || strings.Contains(lower, "whitelist")) {
		return WithHint(baseErr, "该 Token Plan 订阅端点可能仅允许官方支持的交互式 CLI 客户端调用。建议在「模型与扩展」将槽位切换为 cli_codex / cli_claude / cli_agy，或改用按量付费 API Key / DeepSeek 官方 Key。")
	}
	switch status {
	case http.StatusUnauthorized:
		return WithHint(baseErr, fmt.Sprintf("API Key 无效或地域不匹配，请检查 .env 中的 %s 与 Base URL。", res.Config.APIKeyEnv))
	case http.StatusTooManyRequests:
		return WithHint(baseErr, "触发限流或额度不足，请稍后重试或切换其他 Provider / 档位。")
	case http.StatusNotFound:
		return WithHint(baseErr, fmt.Sprintf("端点或模型名 %q 不存在，请先点击「测试连通」核对 /models 返回列表。", res.Model))
	default:
		return baseErr
	}
}

func isStatusRetryable(status int) bool {
	return status == 429 || status == 500 || status == 502 || status == 503 || status == 504
}

func isNetRetryable(err error) bool {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return false
	}
	return true
}

func defaultStr(v, fallback string) string {
	if strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	return fallback
}
