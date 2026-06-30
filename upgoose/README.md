# upgoose v0.1

`upgoose` is the standard boundary between database-backed market data, large language model strategy design, and deterministic backtest execution.

The goal is not to expose database tables to the model. The goal is to expose a stable, validated strategy language that the model can write and the backend can compile into the current backtest engine.

## Problem

The current BTC/USDT prototype follows this shape:

```text
Postgres candles -> model prompt -> engine-specific MA/RSI config -> backtest
```

That works for a narrow prototype, but it couples the model to backend implementation details such as `fastWindow`, `slowWindow`, `rsiWindow`, and `rsiCeiling`.

`upgoose` changes the shape to:

```text
Database -> Data Adapter -> UpgooseDataManifest
User request + DataManifest -> LLM -> UpgooseStrategySpec
StrategySpec -> Validator -> Compiler -> EngineConfig
EngineConfig + Data Adapter -> Backtest Engine -> UpgooseBacktestReport
```

## Design Principles

- The model writes strategy intent, not SQL and not engine internals.
- The backend validates every model output before execution.
- Database shape is hidden behind a data manifest.
- The first version only covers what the engine can actually run.
- Unsupported strategy features fail clearly instead of being guessed.
- Compliance constraints are part of the contract, not optional prompt text.

## Scope

v0.1 is intentionally small:

- Asset class: `crypto`
- Venue: `spot`
- Symbol: `BTC/USDT`
- Timeframe: `1d`
- Data fields: `open`, `high`, `low`, `close`, `volume`
- Indicators: `sma`, `rsi`
- Rule groups: `all`, `any`
- Operators: comparison plus cross above/below
- Execution: close-price fills, fee bps, slippage bps
- Portfolio: initial capital and fraction-of-equity sizing
- Compliance: research-only, no personalized advice

## Core Objects

### UpgooseDataManifest

The backend builds this from the database and sends it to the model. It describes available data and supported capabilities without exposing table names or SQL.

### UpgooseStrategySpec

The model returns this object. It is the canonical intermediate representation for a strategy.

### UpgooseExecutionPlan

The backend compiler produces this after validation. It maps the strategy spec to a concrete engine config.

### UpgooseBacktestReport

The backend returns this after execution. It preserves the original spec, compiled config, source manifest, metrics, trades, assumptions, and limitations.

## Minimal Example

```json
{
  "upgoose_version": "0.1",
  "intent": {
    "task": "backtest_strategy",
    "language": "zh-CN"
  },
  "asset_scope": {
    "asset_class": "crypto",
    "venue": "spot",
    "symbols": ["BTC/USDT"],
    "timeframe": "1d"
  },
  "data_requirements": {
    "fields": ["open", "high", "low", "close", "volume"],
    "start_date": "2025-12-29",
    "end_date": "2026-06-28",
    "warmup_bars": 60
  },
  "indicators": [
    { "id": "fast_ma", "kind": "sma", "source": "close", "window": 12 },
    { "id": "slow_ma", "kind": "sma", "source": "close", "window": 48 },
    { "id": "rsi", "kind": "rsi", "source": "close", "window": 14 }
  ],
  "rules": {
    "entry": {
      "all": [
        { "left": "fast_ma", "op": "crosses_above", "right": "slow_ma" },
        { "left": "rsi", "op": "<", "right": 72 }
      ]
    },
    "exit": {
      "any": [
        { "left": "fast_ma", "op": "crosses_below", "right": "slow_ma" },
        { "left": "rsi", "op": ">", "right": 82 }
      ]
    }
  },
  "portfolio": {
    "initial_capital": 10000,
    "position_sizing": { "type": "fraction_of_equity", "value": 1 }
  },
  "execution_assumptions": {
    "price": "close",
    "fee_bps": 8,
    "slippage_bps": 5
  },
  "compliance": {
    "mode": "research_only",
    "no_personalized_advice": true,
    "show_backtest_disclaimer": true
  }
}
```

## Compiler Contract

The compiler accepts an `UpgooseStrategySpec` and returns either:

```json
{
  "ok": true,
  "engine": "btc_usdt_ma_rsi_v1",
  "config": {}
}
```

or:

```json
{
  "ok": false,
  "errors": [
    {
      "code": "UNSUPPORTED_INDICATOR",
      "message": "Only sma and rsi are supported in upgoose v0.1."
    }
  ]
}
```

## v0.1 Compiler Mapping

For the current engine, the compiler should only accept a spec that can map to:

- one fast SMA
- one slow SMA
- one RSI
- entry: fast SMA crosses above slow SMA and RSI below ceiling
- exit: fast SMA crosses below slow SMA or RSI above exit threshold

The resulting engine config maps as:

| Engine field | Source |
|---|---|
| `startDate` | `data_requirements.start_date` |
| `endDate` | `data_requirements.end_date` |
| `initialCapital` | `portfolio.initial_capital` |
| `fastWindow` | fast SMA indicator `window` |
| `slowWindow` | slow SMA indicator `window` |
| `rsiWindow` | RSI indicator `window` |
| `rsiCeiling` | entry RSI comparison threshold |
| `feeBps` | `execution_assumptions.fee_bps` |
| `slippageBps` | `execution_assumptions.slippage_bps` |
| `positionSizing` | `portfolio.position_sizing.value` |
