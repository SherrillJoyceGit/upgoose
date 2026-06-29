import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const port = Number(process.env.PORT || 4173);

const pgConfig = {
  host: process.env.PGHOST || 'pgm-6weo23jpff7mz866qo.pgsql.japan.rds.aliyuncs.com',
  port: process.env.PGPORT || '5432',
  user: process.env.PGUSER || 'samplerole',
  database: process.env.PGDATABASE || 'postgres',
  password: process.env.PGPASSWORD || '',
};

let modelConfig = {
  apiBaseUrl: '',
  apiKeyMasked: '',
  model: 'gpt-4.1-mini',
  connected: false,
  updatedAt: null,
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host}`);

    if (url.pathname === '/api/health') {
      const db = await getDbHealth();
      return sendJson(res, { ok: true, service: 'btc-usdt-backtest-terminal', db });
    }

    if (url.pathname === '/api/market/btcusdt') {
      const candles = await loadBtcUsdtDaily();
      return sendJson(res, buildMarketSnapshot(candles));
    }

    if (url.pathname === '/api/backtests' && req.method === 'POST') {
      const body = await readJson(req);
      const candles = await loadBtcUsdtDaily();
      return sendJson(res, runBacktest(candles, normalizeBacktestRequest(body, candles)));
    }

    if (url.pathname === '/api/ai/config' && req.method === 'GET') {
      return sendJson(res, modelConfig);
    }

    if (url.pathname === '/api/ai/config' && req.method === 'POST') {
      const body = await readJson(req);
      const apiBaseUrl = String(body.apiBaseUrl || '').trim();
      const apiKey = String(body.apiKey || '').trim();
      const model = String(body.model || 'gpt-4.1-mini').trim();

      if (!/^https?:\/\//.test(apiBaseUrl)) {
        return sendJson(res, { ok: false, error: 'API 地址需要以 http:// 或 https:// 开头。' }, 400);
      }
      if (!apiKey) return sendJson(res, { ok: false, error: '请填写 API key。' }, 400);

      modelConfig = {
        apiBaseUrl,
        apiKeyMasked: maskKey(apiKey),
        model,
        connected: true,
        updatedAt: new Date().toISOString(),
      };
      return sendJson(res, { ok: true, config: modelConfig });
    }

    if (url.pathname === '/api/ai/digest' && req.method === 'POST') {
      const body = await readJson(req);
      return sendJson(res, buildDigest(body));
    }

    return serveStatic(url.pathname, res);
  } catch (error) {
    return sendJson(res, { ok: false, error: error.message || 'Internal error' }, 500);
  }
});

server.listen(port, '0.0.0.0', () => {
  console.log(`BTC/USDT backtest terminal: http://localhost:${port}`);
});

async function getDbHealth() {
  const rows = await psqlRows("select current_database() as database, current_user as user_name, 'ok' as status");
  return rows[0] || { status: 'unknown' };
}

async function loadBtcUsdtDaily() {
  const sql = `
    select
      d.date::text as time,
      d.open::float8 as open,
      d.high::float8 as high,
      d.low::float8 as low,
      d.close::float8 as close,
      coalesce(d.volume, 0)::float8 as volume
    from public.market_daily d
    join public.assets a on a.asset_id = d.asset_id
    where a.symbol = 'BTC/USDT'
    order by d.date asc
  `;
  const rows = await psqlRows(sql);
  if (!rows.length) throw new Error('数据库中没有找到 BTC/USDT 日线数据。');
  return rows.map((row) => ({
    time: row.time,
    open: Number(row.open),
    high: Number(row.high),
    low: Number(row.low),
    close: Number(row.close),
    volume: Number(row.volume),
  }));
}

async function psqlRows(sql) {
  const env = { ...process.env };
  if (pgConfig.password) env.PGPASSWORD = pgConfig.password;
  const args = [
    '-h', pgConfig.host,
    '-p', String(pgConfig.port),
    '-U', pgConfig.user,
    '-d', pgConfig.database,
    '-X', '-q', '-t', '-A',
    '-F', '\t',
    '-c', `copy (${sql}) to stdout with csv header delimiter E'\t' quote E'\b'`,
  ];
  const { stdout } = await execFileAsync('psql', args, { env, timeout: 20000, maxBuffer: 1024 * 1024 * 8 });
  return parseTsv(stdout);
}

function parseTsv(text) {
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  if (!lines.length) return [];
  const headers = lines[0].split('\t');
  return lines.slice(1).map((line) => {
    const values = line.split('\t');
    return Object.fromEntries(headers.map((header, index) => [header, values[index] ?? '']));
  });
}

