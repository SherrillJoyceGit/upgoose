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
    supported_indicators: ['sma', 'rsi', 'atr', 'adx', 'volume_sma', 'slope'],
    supported_operators: ['>', '>=', '<', '<=', '=', '!=', 'crosses_above', 'crosses_below'],
    execution_capabilities: {
      engines: ['btc_usdt_ma_rsi_v1', 'upgoose_custom_v1'],
      fill_prices: ['close'],
      supports_fractional_position_sizing: true,
      supports_shorting: false,
      supports_live_trading: false,
      custom_rule_groups: ['all', 'any'],
      custom_risk_rules: ['atr_stop', 'percent_stop', 'entry_price_reference'],
    },
    constraints: {
      min_indicator_window: 2,
      max_indicator_window: 180,
      max_warmup_bars: 180,
    },
  };
}

export function buildUpgoosePrompt(manifest) {
  return [
    '你是 upgoose 策略编译助手。必须只输出一个 JSON object，不要 Markdown，不要代码块。',
    '你的任务是把用户自然语言策略需求转换成 upgoose v0.1 策略规格。',
    '只能使用 data_manifest 中声明的数据、指标、操作符、日期范围和执行能力。',
    '不要生成 SQL，不要提及数据库表名，不要输出真实交易或买卖建议。',
    '输出一个顶层 JSON object：{"status":"ok|needs_clarification|unsupported","strategy_spec":{},"questions":[],"unsupported_reasons":[],"assumptions":[],"warnings":[]}。不要再额外包一层 envelope。',
    '当 status 为 ok 时，strategy_spec 必须包含 upgoose_version、intent、asset_scope、data_requirements、indicators、rules、portfolio、execution_assumptions、compliance。',
    '优先生成 upgoose_custom_v1 可执行格式：indicators 支持 sma、rsi、atr、adx、volume_sma、slope；rules.entry/rules.exit 支持 all/any 条件组，每个条件为 {"left":"指标或字段","op":">|>=|<|<=|=|!=|crosses_above|crosses_below","right":"指标或数字或字段","reason":"可选","consecutive":"可选，连续满足N根K线"}。',
    '字段可引用 close、open、high、low、volume、entry_price、unrealized_return。ATR 动态止损用 risk.stop_loss={"type":"atr","indicator":"atr_14","multiple":2}；百分比止损用 {"type":"percent","value":0.08}。',
    '如果用户没有指定参数，可使用默认 initial_capital=10000、fee_bps=8、slippage_bps=5、position_sizing=1。',
    'compliance 必须为 {"mode":"research_only","no_personalized_advice":true,"show_backtest_disclaimer":true}.',
    `data_manifest: ${JSON.stringify(manifest)}`,
  ].join('\n');
}

export function extractUpgooseModelPayload(parsed) {
  if (!parsed || typeof parsed !== 'object') {
    return { envelope: {}, status: 'ok', strategySpec: null };
  }
  const nestedEnvelope = parsed.envelope && typeof parsed.envelope === 'object' ? parsed.envelope : null;
  const envelope = nestedEnvelope || parsed;
  const status = envelope.status || parsed.status || 'ok';
  const strategySpec = parsed.strategy_spec
    || parsed.spec
    || parsed.playbook
    || nestedEnvelope?.strategy_spec
    || nestedEnvelope?.spec
    || nestedEnvelope?.playbook
    || (looksLikeStrategySpec(envelope) ? envelope : parsed);
  return { envelope, status, strategySpec };
}

