# BTC/USDT 回测后端设计 v0.1

## 目标

为 BTC/USDT 研究型回测工作台提供后端契约：读取数据库中的 BTC/USDT 日频行情，运行策略回测，生成可审计的 playbook JSON，并支持用户在右侧配置自定义大模型 API 地址与 key。

## 产品边界

- 只做研究支持与历史假设回测。
- 不提供个性化买入、卖出、持有建议。
- 不连接交易所下单，不做自动交易。
- 所有 AI 摘要必须展示数据依据、假设、限制与回测 caveat。

## 数据表建议

### assets

| 字段 | 类型 | 说明 |
|---|---|---|
| asset_id | string | btc_usdt |
| symbol | string | BTC/USDT |
| asset_class | string | crypto |
| venue | string | spot |
| base_asset | string | BTC |
| quote_asset | string | USDT |
| is_active | boolean | 是否启用 |

### market_daily

| 字段 | 类型 | 说明 |
|---|---|---|
| asset_id | string | btc_usdt |
| date | date | K 线日期 |
| open/high/low/close | number | OHLC |
| volume | number | 成交量 |
| source | string | 数据来源 |
| ingested_at | timestamp | 入库时间 |

### backtest_runs

| 字段 | 类型 | 说明 |
|---|---|---|
| run_id | string | 回测 ID |
| playbook_id | string | playbook ID |
| asset_id | string | btc_usdt |
| config_json | json | 参数快照 |
| metrics_json | json | 收益、回撤、波动、交易次数 |
| trades_json | json | 交易列表 |
| assumptions_json | json | 成本、成交价、样本区间等假设 |
| limitations_json | json | 限制说明 |
| created_at | timestamp | 创建时间 |

### model_connections

| 字段 | 类型 | 说明 |
|---|---|---|
| connection_id | string | 连接 ID |
| api_base_url | string | 用户自定义 API 地址 |
| api_key_ciphertext | string | 加密后的 key，原型中只保留 mask |
| api_key_mask | string | 前端展示用 |
| model | string | 模型名 |
| enabled | boolean | 是否启用 |
| updated_at | timestamp | 更新时间 |

### ai_outputs

| 字段 | 类型 | 说明 |
|---|---|---|
| output_id | string | 输出 ID |
| run_id | string | 对应回测 |
| model | string | 模型名 |
| prompt_version | string | prompt 版本 |
| content | text | 摘要内容 |
| evidence_json | json | 数据依据 |
| created_at | timestamp | 创建时间 |

## API 契约

### GET /api/market/btcusdt

返回 BTC/USDT 最新行情、样本区间、OHLCV、24h 变化、区间收益、30D 年化波动、最大回撤。

### POST /api/backtests

请求体：

```json
{
  "startDate": "2025-01-15",
  "endDate": "2025-08-28",
  "initialCapital": 10000,
  "fastWindow": 12,
  "slowWindow": 48,
  "rsiWindow": 14,
  "rsiCeiling": 72,
  "positionSizing": 1,
  "feeBps": 8,
  "slippageBps": 5
}
```

返回：

```json
{
  "ok": true,
  "metrics": {
    "finalValue": 11222,
    "totalReturn": 0.1222,
    "buyHoldReturn": 0.1481,
    "maxDrawdown": -0.0286,
    "trades": 4,
    "sampleSize": 226
  },
  "trades": [],
  "equityCurve": [],
  "playbook": {},
  "assumptions": [],
  "limitations": []
}
```

### GET /api/ai/config

返回当前模型连接状态，只返回 masked key，不返回明文 key。

### POST /api/ai/config

请求体：

```json
{
  "apiBaseUrl": "https://api.example.com/v1/chat/completions",
  "apiKey": "sk-...",
  "model": "gpt-4.1-mini"
}
```

行为：校验 URL 与 key，保存连接配置，key 必须加密或仅存储 mask。

### POST /api/ai/digest

输入最新回测 metrics/config/playbook，调用用户配置的大模型生成研究摘要。若未配置模型，返回后端内置摘要模板。

## Crypto Playbook v0.1

```json
{
  "id": "pb_btc_usdt_ma_rsi_backtest_v001",
  "name": "BTC/USDT MA + RSI Research Backtest",
  "asset_scope": {
    "asset_class": "crypto",
    "venue": "spot",
    "quote_asset": "USDT",
    "universe": "btc_usdt_database",
    "symbols": ["BTC/USDT"]
  },
  "signals": [
    {
      "id": "fast_ma_cross_above_slow_ma",
      "type": "market",
      "metric": "sma_fast_vs_sma_slow",
      "operator": "crosses_above"
    },
    {
      "id": "rsi_risk_filter",
      "type": "market",
      "metric": "rsi_14",
      "operator": "<",
      "value": 72
    }
  ],
  "backtest": {
    "enabled": true,
    "rebalance": "daily",
    "benchmark": "BTC/USDT buy-and-hold",
    "transaction_cost_bps": 8,
    "slippage_bps": 5
  },
  "ai_digest": {
    "enabled": true,
    "require_citations": true,
    "tone": "research_assistant"
  },
  "compliance": {
    "output_mode": "research_only",
    "disallow_personalized_advice": true,
    "show_backtest_disclaimer": true
  }
}
```

## 前端布局

- 左侧导航：回测、策略、监控、审计。
- 主区域：BTC/USDT 数据状态、市场指标、行情/权益曲线、策略参数、回测结果、最近交易。
- 右侧面板：自定义大模型 API 地址、key、模型名；AI 研究摘要；Playbook JSON；合规边界。

## 下一步实现建议

1. 将原型中的模拟 candles 替换为真实数据库查询。
2. 为 `/api/backtests` 增加参数校验和 run_id 持久化。
3. 将大模型 key 存入密钥管理服务，前端永不回显明文。
4. 增加 prompt_version、input_hash、output_hash，方便审计追踪。
5. 增加样本外测试、资金费率、交易所手续费档位和异常行情处理。
