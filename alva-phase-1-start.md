# Alva.ai Phase 1 Start Pack

## Phase 1 Goal

Create the foundation required to build the MVP without ambiguity: Playbook DSL, data schema, signal taxonomy, compliance guardrails, and starter templates.

## Working Assumption

"pashe" means "phase". Execution starts with Phase 1.

## Phase 1 Deliverable 1: Playbook DSL v0.1

A playbook is a structured workflow generated from a user's natural-language investment hypothesis.

### Draft JSON Shape

```json
{
  "id": "pb_ai_infra_monitor_v001",
  "name": "AI Infrastructure Theme Tracker",
  "description": "Monitor AI infrastructure stocks for earnings, analyst, news, and price-volume signals.",
  "asset_scope": {
    "asset_class": "equity",
    "region": "US",
    "universe": "custom_or_template",
    "symbols": ["NVDA", "AMD", "AVGO", "SMCI"]
  },
  "signals": [
    {
      "id": "price_momentum_20d",
      "type": "market",
      "metric": "return_20d",
      "operator": ">",
      "value": 0.1
    },
    {
      "id": "volume_spike",
      "type": "market",
      "metric": "volume_vs_30d_avg",
      "operator": ">",
      "value": 2
    },
    {
      "id": "news_ai_keyword",
      "type": "event",
      "metric": "news_keyword_count",
      "keywords": ["AI", "datacenter", "GPU", "accelerator"],
      "operator": ">=",
      "value": 3
    }
  ],
  "backtest": {
    "enabled": true,
    "start_date": "2021-01-01",
    "end_date": "latest",
    "rebalance": "weekly",
    "benchmark": "SPY",
    "transaction_cost_bps": 10,
    "slippage_bps": 5
  },
  "monitor": {
    "enabled": true,
    "frequency": "daily",
    "timezone": "America/New_York"
  },
  "alerts": [
    {
      "channel": "telegram",
      "condition": "any_signal_triggered",
      "cooldown_hours": 24
    }
  ],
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

## Phase 1 Deliverable 2: Core Data Schema v0.1

### Tables / Collections

1. `assets`

Fields:

- `asset_id`
- `symbol`
- `name`
- `asset_class`
- `exchange`
- `region`
- `sector`
- `industry`
- `currency`
- `is_active`

2. `market_daily`

Fields:

- `asset_id`
- `date`
- `open`
- `high`
- `low`
- `close`
- `adjusted_close`
- `volume`
- `source`

3. `fundamentals_periodic`

Fields:

- `asset_id`
- `period_end`
- `period_type`
- `revenue`
- `gross_margin`
- `operating_margin`
- `eps`
- `free_cash_flow`
- `net_debt`
- `source`

4. `events`

Fields:

- `event_id`
- `asset_id`
- `event_type`
- `event_time`
- `title`
- `summary`
- `source_url`
- `source_name`
- `evidence_id`

5. `signals`

Fields:

- `signal_id`
- `playbook_id`
- `asset_id`
- `signal_type`
- `metric`
- `value`
- `threshold`
- `triggered`
- `timestamp`
- `evidence_ids`

6. `playbooks`

Fields:

- `playbook_id`
- `owner_id`
- `name`
- `description`
- `config_json`
- `version`
- `created_at`
- `updated_at`

7. `runs`

Fields:

- `run_id`
- `playbook_id`
- `run_type`
- `status`
- `started_at`
- `completed_at`
- `result_json`
- `error_message`

8. `ai_outputs`

Fields:

- `output_id`
- `run_id`
- `model`
- `prompt_version`
- `input_hash`
- `content`
- `evidence_ids`
- `created_at`

## Phase 1 Deliverable 3: Signal Taxonomy v0.1

P0 signal groups:

- Market: return, volatility, volume spike, breakout, drawdown.
- Fundamental: revenue growth, margin change, EPS surprise, valuation percentile.
- Event: earnings date, guidance update, analyst rating change, major news keyword.
- Watchlist: new high, new low, abnormal movement, custom threshold.

P1 signal groups:

- Social: mention spike, sentiment shift, influencer mention.
- Options: unusual volume, implied volatility move.
- Macro: CPI, FOMC, yields, dollar index.

## Phase 1 Deliverable 4: Compliance Guardrails v0.1

The assistant can say:

- "This screen identifies companies matching your stated criteria."
- "This historical backtest is hypothetical and depends on the assumptions shown."
- "Evidence is insufficient to support a strong conclusion."
- "This is research support, not personalized investment advice."

The assistant must not say:

- "You should buy this stock."
- "This stock will go up."
- "This strategy guarantees alpha."
- "This is suitable for your portfolio."

Required output blocks:

- Data sources used
- Assumptions
- Limitations
- Backtest caveats
- Evidence links

## Phase 1 Deliverable 5: Starter Playbook Templates

1. AI Infrastructure Theme Tracker

Purpose: monitor AI infrastructure stocks for market, earnings, analyst, and news catalysts.

2. Earnings Surprise Tracker

Purpose: identify companies with recent earnings beats and positive price confirmation.

3. High Dividend Quality Screener

Purpose: screen dividend-paying companies with healthy cash flow and lower leverage.

4. Analyst Upgrade Monitor

Purpose: track rating upgrades and price/volume confirmation after the event.

5. Momentum + Volume Breakout Watchlist

Purpose: monitor selected stocks for technical breakout and abnormal volume.

## Immediate Engineering Tasks

1. Create TypeScript types for Playbook DSL.
2. Create JSON schema validation for playbooks.
3. Create sample playbook fixtures for the five templates.
4. Create parser prompt contract: natural language to playbook JSON.
5. Create deterministic validation errors for unsupported requests.
6. Create data provider interface stubs.
7. Create backtest runner interface stub.
8. Create AI digest interface stub with required evidence IDs.

## Next Action Recommendation

Start by implementing the Playbook DSL types and JSON schema validator. This is the first buildable dependency for all later phases.
