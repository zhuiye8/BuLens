package config

import (
	"fmt"
	"strings"
)

type DiffResult struct {
	Unified string `json:"unified"`
	Added   int    `json:"added"`
	Removed int    `json:"removed"`
	Changed bool   `json:"changed"`
}

// UnifiedDiff computes a clean line-level unified diff between oldText and newText using LCS.
func UnifiedDiff(oldLabel, newLabel, oldText, newText string) DiffResult {
	oldLines := splitLines(oldText)
	newLines := splitLines(newText)

	m, n := len(oldLines), len(newLines)
	dp := make([][]int, m+1)
	for i := range dp {
		dp[i] = make([]int, n+1)
	}
	for i := m - 1; i >= 0; i-- {
		for j := n - 1; j >= 0; j-- {
			if oldLines[i] == newLines[j] {
				dp[i][j] = dp[i+1][j+1] + 1
			} else if dp[i+1][j] >= dp[i][j+1] {
				dp[i][j] = dp[i+1][j]
			} else {
				dp[i][j] = dp[i][j+1]
			}
		}
	}

	var b strings.Builder
	fmt.Fprintf(&b, "--- %s\n+++ %s\n", oldLabel, newLabel)

	i, j := 0, 0
	added, removed := 0, 0
	for i < m || j < n {
		switch {
		case i < m && j < n && oldLines[i] == newLines[j]:
			b.WriteString(" ")
			b.WriteString(oldLines[i])
			b.WriteByte('\n')
			i++
			j++
		case j < n && (i == m || dp[i][j+1] >= dp[i+1][j]):
			b.WriteString("+")
			b.WriteString(newLines[j])
			b.WriteByte('\n')
			added++
			j++
		default:
			b.WriteString("-")
			b.WriteString(oldLines[i])
			b.WriteByte('\n')
			removed++
			i++
		}
	}

	return DiffResult{
		Unified: b.String(),
		Added:   added,
		Removed: removed,
		Changed: added > 0 || removed > 0,
	}
}

func splitLines(s string) []string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	if s == "" {
		return nil
	}
	s = strings.TrimSuffix(s, "\n")
	if s == "" {
		return nil
	}
	return strings.Split(s, "\n")
}
