const shell = document.getElementById('shell');
const messagesBox = document.getElementById('messages');
const runner = document.getElementById('runner');
const runnerLabel = document.getElementById('runnerLabel');
const statusText = document.getElementById('statusText');
const statusDot = document.getElementById('statusDot');
const modelForm = document.getElementById('modelForm');
const strategyRecords = document.getElementById('strategyRecords');
const chartPanel = document.getElementById('chatChartPanel');
const chartScroll = document.getElementById('chartScroll');
const chartTooltip = document.getElementById('chartTooltip');
const authScreen = document.getElementById('authScreen');
const loginForm = document.getElementById('loginForm');
const authStatus = document.getElementById('authStatus');
const currentUserName = document.getElementById('currentUserName');
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

let state = { user: null, market: null, strategy: null, backtest: null, upgooseManifest: null, upgooseMcp: null, upgooseReport: null, sessionId: loadSessionId() };
let chartState = { backtest: null, points: [], tradePoints: [], hoverIndex: null };
let pendingSince = 0;
let runnerTimer = 0;

init();

document.getElementById('navToggle').addEventListener('click', () => shell.classList.toggle('nav-closed'));
document.getElementById('rightToggle').addEventListener('click', () => shell.classList.toggle('right-closed'));
document.getElementById('themeButton').addEventListener('click', toggleTheme);
document.getElementById('clearButton').addEventListener('click', clearConversation);
document.getElementById('newStrategyButton').addEventListener('click', newStrategySession);
document.getElementById('marketplaceButton').addEventListener('click', openMarketplace);
document.getElementById('strategyChat').addEventListener('submit', submitStrategyPrompt);
document.getElementById('useModelApi').addEventListener('click', markModelApiInUse);
document.getElementById('backtestChart').addEventListener('pointermove', handleChartPointerMove);
document.getElementById('backtestChart').addEventListener('pointerleave', hideChartTooltip);
chartScroll.addEventListener('scroll', hideChartTooltip);
modelForm.addEventListener('submit', saveModelConfig);
loginForm.addEventListener('submit', login);
document.getElementById('logoutButton').addEventListener('click', logout);

async function init() {
  setStatus('checking auth', false);
  try {
    const response = await fetch('/api/auth/me');
    const data = await response.json();
    if (!data.ok) throw new Error(data.error || '请先登录。');
    state.user = data.user;
    showApp();
    await loadApp();
  } catch {
    showLogin();
  }
}

async function loadApp() {
  setStatus('loading market', false);
  await loadMarket();
  await loadUpgooseManifest();
  await loadModelConfig();
  await loadStrategyRecords();
  const savedSession = (state.sessions || []).find((item) => item.session_id === state.sessionId);
  if (savedSession) {
    await selectStrategySession(state.sessionId, { quiet: true });
  } else {
    setStatus('ready', true);
  }
}

async function login(event) {
  event.preventDefault();
  authStatus.textContent = '登录中...';
  authStatus.className = 'auth-status';
  const response = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(Object.fromEntries(new FormData(loginForm).entries())),
  });
  const data = await response.json();
  if (!data.ok) {
    authStatus.textContent = data.error || '登录失败';
    authStatus.className = 'auth-status bad';
    return;
  }
  state.user = data.user;
  state.sessionId = loadSessionId();
  loginForm.reset();
  showApp();
  await loadApp();
}

async function logout() {
  await fetch('/api/auth/logout', { method: 'POST' });
  state.user = null;
  state.sessions = [];
  localStorage.removeItem('strategySessionId');
  state.sessionId = createSessionId();
  resetCurrentView('请登录后继续。');
  showLogin();
}

function showLogin() {
  authScreen.hidden = false;
  shell.hidden = true;
  authStatus.textContent = '请输入测试账号。';
  authStatus.className = 'auth-status';
  setStatus('login required', false);
}

function showApp() {
  authScreen.hidden = true;
  shell.hidden = false;
  currentUserName.textContent = state.user?.displayName || state.user?.username || 'signed in';
  applyPermissions();
}

function hasPermission(permission) {
  return (state.user?.permissions || []).includes(permission);
}

function applyPermissions() {
  document.querySelector('#strategyChat button[type="submit"]').hidden = !hasPermission('ai.strategy.generate');
  document.querySelector('#modelForm button[type="submit"]').hidden = !hasPermission('ai.config.write');
  document.getElementById('useModelApi').hidden = !hasPermission('ai.config.write');
}

async function loadMarket() {
  const response = await fetch('/api/market/btcusdt');
  const data = await response.json();
  if (!data.candles) throw new Error(data.error || '无法读取 BTC/USDT 数据');
  state.market = data;
  document.getElementById('dataRange').textContent = `${data.range.start} → ${data.range.end}`;
  document.getElementById('lastPrice').textContent = money.format(data.latest.close);
  const source = data.source?.import
    ? `import ${data.source.import.importId} / ${data.source.import.source}`
    : data.source?.table || 'market_data_imports';
  document.getElementById('sourceStatus').textContent = source;
}

async function loadUpgooseManifest() {
  const status = document.getElementById('upgooseStatus');
  try {
    const response = await fetch('/api/upgoose/manifest');
    const data = await response.json();
    if (!data.ok) throw new Error(data.error || '无法读取 upgoose manifest');
    state.upgooseManifest = data.manifest;
    state.upgooseMcp = data.mcp || null;
    status.textContent = `${data.manifest.upgoose_version} / ${data.manifest.available_range.rows} rows`;
    status.className = 'env-muted good';
    renderUpgooseManifest(data.manifest);
  } catch (error) {
    status.textContent = 'unavailable';
    status.className = 'env-muted bad';
    document.getElementById('upgooseManifestPreview').textContent = error.message || String(error);
  }
}

