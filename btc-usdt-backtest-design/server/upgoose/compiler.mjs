export function compileUpgooseToBacktestConfig(strategySpec, manifest) {
  const errors = [];
  const warnings = [];

  if (!isSameAssetScope(strategySpec.asset_scope, manifest.asset_scope)) {
    errors.push({ code: 'UNSUPPORTED_ASSET', message: 'upgoose custom engine currently supports BTC/USDT spot daily backtests.', path: 'asset_scope' });
  }

  const dateErrors = validateDateRange(strategySpec.data_requirements, manifest.available_range);
  errors.push(...dateErrors);
  if (errors.length) return { ok: false, errors, warnings };

  const indicators = Array.isArray(strategySpec.indicators) ? strategySpec.indicators : [];
  const smaIndicators = indicators.filter((item) => (item.kind || item.type) === 'sma').sort((a, b) => a.window - b.window);
  const rsiIndicator = indicators.find((item) => (item.kind || item.type) === 'rsi');
  const fastSma = smaIndicators[0];
  const slowSma = smaIndicators.at(-1);
  const entryConditions = flattenRuleGroup(strategySpec.rules?.entry);
  const exitConditions = flattenRuleGroup(strategySpec.rules?.exit);
  const rsiEntry = rsiIndicator ? findNumericCondition(entryConditions, rsiIndicator.id, '<') : null;
  const crossUp = fastSma && slowSma ? findCrossCondition(entryConditions, fastSma.id, 'crosses_above', slowSma.id) : null;
  const crossDown = fastSma && slowSma ? findCrossCondition(exitConditions, fastSma.id, 'crosses_below', slowSma.id) : null;
  const legacyIndicatorOnly = indicators.every((item) => ['sma', 'rsi'].includes(item.kind || item.type));
  const legacyEntryOnly = entryConditions.length <= 2 && entryConditions.every((condition) => condition === crossUp || condition === rsiEntry);
  const legacyExitOnly = exitConditions.length === 0 || (exitConditions.length === 1 && exitConditions[0] === crossDown);
  const canUseLegacyEngine = legacyIndicatorOnly && legacyEntryOnly && legacyExitOnly && smaIndicators.length >= 2 && rsiIndicator && crossUp && rsiEntry;

  if (canUseLegacyEngine) {
    if (!crossDown) warnings.push('Exit rule does not include SMA cross down; the legacy engine still applies its built-in RSI overheated exit.');
    return {
      ok: true,
      engine: 'btc_usdt_ma_rsi_v1',
      config: {
        engine: 'btc_usdt_ma_rsi_v1',
        symbol: 'BTC/USDT',
        startDate: strategySpec.data_requirements.start_date,
        endDate: strategySpec.data_requirements.end_date,
        initialCapital: Number(strategySpec.portfolio.initial_capital || 10000),
        fastWindow: fastSma.window,
        slowWindow: slowSma.window,
        rsiWindow: rsiIndicator.window,
        rsiCeiling: Number(rsiEntry.right),
        feeBps: Number(strategySpec.execution_assumptions.fee_bps ?? 8),
        slippageBps: Number(strategySpec.execution_assumptions.slippage_bps ?? 5),
        positionSizing: Number(strategySpec.portfolio.position_sizing?.value ?? 1),
      },
      warnings,
    };
  }

  return {
    ok: true,
    engine: 'upgoose_custom_v1',
    config: {
      engine: 'upgoose_custom_v1',
      symbol: 'BTC/USDT',
      startDate: strategySpec.data_requirements.start_date,
      endDate: strategySpec.data_requirements.end_date,
      initialCapital: Number(strategySpec.portfolio?.initial_capital || 10000),
      feeBps: Number(strategySpec.execution_assumptions?.fee_bps ?? 8),
      slippageBps: Number(strategySpec.execution_assumptions?.slippage_bps ?? 5),
      positionSizing: Number(strategySpec.portfolio?.position_sizing?.value ?? 1),
      indicators,
      rules: strategySpec.rules || {},
      risk: strategySpec.risk || strategySpec.risk_management || {},
    },
    warnings: [
      ...warnings,
      'Compiled with upgoose_custom_v1 rule interpreter. Unsupported live-trading features are ignored; fills remain close-price research fills.',
    ],
  };
}

function isSameAssetScope(left, right) {
  return left?.asset_class === right?.asset_class
    && left?.venue === right?.venue
    && left?.timeframe === right?.timeframe
    && left?.symbols?.[0] === right?.symbols?.[0];
}

function flattenRuleGroup(group) {
  if (!group || typeof group !== 'object') return [];
  if (Array.isArray(group.all)) return group.all;
  if (Array.isArray(group.any)) return group.any;
  return [];
}

function findNumericCondition(conditions, left, op) {
  return conditions.find((condition) => condition.left === left && condition.op === op && Number.isFinite(Number(condition.right)));
}

function findCrossCondition(conditions, left, op, right) {
  return conditions.find((condition) => condition.left === left && condition.op === op && condition.right === right);
}

function validateDateRange(dataRequirements, availableRange) {
  const errors = [];
  if (!dataRequirements?.start_date || !dataRequirements?.end_date) {
    errors.push({ code: 'MISSING_REQUIRED_FIELD', message: 'data_requirements.start_date and end_date are required.', path: 'data_requirements' });
    return errors;
  }
  if (dataRequirements.start_date < availableRange.start_date || dataRequirements.end_date > availableRange.end_date) {
    errors.push({ code: 'OUT_OF_RANGE', message: `Requested range ${dataRequirements.start_date} to ${dataRequirements.end_date} is outside available range ${availableRange.start_date} to ${availableRange.end_date}.`, path: 'data_requirements' });
  }
  if (dataRequirements.start_date > dataRequirements.end_date) {
    errors.push({ code: 'OUT_OF_RANGE', message: 'data_requirements.start_date must be before end_date.', path: 'data_requirements' });
  }
  return errors;
}
