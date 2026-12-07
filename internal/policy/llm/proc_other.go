//go:build !windows

package llm

import (
	"bytes"
	"context"
	"os/exec"
	"strings"
	"syscall"
)

func runCommandTree(ctx context.Context, binPath string, args []string, stdinText string) (string, string, error) {
	cmd := exec.CommandContext(ctx, binPath, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if stdinText != "" {
		cmd.Stdin = strings.NewReader(stdinText)
	}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	err := cmd.Run()
	if ctx.Err() != nil {
		return stdout.String(), stderr.String(), ctx.Err()
	}
	return stdout.String(), stderr.String(), err
}
