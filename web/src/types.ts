export type Verdict = 'PASS' | 'WARN' | 'REJECT';

export type QuoteStage =
  | 'detail_display'
  | 'promo_popup'
  | 'cart_subtotal'
  | 'checkout_preview'
  | 'paid_actual'
  | 'unknown';

export type ImageRole = 'region_crop' | 'tag' | 'size_chart' | 'promo' | 'visible_tab' | 'detail';

export type MaterialPart = 'shell' | 'lining' | 'filling' | 'trim' | 'upper' | 'unknown';

export type RunStatus =
  | 'queued'
  | 'slicing'
  | 'extracting'
  | 'auditing'
  | 'completed'
  | 'failed'
  | 'canceled';

export interface ProfileMeta {
  id: string;
  display_name: string;
  active: boolean;
  kind?: 'member' | 'household' | 'scene' | string;
}

export interface Profile {
  profile_meta: ProfileMeta;
  demographics: {
    description: string;
    height_cm: number;
    weight_kg: number;
    body_type: string;
  };
  laundry_habits: {
    washing: string;
    drying: string;
    uses_dryer?: boolean;
    machine_wash_only?: boolean;
  };
  style_constraints: {
    existing_items: string[];
    target_vibe: string;
    preferred_colors: string[];
    avoid_colors?: string[];
  };
  household_notes?: string[];
  category_constraints: Record<string, Record<string, unknown>>;
}

export interface ProfileDocument {
  profile: Profile;
  raw_yaml: string;
}

export interface ValidationErrorItem {
  field: string;
  message: string;
}

export interface DiffResult {
  unified: string;
  added: number;
  removed: number;
  changed: boolean;
}

export interface ProfileDiffPreview {
  profile_id: string;
  is_new: boolean;
  valid: boolean;
  errors?: ValidationErrorItem[];
  profile?: Profile;
  raw_yaml: string;
  diff: DiffResult;
}

export interface ModelSlots {
  vision_extract: string;
  text_audit: string;
  profile_edit: string;
}

export interface ProviderPublicView {
  id: string;
  display_name: string;
  driver: 'openai_compat' | 'cli_agy' | 'cli_codex' | 'mock';
  wire?: string;
  effective_base_url?: string;
  base_url_env?: string;
  api_key_env?: string;
  has_api_key: boolean;
  effective_model?: string;
  model_env?: string;
  binary?: string;
  cli_profile?: string;
  supports_vision: boolean;
  supports_json_schema: boolean;
  max_tokens?: number;
  reasoning_effort?: string;
  timeout_seconds?: number;
  note?: string;
  available: boolean;
  status_hint?: string;
}

export interface ModelsPublicView {
  slots: ModelSlots;
  providers: ProviderPublicView[];
}

export interface PingResult {
  ok: boolean;
  latency_ms: number;
  message: string;
  hint?: string;
  models?: string[];
}

export interface Finding {
  code: string;
  severity: 'reject' | 'warn' | 'pass';
  title: string;
  detail: string;
  rule_ref?: string;
  evidence_slices?: number[];
}

export interface MaterialEntry {
  name: string;
  percent: number;
  part?: MaterialPart | string;
  raw_text?: string;
  evidence_slice?: number | null;
}

export interface MaterialClaimCheck {
  material_id: string;
  display_name: string;
  matched_keyword: string;
  part_evaluated?: string;
  actual_pct?: number | null;
  verified_material_name?: string;
  min_required_pct: number;
  status: 'pass' | 'concept_addition' | 'imitation' | 'unverified' | 'ambiguous';
}

export interface MetricCheck {
  key: string;
  label: string;
  actual?: number | null;
  unit: string;
  target_min?: number | null;
  target_max?: number | null;
  hard_min?: number | null;
  status: 'ok' | 'borderline' | 'fail' | 'missing';
  note?: string;
}

export interface EvaluatedSizeRow {
  size: string;
  recommended: boolean;
  status: 'match' | 'borderline' | 'veto';
  metrics: MetricCheck[];
  fail_count: number;
  warn_count: number;
  score: number;
}

export interface PriceStep {
  label: string;
  delta_cents: number;
  result_cents: number;
  note?: string;
}

