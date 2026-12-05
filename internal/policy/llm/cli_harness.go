package llm

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"buylens/internal/mechanism/config"
	"buylens/internal/mechanism/store"
)

// CLIHarnessProvider executes local coding/agent CLIs (agy, codex, claude) strictly via
// exec.CommandContext with explicit argv slices (never shell string interpolation) and
// kills the full child process tree on cancellation or timeout.
type CLIHarnessProvider struct {
	res config.ResolvedProvider
}

func NewCLIHarness(res config.ResolvedProvider) *CLIHarnessProvider {
	return &CLIHarnessProvider{res: res}
}

func (p *CLIHarnessProvider) binaryName() string {
	if strings.TrimSpace(p.res.Config.Binary) != "" {
		return strings.TrimSpace(p.res.Config.Binary)
	}
	return strings.TrimPrefix(p.res.Config.Driver, "cli_")
}

func (p *CLIHarnessProvider) timeout() time.Duration {
	if p.res.Config.TimeoutSeconds > 0 {
		return time.Duration(p.res.Config.TimeoutSeconds) * time.Second
	}
	return 180 * time.Second
}

func (p *CLIHarnessProvider) Ping(ctx context.Context) PingResult {
	bin := p.binaryName()
	found, err := exec.LookPath(bin)
	if err != nil {
		return PingResult{
			OK:      false,
			Message: fmt.Sprintf("PATH 中未找到 %s", bin),
			Hint:    fmt.Sprintf("请确认已安装 %s 并加入系统 PATH，或选择其他 Provider。", bin),
		}
	}
	start := time.Now()
	pCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	stdout, stderr, err := runCommandTree(pCtx, found, []string{"--version"}, "")
	latency := time.Since(start).Milliseconds()
	if err != nil {
		return PingResult{
			OK:        false,
			LatencyMS: latency,
			Message:   fmt.Sprintf("%s --version 执行失败: %s", bin, store.TruncateRunes(strings.TrimSpace(stderr+stdout), 160)),
		}
	}
	ver := strings.TrimSpace(stdout)
	if ver == "" {
		ver = strings.TrimSpace(stderr)
	}
	return PingResult{
		OK:        true,
		LatencyMS: latency,
		Message:   fmt.Sprintf("就绪 · %s (%d ms)", firstLine(ver), latency),
	}
}

func (p *CLIHarnessProvider) GenerateJSON(ctx context.Context, req GenerateRequest) (GenerateResponse, error) {
	bin := p.binaryName()
	found, err := exec.LookPath(bin)
	if err != nil {
		return GenerateResponse{}, WithHint(
			fmt.Errorf("未找到本地 CLI %q", bin),
			fmt.Sprintf("请安装 %s CLI 或在「模型与扩展」中切换至 HTTP API / mock。", bin),
		)
	}

	cCtx, cancel := context.WithTimeout(ctx, p.timeout())
	defer cancel()

	tmpDir, err := os.MkdirTemp("", "buylens-cli-*")
	if err != nil {
		return GenerateResponse{}, err
	}
	defer os.RemoveAll(tmpDir)

	var schemaPath string
	if strings.TrimSpace(req.SchemaJSON) != "" {
		schemaPath = filepath.Join(tmpDir, "schema.json")
		if err := os.WriteFile(schemaPath, []byte(req.SchemaJSON), 0o600); err != nil {
			return GenerateResponse{}, err
		}
	}

	fullPrompt := composeCLIPrompt(req, p.res.Config.Driver)
	start := time.Now()

	switch p.res.Config.Driver {
	case "cli_agy":
		return p.runAgy(cCtx, found, schemaPath, fullPrompt, req, start)
	case "cli_codex":
		return p.runCodex(cCtx, found, tmpDir, schemaPath, fullPrompt, req, start)
	case "cli_claude":
		return p.runClaude(cCtx, found, fullPrompt, req, start)
	default:
		return GenerateResponse{}, fmt.Errorf("未知 CLI driver: %s", p.res.Config.Driver)
	}
}

