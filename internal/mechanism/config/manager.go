package config

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"gopkg.in/yaml.v3"
)

var (
	ErrNotFound     = errors.New("config item not found")
	ErrLastProfile  = errors.New("cannot delete the last remaining family profile")
	ErrValidation   = errors.New("config validation failed")
)

type ValidationFailedError struct {
	Errors []ValidationError `json:"errors"`
}

func (e ValidationFailedError) Error() string {
	parts := make([]string, len(e.Errors))
	for i, ve := range e.Errors {
		parts[i] = ve.Error()
	}
	return strings.Join(parts, "; ")
}

func (e ValidationFailedError) Unwrap() error { return ErrValidation }

// Manager owns thread-safe loading, schema validation, diff previews, and atomic writes for config/.
type Manager struct {
	mu          sync.RWMutex
	rootDir     string
	rules       GlobalRules
	rulesRaw    string
	models      ModelsConfig
	profiles    map[string]ProfileDocument
	accounts    map[string]AccountDocument
	templateRaw string
}

func NewManager(configDir string) (*Manager, error) {
	m := &Manager{
		rootDir:  configDir,
		profiles: make(map[string]ProfileDocument),
		accounts: make(map[string]AccountDocument),
	}
	if err := m.LoadAll(); err != nil {
		return nil, err
	}
	return m, nil
}

func (m *Manager) LoadAll() error {
	m.mu.Lock()
	defer m.mu.Unlock()

	rulesPath := filepath.Join(m.rootDir, "global_rules.yaml")
	rulesBytes, err := os.ReadFile(rulesPath)
	if err != nil {
		return fmt.Errorf("read global_rules.yaml: %w", err)
	}
	var rules GlobalRules
	if err := yaml.Unmarshal(rulesBytes, &rules); err != nil {
		return fmt.Errorf("parse global_rules.yaml: %w", err)
	}
	if errs := ValidateGlobalRules(&rules); len(errs) > 0 {
		return fmt.Errorf("invalid global_rules.yaml: %w", ValidationFailedError{Errors: errs})
	}

	modelsPath := filepath.Join(m.rootDir, "models.yaml")
	modelsBytes, err := os.ReadFile(modelsPath)
	if err != nil {
		return fmt.Errorf("read models.yaml: %w", err)
	}
	var models ModelsConfig
	if err := yaml.Unmarshal(modelsBytes, &models); err != nil {
		return fmt.Errorf("parse models.yaml: %w", err)
	}
	if errs := ValidateModelsConfig(&models); len(errs) > 0 {
		return fmt.Errorf("invalid models.yaml: %w", ValidationFailedError{Errors: errs})
	}

	profilesDir := filepath.Join(m.rootDir, "profiles")
	entries, err := os.ReadDir(profilesDir)
	if err != nil {
		return fmt.Errorf("read profiles dir: %w", err)
	}
	profiles := make(map[string]ProfileDocument)
	var templateRaw string
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if !strings.HasSuffix(name, ".yaml") && !strings.HasSuffix(name, ".yml") {
			continue
		}
		full := filepath.Join(profilesDir, name)
		data, err := os.ReadFile(full)
		if err != nil {
			return fmt.Errorf("read profile %s: %w", name, err)
		}
		if name == "_template.yaml" || strings.HasPrefix(name, "_") {
			if name == "_template.yaml" {
				templateRaw = string(data)
			}
			continue
		}
		id := strings.TrimSuffix(strings.TrimSuffix(name, ".yaml"), ".yml")
		var p Profile
		if err := yaml.Unmarshal(data, &p); err != nil {
			return fmt.Errorf("parse profile %s: %w", name, err)
		}
		if errs := ValidateProfile(&p, id); len(errs) > 0 {
			return fmt.Errorf("invalid profile %s: %w", name, ValidationFailedError{Errors: errs})
		}
		profiles[id] = ProfileDocument{Profile: p, RawYAML: string(data)}
	}
	if len(profiles) == 0 {
		return errors.New("no valid family profile found under config/profiles/")
	}

	// Ensure exactly one active profile in memory.
	hasActive := false
	for _, doc := range profiles {
		if doc.Profile.ProfileMeta.Active {
			hasActive = true
			break
		}
	}
	if !hasActive {
		firstID := sortedProfileIDs(profiles)[0]
		doc := profiles[firstID]
		doc.Profile.ProfileMeta.Active = true
		profiles[firstID] = doc
	}

	accounts, err := loadAccountsDir(m.rootDir)
	if err != nil {
		return err
	}

	m.rules = rules
	m.rulesRaw = string(rulesBytes)
	m.models = models
	m.profiles = profiles
	m.accounts = accounts
	m.templateRaw = templateRaw
	return nil
}