export interface PricingBreakdown {
  basket_base_text?: string;
  basket_gap_text?: string;
  currency: string;
  quote_stage?: QuoteStage;
  quote_stage_label?: string;
  channel_entry?: string;
  selected_sku?: string;
  observed_platform_total_cents?: number | null;
  observed_platform_total_text?: string;
  observed_delta_cents?: number;
  observed_mismatch?: boolean;
  listed_price_cents: number;
  listed_price_text: string;
  strike_price_cents?: number;
  strike_price_text?: string;
  direct_net_price_cents: number;
  direct_net_price_text: string;
  direct_steps: PriceStep[];
  bundle_applicable: boolean;
  bundle_net_price_cents: number;
  bundle_net_price_text: string;
  bundle_type?: string;
  bundle_threshold_cents?: number;
  bundle_discount_cents?: number;
  bundle_addon_needed_cents?: number;
  bundle_addon_needed_text?: string;
  bundle_formula?: string;
  bundle_steps?: PriceStep[];
  savings_vs_direct_cents: number;
  savings_vs_direct_text?: string;
  theoretical_bundle_hidden?: boolean;
  theoretical_bundle_cents?: number;
  theoretical_bundle_text?: string;
  theoretical_bundle_note?: string;
  store_promo_conflict_note?: string;
  refund_accounting_note?: string;
  has_real_basket?: boolean;
  has_refund_evidence?: boolean;
  promo_uncertain: boolean;
  promo_confidence?: string;
  raw_promo_texts?: string[];
}

export interface LaundryAlert {
  severity: 'warn' | 'info';
  title: string;
  detail: string;
}

export interface SpecEntry {
  key: string;
  value: string;
  unit?: string;
  confidence?: string;
  evidence_slice?: number | null;
}

export interface DomainCheck {
  item: string;
  status: 'verified' | 'missing' | 'risk' | 'info' | string;
  detail: string;
  evidence_slices?: number[];
}

export interface UnitPriceInfo {
  total_label: string;
  base_label: string;
  unit_price_cents: number;
  unit_price_text: string;
  alt_price_text?: string;
}

export interface AccountQuote {
  id: string;
  account_id: string;
  account_label?: string;
  platform?: string;
  sku?: string;
  channel_entry?: string;
  quote_stage: QuoteStage;
  observed_total_cents: number;
  shipping_cents?: number;
  public_coupon_cents?: number;
  rebate_estimate_cents?: number;
  self_purchase_risk?: boolean;
  note?: string;
  captured_at: string;
  expires_at?: string;
}

export interface AccountVoucher {
  id: string;
  name: string;
  layer:
    | 'platform_after_discount'
    | 'cross_store'
    | 'jd_jing_quan'
    | 'jd_dong_quan'
    | 'jd_plus_subsidy'
    | 'pdd_month_voucher'
    | 'store_coupon'
    | string;
  shop_name?: string;
  min_spend_cents: number;
  discount_cents: number;
  repeatable?: boolean;
  stackable_with_cross_store?: boolean;
  partial_refund_returns_voucher?: boolean;
  expires_at?: string;
  enabled: boolean;
}

export interface BuyerAccount {
  id: string;
  label: string;
  owner?: string;
  platform: 'taobao' | 'tmall' | 'jd' | 'pdd' | string;
  membership: 'none' | '88vip' | 'jd_plus' | 'pdd_month_card' | 'pdd_month_card_v3' | string;
  member_discount_rate?: number;
  health_note?: 'normal' | 'fresh_white' | 'return_sensitive' | string;
  has_return_freight?: boolean;
  balances: {
    coin_max_discount_cents: number;
    red_packet_cents: number;
  };
  vouchers: AccountVoucher[];
  notes?: string;
}

export interface AccountDocument {
  account: BuyerAccount;
  raw_yaml: string;
}

export interface AccountDiffPreview {
  account_id: string;
  is_new: boolean;
  valid: boolean;
  errors?: ValidationErrorItem[];
  account?: BuyerAccount;
  raw_yaml: string;
  diff: DiffResult;
}

export interface BasketCampaignPromo {
  platform: string;
  name: string;
  threshold_cents: number;
  discount_cents: number;
  repeatable: boolean;
  enabled: boolean;
}

export interface BasketAccountQuoteInput {
  account_id: string;
  platform?: string;
  channel_entry?: string;
  quote_stage?: QuoteStage;
  observed_total_cents: number;
  shipping_cents?: number;
  public_coupon_cents?: number;
  rebate_estimate_cents?: number;
}

export interface BasketItemInput {
  id: string;
  run_id?: string;
  title: string;
  platform: string;
  shop_name?: string;
  sku?: string;
  qty: number;
  unit_price_cents: number;
  item_discount_cents?: number;
  official_instant_off?: boolean;
  store_coupon_cents?: number;
  store_coupon_min_spend_cents?: number;
  multi_piece_qty?: number;
  multi_piece_discount_rate?: number;
  member_discount_eligible?: boolean;
  cross_store_eligible?: boolean;
  shipping_cents?: number;
  public_coupon_cents?: number;
  rebate_estimate_cents?: number;
  verdict?: Verdict;
  return_uncertain?: boolean;
  account_overrides?: BasketAccountQuoteInput[];
}

export interface BasketReturnCheck {
  refund_cash_cents: number;
  refund_cash_text: string;
  threshold_clawback_cents: number;
  threshold_clawback_text?: string;
  forfeited_vouchers?: string[];
  forfeited_value_cents?: number;
  note: string;
}