function buildMarketSnapshot(candles) {
  const latest = candles.at(-1);
  const previous = candles.at(-2) || latest;
  const first = candles[0];
  const closes = candles.map((row) => row.close);
  return {
    symbol: 'BTC/USDT',
    source: 'postgres.public.market_daily',
    latest,
    range: { start: first.time, end: latest.time, candles: candles.length },
    metrics: {
      return24h: latest.close / previous.close - 1,
      returnTotal: latest.close / first.close - 1,
      volatility30d: stdev(returnsFromValues(closes.slice(-31))) * Math.sqrt(365),
      maxDrawdown: calcMaxDrawdown(closes),
      averageVolume30d: average(candles.slice(-30).map((row) => row.volume)),
    },
    candles,
  };
}

function normalizeBacktestRequest(body, candles) {
  return {
    symbol: 'BTC/USDT',
    startDate: body.startDate || candles[0].time,
    endDate: body.endDate || candles.at(-1).time,
    initialCapital: Number(body.initialCapital || 10000),
    fastWindow: clamp(Number(body.fastWindow || 12), 2, 120),
    slowWindow: clamp(Number(body.slowWindow || 48), 3, 180),
    rsiWindow: clamp(Number(body.rsiWindow || 14), 3, 60),
    rsiCeiling: clamp(Number(body.rsiCeiling || 72), 45, 95),
    feeBps: clamp(Number(body.feeBps || 8), 0, 100),
    slippageBps: clamp(Number(body.slippageBps || 5), 0, 100),
    positionSizing: clamp(Number(body.positionSizing || 1), 0.1, 1),
  };
}

function runBacktest(candles, config) {
  const sample = candles.filter((row) => row.time >= config.startDate && row.time <= config.endDate);
  if (sample.length < config.slowWindow + 2) {
    return { ok: false, error: '样本不足，请扩大回测区间或缩短慢均线窗口。', sampleSize: sample.length };
  }

  let cash = config.initialCapital;
  let btc = 0;
  let inPosition = false;
  const trades = [];
  const curve = [];
  const closes = sample.map((row) => row.close);

  sample.forEach((row, index) => {
    const fast = sma(closes, index, config.fastWindow);
    const slow = sma(closes, index, config.slowWindow);
    const prevFast = sma(closes, index - 1, config.fastWindow);
    const prevSlow = sma(closes, index - 1, config.slowWindow);
    const rsiValue = calcRsi(closes, index, config.rsiWindow);
    const costRate = (config.feeBps + config.slippageBps) / 10000;
    const crossUp = prevFast !== null && prevSlow !== null && fast !== null && slow !== null && prevFast <= prevSlow && fast > slow;
    const crossDown = prevFast !== null && prevSlow !== null && fast !== null && slow !== null && prevFast >= prevSlow && fast < slow;

    if (!inPosition && crossUp && rsiValue !== null && rsiValue < config.rsiCeiling) {
      const spend = cash * config.positionSizing;
      btc = (spend * (1 - costRate)) / row.close;
      cash -= spend;
      inPosition = true;
      trades.push({ index, date: row.time, side: 'BUY', price: row.close, reason: 'MA cross up' });
    } else if (inPosition && (crossDown || (rsiValue !== null && rsiValue > 82))) {
      cash += btc * row.close * (1 - costRate);
      btc = 0;
      inPosition = false;
      trades.push({ index, date: row.time, side: 'SELL', price: row.close, reason: crossDown ? 'MA cross down' : 'RSI overheated' });
    }

    curve.push({ time: row.time, value: round(cash + btc * row.close), price: row.close, close: row.close, fast, slow, rsi: rsiValue });
  });

  const finalValue = curve.at(-1).value;
  const metrics = {
    initialCapital: config.initialCapital,
    finalValue,
    totalReturn: finalValue / config.initialCapital - 1,
    buyHoldReturn: sample.at(-1).close / sample[0].close - 1,
    maxDrawdown: calcMaxDrawdown(curve.map((point) => point.value)),
    annualizedVolatility: stdev(returnsFromValues(curve.map((point) => point.value))) * Math.sqrt(365),
    trades: trades.length,
    sampleSize: sample.length,
    costBpsRoundTrip: (config.feeBps + config.slippageBps) * 2,
  };

  return {
    ok: true,
    config,
    metrics,
    trades,
    equityCurve: curve,
    curve,
    sample: sample.length,
    final: finalValue,
    ret: metrics.totalReturn,
    hold: metrics.buyHoldReturn,
    dd: metrics.maxDrawdown,
    playbook: buildCryptoPlaybook(config),
    assumptions: [
      'BTC/USDT 使用 PostgreSQL RDS public.market_daily 日线数据。',
      '策略仅做研究回测，不触发真实交易。',
      '成交按当日收盘价估算，并扣除手续费与滑点。',
    ],
    limitations: [
      '暂未接入订单簿深度、资金费率和交易所撮合限制。',
      '回测结果依赖样本区间、参数和成本假设。',
    ],
  };
}

