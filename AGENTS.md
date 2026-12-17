# AGENTS.md — BuyLens v2 Engineering Governance

BuyLens v2 is a local-first, pure-TypeScript All-in-One Shopping MCP Server + Dedicated Chrome CDP controller + MCP App workbench.

## 1. Repository Layout & Module Boundaries

| Path | OWNS | MUST NOT TOUCH |
| :--- | :--- | :--- |
| `packages/core` | **100% deterministic** business logic: integer-cent (`cents`) 5-layer pricing, multi-order voucher splitting, JD PLUS / Taobao 88VIP stacking & mutex auto-pick, T1–T4 store trust & counterfeit risk checks, `<15%` concept-addition & fit rules, Fail-Closed verdict capping, cache-stable sorted YAML profile (`data/profile.yaml`), `node:sqlite` compare & wallet ledger (`data/ledger.db`) | Browser automation, network calls, LLM calls, or floating-point money math |
| `packages/browser-cdp` | Loopback-only (`127.0.0.1`) `playwright-core` CDP connection, single-connection `AsyncMutex`, code-level checkout/payment URL & action denylist, login/CAPTCHA risk-wall detection (`NEED_HUMAN`), hard per-session page/search budget circuit breaker, Taobao/Tmall/JD extractors | Bypassing CAPTCHAs/login walls, clicking Checkout/Pay/Submit Order, or connecting to non-loopback CDP hosts |
| `packages/mcp-app` | Single-file HTML interactive UI (`workbench.html`) built with Vite + `vite-plugin-singlefile` + `@modelcontextprotocol/ext-apps` (cross-store comparison cards + 0-token interactive checkout splitter) | External CDN scripts/styles (must obey strict MCP App CSP) or direct checkout mutations |
| `packages/mcp-server` | Stdio MCP server (`@modelcontextprotocol/sdk`) exposing the 8 model tools, 2 app-only UI helpers (`visibility: ["app"]`), and `ui://buylens/workbench.html` (`text/html;profile=mcp-app`) | Writing logs to `stdout` (breaks Stdio JSON-RPC; use `console.error` only) |
| `scripts/launch-shopping-chrome.ps1` | Launching dedicated local Shopping Chrome/Edge bound strictly to `127.0.0.1:9333` with isolated `data/chrome-profile/` | Binding `0.0.0.0` or touching the user's default Chrome profile |
| `evals/` | Vitest golden anchor suites (`golden.test.ts`, `browser-safety.test.ts`) verifying deterministic pricing, JD PLUS / 88VIP rules, Fail-Closed audits, and CDP security red lines | Empty/vacuous test suites |
| `.agents/skills/shopping-pilot/SKILL.md` | Host agent 5-step low-token funnel SOP, dynamic promo discovery, visual buyer-photo review workflow, and semi-auto coupon boundaries | Allowing unattended runaway browsing or automated checkout |
| `data/` (gitignored) | Local private user profile (`profile.yaml`), SQLite ledger (`ledger.db`), finalist evidence screenshots (`evidence/`), and isolated browser cookies (`chrome-profile/`) | Committing any file under `data/` to git |

## 2. Core Engineering Principles

1. **Deterministic Code > LLM Guessing**: All monetary math (`cents` safe integers + `BigInt` half-up rounding + Hamilton 1-cent proportional allocation), multi-order voucher splitting, JD PLUS mutex selection, `<15%` fabric concept traps, and flat-lay fit checks live in `packages/core` at 0 token cost.
2. **Fail-Closed Verdict Capping**: Missing composition or required flat-lay measurements **never** produces `PASS` (capped at `WARN` with explicit `missingFields` and follow-up questions).
3. **Cache-Safe Profile Serialization**: `data/profile.yaml` is always written atomically (`temp -> rename`) with recursively sorted keys so injecting profile context never invalidates provider-side Prompt Caching.
4. **Hard Anti-Runaway Guardrails**: `SessionBudgetGuard` enforces strict per-session caps on search calls and opened detail pages; never allow open-ended search loops.
5. **Security & Risk-Control Red Lines**:
   - **Zero-checkout / zero-payment**: URL and action denylists in `packages/browser-cdp/src/safety.ts` hard-block checkout/order submission.
   - **Never bypass CAPTCHA or login walls**: always pause immediately and return `status: "NEED_HUMAN"`.
   - **Loopback-only CDP**: refuse any CDP host other than `127.0.0.1`, `localhost`, or `::1`.
   - **Zero secrets in tracked files**: never commit API keys, cookies, or personal PII.

## 3. Commands

```powershell
# Full topological build (core -> browser-cdp -> mcp-app -> mcp-server)
pnpm build

# Full TypeScript typecheck across all packages
pnpm typecheck

# Run full Vitest suite (golden evals + CDP safety + MCP Stdio end-to-end smoke test)
pnpm test

# Run golden evals only
pnpm eval

# Launch dedicated Shopping Chrome (loopback 127.0.0.1:9333)
powershell -ExecutionPolicy Bypass -File scripts/launch-shopping-chrome.ps1
```

## 4. DONE MEANS (Verification Gate)

No task or fix is marked complete until:
- `pnpm build` exits 0 across all 4 packages (`core`, `browser-cdp`, `mcp-app`, `mcp-server`, emitting `packages/mcp-server/assets/workbench.html`).
- `pnpm typecheck` exits 0 across all packages.
- `pnpm test` reports 100% pass across all golden evals, CDP safety tests, and the live MCP Stdio smoke test (`>= 35` real non-vacuous assertions).
- Secrets & privacy check: no API keys (`sk-`, `Bearer `), cookies, or `data/` files tracked in git.
