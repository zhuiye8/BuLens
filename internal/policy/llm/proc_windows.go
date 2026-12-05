//go:build windows

package llm

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"strconv"
	"strings"
)

// runCommandTree launches binary directly with argv slice (never shell-concatenated).
// For Windows npm shims (*.cmd / *.ps1 like codex / claude), prefers the sibling *.ps1
// executed via powershell.exe -File so inline JSON arguments (like --json-schema) are not
// mangled by cmd.exe quoting rules.
// On context cancellation or timeout, runs `taskkill /T /F /PID <pid>` to eliminate child process trees.
func runCommandTree(ctx context.Context, binPath string, args []string, stdinText string) (string, string, error) {
	var cmd *exec.Cmd
	lower := strings.ToLower(binPath)
	if strings.HasSuffix(lower, ".cmd") {
		ps1 := binPath[:len(binPath)-4] + ".ps1"
		if _, err := os.Stat(ps1); err == nil {
			binPath = ps1
			lower = strings.ToLower(ps1)
		}
	}
	switch {
	case strings.HasSuffix(lower, ".ps1"):
		psArgs := make([]string, 0, len(args)+5)
		psArgs = append(psArgs, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", binPath)
		psArgs = append(psArgs, args...)
		cmd = exec.Command("powershell.exe", psArgs...)
	default:
		cmd = exec.Command(binPath, args...)
	}

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if stdinText != "" {
		cmd.Stdin = strings.NewReader(stdinText)
	}

	if err := cmd.Start(); err != nil {
		return "", "", err
	}

	done := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			if cmd.Process != nil {
				_ = exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(cmd.Process.Pid)).Run()
			}
		case <-done:
		}
	}()

	err := cmd.Wait()
	close(done)
	if ctx.Err() != nil {
		return stdout.String(), stderr.String(), ctx.Err()
	}
	return stdout.String(), stderr.String(), err
}
