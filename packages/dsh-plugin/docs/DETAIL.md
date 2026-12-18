# 拾度 · Curato 买手插件 (`@curato/dsh-bundle`)

将 BuyLens v2（拾度 · Curato）以 DeepSeek Harness（DSH）原生插件包的形式集成到桌面端，提供 **全品类 3 层记忆**、**低 Token 漏斗选品与跨店硬核核验**、**0-Token 整数分凑单拆单**，以及 **DSH 原生阻塞式 L1 档案审批闭环**。

## 插件包组件（3 个 Cordis 行）

| 行 ID | 作用 | 说明 |
| :--- | :--- | :--- |
| `curato-mcp` | Curato Stdio MCP 服务器 | 通过 `@deepseek-ai/dsh-mcp-manager/server` 启动本地 `packages/mcp-server/dist/index.js`，默认设置 `CURATO_DISABLE_APP_TOOLS=1`，仅向模型暴露 8 个核心业务工具（`mcp__curato__*`），隐藏仅限 MCP App 使用的 8 个 `app_*` 助手工具。 |
| `curato-skill` | 内置 `shopping-pilot` 技能 | 通过 `@deepseek-ai/dsh-skill` 以 `BUNDLED_SKILL_RANK`（600）注册 DSH 适配版 6 步全品类低 Token 买手 SOP，指引模型使用 `mcp__curato__*` 与原生审批工具 `curato_review_proposal`。 |
| `curato-host` | 原生宿主插件与审批工具 | 注册宿主原生工具 `curato_review_proposal`，直接读取本地 SQLite 提案台账并通过 DSH 原生阻塞式 `ctx.userQuestions.ask` 弹出 Markdown 字段级 Diff 卡片完成人工确认。 |

## 前置准备：启动专用 Shopping Chrome

浏览器检索、详情页取证与实时券包同步依赖本地环回地址（`127.0.0.1:9333`）上的隔离 Chrome 实例：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/launch-shopping-chrome.ps1
```

- 仅绑定 `127.0.0.1:9333`，使用隔离的 `data/chrome-profile/`，绝不接触用户默认浏览器配置。
- 严格遵循安全红线：**不自动结算/下单/付款**、**不绕过登录墙或验证码**（遇到风控立即返回 `NEED_HUMAN`）、**不用 Shopping Chrome 浏览站外开放网页**。

## D1=A 原生 L1 长期档案审批闭环

1. 模型发现值得沉淀的长期偏好或任务复盘规则后，调用 `mcp__curato__shopping_profile(action="propose_update", ...)` 在本地 `data/ledger.db` 创建 `pending` 提案（此时不会修改任何 `data/profiles/*.yaml`）。
2. 模型随后调用原生宿主工具 `curato_review_proposal`（仅接受可选的 `proposalId` / `memberId`，**不存在模型可伪造的 `accept` 参数**）。
3. `curato-host` 立即调用阻塞式 `ctx.userQuestions.ask`，在 DSH 对话框原生弹出包含成员、来源、`baseHash` 与逐字段 Before/After 表格的 Markdown Diff 卡片，并提供两个单选项：
   - **确认写入**：校验 `baseHash` 一致后原子写入规范排序的 `data/profiles/<id>.yaml`；若期间档案已变动，返回 `STALE_BASE_HASH` 与最新 `reDiff`。
   - **拒绝提案**：将提案标记为 `rejected`，保持 YAML 原样。
   - **跳过 / 自定义输入 / 取消 / 无交互前端 / 子代理调用**：严格 Fail-Closed，保持提案为 `pending`，绝不写入磁盘。

## 路径覆盖配置

通过 `link:<BuyLens仓库绝对路径>\packages\dsh-plugin` 安装时，`curato-mcp` 与 `curato-host` 会自动以插件目录为锚点定位 `packages/mcp-server/dist/index.js` 与 `data/`。如需自定义数据目录或仓库位置，可通过以下任一方式覆盖：

1. **环境变量**：设置 `BUYLENS_DATA_DIR`（自定义 `data/` 目录）、`BUYLENS_REPO_DIR`（BuyLens 仓库根目录）或 `BUYLENS_CDP_URL`（默认 `http://127.0.0.1:9333`）。
2. **Profile 补丁覆盖**：在 `C:\Users\<用户名>\.dsh\profiles\desktop\cordis.patch.yml` 中按 `id: curato-mcp` 或 `id: curato-host` 覆盖 `config`（例如自定义 `dataDir`、`args` 或 `env`）。
