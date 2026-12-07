# AGENTS.md — BuyLens Engineering Governance

BuyLens (家庭电商反套路买手透视镜) is a local-first shopping audit workbench that decouples shared anti-trick arithmetic and red-flag rules from editable multi-member family YAML profiles.

## 1. Repository Layout & Module Boundaries

| Path | OWNS | MUST NOT TOUCH |
| :--- | :--- | :--- |
| `config/` | `global_rules.yaml`, `models.yaml`, `profiles/*.yaml` (user-editable YAML rules & member profiles) | Hardcoded API keys or runtime secrets (always use `*_env` references to `.env`) |
| `internal/mechanism/config` | YAML loading, schema validation, unified diff generation, atomic write (`temp -> rename`) | Calling LLMs or HTTP servers |
| `internal/mechanism/engine` | **100% deterministic** audit math: `int64` cent net-price & split-return formulas, `< 15%` concept-addition red flags, flat-lay size matching, laundry habit alerts, Fail-Closed verdict capping | Any LLM invocation, network calls, or floating-point money math |
| `internal/mechanism/imgproc` | Pure-Go image decode (JPEG/PNG/WebP), SHA-256 deduplication, vertical overlapping slicing (`1400px` window / `180px` overlap), JPEG normalization | Network fetches or external OS image binaries |
| `internal/mechanism/store` | Local JSON persistence for audit runs (`data/runs/`), slice staging, append-only full JSONL Trace logs (`data/traces.jsonl`) | Logging raw API keys or unredacted `Authorization` headers |
| `internal/mechanism/jobs` | Job state machine (`queued -> slicing -> extracting -> auditing -> completed/failed/canceled`), idempotency dedupe, linearizable Cancel/Abort, SSE broadcast | Bypassing state transitions or dropping terminal states |
| `internal/policy/prompts` | Prefix-cache-friendly static-first system prompts (`//go:embed`) | Mixing mutable per-request input before static prefix instructions |
| `internal/policy/schemas` | Strict JSON Schemas (`//go:embed`) shared across HTTP APIs & CLI harnesses | Unvalidated free-text downstream writes |
| `internal/policy/llm` | `Provider` interface, Role-Based Model Router (`vision_extract`, `text_audit`, `profile_edit`), drivers (`openai_compat` [responses / chat_completions / anthropic_messages], `cli_agy`, `cli_codex`, `mock`), Windows process-tree termination on cancel | Header spoofing to bypass provider ToS; embedding secrets in prompts/traces; letting LLM overwrite deterministic verdicts |
| `internal/api` | Go `net/http` server bound strictly to `127.0.0.1`, SSE streaming, Origin allowlist + `X-BuyLens-Token` auth middleware, multipart/JSON ingest | Binding `0.0.0.0` by default or executing unauthenticated CLI subprocesses |
| `cmd/buylens` | CLI entrypoint: `serve` (default), `eval` (offline anchor runner), `check-models` | Business logic |
| `web/` | React 19 + Vite 8 (Rolldown) + Tailwind CSS v4 buyer workbench (follows `DESIGN.md`) | Direct LLM calls with exposed browser API keys; native `alert`/`confirm`/`prompt` |
| `extension/` | WXT (MV3) Chrome/Edge read-only product collector (DOM + detail images + visible-tab screenshot) | Any automated add-to-cart, checkout, login, form submission, or background scraping |
| `evals/` | Offline golden anchor test cases (`*.json`) validating deterministic engine & mock pipeline | Empty test sets (every runner MUST assert `len(cases) > 0` to forbid `vacuously true`) |

## 2. Core Engineering Principles