export function normalizeUpgooseModelOutput(parsed, rawText = '') {
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('大模型没有返回 upgoose JSON object。');
  }
  const { envelope, status, strategySpec } = extractUpgooseModelPayload(parsed);
  if (status === 'needs_clarification') {
    const questions = Array.isArray(envelope.questions) ? envelope.questions.join('；') : '';
    throw new Error(`upgoose 需要补充信息：${questions || '请补充策略意图。'}`);
  }
  if (status === 'unsupported') {
    const reasons = Array.isArray(envelope.unsupported_reasons) ? envelope.unsupported_reasons.join('；') : '';
    throw new Error(`upgoose 暂不支持该策略：${reasons || rawText.slice(0, 180)}`);
  }
  if (status !== 'ok') {
    throw new Error(`upgoose 返回了未知状态：${status}`);
  }
  const validation = validateUpgooseStrategySpec(strategySpec);
  if (!validation.ok) {
    throw new Error(`upgoose 策略规格校验失败：${validation.errors.map((item) => item.message).join('；')}`);
  }
  return {
    envelope: {
      status,
      questions: Array.isArray(envelope.questions) ? envelope.questions : [],
      unsupported_reasons: Array.isArray(envelope.unsupported_reasons) ? envelope.unsupported_reasons : [],
      assumptions: Array.isArray(envelope.assumptions) ? envelope.assumptions : [],
      warnings: Array.isArray(envelope.warnings) ? envelope.warnings : [],
    },
    strategySpec,
  };
}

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

export function buildUpgooseBacktestReport(manifest, strategySpec, executionPlan, backtest) {
  const metrics = backtest?.metrics || {};
  return {
    ok: Boolean(backtest?.ok && executionPlan?.ok),
    upgoose_version: '0.1',
    source_manifest: manifest,
    strategy_spec: strategySpec,
    execution_plan: executionPlan,
    metrics: backtest?.ok ? {
      initial_capital: metrics.initialCapital,
      final_value: metrics.finalValue,
      total_return: metrics.totalReturn,
      buy_hold_return: metrics.buyHoldReturn,
      max_drawdown: metrics.maxDrawdown,
      annualized_volatility: metrics.annualizedVolatility,
      trades: metrics.trades,
      sample_size: metrics.sampleSize,
    } : undefined,
    trades: Array.isArray(backtest?.trades) ? backtest.trades.map((trade) => ({
      date: trade.date,
      side: trade.side,
      price: trade.price,
      reason: trade.reason,
    })) : [],
    assumptions: [
      'Data access was mediated through an upgoose data manifest; the model did not receive SQL or table names.',
      ...(Array.isArray(backtest?.assumptions) ? backtest.assumptions : []),
    ],
    limitations: [
      ...(Array.isArray(executionPlan?.warnings) ? executionPlan.warnings : []),
      ...(Array.isArray(backtest?.limitations) ? backtest.limitations : []),
    ],
  };
}

export function validateUpgooseStrategySpec(spec) {
  const errors = [];
  if (!spec || typeof spec !== 'object') {
    return { ok: false, errors: [{ code: 'INVALID_SCHEMA', message: 'strategy_spec must be an object.' }] };
  }
  requireField(errors, spec.upgoose_version === '0.1', 'upgoose_version must be 0.1.', 'upgoose_version');
  requireField(errors, spec.intent?.task === 'backtest_strategy', 'intent.task must be backtest_strategy.', 'intent.task');
  requireField(errors, spec.asset_scope?.asset_class === 'crypto', 'asset_scope.asset_class must be crypto.', 'asset_scope.asset_class');
  requireField(errors, spec.asset_scope?.symbols?.[0] === 'BTC/USDT', 'asset_scope.symbols must contain BTC/USDT.', 'asset_scope.symbols');
  requireField(errors, Array.isArray(spec.indicators) && spec.indicators.length > 0, 'indicators must be a non-empty array.', 'indicators');
  requireField(errors, spec.rules?.entry && spec.rules?.exit, 'rules.entry and rules.exit are required.', 'rules');
  requireField(errors, spec.compliance?.mode === 'research_only', 'compliance.mode must be research_only.', 'compliance.mode');
  requireField(errors, spec.compliance?.no_personalized_advice === true, 'compliance.no_personalized_advice must be true.', 'compliance.no_personalized_advice');
  return { ok: errors.length === 0, errors };
}

function requireField(errors, condition, message, path) {
  if (!condition) errors.push({ code: 'MISSING_REQUIRED_FIELD', message, path });
}

function looksLikeStrategySpec(value) {
  return Boolean(value && typeof value === 'object' && (
    value.upgoose_version === '0.1'
    || value.intent?.task === 'backtest_strategy'
    || value.asset_scope
    || value.indicators
    || value.rules
  ));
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
