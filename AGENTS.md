# AGENTS.md — BuyLens v2 (拾度 · Curato) Engineering Governance

BuyLens v2 is a local-first, pure-TypeScript All-in-One Shopping MCP Server + Dedicated Chrome CDP controller + MCP App workbench supporting all-category 3-layer memory (L1 long-term profiles, L2 shopping missions, L3 live wallets/carts) and Step 0 open-web discovery.

## 1. Repository Layout & Module Boundaries

| Path | OWNS | MUST NOT TOUCH |
| :--- | :--- | :--- |
| `packages/core` | **100% deterministic** business logic: integer-cent (`cents`) 5-layer pricing, BigInt unit-price normalization (`computeUnitPrice`), wallet freshness (`assessWalletFreshness`), multi-order voucher splitting, JD PLUS / Taobao 88VIP stacking & mutex auto-pick, L1+L2 rule merging (`rules.ts`), T1–T4 store trust & counterfeit risk checks, `<15%` concept-addition & fit rules, Fail-Closed verdict capping, Step 0 anti-astroturfing lead verification (`research.ts`), cache-stable sorted YAML L1 profiles (`data/profiles/<id>.yaml`, neutral seed, `ProfilePatchSchema` + `unset` whitelist), `node:sqlite` v1 ledger (`data/ledger.db`: L2 `missions`, `profile_proposals` with `baseHash`, mission-scoped `candidates`, L3 `wallet_snapshots`/`cart_snapshots`) | Browser automation, network calls, LLM calls, or floating-point money math |
| `packages/browser-cdp` | Loopback-only (`127.0.0.1`) `playwright-core` CDP connection, single-connection `AsyncMutex`, platform URL allowlist (`assertPlatformUrl` + mandatory post-redirect host check), code-level checkout/payment URL & action denylist, login/CAPTCHA risk-wall detection (`NEED_HUMAN`), hard per-session page/search budget circuit breaker, Taobao/Tmall/JD extractors | Bypassing CAPTCHAs/login walls, clicking Checkout/Pay/Submit Order, browsing non-platform open-web URLs, or connecting to non-loopback CDP hosts |
| `packages/mcp-app` | Single-file HTML interactive UI (`workbench.html`) built with Vite + `vite-plugin-singlefile` + `@modelcontextprotocol/ext-apps` (400px-friendly 4-tab Workbench: `任务 | 横评 | 凑单 | 成员`, Step 0 Research Card, pending L1 proposal diff approval banner, cross-store specs/unit-price cards, and 0-token interactive checkout splitter) | External CDN scripts/styles (must obey strict MCP App CSP) or direct checkout mutations |
| `packages/mcp-server` | Stdio MCP server (`@modelcontextprotocol/sdk`) exposing **8 model-visible tools**, **8 app-only UI helpers** (`visibility: ["app"]`), and `ui://buylens/workbench.html` (`text/html;profile=mcp-app`) with strict proposal-only L1 writes (unless `CURATO_ALLOW_DIRECT_PROFILE_WRITES=1`) and `untrustedWebNotes` wrapping | Writing logs to `stdout` (breaks Stdio JSON-RPC; use `console.error` only) or adding a 9th model-visible tool |
| `scripts/launch-shopping-chrome.ps1` | Launching dedicated local Shopping Chrome/Edge bound strictly to `127.0.0.1:9333` with isolated `data/chrome-profile/` | Binding `0.0.0.0` or touching the user's default Chrome profile |
| `evals/` | Vitest golden & memory anchor suites (`golden.test.ts`, `memory.test.ts`, `browser-safety.test.ts`) verifying deterministic pricing, JD PLUS / 88VIP rules, L1/L2/L3 memory & proposal safety, `assessLead`, Fail-Closed audits, and CDP security red lines | Empty/vacuous test suites |
| `.agents/skills/shopping-pilot/SKILL.md` | Host agent 6-step all-category low-token funnel SOP, Step 0 open-web discovery + paired negative anti-astroturfing queries, L1 proposal & L2 mission distillation boundaries, dynamic promo discovery, and semi-auto coupon boundaries | Allowing unattended runaway browsing, open-web CDP browsing, or automated checkout |
| `data/` (gitignored) | Local private L1 member profiles (`profiles/*.yaml`, `profile.yaml`), SQLite ledger (`ledger.db`), finalist evidence screenshots (`evidence/`), and isolated browser cookies (`chrome-profile/`) | Committing any file under `data/` to git |

