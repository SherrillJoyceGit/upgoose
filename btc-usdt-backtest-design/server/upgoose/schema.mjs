export function extractUpgooseModelPayload(parsed) {
  if (!parsed || typeof parsed !== 'object') {
    return { envelope: {}, status: 'ok', strategySpec: null };
  }
  const unwrapped = unwrapUpgooseMcpToolResult(parsed);
  if (unwrapped !== parsed) return extractUpgooseModelPayload(unwrapped);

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
  const normalizedStrategySpec = normalizeUpgooseStrategySpec(strategySpec);
  const validation = validateUpgooseStrategySpec(normalizedStrategySpec);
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
    strategySpec: normalizedStrategySpec,
  };
}

export function normalizeUpgooseStrategySpec(spec) {
  if (!spec || typeof spec !== 'object') return spec;
  const hasStrategyShape = Array.isArray(spec.indicators) || spec.rules || spec.asset_scope || spec.data_requirements;
  if (!hasStrategyShape) return spec;
  const intent = spec.intent && typeof spec.intent === 'object' ? spec.intent : {};
  const compliance = spec.compliance && typeof spec.compliance === 'object' ? spec.compliance : {};
  return {
    ...spec,
    upgoose_version: spec.upgoose_version || '0.1',
    intent: {
      ...intent,
      original_task: intent.task && intent.task !== 'backtest_strategy' ? intent.task : intent.original_task,
      task: 'backtest_strategy',
    },
    compliance: {
      mode: compliance.mode || 'research_only',
      no_personalized_advice: compliance.no_personalized_advice ?? true,
      show_backtest_disclaimer: compliance.show_backtest_disclaimer ?? true,
      ...compliance,
    },
  };
}

export function validateUpgooseStrategySpec(spec) {
  const normalized = normalizeUpgooseStrategySpec(spec);
  const errors = [];
  if (!normalized || typeof normalized !== 'object') {
    return { ok: false, errors: [{ code: 'INVALID_SCHEMA', message: 'strategy_spec must be an object.' }] };
  }
  requireField(errors, normalized.upgoose_version === '0.1', 'upgoose_version must be 0.1.', 'upgoose_version');
  requireField(errors, normalized.intent?.task === 'backtest_strategy', 'intent.task must be backtest_strategy.', 'intent.task');
  requireField(errors, normalized.asset_scope?.asset_class === 'crypto', 'asset_scope.asset_class must be crypto.', 'asset_scope.asset_class');
  requireField(errors, normalized.asset_scope?.symbols?.[0] === 'BTC/USDT', 'asset_scope.symbols must contain BTC/USDT.', 'asset_scope.symbols');
  requireField(errors, Array.isArray(normalized.indicators) && normalized.indicators.length > 0, 'indicators must be a non-empty array.', 'indicators');
  requireField(errors, normalized.rules?.entry && normalized.rules?.exit, 'rules.entry and rules.exit are required.', 'rules');
  requireField(errors, normalized.compliance?.mode === 'research_only', 'compliance.mode must be research_only.', 'compliance.mode');
  requireField(errors, normalized.compliance?.no_personalized_advice === true, 'compliance.no_personalized_advice must be true.', 'compliance.no_personalized_advice');
  return { ok: errors.length === 0, errors };
}

function unwrapUpgooseMcpToolResult(value) {
  if (!value || typeof value !== 'object') return value;
  const toolName = value.tool || value.tool_name || value.name;
  if (isUpgooseToolName(toolName)) {
    if (value.result && typeof value.result === 'object') return value.result;
    if (value.arguments && typeof value.arguments === 'object') return value.arguments;
    if (value.input && typeof value.input === 'object') return value.input;
  }
  if (value.mcp && typeof value.mcp === 'object') {
    if (value.mcp.tool_result && typeof value.mcp.tool_result === 'object') return value.mcp.tool_result;
    if (value.mcp.result && typeof value.mcp.result === 'object') return value.mcp.result;
  }
  if (Array.isArray(value.content)) {
    const toolPart = value.content.find((part) => part && typeof part === 'object' && (part.type === 'tool_result' || isUpgooseToolName(part.tool || part.tool_name || part.name)));
    if (toolPart) {
      if (toolPart.result && typeof toolPart.result === 'object') return toolPart.result;
      if (toolPart.json && typeof toolPart.json === 'object') return toolPart.json;
      if (toolPart.arguments && typeof toolPart.arguments === 'object') return toolPart.arguments;
    }
  }
  return value;
}

function isUpgooseToolName(name) {
  return typeof name === 'string' && name.startsWith('upgoose.');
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
