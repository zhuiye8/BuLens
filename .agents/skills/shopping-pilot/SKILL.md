---
name: shopping-pilot
description: >-
  Hands-free, low-token personal shopping workflow powered by the BuyLens v2 MCP.
  Use for syncing live platform coupons/campaigns, 5-step funnel product selection,
  cross-store authenticity/material/visual comparison, and 0-token multi-order checkout optimization.
---

# Shopping Pilot SOP (`BuyLens v2` MCP)

## 1. Core Principles (Non-Negotiable)
1. **0-Token Math & Hard Rules**: NEVER calculate coupon totals, 88VIP 95折, split-order optimization, or fabric/size verdicts by hand in prose. Always call `audit_candidate` and `solve_checkout_plan`.
2. **Dynamic Promo Discovery (Never Assume Double-11 Rules)**:
   - At the start of every shopping session, call `browser_status` then `browser_sync_account` (or read live coupon wallet + cart) so `solve_checkout_plan` uses the user's **real active vouchers, thresholds, scopes, and expiration dates**.
   - If a campaign rule is ambiguous (e.g., whether `首单礼金` counts toward a voucher threshold), inspect both `before_cash_subsidy` and `after_cash_subsidy` modes and explicitly tell the user.
3. **5-Step Low-Token Funnel (Prevent Runaway Loops)**:
   - **Step 1**: Call `shopping_profile(action="get")` to load body specs, existing wardrobe, and category red lines.
   - **Step 2**: Sync live account coupons & cart (`browser_sync_account` or `compare_ledger(action="save_wallet")`).
   - **Step 3**: Search ONE category at a time using `browser_search_funnel` with strict `minPriceCents`, `maxPriceCents`, `bannedKeywords`, and `minTrustTier` (default `T2` or `T3`) so 70% of junk is pruned at 0 token cost before opening detail pages.
   - **Step 4**: Inspect ONLY 3–5 finalists via `browser_inspect_item` (strictly honoring the built-in step budget). Read the saved evidence screenshots / natural-light buyer photos to evaluate **visual color tone, fabric drape, pilling, stitching, and authenticity details** across stores.
   - **Step 5**: Call `audit_candidate` (saves each finalist into `compare_ledger`) and `solve_checkout_plan` (finds optimal split-order / filler-bundle strategy and return proration risk), then present the final side-by-side decision table.
4. **Cross-Store Authenticity & Visual Differences**:
   - Never rank purely by lowest price. Compare `TrustTier (T1–T4)` + `abnormal low-price risk` + `model number/wash label` + `real composition` + `visual buyer-photo differences` + `net price after coupons`.
   - Enforce **Fail-Closed**: if composition or required flat measurements are missing, verdict MUST stay `WARN` with explicit follow-up questions for customer service.
5. **Security & Risk-Control Red Lines**:
   - **NEVER click Checkout / Submit Order / Pay**.
   - **NEVER bypass login walls or slider CAPTCHAs**: when any browser tool returns `status: "NEED_HUMAN"`, pause immediately and invite the user to complete login/verification in the Shopping Chrome window.
   - **Semi-auto coupon claiming only**: never run high-frequency bulk red-packet scripts; for asset-consuming vouchers (88VIP points / coins) or mobile-app-only red packets, report the exact entry and ask for user confirmation first.