async function loadModelConfig() {
  const response = await fetch('/api/ai/config');
  const config = await response.json();
  if (!config.connected) return;
  modelForm.elements.apiBaseUrl.value = config.apiBaseUrl || '';
  modelForm.elements.model.value = config.model || 'gpt-4.1-mini';
  const status = document.getElementById('modelStatus');
  status.textContent = `已连接 ${config.model} ${config.apiKeyMasked}`;
  status.className = 'env-muted good';
}

async function saveModelConfig(event) {
  event.preventDefault();
  const status = document.getElementById('modelStatus');
  status.textContent = '正在测试大模型 API...';
  status.className = 'env-muted';
  const payload = { ...Object.fromEntries(new FormData(modelForm).entries()), test: true };
  const response = await fetch('/api/ai/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!data.ok) {
    status.textContent = data.error || '连接失败';
    status.className = 'env-muted bad';
    addMessage('system', status.textContent);
    return;
  }
  status.textContent = `测试通过 ${data.config.model} ${data.config.apiKeyMasked}`;
  status.className = 'env-muted good';
  addMessage('system', '自定义大模型 API 测试通过。现在可以在中间聊天框输入策略需求。');
}

function markModelApiInUse() {
  const status = document.getElementById('modelStatus');
  const ok = status.classList.contains('good');
  status.textContent = ok ? '已启用当前 API' : '请先 Test';
  status.className = ok ? 'env-muted good' : 'env-muted bad';
}

async function submitStrategyPrompt(event) {
  event.preventDefault();
  const input = document.getElementById('agentInput');
  const prompt = input.value.trim();
  if (!prompt) return;
  input.value = '';
  addMessage('user', prompt);
  startRunner('生成策略');
  setStatus('calling model', false);
  try {
    const response = await fetch('/api/ai/strategy', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt, sessionId: state.sessionId, allowFallback: true }),
    });
    const data = await response.json();
    if (!data.ok) throw new Error(data.error || '策略生成失败');
    state.sessionId = data.sessionId || state.sessionId;
    localStorage.setItem('strategySessionId', state.sessionId);
    state.strategy = data.strategy;
    state.backtest = data.backtest;
    state.upgooseReport = data.upgoose || null;
    renderStrategy(data.strategy);
    renderBacktest(data.backtest);
    renderUpgooseReport(state.upgooseReport);
    addMessage('assistant', strategyMessage(data.strategy, data.backtest), {
      strategy: data.strategy,
      backtest: data.backtest,
      openBacktest: true,
      runId: data.runId,
    });
    await loadStrategyRecords();
    finishRunner('已生成');
    setStatus('ready', true);
  } catch (error) {
    try {
      setStatus('browser fallback', false);
      const data = await generateStrategyViaBrowser(prompt, error);
      state.sessionId = data.sessionId || state.sessionId;
      localStorage.setItem('strategySessionId', state.sessionId);
      state.strategy = data.strategy;
      state.backtest = data.backtest;
      state.upgooseReport = data.upgoose || null;
      renderStrategy(data.strategy);
      renderBacktest(data.backtest);
      renderUpgooseReport(state.upgooseReport);
      addMessage('assistant', strategyMessage(data.strategy, data.backtest), {
        strategy: data.strategy,
        backtest: data.backtest,
        openBacktest: true,
        runId: data.runId,
      });
      await loadStrategyRecords();
      finishRunner('已生成');
      setStatus('ready', true);
    } catch (fallbackError) {
      addMessage('system', fallbackError.message || String(fallbackError));
      finishRunner('失败');
      setStatus('error', false);
    }
  }
}

async function generateStrategyViaBrowser(prompt, backendError) {
  const form = Object.fromEntries(new FormData(modelForm).entries());
  const apiBaseUrl = normalizeApiBaseUrl(form.apiBaseUrl || '');
  const apiKey = String(form.apiKey || '').trim();
  const model = String(form.model || '').trim();
  if (!apiBaseUrl || !apiKey || !model) throw backendError;

  const raw = await callModelFromBrowser(apiBaseUrl, apiKey, model, buildBrowserStrategyMessages(prompt));
  const strategy = parseStrategyJsonText(raw);
  const response = await fetch('/api/ai/strategy/direct', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt, sessionId: state.sessionId, strategy, raw, model }),
  });
  const data = await response.json();
  if (!data.ok) throw new Error(data.error || '浏览器直连生成后回测失败');
  return data;
}