func (m *Manager) GlobalRules() (GlobalRules, string) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.rules, m.rulesRaw
}

func (m *Manager) SaveGlobalRules(rawYAML string) (GlobalRules, error) {
	var parsed GlobalRules
	if err := yaml.Unmarshal([]byte(rawYAML), &parsed); err != nil {
		return GlobalRules{}, ValidationFailedError{Errors: []ValidationError{{Field: "$", Message: "YAML 语法错误: " + err.Error()}}}
	}
	if errs := ValidateGlobalRules(&parsed); len(errs) > 0 {
		return GlobalRules{}, ValidationFailedError{Errors: errs}
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if err := atomicWriteFile(filepath.Join(m.rootDir, "global_rules.yaml"), []byte(normalizeNewline(rawYAML))); err != nil {
		return GlobalRules{}, err
	}
	m.rules = parsed
	m.rulesRaw = normalizeNewline(rawYAML)
	return parsed, nil
}

func (m *Manager) TemplateYAML() string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.templateRaw
}

func (m *Manager) ListProfiles() []ProfileDocument {
	m.mu.RLock()
	defer m.mu.RUnlock()
	ids := sortedProfileIDs(m.profiles)
	out := make([]ProfileDocument, 0, len(ids))
	for _, id := range ids {
		out = append(out, m.profiles[id])
	}
	return out
}

func (m *Manager) GetProfile(id string) (ProfileDocument, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	doc, ok := m.profiles[id]
	if !ok {
		return ProfileDocument{}, ErrNotFound
	}
	return doc, nil
}

func (m *Manager) ActiveProfile() ProfileDocument {
	m.mu.RLock()
	defer m.mu.RUnlock()
	for _, id := range sortedProfileIDs(m.profiles) {
		if m.profiles[id].Profile.ProfileMeta.Active {
			return m.profiles[id]
		}
	}
	return m.profiles[sortedProfileIDs(m.profiles)[0]]
}

func (m *Manager) SetActiveProfile(targetID string) (ProfileDocument, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.profiles[targetID]; !ok {
		return ProfileDocument{}, ErrNotFound
	}
	for id, doc := range m.profiles {
		want := id == targetID
		if doc.Profile.ProfileMeta.Active == want {
			continue
		}
		updatedRaw, err := rewriteActiveFlag(doc.RawYAML, want)
		if err != nil {
			doc.Profile.ProfileMeta.Active = want
			b, merr := yaml.Marshal(&doc.Profile)
			if merr != nil {
				return ProfileDocument{}, merr
			}
			updatedRaw = string(b)
		}
		path := filepath.Join(m.rootDir, "profiles", id+".yaml")
		if err := atomicWriteFile(path, []byte(normalizeNewline(updatedRaw))); err != nil {
			return ProfileDocument{}, err
		}
		doc.Profile.ProfileMeta.Active = want
		doc.RawYAML = normalizeNewline(updatedRaw)
		m.profiles[id] = doc
	}
	return m.profiles[targetID], nil
}

type ProfileDiffPreview struct {
	ProfileID string            `json:"profile_id"`
	IsNew     bool              `json:"is_new"`
	Valid     bool              `json:"valid"`
	Errors    []ValidationError `json:"errors,omitempty"`
	Profile   *Profile          `json:"profile,omitempty"`
	RawYAML   string            `json:"raw_yaml"`
	Diff      DiffResult        `json:"diff"`
}

