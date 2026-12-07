package llm_test

import (
	"buylens/internal/mechanism/imgproc"
	"context"
	"encoding/json"
	"image"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"buylens/internal/mechanism/config"
	"buylens/internal/mechanism/store"
	"buylens/internal/policy/llm"
	"buylens/internal/policy/schemas"
)

func TestExtractJSONObjectCases(t *testing.T) {
	cases := []struct {
		name    string
		raw     string
		wantOK  bool
		contain string
	}{
		{name: "thinking prefix", raw: `<think>{"price":1}</think>{"title":"西裤"}`, wantOK: true, contain: "西裤"},
		{name: "raw json", raw: `{"a":1,"b":"ok"}`, wantOK: true, contain: `"ok"`},
		{name: "markdown fence", raw: "说明：\n```json\n{\"title\":\"西裤\",\"n\":2}\n```\n结束", wantOK: true, contain: "西裤"},
		{name: "braces inside string", raw: `prefix {"note":"a } b { c"} suffix`, wantOK: true, contain: `a } b { c`},
		{name: "empty body rejected", raw: "   ", wantOK: false},
		{name: "truncated json rejected", raw: `{"a":1`, wantOK: false},
	}
	if len(cases) == 0 {
		t.Fatal("cases must not be empty")
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			b, err := llm.ExtractJSONObject(tc.raw)
			if tc.wantOK && err != nil {
				t.Fatalf("unexpected err: %v", err)
			}
			if !tc.wantOK && err == nil {
				t.Fatalf("expected error, got %s", string(b))
			}
			if tc.contain != "" && !strings.Contains(string(b), tc.contain) {
				t.Errorf("got %s, want substring %q", string(b), tc.contain)
			}
		})
	}
}

func TestSecretRedaction(t *testing.T) {
	raw := "Authorization: Bearer sk-sp-ABCDEF1234567890 failed with token bl_0123456789abcdef01234567 phone 13812345678"
	redacted := store.RedactSecrets(raw)
	if strings.Contains(redacted, "sk-sp-") || strings.Contains(redacted, "bl_012345") || strings.Contains(redacted, "13812345678") {
		t.Fatalf("secret or phone leaked in redacted output: %s", redacted)
	}
	if !strings.Contains(redacted, "138****5678") {
		t.Fatalf("expected masked phone 138****5678, got %s", redacted)
	}
}

func TestRouterMockPipelineAndTrace(t *testing.T) {
	cfg, err := config.NewManager("../../../config")
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	st, err := store.New(t.TempDir())
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	rtr := llm.NewRouter(cfg, st)
	res, err := rtr.ExtractProduct(context.Background(), "aud_mock_1", store.RawInputSnapshot{
		Title:    "冬季绵羊毛双褶宽直筒西裤",
		Platform: "tmall",
	}, nil, "", "mock")
	if err != nil {
		t.Fatalf("ExtractProduct mock: %v", err)
	}
	if len(res.Product.Composition.Items) == 0 {
		t.Fatal("expected mock wool composition items")
	}
	traces := st.ListTraces("aud_mock_1", 10)
	if len(traces) != 1 || traces[0].Status != "ok" {
		t.Fatalf("expected 1 ok trace, got %+v", traces)
	}
}

func TestExtractedProductContractRejectsIncompleteObject(t *testing.T) {
	var dest map[string]any
	if err := schemas.Decode("extracted_product", []byte(`{"title":"价格模糊"}`), &dest); err == nil {
		t.Fatal("incomplete extraction accepted")
	}
}

func TestQwenPlanImageResponseFromLocalFixture(t *testing.T) {
	payload := `{"title":"示例商品","category":"pants","pricing":{"listed_price_yuan":99.99},"composition":{"items":[],"confidence":"missing"},"size_chart":{"rows":[],"confidence":"missing"},"return_policy":{},"style_notes":{}}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/compatible-mode/v1/chat/completions" {
			t.Error("unexpected chat endpoint")
		}
		var body struct {
			Max      int `json:"max_tokens"`
			Messages []struct {
				Role    string
				Content json.RawMessage
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			return
		}
		if body.Max < 4096 || len(body.Messages) != 2 || body.Messages[0].Role != "system" || body.Messages[1].Role != "user" {
			t.Error("missing budget or static-first messages")
			return
		}
		if !strings.Contains(string(body.Messages[1].Content), "data:image/jpeg;base64,") {
			t.Error("no attached JPEG")
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]any{"reasoning_content": "单独的思考段", "content": []any{map[string]string{"type": "text", "text": "结果：\n" + payload}}}}}})
	}))
	defer server.Close()
	t.Setenv("QWEN_TOKEN_PLAN_BASE_URL", server.URL+"/compatible-mode/v1")
	t.Setenv("QWEN_TOKEN_PLAN_API_KEY", "")
	cfg, err := config.NewManager("../../../config")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	st, err := store.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "label.jpg")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	err = jpeg.Encode(f, image.NewGray(image.Rect(0, 0, 80, 80)), nil)
	_ = f.Close()
	if err != nil {
		t.Fatal(err)
	}
	result, err := llm.NewRouter(cfg, st).ExtractProduct(context.Background(), "fixture", store.RawInputSnapshot{Title: "示例商品"}, []imgproc.ProcessedSlice{{Path: path, Filename: "label.jpg", Role: "tag"}}, dir, "qwen_token_plan")
	if err != nil || result.Product.Pricing.ListedPriceYuan != 99.99 {
		t.Fatalf("local Qwen-compatible response failed: %v", err)
	}
}