function buildBrowserStrategyMessages(prompt) {
  const manifest = state.upgooseManifest || {};
  const mcp = state.upgooseMcp || {
    protocol: 'mcp',
    mcp_version: 'upgoose-mcp-0.1',
    server: { name: 'upgoose' },
    capabilities: { data_manifest: manifest },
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
  const system = [
    '你正在使用虚拟 MCP server: upgoose。必须只输出一个 JSON object，不要 Markdown，不要代码块。',
    '唯一可用工具是 upgoose.create_strategy_spec；不要声称调用真实外部工具，只按 response_contract.tool_result_shape 输出工具结果 JSON。',
    '必须先检查用户需求是否落在 upgoose_mcp_contract.capabilities 内。只允许使用契约中声明的数据、指标、操作符、日期范围和执行能力。',
    '如果 upgoose 不支持用户需求，必须输出 {"status":"unsupported","strategy_spec":null,"questions":[],"unsupported_reasons":["..."],"assumptions":[],"warnings":[]}。',
    '如果缺少必要信息且无法安全默认，输出 needs_clarification。不要生成 SQL，不要提及数据库表名，不要输出真实交易或买卖建议。',
    '当 status 为 ok 时，strategy_spec 必须包含 upgoose_version、intent、asset_scope、data_requirements、indicators、rules、portfolio、execution_assumptions、compliance。',
    'compliance 必须为 {"mode":"research_only","no_personalized_advice":true,"show_backtest_disclaimer":true}.',
    `upgoose_mcp_contract: ${JSON.stringify(mcp)}`,
  ].join('\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: prompt },
  ];
}

async function callModelFromBrowser(apiBaseUrl, apiKey, model, messages) {
  const chatUrl = `${apiBaseUrl}/chat/completions`;
  const responsesUrl = `${apiBaseUrl}/responses`;
  const failures = [];
  for (const attempt of [
    { url: chatUrl, body: { model, messages, stream: false }, type: 'chat' },
    { url: responsesUrl, body: buildBrowserResponsesBody(model, messages), type: 'responses' },
  ]) {
    try {
      const response = await fetch(attempt.url, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(attempt.body),
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 180)}`);
      const data = JSON.parse(text);
      const output = extractBrowserModelText(data);
      if (!output.trim()) throw new Error('模型没有返回可读取内容');
      return output;
    } catch (error) {
      failures.push(`${attempt.type}: ${error.message || String(error)}`);
    }
  }
  throw new Error(`后端与浏览器直连都失败。浏览器直连错误：${failures.join('；')}。如果这里出现 CORS，请在 10.10.77.66 的服务端允许当前页面来源，或继续使用后端模式排查模型渠道。`);
}

function buildBrowserResponsesBody(model, messages) {
  const instructions = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n');
  const input = messages.filter((message) => message.role !== 'system').map((message) => ({ role: 'user', content: message.content }));
  return { model, ...(instructions ? { instructions } : {}), input };
}

function extractBrowserModelText(data) {
  if (typeof data.output_text === 'string') return data.output_text;
  if (typeof data.content === 'string') return data.content;
  if (Array.isArray(data.output)) {
    return data.output.flatMap((item) => item.content || []).map((part) => part.text || part.content || '').join('\n').trim();
  }
  const content = data.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => part.text || part.content || '').join('\n').trim();
  return '';
}

function parseStrategyJsonText(text) {
  const raw = String(text || '').trim();
  try { return JSON.parse(raw); } catch {}
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    try { return JSON.parse(fenced[1]); } catch {}
  }
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) throw new Error(`模型没有返回可解析的策略 JSON：${raw.slice(0, 180)}`);
  return JSON.parse(match[0]);
}

function normalizeApiBaseUrl(value) {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  if (/\/chat\/completions$/.test(raw)) return raw.replace(/\/chat\/completions$/, '');
  if (/\/responses$/.test(raw)) return raw.replace(/\/responses$/, '');
  if (/\/v1$/.test(raw)) return raw;
  return `${raw}/v1`;
}

function strategyMessage(strategy, backtest) {
  const m = backtest.metrics || {};
  return [
    `策略：${strategy.name || 'AI Generated Strategy'}`,
    strategy.summary || '',
    '',
    `回测：最终净值 ${money.format(m.finalValue || 0)}，收益 ${pct(m.totalReturn)}，最大回撤 ${pct(m.maxDrawdown)}，交易 ${m.trades ?? 0} 次。`,
    '结果仅用于历史研究，不构成交易建议。',
  ].filter(Boolean).join('\n');
}

function renderStrategy(strategy) {
  document.getElementById('strategyName').textContent = strategy.name || 'generated';
  document.getElementById('strategyPreview').textContent = JSON.stringify({
    name: strategy.name,
    summary: strategy.summary,
    rationale: strategy.rationale,
    config: strategy.config,
    model: strategy.model,
    upgoose: strategy.upgoose ? {
      status: strategy.upgoose.envelope?.status,
      strategy_spec: strategy.upgoose.strategySpec,
      execution_plan: strategy.upgoose.executionPlan,
    } : undefined,
  }, null, 2);
}

function renderBacktest(backtest, options = {}) {
  const metrics = backtest.metrics || {};
  document.getElementById('strategyReturn').textContent = pct(metrics.totalReturn);
  document.getElementById('tradeCount').textContent = metrics.trades ?? '-';
  document.getElementById('backtestPreview').textContent = JSON.stringify({
    ok: backtest.ok,
    metrics,
    trades: backtest.trades || [],
    assumptions: backtest.assumptions || [],
    limitations: backtest.limitations || [],
  }, null, 2);
  document.getElementById('playbookPreview').textContent = JSON.stringify(backtest.playbook || {}, null, 2);
  renderBacktestChart(backtest, { openChart: options.openChart !== false, scrollToEnd: options.scrollToEnd });
}

function showBacktestInChart(backtest) {
  renderBacktest(backtest, { openChart: true });
}

function renderUpgooseManifest(manifest) {
  document.getElementById('upgooseManifestPreview').textContent = JSON.stringify({
    upgoose_version: manifest.upgoose_version,
    asset_scope: manifest.asset_scope,
    available_range: manifest.available_range,
    available_fields: manifest.available_fields,
    supported_indicators: manifest.supported_indicators,
    supported_operators: manifest.supported_operators,
    execution_capabilities: manifest.execution_capabilities,
    constraints: manifest.constraints,
  }, null, 2);
}

function renderUpgooseReport(report) {
  document.getElementById('upgooseReportPreview').textContent = report
    ? JSON.stringify(report, null, 2)
    : '等待策略生成后输出。';
}

function addMessage(role, content, options = {}) {
  const message = document.createElement('div');
  message.className = `message ${role}`;

  const label = document.createElement('b');
  label.textContent = role;
  const body = document.createElement('div');
  body.className = 'message-body';
  body.innerHTML = markdownToHtml(content);

  message.append(label, body);
  if (options.backtest) {
    message.appendChild(createBacktestMessageCard(options.backtest, options.strategy, options.openBacktest, options.runId, options.publishedStrategyId));
  }

  messagesBox.appendChild(message);
  messagesBox.scrollTop = messagesBox.scrollHeight;
}

function createBacktestMessageCard(backtest, strategy, open = false, runId = '', publishedStrategyId = '') {
  const metrics = backtest.metrics || {};
  const details = document.createElement('details');
  details.className = 'message-backtest';
  details.open = Boolean(open);

  const summary = document.createElement('summary');
  summary.textContent = `Backtest Result · ${pct(metrics.totalReturn)} · ${metrics.trades ?? 0} trades`;

  const body = document.createElement('div');
  body.className = 'message-backtest-body';

  const grid = document.createElement('div');
  grid.className = 'message-backtest-grid';
  grid.append(
    metricPill('Final', money.format(metrics.finalValue ?? 0)),
    metricPill('Return', pct(metrics.totalReturn)),
    metricPill('Max DD', pct(metrics.maxDrawdown)),
    metricPill('Win Rate', pct(metrics.winRate)),
    metricPill('Trades', String(metrics.trades ?? 0)),
    metricPill('Strategy', strategy?.name || 'generated')
  );

  const actions = document.createElement('div');
  actions.className = 'message-action-row';

  const chartButton = document.createElement('button');
  chartButton.type = 'button';
  chartButton.className = 'secondary message-chart-button';
  chartButton.textContent = 'View Chart';
  chartButton.addEventListener('click', (event) => {
    event.preventDefault();
    showBacktestInChart(backtest);
  });
  actions.appendChild(chartButton);

  if (publishedStrategyId) {
    const badge = document.createElement('span');
    badge.className = 'publish-badge good';
    badge.textContent = '已发布';
    actions.appendChild(badge);
  } else if (runId && backtest.ok && hasPermission('strategy.publish')) {
    const publishButton = document.createElement('button');
    publishButton.type = 'button';
    publishButton.className = 'secondary message-chart-button';
    publishButton.textContent = '发布到策略广场';
    publishButton.addEventListener('click', (event) => {
      event.preventDefault();
      publishBacktestRun(runId, publishButton);
    });
    actions.appendChild(publishButton);
  }

  body.append(grid, actions);
  details.append(summary, body);
  return details;
}

function metricPill(label, value) {
  const item = document.createElement('span');
  item.innerHTML = `<small>${escapeHtml(label)}</small><strong>${escapeHtml(value)}</strong>`;
  return item;
}

function renderBacktestChart(backtest, options = {}) {
  const canvas = document.getElementById('backtestChart');
  const caption = document.getElementById('chartCaption');
  if (!canvas || !caption) return;
  if (chartPanel && options.openChart !== false) chartPanel.open = true;
  const ctx = canvas.getContext('2d');
  const curve = backtest.equityCurve || backtest.curve || [];
  const trades = backtest.trades || [];
  const visibleWidth = Math.max(420, chartScroll.clientWidth || canvas.clientWidth || 720);
  const width = Math.max(visibleWidth, curve.length * 9, 960);
  const height = Math.max(300, Math.min(360, chartScroll.clientHeight || 320));
  const ratio = window.devicePixelRatio || 1;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  canvas.width = Math.floor(width * ratio);
  canvas.height = Math.floor(height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  chartState = { backtest, points: [], tradePoints: [], hoverIndex: chartState.hoverIndex };

  if (curve.length < 2) {
    caption.textContent = '样本不足，暂无可绘制净值曲线。';
    hideChartTooltip();
    return;
  }

  const pad = { left: 58, right: 18, top: 26, bottom: 44 };
  const values = curve.map((point) => Number(point.value)).filter(Number.isFinite);
  const minValue = Math.min(...values);
  const maxValue = Math.max(...values);
  const span = maxValue - minValue || Math.max(1, maxValue * 0.01);
  const xFor = (index) => pad.left + (index / Math.max(1, curve.length - 1)) * (width - pad.left - pad.right);
  const yFor = (value) => pad.top + ((maxValue - value) / span) * (height - pad.top - pad.bottom);
  const css = getComputedStyle(document.body);
  const ink = css.getPropertyValue('--ink').trim() || '#111';
  const muted = css.getPropertyValue('--muted').trim() || '#666';
  const ok = css.getPropertyValue('--ok').trim() || '#0b7f3a';
  const bad = css.getPropertyValue('--bad').trim() || '#b32222';
  const line = css.getPropertyValue('--line').trim() || '#111';
  const softLine = css.getPropertyValue('--soft-line').trim() || 'rgba(128,128,128,.2)';

  ctx.fillStyle = css.getPropertyValue('--card').trim() || '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = softLine;
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i += 1) {
    const y = pad.top + (i / 4) * (height - pad.top - pad.bottom);
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(width - pad.right, y);
    ctx.stroke();
  }
  for (let i = 0; i <= 6; i += 1) {
    const x = pad.left + (i / 6) * (width - pad.left - pad.right);
    ctx.beginPath();
    ctx.moveTo(x, pad.top);
    ctx.lineTo(x, height - pad.bottom);
    ctx.stroke();
  }

  ctx.strokeStyle = line;
  ctx.strokeRect(pad.left, pad.top, width - pad.left - pad.right, height - pad.top - pad.bottom);

  const gradient = ctx.createLinearGradient(0, pad.top, 0, height - pad.bottom);
  gradient.addColorStop(0, 'rgba(11,127,58,.22)');
  gradient.addColorStop(1, 'rgba(11,127,58,0)');
  ctx.beginPath();
  curve.forEach((point, index) => {
    const x = xFor(index);
    const y = yFor(Number(point.value));
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.lineTo(xFor(curve.length - 1), height - pad.bottom);
  ctx.lineTo(xFor(0), height - pad.bottom);
  ctx.closePath();
  ctx.fillStyle = gradient;
  ctx.fill();

  ctx.strokeStyle = ink;
  ctx.lineWidth = 2;
  ctx.beginPath();
  chartState.points = curve.map((point, index) => {
    const x = xFor(index);
    const y = yFor(Number(point.value));
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
    return { x, y, index, point };
  });
  ctx.stroke();

  chartState.tradePoints = trades.map((trade) => {
    const pointIndex = Number.isFinite(Number(trade.index)) ? Number(trade.index) : curve.findIndex((point) => point.time === trade.date);
    if (pointIndex < 0 || pointIndex >= curve.length) return null;
    const point = curve[pointIndex];
    return { x: xFor(pointIndex), y: yFor(Number(point.value)), index: pointIndex, point, trade };
  }).filter(Boolean);

  chartState.tradePoints.forEach(({ x, y, trade }) => {
    const isBuy = trade.side === 'BUY';
    ctx.fillStyle = isBuy ? ok : bad;
    ctx.strokeStyle = line;
    ctx.beginPath();
    ctx.moveTo(x, isBuy ? y - 8 : y + 8);
    ctx.lineTo(x - 7, isBuy ? y + 6 : y - 6);
    ctx.lineTo(x + 7, isBuy ? y + 6 : y - 6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  });

  if (Number.isInteger(chartState.hoverIndex)) {
    const hover = chartState.points[chartState.hoverIndex];
    if (hover) {
      ctx.strokeStyle = muted;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(hover.x, pad.top);
      ctx.lineTo(hover.x, height - pad.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.arc(hover.x, hover.y, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.fillStyle = muted;
  ctx.font = '11px "Courier New", monospace';
  ctx.fillText(money.format(minValue), 6, height - pad.bottom + 4);
  ctx.fillText(money.format(maxValue), 6, pad.top + 4);
  ctx.fillText(curve[0].time || '', pad.left, height - 14);
  ctx.textAlign = 'right';
  ctx.fillText(curve.at(-1).time || '', width - pad.right, height - 14);
  ctx.textAlign = 'left';

  const metrics = backtest.metrics || {};
  caption.textContent = `净值 ${money.format(metrics.finalValue || curve.at(-1).value)} / 收益 ${pct(metrics.totalReturn)} / 最大回撤 ${pct(metrics.maxDrawdown)} / 交易 ${metrics.trades ?? trades.length} 次`;
  if (options.scrollToEnd !== false) chartScroll.scrollLeft = chartScroll.scrollWidth;
}

function handleChartPointerMove(event) {
  if (!chartState.points.length) return;
  const canvas = event.currentTarget;
  const rect = canvas.getBoundingClientRect();
  const x = event.clientX - rect.left;
  let nearest = chartState.points[0];
  for (const point of chartState.points) {
    if (Math.abs(point.x - x) < Math.abs(nearest.x - x)) nearest = point;
  }
  chartState.hoverIndex = nearest.index;
  renderBacktestChart(chartState.backtest, { scrollToEnd: false });

  const tradePoint = chartState.tradePoints.find((item) => item.index === nearest.index || Math.hypot(item.x - nearest.x, item.y - nearest.y) < 14);
  const point = nearest.point;
  const rows = [
    `<b>${escapeHtml(point.time || '-')}</b>`,
    `收盘价 ${money.format(point.close || point.price || 0)}`,
    `净值 ${money.format(point.value || 0)}`,
  ];
  if (Number.isFinite(Number(point.fast))) rows.push(`Fast MA ${Number(point.fast).toFixed(2)}`);
  if (Number.isFinite(Number(point.slow))) rows.push(`Slow MA ${Number(point.slow).toFixed(2)}`);
  if (Number.isFinite(Number(point.rsi))) rows.push(`RSI ${Number(point.rsi).toFixed(2)}`);
  if (tradePoint?.trade) {
    rows.push('');
    rows.push(`<strong class="${tradePoint.trade.side === 'BUY' ? 'good' : 'bad'}">${escapeHtml(tradePoint.trade.side)}</strong> ${money.format(tradePoint.trade.price || point.close || 0)}`);
    rows.push(escapeHtml(tradePoint.trade.reason || 'signal'));
  }

  chartTooltip.innerHTML = rows.map((row) => `<div>${row}</div>`).join('');
  chartTooltip.hidden = false;
  const left = Math.min(Math.max(nearest.x + 14, chartScroll.scrollLeft + 8), chartScroll.scrollLeft + chartScroll.clientWidth - 190);
  const top = Math.max(8, nearest.y - 78);
  chartTooltip.style.left = `${left}px`;
  chartTooltip.style.top = `${top}px`;
}

function hideChartTooltip() {
  if (chartTooltip) chartTooltip.hidden = true;
  if (chartState.hoverIndex !== null) {
    chartState.hoverIndex = null;
    if (chartState.backtest) renderBacktestChart(chartState.backtest, { openChart: false, scrollToEnd: false });
  }
}

function clearBacktestChart() {
  const canvas = document.getElementById('backtestChart');
  const caption = document.getElementById('chartCaption');
  if (!canvas || !caption) return;
  const ctx = canvas.getContext('2d');
  chartState = { backtest: null, points: [], tradePoints: [], hoverIndex: null };
  hideChartTooltip();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  caption.textContent = '等待策略生成后绘制净值曲线。';
  if (chartPanel) chartPanel.open = false;
}

function clearConversation() {
  resetCurrentView('已清空。请继续输入策略需求。');
}

function newStrategySession() {
  state.sessionId = createSessionId();
  localStorage.setItem('strategySessionId', state.sessionId);
  resetCurrentView('已创建新策略。请描述策略需求。');
  renderStrategyRecords(state.sessions || []);
}

function resetCurrentView(message) {
  messagesBox.innerHTML = '';
  addMessage('assistant', message);
  resetResultPanels();
}

function resetResultPanels() {
  state.strategy = null;
  state.backtest = null;
  state.upgooseReport = null;
  document.getElementById('strategyPreview').textContent = '等待聊天生成策略。';
  document.getElementById('backtestPreview').textContent = '等待策略生成后自动回测。';
  document.getElementById('upgooseReportPreview').textContent = '等待策略生成后输出。';
  document.getElementById('playbookPreview').textContent = '{}';
  document.getElementById('strategyName').textContent = 'waiting';
  document.getElementById('strategyReturn').textContent = '-';
  document.getElementById('tradeCount').textContent = '-';
  clearBacktestChart();
}

async function loadStrategyRecords() {
  try {
    const response = await fetch('/api/sessions');
    const data = await response.json();
    state.sessions = data.sessions || [];
    renderStrategyRecords(state.sessions);
  } catch (error) {
    strategyRecords.innerHTML = '<p class="empty">策略记录读取失败。</p>';
  }
}

function renderStrategyRecords(items) {
  if (!items.length) {
    strategyRecords.innerHTML = '<p class="empty">暂无策略。</p>';
    return;
  }
  strategyRecords.innerHTML = items.map((item) => {
    const active = item.session_id === state.sessionId;
    const title = item.title || item.session_id;
    const meta = `${item.message_count || 0} msgs`;
    return `<div class="strategy-record ${active ? 'active' : ''}">
      <button type="button" class="strategy-select" onclick="selectStrategySession('${escapeAttr(item.session_id)}')">
        <strong>${escapeHtml(title)}</strong><span>${escapeHtml(meta)}</span>
      </button>
      <button type="button" class="strategy-delete" title="删除策略" onclick="deleteStrategySession(event, '${escapeAttr(item.session_id)}')">x</button>
    </div>`;
  }).join('');
}

async function selectStrategySession(sessionId, options = {}) {
  state.sessionId = sessionId;
  localStorage.setItem('strategySessionId', sessionId);
  renderStrategyRecords(state.sessions || []);
  setStatus('loading session', false);
  try {
    const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`);
    const data = await response.json();
    if (!data.ok) throw new Error(data.error || '策略记录读取失败');
    renderSessionDetail(data);
    setStatus(options.quiet ? 'ready' : 'session restored', true);
  } catch (error) {
    resetCurrentView(error.message || '策略记录读取失败。');
    setStatus('error', false);
  }
}