func (m *Manager) PreviewProfileDiff(targetID, rawYAML string) ProfileDiffPreview {
	normalized := normalizeNewline(rawYAML)
	var parsed Profile
	if err := yaml.Unmarshal([]byte(normalized), &parsed); err != nil {
		return ProfileDiffPreview{
			ProfileID: targetID,
			Valid:     false,
			Errors:    []ValidationError{{Field: "$", Message: "YAML 语法错误: " + err.Error()}},
			RawYAML:   normalized,
		}
	}
	if targetID == "" {
		targetID = strings.TrimSpace(parsed.ProfileMeta.ID)
	}
	errs := ValidateProfile(&parsed, targetID)

	m.mu.RLock()
	existing, exists := m.profiles[targetID]
	m.mu.RUnlock()

	oldLabel := fmt.Sprintf("a/config/profiles/%s.yaml (新建)", targetID)
	oldText := ""
	if exists {
		oldLabel = fmt.Sprintf("a/config/profiles/%s.yaml", targetID)
		oldText = existing.RawYAML
	}
	newLabel := fmt.Sprintf("b/config/profiles/%s.yaml", targetID)
	diff := UnifiedDiff(oldLabel, newLabel, oldText, normalized)

	return ProfileDiffPreview{
		ProfileID: targetID,
		IsNew:     !exists,
		Valid:     len(errs) == 0,
		Errors:    errs,
		Profile:   &parsed,
		RawYAML:   normalized,
		Diff:      diff,
	}
}

