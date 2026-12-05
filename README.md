# BuyLens（家庭电商反套路买手透视镜）

本地优先（`127.0.0.1:7788`）的家庭电商反套路买手工作台：将**全员共享的确定性防骗精算逻辑**（`config/global_rules.yaml`）与**可动态增删改的多家庭成员档案**（`config/profiles/*.yaml`）彻底解耦，5 秒给出 `PASS` / `WARN` / `REJECT` 结论。

## 核心能力（Phase 1 + P0 迭代）

- **Chrome / Edge MV3 常驻 Side Panel 扩展 + 本地 Web 面板双入口**：
  - 逛淘宝 / 天猫 / 京东 PC 商品页时点击扩展图标打开**常驻侧边栏**，原地 SSE 输出 4 问红绿灯结论（零切标签页），并支持点击深链（`?run=<id>`）直达 Web 完整账本。
  - **严格只读采集**：仅在主动提交瞬间重读当前 SKU 与报价阶段（`snapshot_id` 防错位），支持交互式**框选洗标 / 尺码表 / 优惠弹窗**截图，Service Worker 内本地 `createImageBitmap` + `OffscreenCanvas` 自动转码 AVIF/WebP，绝不碰购物车/下单。
  - 拼多多等手机端商品建议用 **LocalSend** 局域网免压缩传原图到电脑，直接在 Web 面板拖入或 `Ctrl+V` 粘贴截图（标题与链接均为可选）。历史价格曲线建议直接配合「购物党 / 慢慢买」插件查看。
- **纯 Go 优先级切片引擎（`internal/mechanism/imgproc`）**：按 `region_crop → tag → size_chart → promo → visible_tab → detail` 稳定排序后再分配 16 张切片预算，避免长模特图挤掉水洗标/尺码表；自动解码 JPEG/PNG/WebP/GIF（识别并报告跳过未转码 AVIF）、SHA-256 去重、高度 `> 1600 px` 按 `1400 px` 窗口 + **`180 px` 纵向重叠**切片。
- **100% 确定性精算引擎（`internal/mechanism/engine`，零 LLM 算术）**：
  - **报价真值优先 + 整型分（`int64`）精算**：显式标注报价阶段（`详情展示价` / `优惠明细弹窗` / `购物车勾选小计` / `结算待付预览` / `订单实付`）、已选 SKU 与频道入口；若采集到平台页面实测总价且与公式哪怕差 1 分，立即标 `PRICE_MISMATCH_OBSERVED` 并以平台页为准。
  - **平行门槛与 2026-03-10 淘天互斥规则**：同子单多件折与店铺券默认互斥择优不重复扣除；**缺真实购物篮与退款凭据时，理论「退后省 ¥X」凑单试算默认折叠收起**，杜绝误导性省额。
  - **部位级成分 & 概念性添加红牌**：区分 `shell`（面料）/ `lining`（里料）/ `filling`（填充）/ `trim`（辅料）/ `upper`（鞋面），概念添加（`< 15%`）仅判面料而洗护预警扫描全衣；严格执行 **GB/T 14272-2021**（绝不把「90% 白鸭绒」回填为 `绒子含量 90%`）；鞋面皮革保持定性核验不编造 `100%`；未见水洗标时 **Fail-Closed 封顶 `WARN`** 并给出具体 **`下一张该截哪里`** 补图提示。
  - **多成员并行判定（不覆盖他人）**：`member_reports` 共享同一份抽取证据，支持一键为全部家人 **0 Token 并行判定**并切换查看各自红绿灯结论。
  - **洗护习惯预警**：结合成员机洗/烘干机习惯给出禁烘干、仅干洗冲突提醒。
- **多成员档案自然语言编辑（HITL）**：输入大白话（如「帮我新建一个老爸的档案…」）→ 自动转译并展示 **Schema 校验 + Unified Diff 预览** → 人工确认后原子写入 `config/profiles/<id>.yaml`。
- **Role-Based Model Router（2026-12 最新模型与多 CLI Harness）**：
  - HTTP 三协议驱动：`chat_completions` / `responses` / `anthropic_messages`，内置 **Qwen Token Plan**（`qwen4-max`、`qwen3.8-flash`、`deepseek-v4.1-flash`、`deepseek-v4-pro`）、**DeepSeek 官方 V4**（`deepseek-flash` 原生多模态、`deepseek-v4-pro` 纯文本，已移除 2026-07-24 下线的 `deepseek-chat`/`deepseek-reasoner`）及自定义 OpenAI 兼容网关/Ollama。
  - 本地 CLI Harness：`cli_agy`（`agy -p`）、`cli_codex`（`codex exec -i`），取消/超时自动清理 Windows 子进程树（已从默认 `config/models.yaml` 移除 `cli_claude` 以规避账号风控风险）。
  - 离线零费用 `mock` 模式：方便无 Key 演示、单测与回归。

## 快速启动

1. **配置 `.env`**（复制 `.env.example` 为 `.env`，填入真实 API Key；`.env` 已被 `.gitignore` 忽略）。
2. **构建前端、扩展与 Go 二进制**：
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts/build.ps1
   ```
3. **启动本地服务**：
   ```powershell
   .\bin\buylens.exe serve
   # 或开发模式：go run ./cmd/buylens serve
   ```
   浏览器打开 `http://127.0.0.1:7788`。
4. **安装 Chrome / Edge 扩展**：
   - 打开 `chrome://extensions` 或 `edge://extensions` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择 `extension/.output/chrome-mv3`。
   - 在 Web 面板「模型与扩展」复制本地安全令牌 `X-BuyLens-Token` 粘贴进扩展设置即可。

## 常用测试与评测命令

```powershell
# 单元测试
go test -v -count=1 ./...

# 25 条离线金标准锚点评测（含防 vacuously true 非空断言，零 API 消耗）
go run ./cmd/buylens eval -min-cases 25

# 检查模型与本机 CLI 就绪状态（加 -ping 主动探测连通性）
go run ./cmd/buylens check-models
```

## 安全说明

- 服务默认仅监听 `127.0.0.1:7788`，所有写接口校验 `Origin` 白名单 + 本地安全令牌 `X-BuyLens-Token`，防止任意网页跨站触发本地 CLI Harness。
- 所有 JSONL Trace（`data/traces.jsonl`）与报错信息均自动脱敏 `sk-*`、`Bearer *`、`bl_*` 令牌及中国大陆手机号（`138****5678`）。
- 若 Qwen Token Plan（`sk-sp-`）直连返回客户端限制提示，可在「模型与扩展」中直接切至 `cli_codex` / `cli_agy` 运行，BuyLens 不做任何伪造 Header 绕过。
