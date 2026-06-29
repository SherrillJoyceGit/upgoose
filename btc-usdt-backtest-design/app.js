const state = { market: null, backtest: null };
const chart = document.querySelector('#chart');
const ctx = chart.getContext('2d');
const strategyForm = document.querySelector('#strategyForm');
const modelForm = document.querySelector('#modelForm');
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

init();

document.querySelector('#runBacktest').addEventListener('click', runBacktest);
document.querySelector('#runBacktestTop').addEventListener('click', runBacktest);
strategyForm.addEventListener('change', drawChart);

modelForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const payload = Object.fromEntries(new FormData(modelForm).entries());
  const response = await fetch('/api/ai/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  const status = document.querySelector('#modelStatus');
  if (!data.ok) {
    status.textContent = data.error || '连接失败';
    status.className = 'negative';
    return;
  }
  status.textContent = `已连接 ${data.config.model || ''} ${data.config.apiKeyMasked || ''}`.trim();
  status.className = 'positive';
});

document.querySelector('#generateDigest').addEventListener('click', async () => {
  if (!state.backtest) await runBacktest();
  const response = await fetch('/api/ai/digest', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ metrics: state.backtest.metrics, config: state.backtest.config }),
  });
  const data = await response.json();
  if (!data.ok && data.error) {
    document.querySelector('#digest').innerHTML = `<p class="negative">${escapeHtml(data.error)}</p>`;
    return;
  }
  document.querySelector('#digest').innerHTML = [
    ...(data.digest || []).map((line) => `<p>${escapeHtml(line)}</p>`),
    data.evidence ? `<p><strong>Evidence:</strong> ${data.evidence.map(escapeHtml).join(' / ')}</p>` : '',
  ].join('');
});

async function init() {
  await loadMarket();
  await loadModelConfig();
  await runBacktest();
}

async function loadMarket() {
  const response = await fetch('/api/market/btcusdt');
  const data = await response.json();
  if (!data.candles) throw new Error(data.error || '无法读取 BTC/USDT 数据');
  state.market = data;
  const { latest, range, metrics } = data;
  document.querySelector('#dataRange').value = `${range.start} - ${range.end} / ${range.candles} bars`;
  document.querySelector('#lastPrice').textContent = money.format(latest.close);
  strategyForm.elements.startDate.value = range.start;
  strategyForm.elements.endDate.value = range.end;
  setPct('#return24h', metrics.return24h);
  setPct('#returnTotal', metrics.returnTotal);
  setPct('#volatility', metrics.volatility30d);
  setPct('#marketDrawdown', metrics.maxDrawdown);
  drawChart();
}

async function loadModelConfig() {
  const response = await fetch('/api/ai/config');
  const config = await response.json();
  if (!config.connected) return;
  document.querySelector('#modelStatus').textContent = `已连接 ${config.apiKeyMasked}`;
  document.querySelector('#modelStatus').className = 'positive';
  modelForm.elements.apiBaseUrl.value = config.apiBaseUrl || '';
  modelForm.elements.model.value = config.model || 'gpt-4.1-mini';
}

async function runBacktest() {
  document.querySelector('#runState').textContent = '运行中';
  const payload = Object.fromEntries(new FormData(strategyForm).entries());
  const response = await fetch('/api/backtests', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!data.ok) {
    document.querySelector('#runState').textContent = data.error || '回测失败';
    document.querySelector('#runState').className = 'negative';
    return;
  }
  state.backtest = data;
  renderBacktest(data);
  drawChart();
}

function renderBacktest(data) {
  const { metrics, trades, playbook } = data;
  document.querySelector('#runState').textContent = '已完成';
  document.querySelector('#runState').className = 'positive';
  document.querySelector('#finalValue').textContent = money.format(metrics.finalValue);
  setPct('#strategyReturn', metrics.totalReturn);
  setPct('#buyHoldReturn', metrics.buyHoldReturn);
  setPct('#strategyDrawdown', metrics.maxDrawdown);
  document.querySelector('#trades').textContent = metrics.trades ?? trades.length;
  document.querySelector('#sampleSize').textContent = metrics.sampleSize;
  document.querySelector('#playbookPreview').textContent = JSON.stringify(playbook || {}, null, 2);
  const recentTrades = trades.slice(-6).reverse();
  document.querySelector('#tradeList').innerHTML = recentTrades.length
    ? recentTrades.map((trade) => `<li><span>${trade.date} · ${trade.side} · ${trade.reason || ''}</span><strong>${money.format(trade.price)}</strong></li>`).join('')
    : '<li><span>当前参数未触发交易</span><strong>-</strong></li>';
}

function drawChart() {
  if (!state.market) return;
  const priceSeries = state.market.candles.map((row) => ({ time: row.time, value: row.close }));
  const equitySeries = state.backtest?.equityCurve || [];
  ctx.clearRect(0, 0, chart.width, chart.height);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, chart.width, chart.height);
  drawGrid();
  drawLine(priceSeries, '#d99a21');
  if (equitySeries.length) drawLine(equitySeries, '#12805c');
  if (state.backtest?.trades?.length) drawTrades(state.backtest);
  drawLegend();
}

function drawGrid() {
  ctx.strokeStyle = '#d9dee7';
  ctx.lineWidth = 1;
  for (let i = 1; i < 6; i += 1) {
    const y = (chart.height / 6) * i;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(chart.width, y);
    ctx.stroke();
  }
  for (let i = 1; i < 10; i += 1) {
    const x = (chart.width / 10) * i;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, chart.height);
    ctx.stroke();
  }
}

function drawLine(series, color) {
  if (series.length < 2) return;
  const values = series.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = 28;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  series.forEach((point, index) => {
    const x = pad + (index / (series.length - 1)) * (chart.width - pad * 2);
    const y = chart.height - pad - ((point.value - min) / Math.max(1, max - min)) * (chart.height - pad * 2);
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

function drawTrades(backtest) {
  const series = backtest.equityCurve || [];
  if (series.length < 2) return;
  const values = series.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = 28;
  backtest.trades.forEach((trade) => {
    const point = series[trade.index];
    if (!point) return;
    const x = pad + (trade.index / (series.length - 1)) * (chart.width - pad * 2);
    const y = chart.height - pad - ((point.value - min) / Math.max(1, max - min)) * (chart.height - pad * 2);
    ctx.fillStyle = trade.side === 'BUY' ? '#12805c' : '#c43b3b';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  });
}

function drawLegend() {
  ctx.fillStyle = '#17202e';
  ctx.font = '14px Inter, sans-serif';
  ctx.fillText('BTC/USDT close', 28, 30);
  ctx.fillStyle = '#d99a21';
  ctx.fillRect(148, 21, 26, 4);
  ctx.fillStyle = '#17202e';
  ctx.fillText('Strategy equity', 196, 30);
  ctx.fillStyle = '#12805c';
  ctx.fillRect(314, 21, 26, 4);
}

function setPct(selector, value) {
  const element = document.querySelector(selector);
  element.textContent = `${(value * 100).toFixed(2)}%`;
  element.classList.toggle('positive', value >= 0);
  element.classList.toggle('negative', value < 0);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}