func (m *Manager) SaveProfile(targetID, rawYAML string) (ProfileDocument, error) {
	if err := ValidateProfileID(targetID); err != nil {
		return ProfileDocument{}, ValidationFailedError{Errors: []ValidationError{err.(ValidationError)}}
	}
	normalized := normalizeNewline(rawYAML)
	var parsed Profile
	if err := yaml.Unmarshal([]byte(normalized), &parsed); err != nil {
		return ProfileDocument{}, ValidationFailedError{Errors: []ValidationError{{Field: "$", Message: "YAML 语法错误: " + err.Error()}}}
	}
	if errs := ValidateProfile(&parsed, targetID); len(errs) > 0 {
		return ProfileDocument{}, ValidationFailedError{Errors: errs}
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	path := filepath.Join(m.rootDir, "profiles", targetID+".yaml")
	if err := atomicWriteFile(path, []byte(normalized)); err != nil {
		return ProfileDocument{}, err
	}
	doc := ProfileDocument{Profile: parsed, RawYAML: normalized}
	m.profiles[targetID] = doc

	// If saved profile is marked active, deactivate others for linearizability.
	if parsed.ProfileMeta.Active {
		for id, other := range m.profiles {
			if id == targetID || !other.Profile.ProfileMeta.Active {
				continue
			}
			raw, err := rewriteActiveFlag(other.RawYAML, false)
			if err == nil {
				_ = atomicWriteFile(filepath.Join(m.rootDir, "profiles", id+".yaml"), []byte(normalizeNewline(raw)))
				other.RawYAML = normalizeNewline(raw)
			}
			other.Profile.ProfileMeta.Active = false
			m.profiles[id] = other
		}
	}
	return doc, nil
}

func (m *Manager) DeleteProfile(targetID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	doc, ok := m.profiles[targetID]
	if !ok {
		return ErrNotFound
	}
	if len(m.profiles) <= 1 {
		return ErrLastProfile
	}
	path := filepath.Join(m.rootDir, "profiles", targetID+".yaml")
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	delete(m.profiles, targetID)
	if doc.Profile.ProfileMeta.Active {
		nextID := sortedProfileIDs(m.profiles)[0]
		next := m.profiles[nextID]
		next.Profile.ProfileMeta.Active = true
		if raw, err := rewriteActiveFlag(next.RawYAML, true); err == nil {
			_ = atomicWriteFile(filepath.Join(m.rootDir, "profiles", nextID+".yaml"), []byte(normalizeNewline(raw)))
			next.RawYAML = normalizeNewline(raw)
		}
		m.profiles[nextID] = next
	}
	return nil
}

func (m *Manager) ModelsConfig() ModelsConfig {
	m.mu.RLock()
	defer m.mu.RUnlock()
	cp := m.models
	cp.Providers = make(map[string]ProviderConfig, len(m.models.Providers))
	for k, v := range m.models.Providers {
		cp.Providers[k] = v
	}
	return cp
}

func (m *Manager) ResolveProvider(id string) (ResolvedProvider, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	p, ok := m.models.Providers[id]
	if !ok {
		return ResolvedProvider{}, fmt.Errorf("%w: provider %q", ErrNotFound, id)
	}
	return p.Resolve(id), nil
}

func (m *Manager) PublicModelsView() ModelsPublicView {
	m.mu.RLock()
	defer m.mu.RUnlock()

	ids := make([]string, 0, len(m.models.Providers))
	for id := range m.models.Providers {
		ids = append(ids, id)
	}
	sort.Strings(ids)

	views := make([]ProviderPublicView, 0, len(ids))
	for _, id := range ids {
		p := m.models.Providers[id]
		res := p.Resolve(id)
		avail, hint := providerAvailability(res)
		views = append(views, ProviderPublicView{
			ID:                 id,
			DisplayName:        p.DisplayName,
			Driver:             p.Driver,
			Wire:               p.Wire,
			EffectiveBaseURL:   res.BaseURL,
			BaseURLEnv:         p.BaseURLEnv,
			APIKeyEnv:          p.APIKeyEnv,
			HasAPIKey:          res.APIKey != "",
			EffectiveModel:     res.Model,
			ModelEnv:           p.ModelEnv,
			Binary:             p.Binary,
			CLIProfile:         p.CLIProfile,
			SupportsVision:     p.SupportsVision,
			SupportsJSONSchema: p.SupportsJSONSchema,
			MaxTokens:          p.MaxTokens,
			ReasoningEffort:    p.ReasoningEffort,
			TimeoutSeconds:     p.TimeoutSeconds,
			Note:               p.Note,
			Available:          avail,
			StatusHint:         hint,
		})
	}
	return ModelsPublicView{
		Slots:     m.models.Slots,
		Providers: views,
	}
}

func (m *Manager) UpdateSlots(slots ModelSlots) (ModelsPublicView, error) {
	m.mu.Lock()
	candidate := m.models
	candidate.Slots = slots
	if errs := ValidateModelsConfig(&candidate); len(errs) > 0 {
		m.mu.Unlock()
		return ModelsPublicView{}, ValidationFailedError{Errors: errs}
	}
	b, err := yaml.Marshal(&candidate)
	if err != nil {
		m.mu.Unlock()
		return ModelsPublicView{}, err
	}
	if err := atomicWriteFile(filepath.Join(m.rootDir, "models.yaml"), b); err != nil {
		m.mu.Unlock()
		return ModelsPublicView{}, err
	}
	m.models = candidate
	m.mu.Unlock()
	return m.PublicModelsView(), nil
}

type ProviderPatch struct {
	Wire               *string `json:"wire,omitempty"`
	BaseURL            *string `json:"base_url,omitempty"`
	Model              *string `json:"model,omitempty"`
	CLIProfile         *string `json:"cli_profile,omitempty"`
	ReasoningEffort    *string `json:"reasoning_effort,omitempty"`
	MaxTokens          *int    `json:"max_tokens,omitempty"`
	TimeoutSeconds     *int    `json:"timeout_seconds,omitempty"`
	SupportsVision     *bool   `json:"supports_vision,omitempty"`
	SupportsJSONSchema *bool   `json:"supports_json_schema,omitempty"`
}

func (m *Manager) UpdateProvider(id string, patch ProviderPatch) (ModelsPublicView, error) {
	m.mu.Lock()
	existing, ok := m.models.Providers[id]
	if !ok {
		m.mu.Unlock()
		return ModelsPublicView{}, ErrNotFound
	}
	updated := existing
	if patch.Wire != nil {
		updated.Wire = strings.TrimSpace(*patch.Wire)
	}
	if patch.BaseURL != nil {
		updated.BaseURL = strings.TrimSpace(*patch.BaseURL)
	}
	if patch.Model != nil {
		updated.Model = strings.TrimSpace(*patch.Model)
	}
	if patch.CLIProfile != nil {
		updated.CLIProfile = strings.TrimSpace(*patch.CLIProfile)
	}
	if patch.ReasoningEffort != nil {
		updated.ReasoningEffort = strings.TrimSpace(*patch.ReasoningEffort)
	}
	if patch.MaxTokens != nil && *patch.MaxTokens > 0 {
		updated.MaxTokens = *patch.MaxTokens
	}
	if patch.TimeoutSeconds != nil && *patch.TimeoutSeconds > 0 {
		updated.TimeoutSeconds = *patch.TimeoutSeconds
	}
	if patch.SupportsVision != nil {
		updated.SupportsVision = *patch.SupportsVision
	}
	if patch.SupportsJSONSchema != nil {
		updated.SupportsJSONSchema = *patch.SupportsJSONSchema
	}

	candidate := m.models
	candidate.Providers = make(map[string]ProviderConfig, len(m.models.Providers))
	for k, v := range m.models.Providers {
		candidate.Providers[k] = v
	}
	candidate.Providers[id] = updated

	if errs := ValidateModelsConfig(&candidate); len(errs) > 0 {
		m.mu.Unlock()
		return ModelsPublicView{}, ValidationFailedError{Errors: errs}
	}
	b, err := yaml.Marshal(&candidate)
	if err != nil {
		m.mu.Unlock()
		return ModelsPublicView{}, err
	}
	if err := atomicWriteFile(filepath.Join(m.rootDir, "models.yaml"), b); err != nil {
		m.mu.Unlock()
		return ModelsPublicView{}, err
	}
	m.models = candidate
	m.mu.Unlock()
	return m.PublicModelsView(), nil
}

func providerAvailability(res ResolvedProvider) (bool, string) {
	switch res.Config.Driver {
	case "mock":
		return true, "随时可用（离线零费用）"
	case "openai_compat":
		if res.BaseURL == "" {
			return false, "未配置 Base URL"
		}
		if res.Model == "" {
			return false, "未配置模型名"
		}
		isLocal := strings.Contains(res.BaseURL, "127.0.0.1") || strings.Contains(res.BaseURL, "localhost")
		if res.APIKey == "" && !isLocal {
			return false, fmt.Sprintf("请在 .env 设置 %s", res.Config.APIKeyEnv)
		}
		return true, "凭证与端点已就绪"
	case "cli_agy", "cli_codex":
		bin := res.Config.Binary
		if bin == "" {
			bin = strings.TrimPrefix(res.Config.Driver, "cli_")
		}
		found, err := exec.LookPath(bin)
		if err != nil {
			return false, fmt.Sprintf("PATH 未找到 %s", bin)
		}
		return true, fmt.Sprintf("已检测到 %s", filepath.Base(found))
	default:
		return false, "未知驱动"
	}
}

func rewriteActiveFlag(rawYAML string, active bool) (string, error) {
	var root yaml.Node
	if err := yaml.Unmarshal([]byte(rawYAML), &root); err != nil {
		return "", err
	}
	if len(root.Content) == 0 {
		return rawYAML, nil
	}
	doc := root.Content[0]
	for i := 0; i+1 < len(doc.Content); i += 2 {
		if doc.Content[i].Value != "profile_meta" {
			continue
		}
		meta := doc.Content[i+1]
		for j := 0; j+1 < len(meta.Content); j += 2 {
			if meta.Content[j].Value == "active" {
				if active {
					meta.Content[j+1].Value = "true"
				} else {
					meta.Content[j+1].Value = "false"
				}
				meta.Content[j+1].Tag = "!!bool"
				var out strings.Builder
				enc := yaml.NewEncoder(&out)
				enc.SetIndent(2)
				if err := enc.Encode(&root); err != nil {
					return "", err
				}
				_ = enc.Close()
				return out.String(), nil
			}
		}
	}
	return "", errors.New("profile_meta.active key not found")
}

func atomicWriteFile(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".buylens-tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	// On Windows os.Rename replaces existing files since Go 1.5 (MoveFileEx MOVEFILE_REPLACE_EXISTING).
	if err := os.Rename(tmpName, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func sortedProfileIDs(m map[string]ProfileDocument) []string {
	ids := make([]string, 0, len(m))
	for id := range m {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool {
		if ids[i] == "me" {
			return true
		}
		if ids[j] == "me" {
			return false
		}
		if ids[i] == "household" {
			return true
		}
		if ids[j] == "household" {
			return false
		}
		return ids[i] < ids[j]
	})
	return ids
}

func normalizeNewline(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	if s != "" && !strings.HasSuffix(s, "\n") {
		s += "\n"
	}
	return s
}
