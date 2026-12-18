# `@curato/dsh-bundle` (拾度 · Curato DSH Plugin)

DeepSeek Harness (`^0.3.0-rc.3`) native plugin bundle for **Curato (BuyLens v2)** — all-category personal shopping MCP server, bundled `shopping-pilot` SOP skill, and DSH-native blocking L1 profile proposal approval.

## Bundle Rows (`cordis.patch.yml`)

- `curato-mcp` (`@deepseek-ai/dsh-mcp-manager/server`): Launches `packages/mcp-server/dist/index.js` over stdio with `CURATO_DISABLE_APP_TOOLS=1` (exposes the 8 model-visible `mcp__curato__*` tools only).
- `curato-skill` (`@curato/dsh-bundle/skill`): Registers the DSH-adapted `shopping-pilot` skill at `BUNDLED_SKILL_RANK` (`600`).
- `curato-host` (`@curato/dsh-bundle`): Registers the native `curato_review_proposal` host tool backed by blocking `ctx.userQuestions.ask` Markdown diff approval cards.

## Prerequisite: Shopping Chrome

Before running browser tools (`mcp__curato__browser_*`), launch the isolated loopback Shopping Chrome (`127.0.0.1:9333`):

```powershell
powershell -ExecutionPolicy Bypass -File scripts/launch-shopping-chrome.ps1
```

## Build & Local Install (Desktop Profile)

```powershell
# 1. Build all BuyLens packages including @curato/dsh-bundle
pnpm install
pnpm build

# 2. Install as a linked bundle into the DSH Desktop profile
C:\Apps\DSH\resources\runtime\cli\bin\dsh.cmd plugin --profile desktop add link:c:\Files\work\BuyLens\packages\dsh-plugin

# 3. Verify patch composition via CLI (note: CLI blocks booting the Electron-managed `desktop` profile directly)
C:\Apps\DSH\resources\runtime\cli\bin\dsh.cmd --profile headless --patch c:\Files\work\BuyLens\packages\dsh-plugin\cordis.patch.yml --dump-config

# Or open DSH Desktop -> Plugins page to verify `@curato/dsh-bundle` (3 rows: curato-mcp, curato-skill, curato-host)
```

## L1 Approval Flow (D1=A)

1. Model proposes L1 profile changes via `mcp__curato__shopping_profile(action="propose_update", ...)`, writing only a `pending` record to `data/ledger.db`.
2. Model invokes `curato_review_proposal({ proposalId?, memberId? })` (no `accept` parameter).
3. `curato-host` presents a blocking native Markdown diff card via `ctx.userQuestions.ask` with `确认写入` / `拒绝提案`.
4. Exact selection of `确认写入` commits via `ShoppingLedger.resolveProposal(..., "accept", profileStore)` with `baseHash` verification; `拒绝提案` marks it `rejected`; any skip, custom text, cancel, headless call, or subagent call fails closed and leaves the proposal `pending`.

## Path Overrides

- Environment variables: `BUYLENS_DATA_DIR`, `BUYLENS_REPO_DIR`, `BUYLENS_CDP_URL`.
- Or override `id: curato-mcp` / `id: curato-host` in your profile `cordis.patch.yml`.
