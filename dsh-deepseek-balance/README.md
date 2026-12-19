# DeepSeek 余额芯片（@local/dsh-deepseek-balance）

在 Harness Web UI 的输入框统计行里，紧贴「上下文已用」环形百分比的**右侧**显示 DeepSeek 账号的**充值余额**；鼠标悬停或键盘聚焦该芯片时，弹出**本次会话花费**。

## 它显示什么

- **芯片**：`¥12.34`（充值钱包；多币种用 ` · ` 连接）。余额未读到时显示与「上下文已用」同款的 14px 圆环并**一直转圈**，直到结果返回；读取失败显示 `--`。
- **悬浮面板**（悬停/聚焦立即打开，不显示百分比、不编造数字）：
  1. 本次会话花费（按官方价目与真实 token 用量计算）
  2. 充值余额 / 赠金余额
  3. 用量：高峰 / 闲置 token、缓存命中、未命中输入、输出、请求次数
  4. 计价脚注：模型、高峰价与闲置价、价目版本
  5. 口径声明与更新时间

## 计算方式（为什么是真实数字）

- **token**：只取 provider 在每个 `assistant/message`（以及带 usage 的 `assistant/attempt`）里回传的 `usage`；折叠规则与内建 `tokenUsage` 完全一致（同 `turn/step` 取最后一次样本、`llm/retry-started` 之后的重试单独计），因此与输入框上方 `usage` 芯片的 token 总数逐 token 对得上。
- **单价**：DeepSeek 官方人民币价目（[模型 & 价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing)，抓取于 2026-11-06），单位「元 / 百万 token」：

  | 模型 | 缓存命中（闲置/高峰） | 未命中输入（闲置/高峰） | 输出（闲置/高峰） |
  | --- | --- | --- | --- |
  | `deepseek-flash` | 0.02 / 0.04 | 1 / 2 | 4 / 8 |
  | `deepseek-v4-pro` | 0.15 / 0.30 | 4.5 / 9.0 | 13.5 / 27.0 |

  旧模型名 `deepseek-v4-flash` / `deepseek-v4-flash-vision-exp` 按 Flash 计费。
- **峰谷**：北京时间周一至周五（不含法定节假日）09:00–12:00、14:00–18:00 为高峰，其余为闲置（官方为高峰半价）。**按每条请求自身的时间戳判定**，所以跨峰谷的会话也准。
- **算术**：整数微元（1e-6 元）累加，无浮点漂移：`micros = Σ tokens × 单价`。

### 如实声明的口径与限制

- 中国法定节假日未做识别（仅按周一到周五），节假日少数几天可能按高峰价计，最多高估 1 倍。
- `cacheWriteTokens` 官方无独立价，按「未命中输入」价计（本 profile 实际恒为 0）。
- 金额是「官方价目 × 真实 token 用量」的计算值；平台实扣还可能涉及赠金优先扣减等规则，最终以平台账单为准。
- 子代理会话是独立 session，不计入当前会话；进行中的步骤要等 `assistant/message` 落盘后才计入。
- 若会话由 fork 继承历史，面板会单列「含继承历史 X tok」（总额仍按整条日志计）。
- 芯片视觉位于「上下文已用」右侧，但 DOM/Tab 顺序在它之前（受宿主渲染结构限制）。

## 何时计算

**只在悬停/聚焦打开面板时计算**：客户端向 Host 请求一次 `GET /api/dsh-deepseek-balance/cost?session=<id>`（走连接鉴权，仅本机 owner），Host 才去读会话日志并定价；另有 3 秒内存缓存吸收重复悬停。页面空闲时不做任何计算、不订阅事件、不设定时器。唯一的非悬停请求是芯片挂载时读一次余额。

## 安装

```bash
# 在 Harness 里（Plugin Manager）安装本地目录 bundle：
#   plugin_manager install_bundle  target = /绝对路径/dsh-deepseek-balance
```

安装后刷新页面一次（新客户端 bundle 需要重新加载）。

## 改价（不改代码）

在 `~/.dsh/profiles/desktop/cordis.patch.yml` 追加同 id 的定向覆盖（整段替换该行 config）：

```yaml
- id: dsh-deepseek-balance
  config:
    pricingVersion: "2026-11-06"
    pricingUrl: https://api-docs.deepseek.com/zh-cn/quick_start/pricing
    models:
      deepseek-flash:   {currency: CNY, peak: {cacheHit: 0.04, cacheMiss: 2, output: 8},
                                         idle: {cacheHit: 0.02, cacheMiss: 1, output: 4}}
      deepseek-v4-pro:  {currency: CNY, peak: {cacheHit: 0.30, cacheMiss: 9, output: 27},
                                         idle: {cacheHit: 0.15, cacheMiss: 4.5, output: 13.5}}
    # 可选：修改峰段或时区（默认北京时间 480 分钟，峰段 [[9,12],[14,18]]）
    tariff:
      utcOffsetMinutes: 480
      weekdays: [1, 2, 3, 4, 5]
      peakWindows: [[9, 12], [14, 18]]
```

非法字段会被忽略并回退默认值（面板的 `pricingRejected` 会列出被拒字段）。

## 开发与验证

```bash
node --check index.js && node --check client.js
node --test test/
```

测试包含两层：金额格式化与价格/峰谷折叠的单元测试，以及在本机真实会话日志（`~/.dsh/sessions/**/session.v4.jsonl.zstd`）上做独立复算，逐条比对 token 总数。

回滚：`plugin_manager set_bundle`（禁用）或 `remove_bundle`。