1. **Process Engineering > Agent Engineering**: Money arithmetic (`int64` cents), `< 15%` concept-addition red flags, size dead-lines, and return-policy checks are **strictly deterministic Go code**. LLMs only extract structured facts from images/text, draft NL-to-YAML profile diffs, and write a concise grounded buyer summary.
2. **Fail-Closed Verdict Capping**: Missing or low-confidence wash-label / composition or required size chart **never** produces `PASS`. Cap verdict at `WARN` and list explicit `missing_fields` for one-click supplemental screenshot re-audit.
3. **Human-in-the-Loop (HITL) Profile Editing**: Natural-language profile creation/updates **always** return a validated YAML preview + Unified Diff first. Writing to disk requires explicit user confirmation (idempotent atomic save).
4. **Prompt Prefix Ordering**: Static system instructions -> output schema rules -> static reference rules -> dynamic product/profile payload last (maximizes implicit automatic prompt caching).
5. **Reasoning Token Budget**: All reasoning-capable HTTP providers default to `max_tokens >= 4096` (8192 recommended) to avoid empty-body truncation when thinking consumes output tokens.
6. **2026-12 Model Hygiene**: Never use retired DeepSeek model aliases (`deepseek-chat`, `deepseek-reasoner`, retired 2026-07-24 UTC). Use `deepseek-flash` (native vision) and `deepseek-v4-pro` (text/thinking) or explicit provider model IDs.

## 3. Commands

```powershell
# Backend tests (with race detector)
go test -race -count=1 ./...

# Offline golden anchor evaluation (zero API cost, fails if case count == 0)
go run ./cmd/buylens eval -min-cases 25

# Build backend binary (serves web/dist if present)
go build -o bin/buylens.exe ./cmd/buylens

# Run local server (127.0.0.1:7788)
go run ./cmd/buylens serve

# Web frontend typecheck & build
pnpm --dir web typecheck
pnpm --dir web build

# Chrome/Edge MV3 extension typecheck & build
pnpm --dir extension typecheck
pnpm --dir extension build

# Full production build (web + extension + Go binary serving web/dist from disk)
powershell -ExecutionPolicy Bypass -File scripts/build.ps1
```

## 4. DONE MEANS (Verification Gate)

No task or fix is marked complete until:
- `go test -race -count=1 ./...` passes (use `go test -count=1 ./...` on Windows without gcc) with real non-empty assertions (`len(cases) > 0`).
- `go run ./cmd/buylens eval` reports 100% pass across `>= 25` golden anchor cases with zero vacuous passes.
- `pnpm --dir web typecheck` and `pnpm --dir web build` exit 0.
- `pnpm --dir extension typecheck` and `pnpm --dir extension build` exit 0 (emitting loadable MV3 unpacked folder under `extension/.output/chrome-mv3`).
- Secrets check: no API keys (`sk-`, `Bearer `) inside tracked source/config/trace files.
- If live UI changed, visually verify across responsive viewports (`375 / 768 / 1024 / 1440px`) in a real browser.

## Shopping workflows

- Default screens use everyday Chinese. Preserve API verdict enums; keep provider IDs, traces, YAML, and diff under advanced disclosures.
- Home accepts multiple screenshots or share text without mandatory metadata. Paste in a product dialog supplements the same run. Historical mock data is optional and stays on disk.
- `POST /api/audits/{id}/correction` previews editable facts with the run revision, and persists only on explicit save. Apply checked fields on supplemental extraction and refresh member verdicts from the new evidence. Never invoke a provider for a manual correction.
- Both structured and natural-language profile changes require a validated preview and confirmation. The family form preserves unknown YAML fields.
- Extension pairing uses authenticated `POST /api/pair`. Reading the product DOM and capturing pixels require a shopper action.

## 5. Security Red Lines

- **Read-only e-commerce collection only**: extension runs solely on explicit user click; never triggers cart/order/account mutations.
- **No localhost CSRF**: keep `127.0.0.1` bind, strict Origin check, and `X-BuyLens-Token` header on mutating/CLI-triggering endpoints.
- **No shell injection**: CLI harnesses (`agy`, `codex`) are always invoked via `exec.CommandContext` with explicit `argv` slices — never concatenated shell strings.
- **No bypassing access controls**: never spoof client headers or `User-Agent` to evade provider plan restrictions.
- **Bounded retries**: auto-fix loops stop after at most 2 failed rounds and escalate root cause to the user.
