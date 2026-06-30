# upgoose Architecture

upgoose is the protocol layer between large-model strategy generation and database-backed backtesting execution.

It is not a single fixed strategy JSON format, and it is not a backtest engine by itself. It is a standard contract made of four parts:

1. Data Capability Manifest
2. Strategy Semantic IR
3. Execution Compilation Contract
4. Backtest Report Format

The core product flow is:

```text
User natural language
  -> LLM understands strategy intent
  -> LLM calls/generates upgoose Strategy IR
  -> upgoose validates data capability and strategy semantics
  -> upgoose compiles IR into executable backtest config
  -> backtest engine runs against database-backed market data
  -> upgoose emits a standard report
  -> chat UI displays report and Backtest Chart
```

## 1. upgoose Boundary

upgoose should answer four questions:

- What data and computed capabilities are available?
- How should the user's strategy semantics be expressed?
- Can the strategy be compiled and executed by the current engine?
- How should the result be reported back to the model and frontend?

The intended boundary is:

```text
Database / market source  ->  upgoose  ->  LLM
LLM Strategy IR           ->  upgoose  ->  backtest engine
Backtest result           ->  upgoose  ->  LLM / frontend report
```

The value of upgoose is isolating database structure, model output shape, and engine implementation details from one another.

## 2. Data Capability Manifest

The Manifest tells the LLM what it can safely use.

It is not a raw database schema. It is a capability description.

Example:

```json
{
  "upgoose_version": "0.1",
  "source": {
    "id": "btc_usdt_daily_market_data",
    "description": "BTC/USDT daily OHLCV candles"
  },
  "asset_scope": {
    "asset_class": "crypto",
    "venue": "spot",
    "symbols": ["BTC/USDT"],
    "timeframe": "1d"
  },
  "available_range": {
    "start_date": "...",
    "end_date": "...",
    "rows": 1234
  },
  "available_fields": ["open", "high", "low", "close", "volume"],
  "supported_indicators": ["sma", "rsi", "atr", "adx", "boll", "rolling_std", "volume_sma", "slope"],
  "supported_operators": [">", ">=", "<", "<=", "=", "!=", "crosses_above", "crosses_below", "touches_above", "touches_below"],
  "execution_capabilities": {
    "engines": ["upgoose_custom_v1"],
    "fill_prices": ["close"],
    "supports_shorting": false,
    "supports_live_trading": false,
    "custom_rule_groups": ["all", "any"],
    "custom_expression_ops": ["add", "sub", "mul", "div"],
    "candlestick_patterns": ["bullish_lower_shadow", "bullish_engulfing"]
  }
}
```

Manifest principles:

- Show model capabilities, not database internals.
- Every declared capability must be executable.
- Every new indicator, operator, rule type, or risk feature must enter the Manifest before the model uses it.
- The model must generate strategies only from the Manifest.

## 3. Strategy Semantic IR

The Strategy IR is the standard semantic strategy representation produced by the LLM.

It should express the user's strategy intent, not a specific engine's internal parameters.

Example:

```json
{
  "upgoose_version": "0.1",
  "intent": {
    "task": "backtest_strategy"
  },
  "asset_scope": {
    "asset_class": "crypto",
    "venue": "spot",
    "symbols": ["BTC/USDT"],
    "timeframe": "1d"
  },
  "data_requirements": {
    "start_date": "2021-01-01",
    "end_date": "2026-06-30"
  },
  "indicators": [
    { "id": "boll_20", "kind": "boll", "window": 20, "multiplier": 2, "source": "close" },
    { "id": "atr_14", "kind": "atr", "window": 14 }
  ],
  "rules": {
    "entry": {
      "all": [
        { "left": "low", "op": "<", "right": "boll_20_lower", "reason": "breaks below lower Bollinger band" },
        {
          "delay": "previous_signal_then_current",
          "previous": { "left": "low", "op": "<", "right": "boll_20_lower" },
          "current": { "pattern": "bullish_lower_shadow" }
        }
      ]
    },
    "exit": {
      "any": [
        { "left": "close", "op": ">=", "right": "boll_20_mid" },
        {
          "left": "close",
          "op": "<",
          "right": {
            "op": "sub",
            "left": "boll_20_lower",
            "right": { "op": "mul", "left": "atr_14", "right": 1 }
          }
        }
      ]
    }
  },
  "portfolio": {
    "initial_capital": 10000,
    "position_sizing": { "type": "fraction_of_equity", "value": 1 }
  },
  "execution_assumptions": {
    "fill_price": "close",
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

IR principles:

- It does not bind to a database table.
- It does not bind directly to one backtest implementation.
- It expresses strategy semantics.
- It is validatable, explainable, compilable, and reproducible.
- The LLM generates IR; upgoose validates, normalizes, compiles, and reports.

## 4. Does Strategy IR Contain Every Known Strategy?

No. Strategy IR should not try to hard-code every known strategy upfront.

There are too many strategy families and variations: trend following, mean reversion, breakout, volatility expansion, volatility contraction, factor rotation, grid logic, event confirmation, position scaling, multi-leg exits, and many more.

Instead, upgoose should treat strategies like an extensible strategy set:

```text
known strategy templates
  + reusable indicators
  + expression DSL
  + rule groups
  + state/confirmation logic
  + risk modules
  + custom model-generated strategy definitions
