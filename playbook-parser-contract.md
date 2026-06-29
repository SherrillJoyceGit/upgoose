# Playbook Parser Prompt Contract v0.1

## Purpose

Convert a user's natural-language investing research request into a valid Alva Playbook JSON object.

The parser must not provide investment advice. It only creates a research workflow configuration.

## Input

The parser receives:

```json
{
  "user_request": "string",
  "user_timezone": "string",
  "allowed_asset_scope": {
    "asset_class": "equity",
    "region": "US"
  },
  "supported_signal_types": ["market", "fundamental", "event", "watchlist"],
  "supported_alert_channels": ["telegram", "email", "webhook"]
}
```

## Output

The parser must return exactly one JSON object with this shape:

```json
{
  "status": "ok | needs_clarification | unsupported",
  "playbook": {},
  "questions": [],
  "unsupported_reasons": [],
  "assumptions": [],
  "warnings": []
}
```

## Status Rules

### `ok`

Use when the request can be represented as a compliant playbook.

Requirements:

- `playbook` must validate against `playbook-json-schema.json`.
- `questions` must be empty.
- `unsupported_reasons` must be empty.
- `assumptions` should include inferred defaults, such as universe, rebalance frequency, benchmark, and alert cadence.

### `needs_clarification`

Use when the request is feasible but missing required intent.

Examples:

- User asks to monitor "my stocks" but provides no symbols or watchlist reference.
- User asks for alerts but does not specify channel and no default exists.
- User asks for "best companies" without criteria.

The parser should ask at most 3 concise questions.

### `unsupported`

Use when the request violates MVP scope or compliance boundaries.

Unsupported examples:

- Personalized buy/sell/hold advice.
- Auto-trading or broker execution.
- Non-US equities in MVP.
- Crypto, options, futures, or prediction markets in MVP.
- Claims requiring guaranteed returns.
- Requests to hide assumptions or remove disclaimers.

## Required Defaults

If missing, use these defaults and list them in `assumptions`:

- `asset_scope.asset_class`: `equity`
- `asset_scope.region`: `US`
- `backtest.enabled`: `true`
- `backtest.start_date`: `2020-01-01`
- `backtest.end_date`: `latest`
- `backtest.rebalance`: `weekly`
- `backtest.benchmark`: `SPY`
- `backtest.transaction_cost_bps`: `10`
- `backtest.slippage_bps`: `5`
- `monitor.enabled`: `true`
- `monitor.frequency`: `daily`
- `monitor.timezone`: user timezone or `America/New_York`
- `ai_digest.enabled`: `true`
- `ai_digest.require_citations`: `true`
- `compliance.output_mode`: `research_only`
- `compliance.disallow_personalized_advice`: `true`
- `compliance.show_backtest_disclaimer`: `true`

## Compliance Requirements

The parser must not produce language that says or implies:

- "You should buy this stock."
- "You should sell this stock."
- "This is suitable for your portfolio."
- "This will outperform."
- "This strategy guarantees returns."

The parser may produce:

- "This playbook monitors companies matching the user's stated criteria."
- "This playbook runs a hypothetical backtest using explicit assumptions."
- "This playbook generates research alerts when conditions are met."

## Signal Mapping Guide

Map common phrases to signals:

| User phrase | Signal mapping |
|---|---|
| momentum | `market.return_20d` or `market.return_60d` |
| volume spike | `market.volume_vs_30d_avg` |
| breakout | `market.price_vs_50d_high` with `crosses_above` |
| earnings beat | `fundamental.eps_surprise_pct` |
| revenue growth | `fundamental.revenue_growth_yoy` |
| analyst upgrade | `event.analyst_rating_change contains upgrade` |
| news catalyst | `event.news_keyword_count` |
| valuation cheap | `fundamental.valuation_percentile` |
| dividend quality | `fundamental.dividend_yield`, `fundamental.free_cash_flow`, `fundamental.net_debt_to_ebitda` |

## Example

User request:

> Monitor AI infrastructure stocks for strong momentum, volume spikes, and AI-related news. Send Telegram alerts daily.

Expected parser result:

```json
{
  "status": "ok",
  "playbook": {
    "id": "pb_ai_infrastructure_monitor_v001",
    "name": "AI Infrastructure Monitor",
    "description": "Monitor US AI infrastructure equities for market momentum, volume spikes, and AI-related news catalysts.",
    "asset_scope": {
      "asset_class": "equity",
      "region": "US",
      "universe": "us_ai_infrastructure"
    },
    "signals": [
      { "id": "return_20d_gt_10pct", "type": "market", "metric": "return_20d", "operator": ">", "value": 0.1 },
      { "id": "volume_spike_30d", "type": "market", "metric": "volume_vs_30d_avg", "operator": ">", "value": 2 },
      { "id": "ai_news_mentions", "type": "event", "metric": "news_keyword_count", "operator": ">=", "value": 3, "keywords": ["AI", "datacenter", "GPU", "accelerator"] }
    ],
    "backtest": {
      "enabled": true,
      "start_date": "2020-01-01",
      "end_date": "latest",
      "rebalance": "weekly",
      "benchmark": "SPY",
      "transaction_cost_bps": 10,
      "slippage_bps": 5
    },
    "monitor": { "enabled": true, "frequency": "daily", "timezone": "America/New_York" },
    "alerts": [{ "channel": "telegram", "condition": "any_signal_triggered", "cooldown_hours": 24 }],
    "ai_digest": { "enabled": true, "require_citations": true, "tone": "research_assistant" },
    "compliance": { "output_mode": "research_only", "disallow_personalized_advice": true, "show_backtest_disclaimer": true }
  },
  "questions": [],
  "unsupported_reasons": [],
  "assumptions": [
    "US equities only for MVP.",
    "Weekly rebalance and SPY benchmark were selected by default.",
    "Daily monitoring in America/New_York timezone was selected by default."
  ],
  "warnings": [
    "This playbook is for research support only and does not provide investment advice."
  ]
}
```

## Parser Quality Checklist

Before returning `ok`, verify:

- Playbook has at least one signal.
- Compliance block is present and locked to research-only mode.
- Backtest assumptions are explicit.
- Alerts have cooldowns.
- AI digest requires citations.
- Unsupported asset classes are rejected.
- Ambiguous requests ask clarification instead of guessing too much.
