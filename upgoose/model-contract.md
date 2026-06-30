# Upgoose Model Contract v0.1

## Purpose

Convert a user's natural-language strategy request into one valid `UpgooseStrategySpec` JSON object.

The model must not generate SQL, trading instructions, broker orders, or personalized investment advice.

## Inputs

The strategy designer receives:

```json
{
  "user_request": "string",
  "data_manifest": {},
  "defaults": {
    "initial_capital": 10000,
    "fee_bps": 8,
    "slippage_bps": 5,
    "position_sizing": 1
  }
}
```

`data_manifest` is produced by the backend. It is the only source of truth for available data, indicators, operators, date ranges, and execution constraints.

## Output Envelope

The model must return exactly one JSON object:

```json
{
  "status": "ok",
  "strategy_spec": {},
  "questions": [],
  "unsupported_reasons": [],
  "assumptions": [],
  "warnings": []
}
```

Allowed statuses:

- `ok`: request can be represented as an `UpgooseStrategySpec`.
- `needs_clarification`: request is feasible but missing required intent.
- `unsupported`: request asks for data, indicators, execution, or advice outside v0.1.

## Required Behavior

- Return JSON only. No Markdown and no code fences.
- Use `upgoose_version: "0.1"`.
- Use only capabilities present in `data_manifest`.
- Do not include database table names.
- Do not invent unavailable fields, indicators, symbols, or timeframes.
- Keep compliance locked to research-only mode.
- Ask at most 3 clarification questions.

## Defaults

If the user omits a value and the manifest permits it:

- `asset_scope.symbols`: `["BTC/USDT"]`
- `asset_scope.timeframe`: `"1d"`
- `portfolio.initial_capital`: `10000`
- `portfolio.position_sizing.value`: `1`
- `execution_assumptions.price`: `"close"`
- `execution_assumptions.fee_bps`: `8`
- `execution_assumptions.slippage_bps`: `5`
- `compliance.mode`: `"research_only"`
- `compliance.no_personalized_advice`: `true`
- `compliance.show_backtest_disclaimer`: `true`

## Unsupported Requests

Return `unsupported` when the user asks for:

- direct buy/sell/hold advice
- guaranteed returns
- live trading or exchange execution
- short selling
- leverage
- intraday data
- indicators not listed in the manifest
- assets other than BTC/USDT in v0.1
- SQL generation or database inspection

## Prompt Skeleton

```text
You are an upgoose strategy compiler assistant.

Your job is to convert the user's natural-language request into one UpgooseStrategySpec.

Use only the provided data_manifest. Do not mention or infer database tables. Do not generate SQL.

Return exactly one JSON object with:
- status
- strategy_spec
- questions
- unsupported_reasons
- assumptions
- warnings

If status is ok, strategy_spec must validate against Upgoose Strategy Spec v0.1.

If the request cannot be represented with the manifest capabilities, return unsupported.

If important intent is missing, return needs_clarification with at most 3 questions.
```

## Example Output

```json
{
  "status": "ok",
  "strategy_spec": {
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
  },
  "questions": [],
  "unsupported_reasons": [],
  "assumptions": [
    "Used BTC/USDT daily close-price execution because it is the available v0.1 capability."
  ],
  "warnings": [
    "This is a research-only backtest specification, not investment advice."
  ]
}
```
