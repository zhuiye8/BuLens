package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"

	"buylens/internal/mechanism/config"
	"buylens/internal/mechanism/engine"
)

type evalCase struct {
	ID                       string                  `json:"id"`
	Description              string                  `json:"description"`
	ProfileID                string                  `json:"profile_id"`
	InlineProfile            *config.Profile         `json:"inline_profile,omitempty"`
	Extracted                engine.ExtractedProduct `json:"extracted"`
	ExpectedVerdict          engine.Verdict          `json:"expected_verdict"`
	ExpectedDirectNetCents   *int64                  `json:"expected_direct_net_cents,omitempty"`
	ExpectedBundleNetCents   *int64                  `json:"expected_bundle_net_cents,omitempty"`
	ExpectedBundleApplicable  *bool                   `json:"expected_bundle_applicable,omitempty"`
	ExpectedTheoreticalHidden *bool                   `json:"expected_theoretical_hidden,omitempty"`
	ExpectedRecommendedSize   *string                 `json:"expected_recommended_size,omitempty"`
	ExpectedFailClosed        *bool                   `json:"expected_fail_closed,omitempty"`
	ExpectNoQualitativePct    bool                    `json:"expect_no_qualitative_pct,omitempty"`
	ExpectNextHint            bool                    `json:"expect_next_hint,omitempty"`
	MustHaveCodes            []string                `json:"must_have_codes,omitempty"`
	MustNotHaveCodes         []string                `json:"must_not_have_codes,omitempty"`
	MustHaveLaundryContains  []string                `json:"must_have_laundry_contains,omitempty"`
}