```

The LLM should be told:

- Use known templates when a user request clearly matches one.
- If no template matches, compose a custom Strategy IR from the Manifest capabilities.
- If the strategy requires a missing capability, return `unsupported` with the exact missing capability.
- Do not pretend unsupported features are executable.
- Prefer extending IR vocabulary over adding one-off strategy-specific fields.

This means upgoose should grow like a strategy language, not like a list of hard-coded strategies.

A useful long-term structure is:

```json
{
  "strategy_library": [
    {
      "id": "bollinger_mean_reversion_v1",
      "name": "Bollinger Mean Reversion",
      "required_capabilities": ["boll", "atr", "candlestick_patterns"],
      "template": {}
    },
    {
      "id": "ma_trend_following_v1",
      "name": "Moving Average Trend Following",
      "required_capabilities": ["sma", "crosses_above", "crosses_below"],
      "template": {}
    }
  ],
  "custom_strategy": {
    "allowed": true,
    "must_use_manifest_capabilities": true,
    "must_compile_before_backtest": true
  }
}
```

The model-facing instruction should be explicit:

```text
You may use a known strategy template if it fits the user request.
If no template fits, generate a custom upgoose Strategy IR using only manifest capabilities.
If the custom strategy requires unsupported indicators, fields, operators, state logic, or risk modules, return unsupported with exact missing capabilities.
```

## 5. Execution Compilation Contract

The compiler converts Strategy IR into something the current engine can run.

```text
upgoose Strategy IR
  -> normalize
  -> validate
  -> compile
  -> executable backtest config
  -> runBacktest
```

Compile output should be standard:

```json
{
  "ok": true,
  "engine": "upgoose_custom_v1",
  "config": {},
  "warnings": []
}
```

Unsupported output should be explicit:

```json
{
  "ok": false,
  "errors": [
    {
      "code": "UNSUPPORTED_INDICATOR",
      "message": "current manifest does not support macd",
      "path": "indicators[2]"
    }
  ]
}
```

Long term, compilation should have two stages:

```text
Semantic IR -> Standard execution plan -> Concrete engine config
```

This makes it easier to change data sources, engines, markets, or execution assumptions without changing how the LLM describes strategies.

## 6. Backtest Report Format

Backtest output should also be standardized through upgoose.

Example:

```json
{
  "ok": true,
  "upgoose_version": "0.1",
  "source_manifest": {},
  "strategy_spec": {},
  "execution_plan": {},
  "metrics": {
    "initial_capital": 10000,
    "final_value": 12800,
    "total_return": 0.28,
    "buy_hold_return": 0.18,
    "max_drawdown": -0.12,
    "trades": 18,
    "sample_size": 1200
  },
  "trades": [
    { "date": "2024-01-10", "side": "BUY", "price": 42000, "reason": "lower band break with bullish confirmation" }
  ],
  "chart": {
    "series": [],
    "markers": []
  },
  "assumptions": [],
  "limitations": []
}
```

The chat UI and Backtest Chart should bind to the report format, not to temporary internal engine objects.

## 7. LLM Integration

The LLM should not freely invent JSON.

It should behave as if it is calling upgoose as a tool:

```text
System prompt:
You are using upgoose.
You can only generate strategies from the upgoose Manifest.
You must output upgoose Strategy IR.
If required capabilities are missing, return unsupported with exact gaps.
```

Ideal interaction:

```text
User: Build a Bollinger pullback confirmation strategy.

System gives model:
- user request
- upgoose data_manifest
- upgoose output contract
- known strategy templates, if available
- custom strategy rules

Model returns:
- status: ok
- strategy_spec: {...}

Backend:
- normalize
- validate
- compile
- backtest
- report

Frontend:
- chat summary
- collapsible Backtest Chart
- hoverable trade markers with date, side, price, and reason
```

## 8. Supporting More Strategies

Do not add a new one-off branch for every strategy.

upgoose should grow as a small strategy DSL.

### Indicator layer

Potential capabilities:

- `sma`
- `ema`
- `rsi`
- `macd`
- `atr`
- `adx`
- `boll`
- `rolling_std`
- `volume_sma`
- `slope`
- `highest`
- `lowest`
- `returns`
- `drawdown`

### Expression layer

Potential capabilities:

- `add`
- `sub`
- `mul`
- `div`
- `max`
- `min`
- `abs`
- `pct_change`
- `shift`
- `rolling`

### Condition layer

Potential capabilities:

- comparisons: `>`, `>=`, `<`, `<=`
- crosses: `crosses_above`, `crosses_below`
- touches: `touches_above`, `touches_below`
- consecutive N bars
- delayed confirmation
- stateful confirmation

### Pattern layer

Potential capabilities:

- bullish candle
- bearish candle
- lower shadow
- upper shadow
- bullish engulfing
- bearish engulfing
- breakout
- breakdown
- pullback
- retest

### Risk layer

Potential capabilities:

- fixed stop loss
- ATR stop loss
- trailing stop
- take profit
- max holding bars
- drawdown exit
- position sizing
- scale in / scale out

The model should only use capabilities present in the Manifest. The IR can keep expanding as the strategy set grows.

## 9. Recommended Module Structure

The current code should gradually converge toward:

```text
server/upgoose/
  manifest.mjs        # Data Capability Manifest
  prompt.mjs          # LLM system prompt and tool contract
  schema.mjs          # IR schema, validation, normalization
  compiler.mjs        # IR -> executable config
  indicators.mjs      # indicator calculations
  rule-engine.mjs     # rule interpreter
  report.mjs          # standard backtest report
  strategy-library.mjs # known strategy templates and custom strategy policy
  index.mjs           # aggregate exports
```

`server/index.mjs` should eventually orchestrate request flow, not own most of the upgoose logic.

## 10. One-Sentence Principle

upgoose is not just a way to make the model output runnable JSON.

upgoose is a model-readable, system-verifiable, engine-compilable, frontend-displayable strategy protocol.

The LLM understands user intent.

upgoose turns that intent into executable, auditable, reproducible strategy specifications.

The backtest engine executes.

The frontend displays the standardized report.

This is how the system can support more and more strategies without becoming a pile of one-off patches.
