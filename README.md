# BuyLens 家庭购物助手

打开购物清单，把手机商品截图拖进去，或直接按 Ctrl+V 粘贴商品分享文字。点「帮我看这件」，就能看到给当前家人的购买建议、单件价格、用料、尺码和退换条件。记录保存在这台电脑上。使用在线识别时，所选图文会发送给配置的模型服务。

## 在 Windows 打开

在项目目录运行以下命令。源码构建需要 Go、Node 和 pnpm。首次使用先安装两端依赖。

```powershell
pnpm --dir web install --frozen-lockfile
pnpm --dir extension install --frozen-lockfile
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build.ps1
.\bin\buylens.exe serve
```

浏览器打开 [本机购物清单](http://127.0.0.1:7788)。从项目目录启动，程序会读取同目录的 `config/` 和 `web/dist/`。配置识别服务所需的环境变量见 `.env.example`。设置里可选择快速看、仔细看或离线示例。离线示例使用固定商品资料，适合先熟悉操作。

## 购物时

- **截图或分享文字**。电脑截图可以直接贴，手机截图先传到电脑再拖入。点开商品详情可继续粘贴水洗标、尺码表或结算价，结果回到同一条记录。
- **核价和纠错**。点「核对结算价 / 改识别数字」。填所选单件的结算金额，核对参加同一活动的凑单品、运费险和退款依据。改动先在本机试算，点保存后生效。结算页整单合计要与目标件金额区分。重新补图会保留已手动核对的字段。
- **比较候选**。在清单点「放入对比」，选择两至四件。购买对象、品类和报价阶段会影响可比性；缺少价格依据时显示待核价。
- **给家人买**。先在家人档案填称呼、体型、洗护习惯和挑选条件，也可以用一句话描述。核对中文改动清单后点「确认保存档案」。同件商品可以换位家人重算。
- **浏览器侧边栏**。在 Chrome 或 Edge 的扩展管理页打开开发者模式，加载 `extension/.output/chrome-mv3`。在工作台设置复制配对码，贴到侧边栏后点连接。在商品页主动点击「帮我看这件」，或框选所需的局部截图。
- **历史记录**。商品与证据在 `data/runs/`，原有离线示例可通过「显示示例」查看。成员档案在 `config/profiles/`。商品详情和设置的高级区域保留原始数据、模型配置与脱敏诊断。

## 开发与验收

```powershell
go test -count=1 ./...
go run ./cmd/buylens eval -min-cases 25
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build.ps1
```

构建脚本同时检查 Web、扩展类型与生产包，生成 `bin/buylens.exe`。检测到 gcc 时启用 Go 的 race detector。开发模式见 `scripts/dev.ps1`。

Go 引擎负责分币金额、优惠门槛、材质部位、尺码和洗护判断。模型负责提取证据、起草家人档案和简短说明。缺少必要证据时提示补图；凑单分摊估算需要实际篮子和退款依据，实际退款仍按平台现金收支核账。所有写操作都校验本机配对码和请求来源。
