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

export interface AuditReport {
  verdict: Verdict;
  verdict_reason: string;
  buyer_note?: string;
  style_match_note?: string;
  profile_id: string;
  profile_display_name: string;
  category: string;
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
