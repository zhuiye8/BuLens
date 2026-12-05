package config_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"buylens/internal/mechanism/config"
)

func TestManagerCRUDAndValidation(t *testing.T) {
	tmp := t.TempDir()
	copyConfigDir(t, "../../../config", tmp)

	mgr, err := config.NewManager(tmp)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	profiles := mgr.ListProfiles()
	if len(profiles) == 0 {
		t.Fatal("expected at least 1 default profile")
	}
	if mgr.ActiveProfile().Profile.ProfileMeta.ID != "me" {
		t.Fatalf("expected default active profile me, got %s", mgr.ActiveProfile().Profile.ProfileMeta.ID)
	}

	// Reject deleting last remaining profile.
	if err := mgr.DeleteProfile("me"); err == nil {
		t.Fatal("expected error deleting last remaining profile")
	}

	// Reject invalid path-traversal profile ID.
	if err := config.ValidateProfileID("../evil"); err == nil {
		t.Fatal("expected path traversal profile ID rejection")
	}

	// Create dad profile via preview diff + atomic save.
	dadYAML := `profile_meta:
  id: "dad"
  display_name: "老爸"
  active: false
demographics:
  description: "55岁男性"
  height_cm: 170
  weight_kg: 78
  body_type: "肚子偏大"
laundry_habits:
  washing: "只能机洗"
  drying: "自然晾干"
style_constraints:
  existing_items: []
  target_vibe: "宽松舒适"
  preferred_colors: ["藏青"]
category_constraints:
  pants:
    thigh_width_cm_range: [32.0, 36.0]
`
	preview := mgr.PreviewProfileDiff("dad", dadYAML)
	if !preview.Valid || !preview.IsNew || !preview.Diff.Changed || preview.Diff.Added == 0 {
		t.Fatalf("unexpected preview: %+v", preview)
	}
	if _, err := mgr.SaveProfile("dad", dadYAML); err != nil {
		t.Fatalf("SaveProfile dad: %v", err)
	}

	// Switch active profile linearizably.
	if _, err := mgr.SetActiveProfile("dad"); err != nil {
		t.Fatalf("SetActiveProfile dad: %v", err)
	}
	if mgr.ActiveProfile().Profile.ProfileMeta.ID != "dad" {
		t.Fatalf("expected active profile dad, got %s", mgr.ActiveProfile().Profile.ProfileMeta.ID)
	}

	// Reject binding text-only provider to vision_extract slot.
	slots := mgr.ModelsConfig().Slots
	slots.VisionExtract = "deepseek_v4_pro"
	if _, err := mgr.UpdateSlots(slots); err == nil {
		t.Fatal("expected validation failure when assigning text-only deepseek_v4_pro to vision_extract")
	}

	// Reject retired DeepSeek legacy alias on official api.deepseek.com.
	legacy := "deepseek-chat"
	if _, err := mgr.UpdateProvider("deepseek_flash", config.ProviderPatch{Model: &legacy}); err == nil {
		t.Fatal("expected validation failure for retired deepseek-chat alias on api.deepseek.com")
	}

	// Reject invalid range [max < min].
	badYAML := strings.ReplaceAll(dadYAML, "[32.0, 36.0]", "[38.0, 32.0]")
	badPreview := mgr.PreviewProfileDiff("dad", badYAML)
	if badPreview.Valid || len(badPreview.Errors) == 0 {
		t.Fatal("expected invalid range error")
	}
}

func copyConfigDir(t *testing.T, src, dst string) {
	t.Helper()
	err := filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(src, path)
		target := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		b, rerr := os.ReadFile(path)
		if rerr != nil {
			return rerr
		}
		return os.WriteFile(target, b, 0o644)
	})
	if err != nil {
		t.Fatalf("copyConfigDir: %v", err)
	}
}
