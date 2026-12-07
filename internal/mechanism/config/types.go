package config

import (
	"fmt"
	"os"
	"strings"
)

// GlobalRules defines anti-trick logic shared across all family members.
type GlobalRules struct {
	Version            int                 `yaml:"version" json:"version"`
	ConceptAddition    ConceptAdditionRule `yaml:"concept_addition" json:"concept_addition"`
	HighValueMaterials []HighValueMaterial `yaml:"high_value_materials" json:"high_value_materials"`
	DownRules          DownRules           `yaml:"down_rules" json:"down_rules"`
	ReturnPolicy       ReturnPolicyRule    `yaml:"return_policy" json:"return_policy"`
	PricingLogic       PricingLogicRule    `yaml:"pricing_logic" json:"pricing_logic"`
	FailClosed         FailClosedRule      `yaml:"fail_closed" json:"fail_closed"`
	GlobalRedFlags     []string            `yaml:"global_red_flags" json:"global_red_flags"`
}

type ConceptAdditionRule struct {
	MinPct       float64 `yaml:"min_pct" json:"min_pct"`
	Severity     string  `yaml:"severity" json:"severity"` // "reject" | "warn"
	NoteTemplate string  `yaml:"note_template" json:"note_template"`
}

type HighValueMaterial struct {
	ID                 string   `yaml:"id" json:"id"`
	DisplayName        string   `yaml:"display_name" json:"display_name"`
	MinPct             float64  `yaml:"min_pct" json:"min_pct"`
	TitleKeywords      []string `yaml:"title_keywords" json:"title_keywords"`
	CompositionAliases []string `yaml:"composition_aliases" json:"composition_aliases"`
	NoTumbleDry        bool     `yaml:"no_tumble_dry" json:"no_tumble_dry"`
	CareNote           string   `yaml:"care_note" json:"care_note"`
}

type DownRules struct {
	MinClusterPct              float64 `yaml:"min_cluster_pct" json:"min_cluster_pct"`
	RequireFillWeightTitleDown bool    `yaml:"require_fill_weight_when_title_down" json:"require_fill_weight_when_title_down"`
}

type ReturnPolicyRule struct {
	RequireSevenDayReturn          bool   `yaml:"require_seven_day_return" json:"require_seven_day_return"`
	RequireFreightInsurance        bool   `yaml:"require_freight_insurance" json:"require_freight_insurance"`
	MissingSevenDaySeverity        string `yaml:"missing_seven_day_severity" json:"missing_seven_day_severity"`
	MissingFreightInsuranceSev     string `yaml:"missing_freight_insurance_severity" json:"missing_freight_insurance_severity"`
}

type PricingLogicRule struct {
	AllowSplitReturnCalc   bool     `yaml:"allow_split_return_calc" json:"allow_split_return_calc"`
	WarnWhenPromoUncertain bool     `yaml:"warn_when_promo_uncertain" json:"warn_when_promo_uncertain"`
	Notes                  []string `yaml:"notes" json:"notes"`
}

type FailClosedRule struct {
	RequireCompositionForPass bool     `yaml:"require_composition_for_pass" json:"require_composition_for_pass"`
	RequireSizeChartCats      []string `yaml:"require_size_chart_categories" json:"require_size_chart_categories"`
	MinConfidenceForPass      string   `yaml:"min_confidence_for_pass" json:"min_confidence_for_pass"` // "high" | "medium"
}

// Profile defines one family member's (or household scene's) preferences and category constraints.
type Profile struct {
	ProfileMeta         ProfileMeta               `yaml:"profile_meta" json:"profile_meta"`
	Demographics        Demographics              `yaml:"demographics" json:"demographics"`
	LaundryHabits       LaundryHabits             `yaml:"laundry_habits" json:"laundry_habits"`
	StyleConstraints    StyleConstraints          `yaml:"style_constraints" json:"style_constraints"`
	HouseholdNotes      []string                  `yaml:"household_notes,omitempty" json:"household_notes,omitempty"`
	CategoryConstraints map[string]map[string]any `yaml:"category_constraints" json:"category_constraints"`
}

type ProfileMeta struct {
	ID          string `yaml:"id" json:"id"`
	DisplayName string `yaml:"display_name" json:"display_name"`
	Active      bool   `yaml:"active" json:"active"`
	Kind        string `yaml:"kind,omitempty" json:"kind,omitempty"` // member | household | scene
}

type Demographics struct {
	Description string  `yaml:"description" json:"description"`
	HeightCM    float64 `yaml:"height_cm" json:"height_cm"`
	WeightKG    float64 `yaml:"weight_kg" json:"weight_kg"`
	BodyType    string  `yaml:"body_type" json:"body_type"`
}

type LaundryHabits struct {
	Washing         string `yaml:"washing" json:"washing"`
	Drying          string `yaml:"drying" json:"drying"`
	UsesDryer       *bool  `yaml:"uses_dryer,omitempty" json:"uses_dryer,omitempty"`
	MachineWashOnly *bool  `yaml:"machine_wash_only,omitempty" json:"machine_wash_only,omitempty"`
}

