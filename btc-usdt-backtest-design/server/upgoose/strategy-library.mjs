export function buildUpgooseStrategyLibrary() {
  return {
    coverage_policy: 'Upgoose does not hardcode every known trading strategy. It exposes a strategy semantic IR that can represent known templates and custom user strategies when the manifest can supply the required data, indicators, expressions, and execution assumptions.',
    built_in_templates: [
      {
        id: 'ma_rsi_momentum_v1',
        name: 'SMA crossover with RSI filter',
        description: 'Fast/slow SMA cross entry with RSI threshold and optional SMA cross exit.',
        typical_indicators: ['sma', 'rsi'],
        preferred_engine: 'btc_usdt_ma_rsi_v1',
      },
      {
        id: 'boll_rsi_mean_reversion_v1',
        name: 'BOLL + RSI mean reversion swing',
        description: 'Bollinger lower-band oversold entry, RSI confirmation, optional ADX range filter, volume confirmation, candlestick confirmation, middle-band or RSI recovery exit, ATR stop.',
        typical_indicators: ['boll', 'rsi', 'atr', 'adx', 'volume_sma'],
        preferred_engine: 'upgoose_custom_v1',
      },
      {
        id: 'trend_pullback_v1',
        name: 'Trend pullback with slope and volume filter',
        description: 'Trend filter from moving averages/slope, pullback entry, volume-derived confirmation, and dynamic stop rules.',
        typical_indicators: ['sma', 'slope', 'volume_sma', 'atr'],
        preferred_engine: 'upgoose_custom_v1',
      },
    ],
    custom_strategy_ir: {
      status: 'supported_when_manifest_capable',
      instruction: 'If no built-in template matches the user request, generate a custom upgoose strategy_spec instead of returning unsupported, as long as every referenced field, indicator, operator, expression, pattern, and execution feature exists in the manifest.',
      extension_rule: 'When a valid user strategy uses a concept not named in built_in_templates but expressible with manifest capabilities, encode it in custom_strategy_ir and add clear warnings/assumptions so the IR can be promoted into a named template later.',
    },
  };
}

export function buildUpgooseCustomStrategyPolicy() {
  return {
    all_known_strategies_answer: 'No. Upgoose should not claim it contains every known strategy. It contains a growing strategy semantic IR plus a small strategy library. New strategies are represented as custom IR when data_manifest and execution_capabilities can support them.',
    model_instructions: [
      'First try to map the user request to built_in_templates.',
      'If no template matches, build a custom strategy_spec using indicators, expressions, rule groups, risk rules, candlestick patterns, and execution assumptions declared by the manifest.',
      'Only return unsupported when the requested strategy requires data, indicators, operators, timeframes, assets, or execution behavior outside the manifest.',
      'Prefer preserving the user strategy semantics over forcing the request into an old default strategy.',
    ],
  };
}
