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

	// Reject deleting last remaining profile (delete non-me default profiles in temp dir first).
	for _, doc := range mgr.ListProfiles() {
		if doc.Profile.ProfileMeta.ID != "me" {
			if err := mgr.DeleteProfile(doc.Profile.ProfileMeta.ID); err != nil {
				t.Fatalf("DeleteProfile %s: %v", doc.Profile.ProfileMeta.ID, err)
			}
		}
	}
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

	// Zero-credential buyer accounts loaded & strictly block secrets/cookies.
	if len(mgr.ListAccounts()) < 3 {
		t.Fatalf("expected >= 3 starter buyer accounts, got %d", len(mgr.ListAccounts()))
	}
	cookieYAML := `id: "bad_acc"
label: "测试号"
platform: "taobao"
membership: "none"
cookie: "secret_session=123"
`
	if prev := mgr.PreviewAccountDiff("bad_acc", cookieYAML); prev.Valid {
		t.Fatal("expected cookie field to be rejected in buyer account wallet")
	}
	if _, err := mgr.SaveAccount("bad_acc", cookieYAML); err == nil {
		t.Fatal("expected SaveAccount to reject cookie field")
	}
	secretValYAML := `id: "bad_acc2"
label: "测试号"
platform: "jd"
membership: "jd_plus"
notes: "pt_key=AAJ_fake_token_value"
`
	if _, err := mgr.SaveAccount("bad_acc2", secretValYAML); err == nil {
		t.Fatal("expected SaveAccount to reject pt_key value")
	}

	momYAML := `id: "mom_taobao"
label: "老妈淘宝"
owner: "mom"
platform: "taobao"
membership: "none"
health_note: "fresh_white"
has_return_freight: true
balances:
  coin_max_discount_cents: 800
  red_packet_cents: 500
vouchers:
  - id: "v_new"
    name: "首单礼金满50减10"
    layer: "platform_after_discount"
    min_spend_cents: 5000
    discount_cents: 1000
    expires_at: "2027-01-01"
    enabled: true
`
	prev := mgr.PreviewAccountDiff("mom_taobao", momYAML)
	if !prev.Valid || !prev.IsNew || !prev.Diff.Changed {
		t.Fatalf("expected valid new account preview, got %+v", prev)
	}
	if _, err := mgr.SaveAccount("mom_taobao", momYAML); err != nil {
		t.Fatalf("SaveAccount mom_taobao: %v", err)
	}
	if err := mgr.DeleteAccount("mom_taobao"); err != nil {
		t.Fatalf("DeleteAccount mom_taobao: %v", err)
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
