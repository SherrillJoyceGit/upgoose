# Upgoose Implementation Plan

This plan integrates `upgoose` into the current BTC/USDT backtest prototype with minimal disruption.

## Phase 1: Add the Standard

Create a small `upgoose` module:

```text
server/upgoose/
  schema.ts
  manifest.ts
  validate.ts
  compile.ts
```

Responsibilities:

- `manifest.ts`: build `UpgooseDataManifest` from loaded candles.
- `validate.ts`: validate model output against `upgoose-json-schema.json` and semantic constraints.
- `compile.ts`: convert supported `UpgooseStrategySpec` objects into the current MA/RSI engine config.

## Phase 2: Move Model Output to Upgoose

Change the strategy flow from:

```text
generateStrategyFromPrompt(prompt, candles) -> engine config
```

to:

```text
generateUpgooseSpecFromPrompt(prompt, manifest) -> strategy spec
validateUpgooseSpec(strategy spec, manifest)
compileUpgooseToBacktestConfig(strategy spec)
runBacktest(candles, compiled config)
```

The model prompt should include:

- user request
- `UpgooseDataManifest`
- output envelope from `model-contract.md`
- JSON Schema name and version

It should not include database table names or raw candle arrays.

## Phase 3: Preserve Existing Engine

Do not rewrite `runBacktest` first. Keep it as the execution target and add a compiler in front of it.

The first compiler supports only:

- fast SMA
- slow SMA
- RSI
- entry: SMA cross up and RSI below threshold
- exit: SMA cross down or RSI above threshold

Everything else returns a structured unsupported error.

## Phase 4: Standardize Reports

Wrap the current backtest output as `UpgooseBacktestReport`:

```json
{
  "ok": true,
  "upgoose_version": "0.1",
  "source_manifest": {},
  "strategy_spec": {},
  "execution_plan": {},
  "metrics": {},
  "trades": [],
  "assumptions": [],
  "limitations": []
}
```

This makes UI display and AI digest generation stable even if the engine changes later.

## Phase 5: Audit Trail

Persist these fields with each strategy run:

- `upgoose_version`
- `source_manifest`
- `strategy_spec`
- `execution_plan`
- `model`
- `prompt_version`
- `input_hash`
- `output_hash`
- `validation_errors`

This allows deterministic debugging when a model output changes or a strategy no longer compiles.

## Suggested API Changes

### POST /api/ai/strategy

Current behavior returns:

```json
{
  "ok": true,
  "strategy": {},
  "backtest": {}
}
```

Recommended response:

```json
{
  "ok": true,
  "sessionId": "session-id",
  "upgoose": {
    "manifest": {},
    "strategy_spec": {},
    "execution_plan": {},
    "report": {}
  }
}
```

### POST /api/upgoose/validate

Optional but useful during development:

```json
{
  "strategy_spec": {}
}
```

Returns validation and compiler diagnostics without running a backtest.

## Migration Notes

- Keep the existing `buildCryptoPlaybook` only as a compatibility view.
- Treat `playbook` as display/output, not as the model's primary contract.
- The primary model output should become `UpgooseStrategySpec`.
- The primary engine input should remain the compiled config until the engine itself is generalized.