// EffectiveUsesDryer falls back to scanning the drying prose when uses_dryer is omitted.
func (l LaundryHabits) EffectiveUsesDryer() bool {
	if l.UsesDryer != nil {
		return *l.UsesDryer
	}
	return strings.Contains(l.Drying, "烘干")
}

// EffectiveMachineWashOnly falls back to scanning the washing prose when omitted.
func (l LaundryHabits) EffectiveMachineWashOnly() bool {
	if l.MachineWashOnly != nil {
		return *l.MachineWashOnly
	}
	return strings.Contains(l.Washing, "全部洗衣机") || strings.Contains(l.Washing, "只能机洗")
}

type StyleConstraints struct {
	ExistingItems   []string `yaml:"existing_items" json:"existing_items"`
	TargetVibe      string   `yaml:"target_vibe" json:"target_vibe"`
	PreferredColors []string `yaml:"preferred_colors" json:"preferred_colors"`
	AvoidColors     []string `yaml:"avoid_colors,omitempty" json:"avoid_colors,omitempty"`
}

// Range represents a numeric [min, max] constraint.
type Range struct {
	Min float64 `json:"min"`
	Max float64 `json:"max"`
	Set bool    `json:"set"`
}

type PantsRule struct {
	Fit               string
	ThighWidthRange   Range
	ThighWidthMinHard *float64
	LegOpeningRange   Range
	LengthRange       Range
	WaistRange        Range
	FabricRule        string
}

type TopsRule struct {
	Style           string
	WeightGSMMin    *float64
	LengthRange     Range
	ChestWidthRange Range
	FabricRule      string
}

type ShoesRule struct {
	Style              string
	UpperMaterialAllow []string
	UpperMaterialBan   []string
	SoleThicknessRange Range
	FootLengthMM       *float64
	ExtraNotes         string
}

func (p Profile) PantsRule() (PantsRule, bool) {
	raw, ok := p.CategoryConstraints["pants"]
	if !ok || len(raw) == 0 {
		return PantsRule{}, false
	}
	return PantsRule{
		Fit:               asString(raw["fit"]),
		ThighWidthRange:   asRange(raw["thigh_width_cm_range"]),
		ThighWidthMinHard: asFloatPtr(raw["thigh_width_min_hard"]),
		LegOpeningRange:   asRange(raw["leg_opening_cm_range"]),
		LengthRange:       asRange(raw["length_cm_range"]),
		WaistRange:        asRange(raw["waist_cm_range"]),
		FabricRule:        asString(raw["fabric_rule"]),
	}, true
}

func (p Profile) TopsRule() (TopsRule, bool) {
	raw, ok := p.CategoryConstraints["tops_midlayer"]
	if !ok || len(raw) == 0 {
		return TopsRule{}, false
	}
	return TopsRule{
		Style:           asString(raw["style"]),
		WeightGSMMin:    asFloatPtr(raw["weight_gsm_min"]),
		LengthRange:     asRange(raw["length_cm_range"]),
		ChestWidthRange: asRange(raw["chest_width_cm_range"]),
		FabricRule:      asString(raw["fabric_rule"]),
	}, true
}

func (p Profile) ShoesRule() (ShoesRule, bool) {
	raw, ok := p.CategoryConstraints["shoes"]
	if !ok || len(raw) == 0 {
		return ShoesRule{}, false
	}
	return ShoesRule{
		Style:              asString(raw["style"]),
		UpperMaterialAllow: asStringSlice(raw["upper_material_allow"]),
		UpperMaterialBan:   asStringSlice(raw["upper_material_ban"]),
		SoleThicknessRange: asRange(raw["sole_thickness_cm_range"]),
		FootLengthMM:       asFloatPtr(raw["foot_length_mm"]),
		ExtraNotes:         asString(raw["extra_notes"]),
	}, true
}

// ProfileDocument wraps parsed Profile alongside its raw YAML source.
type ProfileDocument struct {
	Profile Profile `json:"profile"`
	RawYAML string  `json:"raw_yaml"`
}

// ModelsConfig configures role-based LLM routing and providers (secrets stay in .env).
type ModelsConfig struct {
	Version   int                       `yaml:"version" json:"version"`
	Slots     ModelSlots                `yaml:"slots" json:"slots"`
	Providers map[string]ProviderConfig `yaml:"providers" json:"providers"`
}

type ModelSlots struct {
	VisionExtract string `yaml:"vision_extract" json:"vision_extract"`
	TextAudit     string `yaml:"text_audit" json:"text_audit"`
	ProfileEdit   string `yaml:"profile_edit" json:"profile_edit"`
}