func (p *CLIHarnessProvider) runAgy(ctx context.Context, binPath, schemaPath, prompt string, req GenerateRequest, start time.Time) (GenerateResponse, error) {
	args := []string{
		"-p",
		"--output-format", "json",
		"--sandbox",
		"--disable-slash-commands",
	}
	if schemaPath != "" {
		args = append(args, "--json-schema", schemaPath)
	}
	if m := strings.TrimSpace(p.res.Model); m != "" {
		args = append(args, "--model", m)
	}
	if eff := defaultStr(req.ReasoningEffort, p.res.Config.ReasoningEffort); eff != "" {
		args = append(args, "--effort", eff)
	}
	if req.SliceDir != "" && len(req.Images) > 0 {
		args = append(args, "--add-dir", req.SliceDir)
	}
	if p.res.Config.TimeoutSeconds > 0 {
		args = append(args, "--print-timeout", fmt.Sprintf("%ds", p.res.Config.TimeoutSeconds))
	}

	stdout, stderr, err := runCommandTree(ctx, binPath, args, prompt)
	if err != nil {
		return GenerateResponse{}, wrapCLIError("agy", err, stdout, stderr)
	}
	raw := unwrapCLIJSONEnvelope(stdout)
	return GenerateResponse{
		RawText:    raw,
		Model:      defaultStr(p.res.Model, "agy-default"),
		DurationMS: time.Since(start).Milliseconds(),
	}, nil
}

func (p *CLIHarnessProvider) runCodex(ctx context.Context, binPath, tmpDir, schemaPath, prompt string, req GenerateRequest, start time.Time) (GenerateResponse, error) {
	outPath := filepath.Join(tmpDir, "last_message.json")
	args := []string{
		"exec",
		"--ephemeral",
		"--skip-git-repo-check",
		"--sandbox", "read-only",
		"--color", "never",
		"-o", outPath,
	}
	if prof := strings.TrimSpace(p.res.Config.CLIProfile); prof != "" {
		args = append(args, "-p", prof)
	}
	if m := strings.TrimSpace(p.res.Model); m != "" {
		args = append(args, "-m", m)
	}
	if eff := defaultStr(req.ReasoningEffort, p.res.Config.ReasoningEffort); eff != "" {
		args = append(args, "-c", fmt.Sprintf("model_reasoning_effort=%q", eff))
	}
	if schemaPath != "" {
		args = append(args, "--output-schema", schemaPath)
	}
	for _, img := range req.Images {
		args = append(args, "-i", img.Path)
	}
	// Read prompt cleanly from stdin.
	args = append(args, "-")

	stdout, stderr, err := runCommandTree(ctx, binPath, args, prompt)
	if err != nil {
		return GenerateResponse{}, wrapCLIError("codex", err, stdout, stderr)
	}
	if b, rerr := os.ReadFile(outPath); rerr == nil && strings.TrimSpace(string(b)) != "" {
		return GenerateResponse{
			RawText:    string(b),
			Model:      defaultStr(p.res.Model, "codex-default"),
			DurationMS: time.Since(start).Milliseconds(),
		}, nil
	}
	return GenerateResponse{
		RawText:    unwrapCLIJSONEnvelope(stdout),
		Model:      defaultStr(p.res.Model, "codex-default"),
		DurationMS: time.Since(start).Milliseconds(),
	}, nil
}