## 2. Core Engineering Principles

1. **Deterministic Code > LLM Guessing**: All monetary math (`cents` safe integers + `BigInt` half-up rounding + Hamilton 1-cent proportional allocation + normalized unit prices), multi-order voucher splitting, JD PLUS mutex selection, L1+L2 rule merging, Step 0 source cross-verification (`assessLead`), `<15%` fabric concept traps, and flat-lay fit checks live in `packages/core` at 0 token cost.
2. **Three-Layer Memory & Strict L1 Write Boundary**:
   - **L1 (`data/profiles/*.yaml`)**: Durable, cache-stable sorted YAML (zero volatile timestamps). Model-originated writes (`shopping_profile(action:"propose_update")`) only create `baseHash`-guarded proposals in SQLite; commits happen via human click (`app_resolve_proposal`) unless `CURATO_ALLOW_DIRECT_PROFILE_WRITES=1`. Mission distillation enforces the whitelist `[principles, trustedBrands, globalRules, categoryRules]`.
   - **L2 (`missions` + `candidates.mission_id`)**: Per-project scenario, anchors, budget, one-off `categoryRules`, and Step 0 `ResearchBrief` (wrapped as `untrustedWebNotes` to the model). Explicit `missionId` everywhere.
   - **L3 (`wallet_snapshots` / `cart_snapshots`)**: Live per-platform snapshots with 120-minute staleness detection (`walletStale`), never copied into missions.
3. **Fail-Closed Verdict Capping**: Missing required specs, composition, flat-lay measurements, or missing category rules (`ruleSource === "none"`) **never** produces `PASS` (capped at `WARN` with explicit `missingFields` and follow-up questions).
4. **Hard Anti-Runaway Guardrails**: `SessionBudgetGuard` enforces strict per-session caps on search calls and opened detail pages; never allow open-ended search loops.
5. **Security & Risk-Control Red Lines**:
   - **Zero-checkout / zero-payment**: URL and action denylists in `packages/browser-cdp/src/safety.ts` hard-block checkout/order submission.
   - **Platform URL allowlist + post-redirect check**: `assertPlatformUrl` restricts Shopping Chrome CDP strictly to Taobao/Tmall/JD domains (and verifies final host after shortener redirects, aborting to `about:blank` if off-platform).
   - **Never bypass CAPTCHA or login walls**: always pause immediately and return `status: "NEED_HUMAN"`.
   - **Loopback-only CDP**: refuse any CDP host other than `127.0.0.1`, `localhost`, or `::1`.
   - **Zero secrets in tracked files**: never commit API keys, cookies, or personal PII.

## 3. Commands

```powershell
# Full topological build (core -> browser-cdp -> mcp-app -> mcp-server)
pnpm build

# Full TypeScript typecheck across all packages
pnpm typecheck

# Run full Vitest suite (golden evals + memory evals + CDP safety + MCP Stdio end-to-end smoke test)
pnpm test

# Run golden + memory evals
pnpm eval

# Launch dedicated Shopping Chrome (loopback 127.0.0.1:9333)
powershell -ExecutionPolicy Bypass -File scripts/launch-shopping-chrome.ps1
```

## 4. DONE MEANS (Verification Gate)

No task or fix is marked complete until:
- `pnpm build` exits 0 across all 4 packages (`core`, `browser-cdp`, `mcp-app`, `mcp-server`, emitting `packages/mcp-server/assets/workbench.html`).
- `pnpm typecheck` exits 0 across all packages.
- `pnpm test` reports 100% pass across all golden evals, memory evals, CDP safety tests, and the live MCP Stdio smoke test (`>= 70` real non-vacuous assertions).
- Secrets & privacy check: no API keys (`sk-`, `Bearer `), cookies, or `data/` files tracked in git.
