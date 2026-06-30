const shell = document.getElementById('shell');
const messagesBox = document.getElementById('messages');
const runner = document.getElementById('runner');
const runnerLabel = document.getElementById('runnerLabel');
const statusText = document.getElementById('statusText');
const statusDot = document.getElementById('statusDot');
const modelForm = document.getElementById('modelForm');
const strategyRecords = document.getElementById('strategyRecords');
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

let state = { market: null, strategy: null, backtest: null, upgooseManifest: null, upgooseReport: null, sessionId: loadSessionId() };
let pendingSince = 0;
let runnerTimer = 0;

init();

document.getElementById('navToggle').addEventListener('click', () => shell.classList.toggle('nav-closed'));
document.getElementById('rightToggle').addEventListener('click', () => shell.classList.toggle('right-closed'));
document.getElementById('themeButton').addEventListener('click', toggleTheme);
document.getElementById('clearButton').addEventListener('click', clearConversation);
document.getElementById('newStrategyButton').addEventListener('click', newStrategySession);
document.getElementById('strategyChat').addEventListener('submit', submitStrategyPrompt);
document.getElementById('useModelApi').addEventListener('click', markModelApiInUse);
modelForm.addEventListener('submit', saveModelConfig);

async function init() {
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
    addMessage('assistant', strategyMessage(data.strategy, data.backtest));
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
      addMessage('assistant', strategyMessage(data.strategy, data.backtest));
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
  const system = [
    '你是 upgoose 策略编译助手。必须只输出一个 JSON object，不要 Markdown，不要代码块。',
    '你的任务是把用户自然语言策略需求转换成 upgoose v0.1 策略规格。',
    '只能使用 data_manifest 中声明的数据、指标、操作符、日期范围和执行能力。',
    '不要生成 SQL，不要提及数据库表名，不要输出真实交易或买卖建议。',
    '输出 envelope: {"status":"ok|needs_clarification|unsupported","strategy_spec":{},"questions":[],"unsupported_reasons":[],"assumptions":[],"warnings":[]}.',
    '当 status 为 ok 时，strategy_spec 必须包含 upgoose_version、intent、asset_scope、data_requirements、indicators、rules、portfolio、execution_assumptions、compliance。',
    'v0.1 当前只支持 BTC/USDT 1d、sma、rsi、close 成交、fraction_of_equity 仓位。',
    '如果用户没有指定参数，可使用默认 initial_capital=10000、fee_bps=8、slippage_bps=5、position_sizing=1。',
    'compliance 必须为 {"mode":"research_only","no_personalized_advice":true,"show_backtest_disclaimer":true}.',
    `data_manifest: ${JSON.stringify(manifest)}`,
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

function renderBacktest(backtest) {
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
  renderBacktestChart(backtest);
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

function addMessage(role, content) {
  const message = document.createElement('div');
  message.className = `message ${role}`;
  message.innerHTML = `<b>${escapeHtml(role)}</b><div class="message-body">${markdownToHtml(content)}</div>`;
  messagesBox.appendChild(message);
  messagesBox.scrollTop = messagesBox.scrollHeight;
}

function renderBacktestChart(backtest) {
  const canvas = document.getElementById('backtestChart');
  const caption = document.getElementById('chartCaption');
  if (!canvas || !caption) return;
  const ctx = canvas.getContext('2d');
  const curve = backtest.equityCurve || backtest.curve || [];
  const trades = backtest.trades || [];
  const width = canvas.clientWidth || canvas.width;
  const height = canvas.clientHeight || canvas.height;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.floor(width * ratio);
  canvas.height = Math.floor(height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);

  if (curve.length < 2) {
    caption.textContent = '样本不足，暂无可绘制净值曲线。';
    return;
  }

  const pad = { left: 46, right: 14, top: 18, bottom: 34 };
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

  ctx.strokeStyle = 'rgba(128,128,128,.25)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 4; i += 1) {
    const y = pad.top + (i / 3) * (height - pad.top - pad.bottom);
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(width - pad.right, y);
    ctx.stroke();
  }

  ctx.strokeStyle = line;
  ctx.lineWidth = 1;
  ctx.strokeRect(pad.left, pad.top, width - pad.left - pad.right, height - pad.top - pad.bottom);

  ctx.strokeStyle = ink;
  ctx.lineWidth = 2;
  ctx.beginPath();
  curve.forEach((point, index) => {
    const x = xFor(index);
    const y = yFor(Number(point.value));
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  trades.forEach((trade) => {
    const pointIndex = Number.isFinite(Number(trade.index)) ? Number(trade.index) : curve.findIndex((point) => point.time === trade.date);
    if (pointIndex < 0 || pointIndex >= curve.length) return;
    const point = curve[pointIndex];
    const x = xFor(pointIndex);
    const y = yFor(Number(point.value));
    ctx.fillStyle = trade.side === 'BUY' ? ok : bad;
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
  });

  ctx.fillStyle = muted;
  ctx.font = '11px "Courier New", monospace';
  ctx.fillText(money.format(minValue), 4, height - pad.bottom + 4);
  ctx.fillText(money.format(maxValue), 4, pad.top + 4);
  ctx.fillText(curve[0].time || '', pad.left, height - 12);
  ctx.textAlign = 'right';
  ctx.fillText(curve.at(-1).time || '', width - pad.right, height - 12);
  ctx.textAlign = 'left';

  const metrics = backtest.metrics || {};
  caption.textContent = `净值 ${money.format(metrics.finalValue || curve.at(-1).value)} / 收益 ${pct(metrics.totalReturn)} / 最大回撤 ${pct(metrics.maxDrawdown)} / 交易 ${metrics.trades ?? trades.length} 次`;
}

function clearBacktestChart() {
  const canvas = document.getElementById('backtestChart');
  const caption = document.getElementById('chartCaption');
  if (!canvas || !caption) return;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  caption.textContent = '等待策略生成后绘制净值曲线。';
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
    messages.forEach((message) => addMessage(message.role || 'system', message.content || ''));
  }

  const run = data.latestRun;
  if (run?.strategy && run?.backtest) {
    state.strategy = run.strategy;
    state.backtest = run.backtest;
    state.upgooseReport = run.strategy.upgooseReport || run.strategy.upgoose?.report || null;
    renderStrategy(run.strategy);
    renderBacktest(run.backtest);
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