func (p *CLIHarnessProvider) runClaude(ctx context.Context, binPath, prompt string, req GenerateRequest, start time.Time) (GenerateResponse, error) {
	tools := ""
	if len(req.Images) > 0 {
		tools = "Read"
	}
	args := []string{
		"-p",
		"--output-format", "json",
		"--no-session-persistence",
		"--disable-slash-commands",
		"--permission-mode", "plan",
		"--tools", tools,
	}
	if compact := compactJSON(req.SchemaJSON); compact != "" {
		args = append(args, "--json-schema", compact)
	}
	if m := strings.TrimSpace(p.res.Model); m != "" {
		args = append(args, "--model", m)
	}
	if eff := defaultStr(req.ReasoningEffort, p.res.Config.ReasoningEffort); eff != "" {
		args = append(args, "--effort", eff)
	}
	if req.SliceDir != "" && len(req.Images) > 0 {
		args = append(args, "--add-dir", req.SliceDir)
	}

	stdout, stderr, err := runCommandTree(ctx, binPath, args, prompt)
	if err != nil {
		return GenerateResponse{}, wrapCLIError("claude", err, stdout, stderr)
	}
	return GenerateResponse{
		RawText:    unwrapCLIJSONEnvelope(stdout),
		Model:      defaultStr(p.res.Model, "claude-default"),
		DurationMS: time.Since(start).Milliseconds(),
	}, nil
}

func composeCLIPrompt(req GenerateRequest, driver string) string {
	var b strings.Builder
	b.WriteString(strings.TrimSpace(req.SystemPrompt))
	b.WriteString("\n\n")
	if len(req.Images) > 0 {
		if driver == "cli_codex" {
			b.WriteString("## 已附带详情页切片图片（按 -i 顺序）\n")
			for _, img := range req.Images {
				fmt.Fprintf(&b, "- slice index %d: %s\n", img.Index, img.Filename)
			}
		} else {
			b.WriteString("## 请先使用只读文件读取工具逐张查看以下本地切片图片，再输出严格 JSON\n")
			for _, img := range req.Images {
				fmt.Fprintf(&b, "- slice index %d: %s\n", img.Index, img.Path)
			}
		}
		b.WriteByte('\n')
	}
	if strings.TrimSpace(req.SchemaJSON) != "" {
		b.WriteString("## 输出 JSON Schema\n")
		b.WriteString(strings.TrimSpace(req.SchemaJSON))
		b.WriteString("\n\n")
	}
	b.WriteString("## 本次任务输入\n")
	b.WriteString(req.UserText)
	return b.String()
}

// unwrapCLIJSONEnvelope reads structured_output / result / response / text fields emitted by agy/claude `--output-format json`.
func unwrapCLIJSONEnvelope(stdout string) string {
	trimmed := strings.TrimSpace(stdout)
	if trimmed == "" {
		return ""
	}
	var env map[string]any
	if err := json.Unmarshal([]byte(trimmed), &env); err == nil {
		if so, ok := env["structured_output"]; ok && so != nil {
			if s, ok := so.(string); ok {
				return s
			}
			if b, merr := json.Marshal(so); merr == nil {
				return string(b)
			}
		}
		for _, k := range []string{"result", "response", "text", "content", "output"} {
			if v, ok := env[k]; ok && v != nil {
				if s, ok := v.(string); ok && strings.TrimSpace(s) != "" {
					return s
				}
			}
		}
	}
	return trimmed
}

func wrapCLIError(name string, err error, stdout, stderr string) error {
	if errors.Is(err, context.Canceled) {
		return context.Canceled
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return context.DeadlineExceeded
	}
	detail := strings.TrimSpace(stderr)
	if detail == "" {
		detail = strings.TrimSpace(stdout)
	}
	detail = store.TruncateRunes(store.RedactSecrets(detail), 300)
	return WithHint(
		fmt.Errorf("%s CLI 执行失败: %v (%s)", name, err, detail),
		fmt.Sprintf("请确认本机已在终端完成 `%s` 登录认证与权限配置，或暂时切至其他 Provider。", name),
	)
}

func compactJSON(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	var buf bytes.Buffer
	if err := json.Compact(&buf, []byte(s)); err != nil {
		return s
	}
	return buf.String()
}

func firstLine(s string) string {
	if idx := strings.IndexAny(s, "\r\n"); idx >= 0 {
		return strings.TrimSpace(s[:idx])
	}
	return strings.TrimSpace(s)
}
