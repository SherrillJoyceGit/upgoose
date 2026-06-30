export function buildUpgoosePrompt(manifest) {
  const range = manifest.available_range || {};
  return [
    'Return strict JSON only.',
    `Convert the user trading idea into upgoose v0.1 backtest IR for BTC/USDT spot 1d. Data range ${range.start_date} to ${range.end_date}. Recent 6 months means about 6 months before end_date.`,
    'Top object: {"status":"ok","strategy_spec":{},"questions":[],"unsupported_reasons":[],"assumptions":[],"warnings":[]}.',
    'strategy_spec requires: upgoose_version,name,intent,asset_scope,data_requirements,indicators,rules,portfolio,execution_assumptions,compliance.',
    'Use intent.task=backtest_strategy, asset BTC/USDT, indicators boll/rsi/atr/adx/volume_sma/sma, research_only compliance, fill_price close, fee_bps 8, slippage_bps 5, no shorts, no live trading.',
  ].join('\n');
}
