package llm_test

import (
	"context"
	"strings"
	"testing"

	"buylens/internal/mechanism/config"
	"buylens/internal/mechanism/store"
	"buylens/internal/policy/llm"
)

func TestExtractJSONObjectCases(t *testing.T) {
	cases := []struct {
		name    string
		raw     string
		wantOK  bool
		contain string
	}{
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
