<p align="center">
  <img src="./assets/curato-logo.jpg" width="96" height="96" alt="拾度 · Curato Logo" />
</p>

# 拾度 · Curato（BuyLens v2.1）

**拾度 · Curato** 是一个本地优先、低 Token、全品类、可解放双手的个人电商买手 MCP Server（适用于 **Antigravity、Goose、DSH v0.3、Claude Code** 等任意支持标准 MCP 的宿主）。

> 「拾」为严选、「度」为尺度与分寸 —— 既替你分毫必究地算清真实到手价、统一单价与多单凑券，也替你守住规格、成分与正版底线。

核心设计理念：**把能写死的算价、凑单、审品、反软文校验、三层记忆账本与前置剪枝全部做成 0 Token 确定性 TypeScript 代码；只把最值的视觉/审美判断留给宿主大模型。**

## 核心能力

- **三层记忆架构（L1 / L2 / L3）与严格写入边界**：
  - **L1 长期成员档案（`data/profiles/<id>.yaml`）**：多成员、无易变时间戳的字母序防炸 Cache YAML（通用选品原则、信任品牌、`globalRules`、全品类规则及可选身材/衣柜/洗护字段）；模型写入一律走**待审批提案（`propose_update` -> `app_resolve_proposal` 人工点击确认写入）**，默认禁止模型静默篡改 YAML（除非显式设置 `CURATO_ALLOW_DIRECT_PROFILE_WRITES=1`）。
  - **L2 购物任务账本（SQLite `missions`）**：按项目隔离场景、锚点、预算、一次性品类规则及 **Step 0 全网反软文调研简报（`ResearchBrief` + `assessLead` 确定性交叉验证，`untrustedWebNotes` 防提示词注入隔离）**。
  - **L3 实时卡券/购物车快照（SQLite `wallet_snapshots` / `cart_snapshots`）**：120 分钟过期检测（`walletStale`），绝不拷贝进长期档案或任务。
- **8 个精简模型可见工具 + 8 个 App-Only 界面工具 + 1 个内置 MCP App 交互工作台（`ui://buylens/workbench.html`，4 标签 `任务 | 横评 | 凑单 | 成员`）**：
  - `browser_status`：检查本机「购物专用 Chrome」（`127.0.0.1:9333`）连接、标签页与步数预算。
  - `browser_sync_account`：同步淘宝/天猫（88VIP 95 折、消费券/无门槛红包、购物车）与京东（JD PLUS、京豆、百分比/满减东券及叠加规则；京东购物车暂不自动抓取）至本地 SQLite。
  - `browser_search_funnel`：1 页抓列表 + 本地 0 Token 剪枝（预算、大小写无关关键词黑名单、店铺 `T1–T4` 信任分级），进详情页前先淘汰 ~70% 劣质店。
  - `browser_inspect_item`：在硬步数熔断保护下深挖决赛详情页（SKU 实价、型号/货号、全品类参数表、尺码表、本地证据截图）；**代码级禁止结算与付款 + 平台域名白名单与重定向后复核**，遇登录/滑块自动返回 `NEED_HUMAN` 并保留验证页供人工完成。
  - `shopping_profile`：读取多成员 L1 档案、导入京东尺码中心，并通过 `propose_update` 提交带 `baseHash` 校验与任务提炼白名单的变更提案。
  - `audit_candidate`：0 Token 全品类审计——合并 L1+L2 规则（`ruleSource`）、整数 BigInt 统一单价（`¥/100g`、`¥/100ml`、`¥/片`）、正版风险分级（`T1–T4` + `<58%` 官旗价仿货拦截）、`<15%` 概念添加与平铺尺码校对，以及 **Fail-Closed 封顶**（缺必填规格/成分/尺码表或无品类规则绝不判 `PASS`）。
  - `compare_ledger`：基于 Node 原生 `node:sqlite` 的 L2 任务管理（`upsert_mission` / `list_missions` / `get_mission` / `close_mission`）与跨店横评账本，在 MCP App 侧边栏并排展示调研卡与证据卡。
  - `solve_checkout_plan`：严格整数分（`cents`）5 层叠加精算、**多单最优拆单分配**、**JD PLUS 互斥自动择优（95 折 vs 超级补贴 / 折扣券 vs 跨店满减）**、首单礼金双口径校验、凑单差额提示、刚需凑单池建议与单件退货分摊试算，并在 MCP App 内支持勾选 0 Token 实时重算。

## 目录结构

```text
BuyLens/
├── assets/
│   └── curato-logo.jpg              # 拾度 · Curato 标识
├── packages/
│   ├── core/                        # 0 Token 确定性内核（整数分算价、BigInt单价、多券拆单、L1/L2规则合并、反软文校验、YAML档案、node:sqlite账本）
│   ├── browser-cdp/                 # playwright-core 本机回环 CDP 控制器、域名白名单与重定向拦截、防风控自动暂停、硬步数熔断、禁结算黑名单
│   ├── mcp-app/                     # 单文件 4 标签交互面板（Vite + vite-plugin-singlefile + @modelcontextprotocol/ext-apps）
│   └── mcp-server/                  # 唯一 Stdio MCP 入口（托管 8 模型工具 + 8 app-only 工具 + ui://buylens/workbench.html）
├── scripts/
│   └── launch-shopping-chrome.ps1   # 一键启动独立持久化配置目录的购物专用 Chrome（仅绑定 127.0.0.1:9333）
├── evals/                           # Vitest 黄金回归、三层记忆与 CDP 安全红线测试集
├── examples/                        # 脱敏全品类 L1 成员档案示例
└── .agents/skills/shopping-pilot/SKILL.md  # 6 步全品类低 Token 漏斗（Step 0 反软文调研 + Step 1-5 选品精算）SOP
```

## 快速开始（Windows / Node >= 22.5）

```powershell
# 1. 安装依赖并全量构建（core -> browser-cdp -> mcp-app -> mcp-server）
pnpm install
pnpm build

# 2. 运行类型检查与全部测试（黄金算价 + 三层记忆 + 安全红线 + MCP Stdio 端到端冒烟）
pnpm typecheck
pnpm test

# 3. 启动「购物专用 Chrome」（独立 profile，扫码登录淘宝/京东一次后长期保活）
powershell -ExecutionPolicy Bypass -File scripts/launch-shopping-chrome.ps1
```

## 接入 MCP 客户端（Antigravity / Goose / DSH v0.3 / Claude Code）

在你的 `mcp_config.json` 中加入（将 `<path-to-BuyLens>` 替换为本机仓库绝对路径；若通过 Antigravity `curato` 插件安装则无需手动配置，其自动命名空间为 `curato_shopping`）：

```json
{
  "mcpServers": {
    "curato_shopping": {
      "command": "node",
      "args": ["<path-to-BuyLens>/packages/mcp-server/dist/index.js"],
      "env": {
        "BUYLENS_DATA_DIR": "<path-to-BuyLens>/data",
        "BUYLENS_CDP_URL": "http://127.0.0.1:9333"
      }
    }
  }
}
```

> 可选环境变量：`CURATO_ALLOW_DIRECT_PROFILE_WRITES=1` 仅在受控自动化测试或明确希望跳过 Workbench 人工审批时启用；默认关闭以保护 L1 长期偏好档案。