function renderSessionDetail(data) {
  messagesBox.innerHTML = '';
  const messages = data.messages || [];
  if (!messages.length) {
    addMessage('assistant', '该策略记录暂无消息。继续输入会追加到这个会话。');
  } else {
    messages.forEach((message) => {
      const payload = message.payload || {};
      addMessage(message.role || 'system', message.content || '', {
        strategy: payload.strategy,
        backtest: payload.backtest,
        openBacktest: false,
        runId: payload.runId,
        publishedStrategyId: payload.publishedStrategyId,
      });
    });
  }

  const run = data.latestRun;
  if (run?.strategy && run?.backtest) {
    state.strategy = run.strategy;
    state.backtest = run.backtest;
    state.upgooseReport = run.strategy.upgooseReport || run.strategy.upgoose?.report || null;
    renderStrategy(run.strategy);
    renderBacktest(run.backtest, { openChart: false });
    renderUpgooseReport(state.upgooseReport);
    return;
  }

  resetResultPanels();
  document.getElementById('strategyName').textContent = data.session?.title || 'waiting';
}

async function deleteStrategySession(event, sessionId) {
  event.stopPropagation();
  if (!confirm('删除这个策略记录？')) return;
  const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
  const data = await response.json();
  if (!data.ok) {
    addMessage('system', data.error || '删除失败');
    return;
  }
  if (state.sessionId === sessionId) newStrategySession();
  await loadStrategyRecords();
}