function buildCryptoPlaybook(config) {
  return {
    id: 'pb_btc_usdt_ma_rsi_backtest_v001',
    name: 'BTC/USDT MA + RSI Research Backtest',
    asset_scope: { asset_class: 'crypto', venue: 'spot', quote_asset: 'USDT', universe: 'postgres_public_market_daily', symbols: ['BTC/USDT'] },
    signals: [
      { id: 'fast_ma_cross_above_slow_ma', type: 'market', metric: `sma_${config.fastWindow}_vs_sma_${config.slowWindow}`, operator: 'crosses_above' },
      { id: 'rsi_risk_filter', type: 'market', metric: `rsi_${config.rsiWindow}`, operator: '<', value: config.rsiCeiling },
    ],
    backtest: { enabled: true, start_date: config.startDate, end_date: config.endDate, rebalance: 'daily', benchmark: 'BTC/USDT buy-and-hold', transaction_cost_bps: config.feeBps, slippage_bps: config.slippageBps },
    ai_digest: { enabled: true, require_citations: true, tone: 'research_assistant' },
    compliance: { output_mode: 'research_only', disallow_personalized_advice: true, show_backtest_disclaimer: true },
  };
}

function buildDigest(body) {
  const metrics = body.metrics || body || {};
  const modelNote = modelConfig.connected
    ? `已配置 ${modelConfig.model}，可在下一步接入真实大模型转发。`
    : '尚未连接自定义大模型，当前返回后端内置研究摘要。';
  return {
    ok: true,
    connected: modelConfig.connected,
    digest: [
      `BTC/USDT 回测完成，样本量 ${metrics.sampleSize ?? metrics.sample ?? '-'} 根日线，交易次数 ${metrics.trades ?? '-'}。`,
      `策略总收益 ${formatPct(metrics.totalReturn ?? metrics.ret)}，买入持有 ${formatPct(metrics.buyHoldReturn ?? metrics.hold)}，最大回撤 ${formatPct(metrics.maxDrawdown ?? metrics.dd)}。`,
      '结论仅描述历史样本表现，不构成买卖建议。',
      modelNote,
    ],
    evidence: ['PostgreSQL public.market_daily', 'Backtest assumptions: close-price fill, fee/slippage deduction', 'Compliance mode: research_only'],
  };
}

function sendJson(res, data, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function serveStatic(urlPath, res) {
  const safePath = urlPath === '/' ? '/index.html' : urlPath;
  const filePath = path.normalize(path.join(rootDir, safePath));
  if (!filePath.startsWith(rootDir) || !existsSync(filePath)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const type = filePath.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream';
  res.writeHead(200, { 'content-type': type });
  res.end(await readFile(filePath));
}

function sma(values, index, windowSize) {
  if (index < windowSize - 1 || index < 0) return null;
  return round(average(values.slice(index - windowSize + 1, index + 1)));
}

function calcRsi(values, index, windowSize) {
  if (index < windowSize) return null;
  let gains = 0;
  let losses = 0;
  for (let cursor = index - windowSize + 1; cursor <= index; cursor += 1) {
    const change = values[cursor] - values[cursor - 1];
    if (change >= 0) gains += change;
    else losses += Math.abs(change);
  }
  if (losses === 0) return 100;
  return round(100 - 100 / (1 + gains / losses));
}

function returnsFromValues(values) {
  return values.slice(1).map((value, index) => value / values[index] - 1).filter(Number.isFinite);
}

function calcMaxDrawdown(values) {
  let peak = values[0] || 0;
  let maxDrawdown = 0;
  values.forEach((value) => {
    peak = Math.max(peak, value);
    if (peak > 0) maxDrawdown = Math.min(maxDrawdown, value / peak - 1);
  });
  return maxDrawdown;
}

function stdev(values) {
  if (!values.length) return 0;
  const avg = average(values);
  return Math.sqrt(average(values.map((value) => (value - avg) ** 2)));
}

function average(values) {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function clamp(value, min, max) {
  if (Number.isNaN(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function round(value, digits = 2) {
  if (value === null || value === undefined) return value;
  return Number(Number(value).toFixed(digits));
}

function maskKey(value) {
  if (value.length <= 8) return '****';
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
}

function formatPct(value) {
  if (typeof value !== 'number' || Number.isNaN(value)) return '-';
  return `${(value * 100).toFixed(2)}%`;
}