export interface BasketAllocation {
  item_id: string;
  run_id?: string;
  title: string;
  sku?: string;
  shop_name?: string;
  qty: number;
  gross_cents: number;
  gross_text: string;
  discount_cents: number;
  discount_text: string;
  net_cents: number;
  net_text: string;
  shipping_cents: number;
  rebate_estimate_cents?: number;
  return_uncertain?: boolean;
  used_observed_quote?: boolean;
  channel_entry?: string;
  return_sim?: BasketReturnCheck;
}

export interface BasketGapHint {
  promo_name: string;
  need_more_cents: number;
  need_more_text: string;
  extra_save_cents: number;
  extra_save_text: string;
  message: string;
}

export interface BasketAppliedPromo {
  name: string;
  layer: string;
  discount_cents: number;
  discount_text: string;
  note?: string;
}

export interface BasketSubOrder {
  order_index: number;
  account_id: string;
  account_label: string;
  platform: string;
  membership?: string;
  health_warning?: string;
  gross_cents: number;
  gross_text: string;
  total_discount_cents: number;
  total_discount_text: string;
  subtotal_after_disc_cents: number;
  subtotal_after_disc_text: string;
  shipping_cents: number;
  shipping_text: string;
  pay_total_cents: number;
  pay_total_text: string;
  rebate_estimate_cents?: number;
  rebate_estimate_text?: string;
  self_purchase_risk?: boolean;
  used_observed_quote?: boolean;
  applied_promos: BasketAppliedPromo[];
  mutex_notes?: string[];
  gap_hints?: BasketGapHint[];
  allocations: BasketAllocation[];
}

export interface BasketPlan {
  key: 'cheapest' | 'single_account' | 'return_safe' | string;
  label: string;
  tagline: string;
  total_gross_cents: number;
  total_gross_text: string;
  total_discount_cents: number;
  total_discount_text: string;
  total_shipping_cents: number;
  total_shipping_text: string;
  total_pay_cents: number;
  total_pay_text: string;
  total_rebate_estimate_cents?: number;
  total_rebate_estimate_text?: string;
  delta_vs_cheapest_cents: number;
  delta_vs_cheapest_text?: string;
  savings_vs_direct_cents: number;
  savings_vs_direct_text?: string;
  worst_return_loss_cents: number;
  worst_return_loss_text?: string;
  forfeitable_voucher_count: number;
  account_count: number;
  order_count: number;
  orders: BasketSubOrder[];
  warnings?: string[];
}

export interface BasketOptimizeResult {
  summary: string;
  item_count: number;
  direct_baseline_cents: number;
  direct_baseline_text: string;
  best_pay_cents: number;
  best_pay_text: string;
  savings_vs_direct_cents: number;
  savings_vs_direct_text: string;
  exact_search: boolean;
  expired_vouchers_count?: number;
  rebate_disclaimer?: string;
  plans: BasketPlan[];
}

export interface AuditReport {
  verdict: Verdict;
  verdict_reason: string;
  buyer_note?: string;
  style_match_note?: string;
  profile_id: string;
  profile_display_name: string;
  category: string;
  category_label?: string;
  subcategory?: string;
  is_apparel?: boolean;
  fast_path_reason?: string;
  shop_name?: string;
  title: string;
  product_url?: string;
  platform?: string;
  color_or_sku?: string;
  channel_entry?: string;
  red_flags: Finding[];
  warnings: Finding[];
  passes: Finding[];
  missing_fields: string[];
  next_screenshot_hints?: string[];
  fail_closed_capped: boolean;
  unit_price?: UnitPriceInfo;
  key_specs?: SpecEntry[];
  domain_checks?: DomainCheck[];
  material_summary: {
    items: MaterialEntry[];
    standard_code?: string;
    down_type?: string;
    claimed_high_value?: MaterialClaimCheck[];
    fabric_weight_gsm?: number | null;
    fabric_weight_oz?: number | null;
    down_cluster_pct?: number | null;
    down_fill_weight_g?: number | null;
    upper_material?: string;
    sole_thickness_cm?: number | null;
    confidence: string;
    source_note?: string;
    evidence_slices?: number[];
  };
  size_advice: {
    recommended_size?: string;
    status: string;
    summary: string;
    unit: string;
    evaluated_rows?: EvaluatedSizeRow[];
    confidence?: string;
    evidence_slices?: number[];
  };
  pricing: PricingBreakdown;
  laundry_alerts: LaundryAlert[];
  return_check: {
    seven_day_return?: boolean | null;
    freight_insurance?: boolean | null;
    summary: string;
    notes?: string;
  };
  rule_checks_count: number;
}

