package config

import (
	"fmt"
	"regexp"
	"strings"
)

var profileIDPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)

// ValidationError describes a structured schema issue in YAML configs.
type ValidationError struct {
	Field   string `json:"field"`
	Message string `json:"message"`
}

func (e ValidationError) Error() string {
	return fmt.Sprintf("%s: %s", e.Field, e.Message)
}

func ValidateProfileID(id string) error {
	id = strings.TrimSpace(id)
	if id == "" {
		return ValidationError{Field: "profile_meta.id", Message: "档案 ID 不能为空"}
	}
	if strings.HasPrefix(id, "_") || id == "template" {
		return ValidationError{Field: "profile_meta.id", Message: "档案 ID 不能以下划线开头或使用保留名 template"}
	}
	if !profileIDPattern.MatchString(id) {
		return ValidationError{Field: "profile_meta.id", Message: "档案 ID 仅允许小写字母、数字、下划线或连字符（1-32 位）"}
	}
	return nil
}

func ValidateProfile(p *Profile, expectedID string) []ValidationError {
	var errs []ValidationError
	if p == nil {
		return []ValidationError{{Field: "$", Message: "档案内容为空"}}
	}
	if err := ValidateProfileID(p.ProfileMeta.ID); err != nil {
		errs = append(errs, err.(ValidationError))
	}
	if expectedID != "" && p.ProfileMeta.ID != expectedID {
		errs = append(errs, ValidationError{
			Field:   "profile_meta.id",
			Message: fmt.Sprintf("profile_meta.id (%q) 必须与目标文件名 ID (%q) 一致", p.ProfileMeta.ID, expectedID),
		})
	}
	if strings.TrimSpace(p.ProfileMeta.DisplayName) == "" {
		errs = append(errs, ValidationError{Field: "profile_meta.display_name", Message: "成员显示名称不能为空"})
	}
	if p.Demographics.HeightCM != 0 && (p.Demographics.HeightCM < 40 || p.Demographics.HeightCM > 250) {
		errs = append(errs, ValidationError{Field: "demographics.height_cm", Message: "身高需在 40–250 cm 之间"})
	}
	if p.Demographics.WeightKG != 0 && (p.Demographics.WeightKG < 2 || p.Demographics.WeightKG > 300) {
		errs = append(errs, ValidationError{Field: "demographics.weight_kg", Message: "体重需在 2–300 kg 之间"})
	}

	for cat, fields := range p.CategoryConstraints {
		for key, val := range fields {
			if key == "pure_cotton_only" || key == "no_laces" {
				if _, ok := val.(bool); !ok {
					errs = append(errs, ValidationError{Field: fmt.Sprintf("category_constraints.%s.%s", cat, key), Message: "请用开关选择是否需要这一条件"})
				}
			}
			if strings.HasSuffix(key, "_range") {
				r := asRange(val)
				if !r.Set {
					errs = append(errs, ValidationError{
						Field:   fmt.Sprintf("category_constraints.%s.%s", cat, key),
						Message: "区间字段必须为长度为 2 的数字数组 [min, max]",
					})
					continue
				}
				if r.Min < 0 || r.Max < 0 || r.Min > r.Max {
					errs = append(errs, ValidationError{
						Field:   fmt.Sprintf("category_constraints.%s.%s", cat, key),
						Message: fmt.Sprintf("区间 [%.2f, %.2f] 非法：要求 0 <= min <= max", r.Min, r.Max),
					})
				}
			}
		}
	}

	if pants, ok := p.PantsRule(); ok && pants.ThighWidthMinHard != nil {
		if *pants.ThighWidthMinHard <= 0 {
			errs = append(errs, ValidationError{Field: "category_constraints.pants.thigh_width_min_hard", Message: "大腿围硬死线必须大于 0"})
		} else if pants.ThighWidthRange.Set && *pants.ThighWidthMinHard > pants.ThighWidthRange.Max {
			errs = append(errs, ValidationError{Field: "category_constraints.pants.thigh_width_min_hard", Message: "大腿围硬死线不能高于理想区间上限"})
		}
	}
	if tops, ok := p.TopsRule(); ok && tops.WeightGSMMin != nil && *tops.WeightGSMMin < 0 {
		errs = append(errs, ValidationError{Field: "category_constraints.tops_midlayer.weight_gsm_min", Message: "最低克重不能为负数"})
	}
	return errs
}