type ProviderConfig struct {
	DisplayName        string   `yaml:"display_name" json:"display_name"`
	Driver             string   `yaml:"driver" json:"driver"` // openai_compat | cli_agy | cli_codex | mock
	Wire               string   `yaml:"wire,omitempty" json:"wire,omitempty"` // chat_completions | responses | anthropic_messages
	BaseURL            string   `yaml:"base_url,omitempty" json:"base_url,omitempty"`
	BaseURLEnv         string   `yaml:"base_url_env,omitempty" json:"base_url_env,omitempty"`
	APIKeyEnv          string   `yaml:"api_key_env,omitempty" json:"api_key_env,omitempty"`
	Model              string   `yaml:"model,omitempty" json:"model,omitempty"`
	ModelEnv           string   `yaml:"model_env,omitempty" json:"model_env,omitempty"`
	Binary             string   `yaml:"binary,omitempty" json:"binary,omitempty"`
	CLIProfile         string   `yaml:"cli_profile,omitempty" json:"cli_profile,omitempty"`
	SupportsVision     bool     `yaml:"supports_vision" json:"supports_vision"`
	SupportsJSONSchema bool     `yaml:"supports_json_schema" json:"supports_json_schema"`
	MaxTokens          int      `yaml:"max_tokens,omitempty" json:"max_tokens,omitempty"`
	ReasoningEffort    string   `yaml:"reasoning_effort,omitempty" json:"reasoning_effort,omitempty"`
	Temperature        *float64 `yaml:"temperature,omitempty" json:"temperature,omitempty"`
	TimeoutSeconds     int      `yaml:"timeout_seconds,omitempty" json:"timeout_seconds,omitempty"`
	Note               string   `yaml:"note,omitempty" json:"note,omitempty"`
}

// ResolvedProvider resolves runtime env overrides without exposing APIKey in JSON tags.
type ResolvedProvider struct {
	ID      string
	Config  ProviderConfig
	BaseURL string
	APIKey  string `json:"-"`
	Model   string
}

func (p ProviderConfig) Resolve(id string) ResolvedProvider {
	baseURL := strings.TrimSpace(p.BaseURL)
	if p.BaseURLEnv != "" {
		if v := strings.TrimSpace(os.Getenv(p.BaseURLEnv)); v != "" {
			baseURL = v
		}
	}
	baseURL = strings.TrimRight(baseURL, "/")

	model := strings.TrimSpace(p.Model)
	if p.ModelEnv != "" {
		if v := strings.TrimSpace(os.Getenv(p.ModelEnv)); v != "" {
			model = v
		}
	}

	var apiKey string
	if p.APIKeyEnv != "" {
		apiKey = strings.TrimSpace(os.Getenv(p.APIKeyEnv))
	}
	return ResolvedProvider{
		ID:      id,
		Config:  p,
		BaseURL: baseURL,
		APIKey:  apiKey,
		Model:   model,
	}
}

// ProviderPublicView is safe to return over HTTP (never contains raw API keys).
type ProviderPublicView struct {
	ID                 string   `json:"id"`
	DisplayName        string   `json:"display_name"`
	Driver             string   `json:"driver"`
	Wire               string   `json:"wire,omitempty"`
	EffectiveBaseURL   string   `json:"effective_base_url,omitempty"`
	BaseURLEnv         string   `json:"base_url_env,omitempty"`
	APIKeyEnv          string   `json:"api_key_env,omitempty"`
	HasAPIKey          bool     `json:"has_api_key"`
	EffectiveModel     string   `json:"effective_model,omitempty"`
	ModelEnv           string   `json:"model_env,omitempty"`
	Binary             string   `json:"binary,omitempty"`
	CLIProfile         string   `json:"cli_profile,omitempty"`
	SupportsVision     bool     `json:"supports_vision"`
	SupportsJSONSchema bool     `json:"supports_json_schema"`
	MaxTokens          int      `json:"max_tokens,omitempty"`
	ReasoningEffort    string   `json:"reasoning_effort,omitempty"`
	TimeoutSeconds     int      `json:"timeout_seconds,omitempty"`
	Note               string   `json:"note,omitempty"`
	Available          bool     `json:"available"`
	StatusHint         string   `json:"status_hint,omitempty"`
}

type ModelsPublicView struct {
	Slots     ModelSlots           `json:"slots"`
	Providers []ProviderPublicView `json:"providers"`
}

func asString(v any) string {
	if v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return strings.TrimSpace(s)
	}
	return strings.TrimSpace(fmt.Sprint(v))
}

func asFloat(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case float32:
		return float64(n), true
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	case uint64:
		return float64(n), true
	default:
		return 0, false
	}
}

func asFloatPtr(v any) *float64 {
	if f, ok := asFloat(v); ok {
		return &f
	}
	return nil
}

func asRange(v any) Range {
	arr, ok := v.([]any)
	if !ok || len(arr) != 2 {
		return Range{}
	}
	minV, ok1 := asFloat(arr[0])
	maxV, ok2 := asFloat(arr[1])
	if !ok1 || !ok2 {
		return Range{}
	}
	return Range{Min: minV, Max: maxV, Set: true}
}

func asStringSlice(v any) []string {
	arr, ok := v.([]any)
	if !ok {
		if ss, ok2 := v.([]string); ok2 {
			return ss
		}
		return nil
	}
	out := make([]string, 0, len(arr))
	for _, item := range arr {
		s := asString(item)
		if s != "" {
			out = append(out, s)
		}
	}
	return out
}