func runEval(args []string) int {
	fs := flag.NewFlagSet("eval", flag.ExitOnError)
	configDir := fs.String("config", "config", "Config directory")
	evalDir := fs.String("dir", "evals", "Directory containing golden anchor JSON fixtures")
	minCases := fs.Int("min-cases", 25, "Minimum required anchor cases (guards against vacuously true runs)")
	_ = fs.Parse(args)

	cfgMgr, err := config.NewManager(*configDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "FAIL load config: %v\n", err)
		return 1
	}
	rules, _ := cfgMgr.GlobalRules()

	files, err := filepath.Glob(filepath.Join(*evalDir, "*.json"))
	if err != nil {
		fmt.Fprintf(os.Stderr, "FAIL glob evals: %v\n", err)
		return 1
	}
	sort.Strings(files)

	// Anti-vacuously-true guard (Playbook §4.2 D): NEVER pass on empty or truncated eval sets.
	if len(files) == 0 {
		fmt.Fprintf(os.Stderr, "FAIL vacuously true guard: no golden anchor JSON files found in %s\n", *evalDir)
		return 1
	}

	var cases []evalCase
	for _, f := range files {
		b, rerr := os.ReadFile(f)
		if rerr != nil {
			fmt.Fprintf(os.Stderr, "FAIL read %s: %v\n", f, rerr)
			return 1
		}
		trimmed := strings.TrimSpace(string(b))
		if strings.HasPrefix(trimmed, "[") {
			var batch []evalCase
			if uerr := json.Unmarshal(b, &batch); uerr != nil {
				fmt.Fprintf(os.Stderr, "FAIL parse %s: %v\n", f, uerr)
				return 1
			}
			cases = append(cases, batch...)
		} else {
			var single evalCase
			if uerr := json.Unmarshal(b, &single); uerr != nil {
				fmt.Fprintf(os.Stderr, "FAIL parse %s: %v\n", f, uerr)
				return 1
			}
			cases = append(cases, single)
		}
	}

	if len(cases) == 0 || len(cases) < *minCases {
		fmt.Fprintf(os.Stderr, "FAIL vacuously true guard: loaded %d cases, require >= %d\n", len(cases), *minCases)
		return 1
	}

	passed := 0
	failed := 0
	for _, tc := range cases {
		var profile config.Profile
		if tc.InlineProfile != nil {
			profile = *tc.InlineProfile
		} else {
			pid := tc.ProfileID
			if pid == "" {
				pid = "me"
			}
			doc, perr := cfgMgr.GetProfile(pid)
			if perr != nil {
				fmt.Printf("[FAIL] %-28s profile %q not found\n", tc.ID, pid)
				failed++
				continue
			}
			profile = doc.Profile
		}

		rep := engine.Evaluate(tc.Extracted, rules, profile)
		var errs []string
		if rep.Verdict != tc.ExpectedVerdict {
			errs = append(errs, fmt.Sprintf("verdict=%s want %s (reason=%s)", rep.Verdict, tc.ExpectedVerdict, rep.VerdictReason))
		}
		if tc.ExpectedDirectNetCents != nil && rep.Pricing.DirectNetPriceCents != *tc.ExpectedDirectNetCents {
			errs = append(errs, fmt.Sprintf("direct_cents=%d want %d", rep.Pricing.DirectNetPriceCents, *tc.ExpectedDirectNetCents))
		}
		if tc.ExpectedBundleNetCents != nil && rep.Pricing.BundleNetPriceCents != *tc.ExpectedBundleNetCents {
			errs = append(errs, fmt.Sprintf("bundle_cents=%d want %d", rep.Pricing.BundleNetPriceCents, *tc.ExpectedBundleNetCents))
		}
		if tc.ExpectedBundleApplicable != nil && rep.Pricing.BundleApplicable != *tc.ExpectedBundleApplicable {
			errs = append(errs, fmt.Sprintf("bundle_applicable=%v want %v", rep.Pricing.BundleApplicable, *tc.ExpectedBundleApplicable))
		}
		if tc.ExpectedTheoreticalHidden != nil && rep.Pricing.TheoreticalBundleHidden != *tc.ExpectedTheoreticalHidden {
			errs = append(errs, fmt.Sprintf("theoretical_hidden=%v want %v", rep.Pricing.TheoreticalBundleHidden, *tc.ExpectedTheoreticalHidden))
		}
		if tc.ExpectNoQualitativePct {
			for _, cl := range rep.MaterialSummary.ClaimedHighValue {
				if cl.PartEvaluated == "upper" && cl.ActualPct != nil {
					errs = append(errs, fmt.Sprintf("qualitative upper material fabricated ActualPct=%.1f", *cl.ActualPct))
				}
			}
		}
		if tc.ExpectNextHint && len(rep.NextScreenshotHints) == 0 {
			errs = append(errs, "expected non-empty next_screenshot_hints")
		}
		if tc.ExpectedRecommendedSize != nil && rep.SizeAdvice.RecommendedSize != *tc.ExpectedRecommendedSize {
			errs = append(errs, fmt.Sprintf("recommended_size=%q want %q", rep.SizeAdvice.RecommendedSize, *tc.ExpectedRecommendedSize))
		}
		if tc.ExpectedFailClosed != nil && rep.FailClosedCapped != *tc.ExpectedFailClosed {
			errs = append(errs, fmt.Sprintf("fail_closed=%v want %v", rep.FailClosedCapped, *tc.ExpectedFailClosed))
		}

		allCodes := collectCodes(rep)
		for _, want := range tc.MustHaveCodes {
			if !slices.Contains(allCodes, want) {
				errs = append(errs, fmt.Sprintf("missing code %q (got %v)", want, allCodes))
			}
		}
		for _, forbid := range tc.MustNotHaveCodes {
			if slices.Contains(allCodes, forbid) {
				errs = append(errs, fmt.Sprintf("forbidden code %q present", forbid))
			}
		}
		for _, sub := range tc.MustHaveLaundryContains {
			found := false
			for _, la := range rep.LaundryAlerts {
				if strings.Contains(la.Title+la.Detail, sub) {
					found = true
					break
				}
			}
			if !found {
				errs = append(errs, fmt.Sprintf("missing laundry alert containing %q", sub))
			}
		}

		if len(errs) == 0 {
			passed++
			fmt.Printf("[PASS] %-28s verdict=%-6s direct=%-8s bundle=%-8s size=%-4s %s\n",
				tc.ID, rep.Verdict, rep.Pricing.DirectNetPriceText, rep.Pricing.BundleNetPriceText,
				dashEmpty(rep.SizeAdvice.RecommendedSize), tc.Description)
		} else {
			failed++
			fmt.Printf("[FAIL] %-28s %s\n", tc.ID, strings.Join(errs, " | "))
		}
	}

	fmt.Printf("\nEval summary: %d/%d passed (%d failed)\n", passed, len(cases), failed)
	if failed > 0 {
		return 1
	}
	return 0
}

func collectCodes(rep engine.AuditReport) []string {
	var out []string
	for _, f := range rep.RedFlags {
		out = append(out, f.Code)
	}
	for _, f := range rep.Warnings {
		out = append(out, f.Code)
	}
	for _, f := range rep.Passes {
		out = append(out, f.Code)
	}
	return out
}

func dashEmpty(s string) string {
	if s == "" {
		return "-"
	}
	return s
}