async function publishBacktestRun(runId, button) {
  if (!runId) return;
  if (!confirm('发布后其他用户可在策略广场看到策略说明、参数和回测结果。确认发布？')) return;
  const original = button.textContent;
  button.disabled = true;
  button.textContent = '发布中...';
  try {
    const response = await fetch(`/api/strategy-runs/${encodeURIComponent(runId)}/publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: state.strategy?.name || document.getElementById('strategyName').textContent,
        description: state.strategy?.summary || '',
      }),
    });
    const data = await response.json();
    if (!data.ok) throw new Error(data.error || '发布失败');
    button.textContent = '已发布';
    button.classList.add('published');
    addMessage('system', `已发布到策略广场：${data.strategy.title}`);
    await openMarketplace({ quiet: true });
  } catch (error) {
    button.disabled = false;
    button.textContent = original;
    addMessage('system', error.message || String(error));
  }
}

async function openMarketplace(options = {}) {
  setStatus('loading marketplace', false);
  try {
    const response = await fetch('/api/marketplace/strategies');
    const data = await readApiJson(response, '策略广场读取失败');
    if (!data.ok) throw new Error(data.error || '策略广场读取失败');
    state.marketplace = data.strategies || [];
    renderMarketplace(state.marketplace, options);
    setStatus('marketplace', true);
  } catch (error) {
    addMessage('system', error.message || String(error));
    setStatus('error', false);
  }
}

function renderMarketplace(items, options = {}) {
  messagesBox.innerHTML = '';
  if (!options.quiet) resetResultPanels();
  addMessage('assistant', '策略广场展示所有已发布策略。每个公共策略都会随最新数据统一重算，点开看到的是缓存好的最新结果和图。');
  if (!items.length) {
    addMessage('system', '策略广场暂无公开策略。先完成一次回测，然后点击“发布到策略广场”。');
    return;
  }
  items.forEach((item) => messagesBox.appendChild(createMarketplaceCard(item)));
  messagesBox.scrollTop = 0;
}

function createMarketplaceCard(item) {
  const metrics = item.metrics || {};
  const card = document.createElement('div');
  card.className = 'marketplace-card message assistant';
  const ownerText = item.is_owner ? '自己的策略' : '公开策略';
  const subscribedText = item.is_subscribed ? '已订阅' : '未订阅';
  const resultTime = item.cache?.market_as_of || item.published_at || item.updated_at || '-';
  const cacheState = item.cache?.error ? '缓存失败' : item.cache?.calculated_at ? '缓存已更新' : '等待缓存';
  card.innerHTML = `<b>strategy marketplace</b>
    <div class="marketplace-card-body">
      <strong>${escapeHtml(item.title || 'Untitled Strategy')}</strong>
      <p>${escapeHtml(item.description || '暂无描述。')}</p>
      <div class="message-backtest-grid">
        ${metricPillHtml('Cached Return', pct(metrics.totalReturn))}
        ${metricPillHtml('Max DD', pct(metrics.maxDrawdown))}
        ${metricPillHtml('Trades', String(metrics.trades ?? 0))}
      </div>
      <small>${escapeHtml(ownerText)} / ${escapeHtml(subscribedText)} / ${escapeHtml(cacheState)} / ${escapeHtml(item.symbol || 'BTC/USDT')} / ${escapeHtml(resultTime)}</small>
    </div>`;
  const actions = document.createElement('div');
  actions.className = 'message-action-row';
  const openButton = document.createElement('button');
  openButton.type = 'button';
  openButton.className = 'secondary message-chart-button';
  openButton.textContent = '查看缓存结果';
  openButton.addEventListener('click', () => openMarketplaceStrategy(item.strategy_id));
  actions.appendChild(openButton);

  if (hasPermission('strategy.subscribe')) {
    const subscribeButton = document.createElement('button');
    subscribeButton.type = 'button';
    subscribeButton.className = 'secondary message-chart-button';
    subscribeButton.textContent = item.is_subscribed ? '取消订阅' : 'Subscribe';
    subscribeButton.addEventListener('click', () => toggleStrategySubscription(item.strategy_id, item.is_subscribed, subscribeButton));
    actions.appendChild(subscribeButton);
  }

  if (!item.is_owner && hasPermission('strategy.fork')) {
    const forkButton = document.createElement('button');
    forkButton.type = 'button';
    forkButton.className = 'secondary message-chart-button';
    forkButton.textContent = '创建我的策略';
    forkButton.addEventListener('click', () => forkMarketplaceStrategy(item.strategy_id, forkButton));
    actions.appendChild(forkButton);
  }

  if (item.is_subscribed) {
    const badge = document.createElement('span');
    badge.className = 'publish-badge good';
    badge.textContent = '自动更新中';
    actions.appendChild(badge);
  }
  card.appendChild(actions);
  return card;
}

async function openMarketplaceStrategy(strategyId) {
  setStatus('loading strategy', false);
  try {
    const response = await fetch(`/api/marketplace/strategies/${encodeURIComponent(strategyId)}`);
    const data = await readApiJson(response, '策略详情读取失败');
    if (!data.ok) throw new Error(data.error || '策略详情读取失败');
    const item = data.strategy;
    const displayBacktest = item.backtest;
    const displayMetrics = item.metrics || {};
    state.strategy = item.strategy;
    state.backtest = displayBacktest;
    state.upgooseReport = item.upgoose_report || item.strategy?.upgooseReport || null;
    renderStrategy(item.strategy || { name: item.title, summary: item.description });
    renderBacktest(displayBacktest, { openChart: true });
    renderUpgooseReport(state.upgooseReport);
    messagesBox.innerHTML = '';
    addMessage('assistant', [
      `策略广场：${item.title}`,
      item.description || '',
      `缓存最新结果：收益 ${pct(displayMetrics.totalReturn)}，最大回撤 ${pct(displayMetrics.maxDrawdown)}，交易 ${displayMetrics.trades ?? 0} 次。`,
      item.cache?.market_as_of ? `数据已更新到：${item.cache.market_as_of}` : '',
      item.cache?.calculated_at ? `缓存时间：${item.cache.calculated_at}` : '',
      item.cache?.error ? `缓存错误：${item.cache.error}` : '',
      '结果仅用于历史研究，不构成交易建议。',
    ].filter(Boolean).join('\n'), {
      strategy: item.strategy,
      backtest: displayBacktest,
      openBacktest: true,
      publishedStrategyId: item.strategy_id,
    });

    const actions = document.createElement('div');
    actions.className = 'message-action-row';
    const buttons = [];
    if (hasPermission('strategy.subscribe')) {
      const subscribeButton = document.createElement('button');
      subscribeButton.type = 'button';
      subscribeButton.className = 'secondary message-chart-button';
      subscribeButton.textContent = item.is_subscribed ? '取消订阅' : 'Subscribe';
      subscribeButton.addEventListener('click', () => toggleStrategySubscription(item.strategy_id, item.is_subscribed, subscribeButton));
      buttons.push(subscribeButton);
    }
    if (!item.is_owner && hasPermission('strategy.fork')) {
      const forkButton = document.createElement('button');
      forkButton.type = 'button';
      forkButton.className = 'secondary message-chart-button';
      forkButton.textContent = '创建我的策略';
      forkButton.addEventListener('click', () => forkMarketplaceStrategy(item.strategy_id, forkButton));
      buttons.push(forkButton);
    }
    if (hasPermission('strategy.subscribe')) {
      const refreshButton = document.createElement('button');
      refreshButton.type = 'button';
      refreshButton.className = 'secondary message-chart-button';
      refreshButton.textContent = '刷新公共缓存';
      refreshButton.addEventListener('click', () => refreshSubscriptions(refreshButton, item.strategy_id));
      buttons.push(refreshButton);
    }
    actions.append(...buttons);
    messagesBox.lastElementChild?.appendChild(actions);
    setStatus('strategy detail', true);
  } catch (error) {
    addMessage('system', error.message || String(error));
    setStatus('error', false);
  }
}

async function toggleStrategySubscription(strategyId, isSubscribed, button) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = isSubscribed ? '取消中...' : '订阅中...';
  try {
    const response = await fetch(`/api/marketplace/strategies/${encodeURIComponent(strategyId)}/subscribe`, { method: isSubscribed ? 'DELETE' : 'POST' });
    const data = await readApiJson(response, '订阅操作失败');
    if (!data.ok) throw new Error(data.error || '订阅操作失败');
    await openMarketplace({ quiet: false });
  } catch (error) {
    button.disabled = false;
    button.textContent = original;
    addMessage('system', error.message || String(error));
  }
}

async function forkMarketplaceStrategy(strategyId, button) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = '创建中...';
  try {
    const response = await fetch(`/api/marketplace/strategies/${encodeURIComponent(strategyId)}/fork`, { method: 'POST' });
    const data = await readApiJson(response, '创建我的策略失败');
    if (!data.ok) throw new Error(data.error || '创建我的策略失败');
    const item = data.strategy;
    state.strategy = item.strategy;
    state.backtest = item.backtest;
    state.upgooseReport = item.upgoose_report || item.strategy?.upgooseReport || null;
    renderStrategy(item.strategy || { name: item.title, summary: item.description });
    renderBacktest(item.backtest, { openChart: true });
    renderUpgooseReport(state.upgooseReport);
    addMessage('system', `已创建私有策略：${item.title}`);
  } catch (error) {
    button.disabled = false;
    button.textContent = original;
    addMessage('system', error.message || String(error));
  }
}

async function refreshSubscriptions(button, strategyId = '') {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = '刷新中...';
  try {
    const response = await fetch('/api/subscriptions/refresh', { method: 'POST' });
    const data = await readApiJson(response, '刷新失败');
    if (!data.ok) throw new Error(data.error || '刷新失败');
    if (strategyId) await openMarketplaceStrategy(strategyId);
    else await openMarketplace({ quiet: false });
  } catch (error) {
    button.disabled = false;
    button.textContent = original;
    addMessage('system', error.message || String(error));
  }
}

async function readApiJson(response, fallbackMessage) {
  const text = await response.text();
  try {
    return JSON.parse(text || '{}');
  } catch {
    const detail = text ? `：${text.slice(0, 120)}` : '';
    throw new Error(`${fallbackMessage}${detail}`);
  }
}

function metricPillHtml(label, value) {
  return `<span><small>${escapeHtml(label)}</small><strong>${escapeHtml(value)}</strong></span>`;
}

function startRunner(label) {
  pendingSince = Date.now();
  runner.classList.remove('done');
  runner.classList.add('running');
  runnerLabel.textContent = `${label} 0s`;
  window.clearInterval(runnerTimer);
  runnerTimer = window.setInterval(() => {
    runnerLabel.textContent = `${label} ${Math.floor((Date.now() - pendingSince) / 1000)}s`;
  }, 1000);
}

function finishRunner(label) {
  window.clearInterval(runnerTimer);
  runner.classList.remove('running');
  runner.classList.add('done');
  runnerLabel.textContent = `${label} ${Math.floor((Date.now() - pendingSince) / 1000)}s`;
}

function setStatus(text, ok) {
  statusText.textContent = text;
  statusDot.classList.toggle('on', ok);
}

function toggleTheme() {
  document.body.classList.toggle('dark');
  const dark = document.body.classList.contains('dark');
  localStorage.setItem('theme', dark ? 'dark' : 'light');
  document.getElementById('themeButton').textContent = dark ? 'Light Mode' : 'Dark Mode';
}

if (localStorage.getItem('theme') === 'dark') toggleTheme();

function loadSessionId() {
  const existing = localStorage.getItem('strategySessionId');
  if (existing) return existing;
  const sessionId = createSessionId();
  localStorage.setItem('strategySessionId', sessionId);
  return sessionId;
}

function createSessionId() {
  if (crypto.randomUUID) return `session-${crypto.randomUUID()}`;
  return `session-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function pct(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : '-';
}

function markdownToHtml(value) {
  const text = String(value ?? '').replace(/\r\n/g, '\n');
  const blocks = [];
  let escaped = escapeHtml(text).replace(/```([\s\S]*?)```/g, (_, code) => {
    const token = `@@CODE_${blocks.length}@@`;
    blocks.push(`<pre class="md-code"><code>${code.trim()}</code></pre>`);
    return token;
  });

  escaped = escaped
    .replace(/^###\s+(.+)$/gm, '<h4>$1</h4>')
    .replace(/^##\s+(.+)$/gm, '<h3>$1</h3>')
    .replace(/^#\s+(.+)$/gm, '<h2>$1</h2>')
    .replace(/^[-*]\s+(.+)$/gm, '<li>$1</li>')
    .replace(/(<li>[\s\S]*?<\/li>)(\n<li>[\s\S]*?<\/li>)*/g, (match) => `<ul>${match.replace(/\n/g, '')}</ul>`)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>')
    .replace(/\n{2,}/g, '</p><p>')
    .replace(/\n/g, '<br>');

  escaped = `<p>${escaped}</p>`
    .replace(/<p><h/g, '<h')
    .replace(/<\/h([234])><\/p>/g, '</h$1>')
    .replace(/<p><ul>/g, '<ul>')
    .replace(/<\/ul><\/p>/g, '</ul>')
    .replace(/<p>@@CODE_(\d+)@@<\/p>/g, (_, index) => blocks[Number(index)] || '')
    .replace(/@@CODE_(\d+)@@/g, (_, index) => blocks[Number(index)] || '');
  return escaped;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function escapeAttr(value) {
  return escapeHtml(value).replaceAll('`', '&#096;');
}