export interface ProcessedSlice {
  index: number;
  filename: string;
  source_name: string;
  role?: ImageRole | string;
  width: number;
  height: number;
  y_start: number;
  y_end: number;
  sha256: string;
  size_bytes: number;
}

export interface StageEvent {
  stage: RunStatus;
  message: string;
  at: string;
  duration_ms?: number;
}

export interface AuditRun {
  id: string;
  account_quotes?: AccountQuote[];
  status: RunStatus;
  profile_id: string;
  profile_name: string;
  source: string;
  pinned: boolean;
  created_at: string;
  updated_at: string;
  duration_ms?: number;
  input: {
    snapshot_id?: string;
    title: string;
    url?: string;
    platform?: string;
    category_hint?: string;
    selected_sku?: string;
    quote_stage?: QuoteStage | string;
    channel_entry?: string;
    price_text?: string;
    promo_texts?: string[];
    attributes_text?: string;
    service_tags?: string[];
    user_note?: string;
  };
  image_stats: {
    input_count: number;
    decoded_count: number;
    skipped_tiny: number;
    skipped_dupes: number;
    skipped_avif?: number;
    skipped_invalid: number;
    output_slices: number;
    truncated_slices: number;
  };
  slices: ProcessedSlice[];
  extracted?: Record<string, unknown>;
  report?: AuditReport;
  member_reports?: Record<string, AuditReport>;
  stages: StageEvent[];
  provider_used?: string;
  model_used?: string;
  trace_ids?: string[];
  error?: string;
  error_hint?: string;
}

export interface TraceRecord {
  trace_id: string;
  run_id?: string;
  slot: string;
  provider_id: string;
  driver: string;
  wire?: string;
  model: string;
  reasoning_effort?: string;
  prompt_version: string;
  slice_count: number;
  duration_ms: number;
  input_tokens?: number;
  output_tokens?: number;
  cached_tokens?: number;
  status: string;
  error?: string;
  reasoning_preview?: string;
  output_preview?: string;
  created_at: string;
}

export interface BootstrapData {
  version: string;
  local_token: string;
  active_profile: ProfileMeta;
  slots: ModelSlots;
}

export interface DiscoverySourceStatus {
  id: string;
  name: string;
  platforms: string[];
  kind: 'browser_scan' | 'affiliate_api' | 'mcp' | string;
  configured: boolean;
  status_hint: string;
  env_vars?: string[];
  risk_warning?: string;
}

export interface DiscoveryChecklistItem {
  item: string;
  why: string;
  target?: string;
}

export interface DiscoverySearchLink {
  platform: string;
  label: string;
  url: string;
  copy_only?: boolean;
  hint?: string;
}

export interface DiscoveryQuery {
  query: string;
  angle: string;
  platforms: string[];
  filter_tip?: string;
  links?: DiscoverySearchLink[];
}

export interface DiscoveryPlan {
  intent_summary: string;
  category: string;
  category_label?: string;
  subcategory?: string;
  budget_min_yuan?: number | null;
  budget_max_yuan?: number | null;
  must_have: string[];
  avoid_keywords: string[];
  checklist: DiscoveryChecklistItem[];
  queries: DiscoveryQuery[];
}

export interface DiscoveryCandidate {
  id: string;
  source: string;
  platform: string;
  title: string;
  url?: string;
  image_url?: string;
  shop_name?: string;
  price_text?: string;
  price_cents: number;
  coupon_cents?: number;
  coupon_text?: string;
  net_estimate_cents?: number;
  net_estimate_text?: string;
  rebate_estimate_cents?: number;
  rebate_estimate_text?: string;
  self_purchase_risk?: boolean;
  sales_text?: string;
  tags?: string[];
  channel_entry?: string;
  account_id?: string;
  account_label?: string;
}

export interface DiscoveryRankedCandidate {
  candidate: DiscoveryCandidate;
  status: 'shortlist' | 'maybe' | 'filtered' | string;
  score: number;
  reasons: string[];
  risk_note?: string;
  matched_must?: string[];
  matched_avoid?: string[];
  ai_reranked?: boolean;
  linked_run_id?: string;
}

export interface DiscoverySession {
  id: string;
  prompt: string;
  profile_id: string;
  profile_name: string;
  platforms: string[];
  plan: DiscoveryPlan;
  provider_used?: string;
  model_used?: string;
  trace_ids?: string[];
  triage_summary?: string;
  candidates: DiscoveryCandidate[];
  ranked: DiscoveryRankedCandidate[];
  created_at: string;
  updated_at: string;
}

export interface DiscoverySourceRunReport {
  source_id: string;
  source_name: string;
  ok: boolean;
  count: number;
  latency_ms: number;
  error?: string;
}

export interface AuditCouponLookupResult {
  configured: boolean;
  matches: DiscoveryCandidate[];
  reports: DiscoverySourceRunReport[];
  hint?: string;
  note?: string;
}
