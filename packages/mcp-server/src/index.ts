#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ProfileStore, ShoppingLedger } from "@buylens/core";
import { ShoppingCdpClient } from "@buylens/browser-cdp";
import { WORKBENCH_APP_URI } from "./helpers.js";
import { registerAppTools } from "./tools/app.js";
import { registerBrowserTools } from "./tools/browser.js";
import { registerShoppingTools } from "./tools/shopping.js";

const DATA_DIR = path.resolve(
  process.env.BUYLENS_DATA_DIR || path.join(process.cwd(), "data"),
);
const LEDGER_DB_PATH = path.join(DATA_DIR, "ledger.db");
const EVIDENCE_DIR = path.join(DATA_DIR, "evidence");

const WORKBENCH_HTML_PATH = path.resolve(
  process.env.BUYLENS_APP_HTML ||
    path.join(import.meta.dirname, "../assets/workbench.html"),
);

// D3=A: neutral all-category seed by default (existing data/profiles/me.yaml untouched)
const profileStore = new ProfileStore(DATA_DIR);
const ledger = new ShoppingLedger(LEDGER_DB_PATH);
const cdp = new ShoppingCdpClient(process.env.BUYLENS_CDP_URL || "http://127.0.0.1:9333");

const server = new McpServer({
  name: "buylens-shopping",
  version: "2.1.0",
});

const DISABLE_APP_TOOLS =
  process.env.CURATO_DISABLE_APP_TOOLS === "1" ||
  process.env.CURATO_DISABLE_APP_TOOLS?.toLowerCase() === "true";

// UI Resource for MCP Apps (Antigravity & Goose compatible SEP-1865)
if (!DISABLE_APP_TOOLS) {
  server.registerResource(
    "拾度 · Curato 买手工作台",
    WORKBENCH_APP_URI,
    {
      title: "拾度 · Curato",
      description: "多成员长期偏好档案、全品类购物任务与调研简报、跨店证据横评卡与 0-Token 凑单拆单面板",
      mimeType: "text/html;profile=mcp-app",
      _meta: {
        ui: { prefersBorder: false },
      },
    },
    async () => {
      const html = fs.existsSync(WORKBENCH_HTML_PATH)
        ? fs.readFileSync(WORKBENCH_HTML_PATH, "utf-8")
        : "<!doctype html><html><body><p>BuyLens Workbench UI not built yet. Run pnpm --filter @buylens/mcp-app build.</p></body></html>";
      return {
        contents: [
          {
            uri: WORKBENCH_APP_URI,
            mimeType: "text/html;profile=mcp-app",
            text: html,
          },
        ],
      };
    },
  );
}

// Register 8 model-visible tools (+ 8 app-only tools unless disabled for non-MCP-App hosts like DSH)
registerBrowserTools({ server, ledger, cdp, evidenceDir: EVIDENCE_DIR });
registerShoppingTools({ server, profileStore, ledger, cdp });
if (!DISABLE_APP_TOOLS) {
  registerAppTools({ server, profileStore, ledger, cdp });
}

let shuttingDown = false;
async function shutdown(exitCode: number | null): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      cdp.dispose().catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 2000);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    try {
      ledger.close();
    } catch {
      // ignore if already closed
    }
    if (exitCode !== null) {
      process.exit(exitCode);
    }
  }
}

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  transport.onclose = () => {
    void shutdown(0);
  };
  await server.connect(transport);
  console.error(
    `[buylens-mcp v2.1.0] Stdio server connected (dataDir=${DATA_DIR}, cdp=${cdp.cdpUrl})`,
  );
}

process.on("SIGINT", () => {
  void shutdown(0);
});
process.on("SIGTERM", () => {
  void shutdown(0);
});

main().catch((err) => {
  console.error("[buylens-mcp] Fatal startup error:", err);
  void shutdown(1);
});