func ValidateGlobalRules(r *GlobalRules) []ValidationError {
	var errs []ValidationError
	if r == nil {
		return []ValidationError{{Field: "$", Message: "全局规则为空"}}
	}
	if r.ConceptAddition.MinPct < 0 || r.ConceptAddition.MinPct > 100 {
		errs = append(errs, ValidationError{Field: "concept_addition.min_pct", Message: "概念性添加阈值需在 0–100 之间"})
	}
	if r.ConceptAddition.Severity != "reject" && r.ConceptAddition.Severity != "warn" {
		errs = append(errs, ValidationError{Field: "concept_addition.severity", Message: "severity 仅支持 reject 或 warn"})
	}
	for i, m := range r.HighValueMaterials {
		prefix := fmt.Sprintf("high_value_materials[%d]", i)
		if strings.TrimSpace(m.ID) == "" || strings.TrimSpace(m.DisplayName) == "" {
			errs = append(errs, ValidationError{Field: prefix, Message: "材质 id 与 display_name 不能为空"})
		}
		if len(m.TitleKeywords) == 0 || len(m.CompositionAliases) == 0 {
			errs = append(errs, ValidationError{Field: prefix, Message: "title_keywords 与 composition_aliases 至少包含 1 项"})
		}
		if m.MinPct < 0 || m.MinPct > 100 {
			errs = append(errs, ValidationError{Field: prefix + ".min_pct", Message: "min_pct 需在 0–100 之间"})
		}
	}
	if r.DownRules.MinClusterPct < 0 || r.DownRules.MinClusterPct > 100 {
		errs = append(errs, ValidationError{Field: "down_rules.min_cluster_pct", Message: "羽绒绒子含量门槛需在 0–100 之间"})
	}
	if r.FailClosed.MinConfidenceForPass != "" &&
		r.FailClosed.MinConfidenceForPass != "high" &&
		r.FailClosed.MinConfidenceForPass != "medium" {
		errs = append(errs, ValidationError{Field: "fail_closed.min_confidence_for_pass", Message: "仅支持 high 或 medium"})
	}
	return errs
}

func ValidateModelsConfig(m *ModelsConfig) []ValidationError {
	var errs []ValidationError
	if m == nil {
		return []ValidationError{{Field: "$", Message: "模型配置为空"}}
	}
	if len(m.Providers) == 0 {
		return []ValidationError{{Field: "providers", Message: "至少需要配置一个 Provider"}}
	}

	checkSlot := func(slotName, providerID string, requireVision bool) {
		p, ok := m.Providers[providerID]
		if !ok {
			errs = append(errs, ValidationError{
				Field:   "slots." + slotName,
				Message: fmt.Sprintf("引用的 Provider %q 不存在", providerID),
			})
			return
		}
		if requireVision && !p.SupportsVision {
			errs = append(errs, ValidationError{
				Field:   "slots." + slotName,
				Message: fmt.Sprintf("Provider %q (%s) 不支持视觉输入，不能绑定到 vision_extract 槽位", providerID, p.DisplayName),
			})
		}
	}
	checkSlot("vision_extract", m.Slots.VisionExtract, true)
	checkSlot("text_audit", m.Slots.TextAudit, false)
	checkSlot("profile_edit", m.Slots.ProfileEdit, false)

	for id, p := range m.Providers {
		switch p.Driver {
		case "openai_compat":
			if p.Wire != "" && p.Wire != "chat_completions" && p.Wire != "responses" && p.Wire != "anthropic_messages" {
				errs = append(errs, ValidationError{
					Field:   fmt.Sprintf("providers.%s.wire", id),
					Message: "wire 仅支持 chat_completions | responses | anthropic_messages",
				})
			}
		case "cli_agy", "cli_codex", "mock":
		default:
			errs = append(errs, ValidationError{
				Field:   fmt.Sprintf("providers.%s.driver", id),
				Message: fmt.Sprintf("未知 driver %q", p.Driver),
			})
		}
		// Never allow accidental retired DeepSeek aliases on official api.deepseek.com.
		if strings.Contains(strings.ToLower(p.BaseURL), "api.deepseek.com") &&
			(p.Model == "deepseek-chat" || p.Model == "deepseek-reasoner") {
			errs = append(errs, ValidationError{
				Field:   fmt.Sprintf("providers.%s.model", id),
				Message: fmt.Sprintf("模型 %q 已于 2026-07-24 下线，请改用 deepseek-flash 或 deepseek-v4-pro", p.Model),
			})
		}
	}
	return errs
}
