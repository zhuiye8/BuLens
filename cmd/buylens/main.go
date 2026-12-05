package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"buylens/internal/api"
	"buylens/internal/mechanism/config"
	"buylens/internal/mechanism/jobs"
	"buylens/internal/mechanism/store"
	"buylens/internal/policy/llm"
)

func main() {
	_ = config.LoadDotEnv(".env")

	subcmd := "serve"
	args := os.Args[1:]
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		subcmd = args[0]
		args = args[1:]
	}

	switch subcmd {
	case "serve":
		runServe(args)
	case "eval":
		os.Exit(runEval(args))
	case "check-models":
		os.Exit(runCheckModels(args))
	case "version", "-v", "--version":
		fmt.Printf("buylens %s\n", api.AppVersion)
	default:
		fmt.Fprintf(os.Stderr, "Usage: buylens [serve|eval|check-models|version]\n")
		os.Exit(2)
	}
}

func runServe(args []string) {
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	defaultAddr := strings.TrimSpace(os.Getenv("BUYLENS_ADDR"))
	if defaultAddr == "" {
		defaultAddr = "127.0.0.1:7788"
	}
	addr := fs.String("addr", defaultAddr, "HTTP listen address (keep loopback 127.0.0.1 for safety)")
	configDir := fs.String("config", "config", "Config directory containing global_rules.yaml, models.yaml, profiles/")
	dataDir := fs.String("data", "data", "Runtime directory for runs, evidence slices, traces.jsonl")
	_ = fs.Parse(args)

	host, _, err := net.SplitHostPort(*addr)
	if err == nil && host != "127.0.0.1" && host != "localhost" && host != "::1" {
		log.Printf("[WARN] 监听地址 %s 非本机回环地址；因支持调用本地 CLI harness，强烈建议使用 127.0.0.1:7788", *addr)
	}

	cfgMgr, err := config.NewManager(*configDir)
	if err != nil {
		log.Fatalf("加载配置失败: %v", err)
	}
	st, err := store.New(*dataDir)
	if err != nil {
		log.Fatalf("初始化本地存储失败: %v", err)
	}
	localToken, err := st.EnsureLocalToken(os.Getenv("BUYLENS_LOCAL_TOKEN"))
	if err != nil {
		log.Fatalf("生成本地安全令牌失败: %v", err)
	}
	jm := jobs.NewManager(st, 4*time.Minute)
	rtr := llm.NewRouter(cfgMgr, st)
	srv := api.NewServer(cfgMgr, st, jm, rtr, localToken, loadWebFS())

	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	active := cfgMgr.ActiveProfile()
	slots := cfgMgr.ModelsConfig().Slots
	log.Printf("BuyLens %s listening on http://%s", api.AppVersion, *addr)
	log.Printf("Active profile: %s (%s) | Slots: vision=%s text=%s profile=%s",
		active.Profile.ProfileMeta.DisplayName, active.Profile.ProfileMeta.ID,
		slots.VisionExtract, slots.TextAudit, slots.ProfileEdit)
	log.Printf("Local token stored in %s (copy from Web UI Settings into Chrome/Edge extension)", filepath.Join(*dataDir, ".local_token"))

	errCh := make(chan error, 1)
	go func() {
		if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			errCh <- err
		}
		close(errCh)
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)

	select {
	case sig := <-sigCh:
		log.Printf("收到信号 %s，正在优雅关闭…", sig)
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(ctx)
	case err := <-errCh:
		if err != nil {
			log.Fatalf("服务启动失败: %v", err)
		}
	}
}

func runCheckModels(args []string) int {
	fs := flag.NewFlagSet("check-models", flag.ExitOnError)
	configDir := fs.String("config", "config", "Config directory")
	dataDir := fs.String("data", "data", "Runtime data directory")
	ping := fs.Bool("ping", false, "Actively ping each configured provider")
	_ = fs.Parse(args)

	cfgMgr, err := config.NewManager(*configDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "ERROR: %v\n", err)
		return 1
	}
	st, err := store.New(*dataDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "ERROR: %v\n", err)
		return 1
	}
	rtr := llm.NewRouter(cfgMgr, st)
	view := cfgMgr.PublicModelsView()

	fmt.Printf("Slots: vision_extract=%s | text_audit=%s | profile_edit=%s\n\n",
		view.Slots.VisionExtract, view.Slots.TextAudit, view.Slots.ProfileEdit)
	for _, p := range view.Providers {
		mark := "READY"
		if !p.Available {
			mark = "WAIT "
		}
		vis := "text  "
		if p.SupportsVision {
			vis = "vision"
		}
		fmt.Printf("[%s] %-24s driver=%-13s %s model=%-22s %s\n",
			mark, p.ID, p.Driver, vis, p.EffectiveModel, p.StatusHint)
		if *ping && p.Available && p.Driver != "mock" {
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			res, _ := rtr.PingProvider(ctx, p.ID)
			cancel()
			fmt.Printf("        ping ok=%v (%d ms): %s\n", res.OK, res.LatencyMS, res.Message)
		}
	}
	return 0
}
