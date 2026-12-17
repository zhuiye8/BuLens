<p align="center">
  <img src="./assets/curato-logo.jpg" width="96" height="96" alt="拾度 · Curato Logo" />
</p>

# 拾度 · Curato（BuyLens v2）

**拾度 · Curato** 是一个本地优先、低 Token、可解放双手的个人电商买手 MCP Server（适用于 **Antigravity、Goose、DSH v0.3、Claude Code** 等任意支持标准 MCP 的宿主）。

> 「拾」为严选、「度」为尺度与分寸 —— 既替你分毫必究地算清真实到手价与多单凑券，也替你守住尺码、成分与正版底线。

核心设计理念：**把能写死的算价、凑单、审品、账本与前置剪枝全部做成 0 Token 确定性 TypeScript 代码；只把最值的视觉/审美判断留给宿主大模型。**

## 核心能力

- **8 个精简 MCP 工具 + 1 个内置 MCP App 交互工作台（`ui://buylens/workbench.html`）**：
  - `browser_status`：检查本机「购物专用 Chrome」（`127.0.0.1:9333`）连接、标签页与步数预算。
  - `browser_sync_account`：一键同步淘宝/天猫（88VIP 95折、阶梯消费券、购物车）与京东（JD PLUS、京豆、百分比/满减东券及叠加规则）至本地 SQLite。
  - `browser_search_funnel`：1 页抓列表 + 本地 0 Token 剪枝（预算、关键词黑名单、店铺 `T1–T4` 信任分级），进详情页前先淘汰 70% 劣质店。
  - `browser_inspect_item`：在硬步数熔断保护下慢速深挖决赛详情页（SKU 实价、货号、授权标、参数表、本地证据截图），**代码级禁止结算与付款**，遇登录/滑块自动返回 `NEED_HUMAN` 暂停。
  - `shopping_profile`：读写固定字母序、防炸 Prompt Caching 的 `data/profile.yaml`（身材/鞋码/已有衣柜/洗护习惯/品类硬红线）。
  - `audit_candidate`：0 Token 正版风险分级（`T1–T4` + <58% 官旗价仿货拦截）、`<15%` 概念添加拦截、平铺尺码校对与 **Fail-Closed 封顶**（缺成分或尺码表绝不判 `PASS`）。
  - `compare_ledger`：基于 Node 原生 `node:sqlite` 的跨店横评账本，支持在 MCP App 中并排查看证据卡。
  - `solve_checkout_plan`：严格整数分（`cents`）5 层叠加精算、**多单最优拆单分配**、**JD PLUS 互斥自动择优（95折 vs 超级补贴 / 折扣券 vs 跨店满减）**、首单礼金双口径校验、凑单差额提示、刚需凑单池建议与单件退货分摊试算，并在 MCP App 内支持勾选 0 Token 实时重算。

## 目录结构

```text
BuyLens/
├── packages/
│   ├── core/          # 0 Token 确定性内核（整数分算价、多券拆单、T1-T4与Fail-Closed审校、YAML档案、node:sqlite账本）
│   ├── browser-cdp/   # playwright-core 本机回环 CDP 控制器、防风控自动暂停、硬步数熔断、禁结算黑名单、淘宝/京东提取器
│   ├── mcp-app/       # 单文件交互面板（Vite + vite-plugin-singlefile + @modelcontextprotocol/ext-apps）
│   └── mcp-server/    # 唯一 Stdio MCP 入口（托管 8 工具 + 2 app-only 工具 + ui://buylens/workbench.html）
├── scripts/
│   └── launch-shopping-chrome.ps1  # 一键启动独立持久化配置目录的购物专用 Chrome（仅绑定 127.0.0.1:9333）
├── evals/             # Vitest 黄金回归与安全红线测试集
├── examples/          # 脱敏个人档案示例
└── .agents/skills/shopping-pilot/SKILL.md  # 5步低Token漏斗、动态寻券与视觉对比 SOP
```

## 快速开始（Windows / Node >= 22.5）

```powershell
# 1. 安装依赖并全量构建（core -> browser-cdp -> mcp-app -> mcp-server）
pnpm install
pnpm build

# 2. 运行类型检查与全部测试（黄金算价 + 安全红线 + MCP Stdio 端到端冒烟）
pnpm typecheck
pnpm test

# 3. 启动「购物专用 Chrome」（独立 profile，扫码登录淘宝/京东一次后长期保活）
powershell -ExecutionPolicy Bypass -File scripts/launch-shopping-chrome.ps1
```

## 接入 MCP 客户端（Antigravity / Goose / DSH v0.3）

在你的 `mcp_config.json` 中加入：

```json
{
  "mcpServers": {
    "buylens-shopping": {
      "command": "node",
      "args": ["c:/Files/work/BuyLens/packages/mcp-server/dist/index.js"],
      "env": {
        "BUYLENS_DATA_DIR": "c:/Files/work/BuyLens/data",
        "BUYLENS_CDP_URL": "http://127.0.0.1:9333"
      }
    }
  }
}
```
