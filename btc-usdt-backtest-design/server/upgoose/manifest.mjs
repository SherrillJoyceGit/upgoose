import { buildUpgooseCustomStrategyPolicy, buildUpgooseStrategyLibrary } from './strategy-library.mjs';

export function buildUpgooseDataManifest(candles) {
  if (!Array.isArray(candles) || candles.length === 0) {
    throw new Error('Cannot build upgoose data manifest without candles.');
  }
  const first = candles[0];
  const last = candles.at(-1);
  return {
    upgoose_version: '0.1',
    source: {
      id: 'btc_usdt_daily_market_data',
      description: 'BTC/USDT daily OHLCV candles loaded from the configured market data store.',
    },
    asset_scope: {
      asset_class: 'crypto',
      venue: 'spot',
      symbols: ['BTC/USDT'],
      timeframe: '1d',
    },
    available_range: {
      start_date: first.time,
      end_date: last.time,
      rows: candles.length,
    },
    available_fields: ['open', 'high', 'low', 'close', 'volume'],
    supported_indicators: ['sma', 'rsi', 'atr', 'adx', 'volume_sma', 'slope', 'rolling_std', 'boll', 'bollinger'],
    supported_operators: ['>', '>=', '<', '<=', '=', '!=', 'crosses_above', 'crosses_below', 'touches_above', 'touches_below'],
    execution_capabilities: {
      engines: ['btc_usdt_ma_rsi_v1', 'upgoose_custom_v1'],
      fill_prices: ['close'],
      supports_fractional_position_sizing: true,
      supports_shorting: false,
      supports_live_trading: false,
      custom_rule_groups: ['all', 'any'],
      custom_risk_rules: ['atr_stop', 'percent_stop', 'entry_price_reference'],
      custom_expression_refs: ['prev.open', 'prev.high', 'prev.low', 'prev.close', 'prev.volume', 'open_1', 'high_1', 'low_1', 'close_1'],
      custom_expression_ops: ['add', 'sub', 'mul', 'div', 'offset', 'indicator'],
      candlestick_patterns: ['bullish_lower_shadow', 'bullish_engulfing', 'bearish_engulfing', 'bullish_candle', 'bearish_candle'],
    },
    constraints: {
      min_indicator_window: 2,
      max_indicator_window: 180,
      max_warmup_bars: 180,
    },
  };
}

export function buildUpgooseMcpContract(manifest) {
  const strategyLibrary = buildUpgooseStrategyLibrary();
  const customStrategyPolicy = buildUpgooseCustomStrategyPolicy();
  return {
    protocol: 'mcp',
    mcp_version: 'upgoose-mcp-0.1',
    server: {
      name: 'upgoose',
      description: 'Generate and validate executable research-only BTC/USDT backtest strategy specs.',
    },
    tools: [
      {
        name: 'upgoose.create_strategy_spec',
        description: 'Convert a user strategy request into an upgoose v0.1 strategy_spec when supported.',
        input_schema: {
          type: 'object',
          required: ['user_request', 'data_manifest'],
          properties: {
            user_request: { type: 'string' },
            data_manifest: { type: 'object' },
          },
        },
        output_schema: {
          type: 'object',
          required: ['status'],
          properties: {
            status: { type: 'string', enum: ['ok', 'needs_clarification', 'unsupported'] },
            strategy_spec: { type: ['object', 'null'] },
            questions: { type: 'array', items: { type: 'string' } },
            unsupported_reasons: { type: 'array', items: { type: 'string' } },
            assumptions: { type: 'array', items: { type: 'string' } },
            warnings: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      {
        name: 'upgoose.validate_strategy_spec',
        description: 'Check whether a strategy_spec only uses supported upgoose data, indicators, operators, and execution assumptions.',
        input_schema: { type: 'object', required: ['strategy_spec'], properties: { strategy_spec: { type: 'object' } } },
      },
    ],
    capabilities: {
      data_manifest: manifest,
      strategy_library: strategyLibrary,
      custom_strategy_policy: customStrategyPolicy,
      allowed_indicators: manifest.supported_indicators,
      allowed_operators: manifest.supported_operators,
      allowed_fields: manifest.available_fields,
      execution_capabilities: manifest.execution_capabilities,
      constraints: manifest.constraints,
      supported_strategy_shape: {
        required_strategy_spec_fields: ['upgoose_version', 'intent', 'asset_scope', 'data_requirements', 'indicators', 'rules', 'portfolio', 'execution_assumptions', 'compliance'],
        rule_groups: ['all', 'any'],
        condition_shape: {
          left: 'indicator id, field, numeric value, or expression object',
          op: manifest.supported_operators,
          right: 'indicator id, field, numeric value, or expression object',
          optional: ['reason', 'consecutive', 'delay'],
        },
        expression_refs: manifest.execution_capabilities.custom_expression_refs,
        expression_ops: manifest.execution_capabilities.custom_expression_ops,
        candlestick_patterns: manifest.execution_capabilities.candlestick_patterns,
        risk_stop_loss: [
          { type: 'atr', fields: ['indicator', 'multiple'] },
          { type: 'percent', fields: ['value'] },
        ],
      },
      defaults: {
        initial_capital: 10000,
        fee_bps: 8,
        slippage_bps: 5,
        position_sizing: 1,
      },
      unsupported_policy: [
        'Do not invent indicators, operators, fields, assets, timeframes, execution features, or data sources outside this contract.',
        'If the user asks for unsupported assets, non-daily timeframes, shorting, leverage, futures, options, live trading, external data, or unsupported indicators, return status unsupported with clear unsupported_reasons.',
        'If the request is ambiguous but appears supportable, return needs_clarification with questions instead of guessing core strategy logic.',
      ],
    },
    response_contract: {
      transport: 'json_object',
      tool: 'upgoose.create_strategy_spec',
      tool_result_shape: {
        status: 'ok|needs_clarification|unsupported',
        strategy_spec: 'object|null',
        questions: [],
        unsupported_reasons: [],
        assumptions: [],
        warnings: [],
      },
    },
  };
}
