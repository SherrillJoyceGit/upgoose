import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import {
  buildUpgooseBacktestReport,
  buildUpgooseDataManifest,
  buildUpgoosePrompt,
  compileUpgooseToBacktestConfig,
  extractUpgooseModelPayload,
  normalizeUpgooseModelOutput,
  validateUpgooseStrategySpec,
} from './upgoose/index.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const port = Number(process.env.PORT || 4173);

const pgConfig = {
  host: process.env.PGHOST || 'localhost',
  port: process.env.PGPORT || '5432',
  user: process.env.PGUSER || 'postgres',
  database: process.env.PGDATABASE || 'postgres',
  password: process.env.PGPASSWORD || '',
};

let modelConfig = {
  apiBaseUrl: '',
  apiKey: '',
  apiKeyMasked: '',
  model: 'gpt-4.1-mini',
  connected: false,
  updatedAt: null,
};

await ensureAppSchema();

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

    if (url.pathname === '/api/upgoose/manifest' && req.method === 'GET') {
      const candles = await loadBtcUsdtDaily();
      return sendJson(res, { ok: true, manifest: buildUpgooseDataManifest(candles) });
    }

    if (url.pathname === '/api/upgoose/validate' && req.method === 'POST') {
      const body = await readJson(req);
      const candles = await loadBtcUsdtDaily();
      const manifest = buildUpgooseDataManifest(candles);
      const { strategySpec } = extractUpgooseModelPayload(body);
      const validation = validateUpgooseStrategySpec(strategySpec);
      if (!validation.ok) return sendJson(res, { ok: false, manifest, validation, executionPlan: null }, 400);
      const executionPlan = compileUpgooseToBacktestConfig(strategySpec, manifest);
      return sendJson(res, { ok: executionPlan.ok, manifest, validation, executionPlan }, executionPlan.ok ? 200 : 400);
    }

    if (url.pathname === '/api/ai/config' && req.method === 'GET') {
      const { apiKey, ...safeConfig } = modelConfig;
      return sendJson(res, safeConfig);
    }

    if (url.pathname === '/api/ai/config' && req.method === 'POST') {
      const body = await readJson(req);
      const apiBaseUrl = normalizeModelApiBaseUrl(body.apiBaseUrl || 'https://api.openai.com/v1');
      const apiKey = String(body.apiKey || modelConfig.apiKey || '').trim();
      const model = String(body.model || 'gpt-4.1-mini').trim();

      if (!/^https?:\/\//.test(apiBaseUrl)) {
        return sendJson(res, { ok: false, error: 'API 地址需要以 http:// 或 https:// 开头。' }, 400);
      }
      if (!apiKey) return sendJson(res, { ok: false, error: '请填写 API key。' }, 400);

      const nextConfig = {
        apiBaseUrl,
        apiKey,
        apiKeyMasked: maskKey(apiKey),
        model,
        connected: true,
        updatedAt: new Date().toISOString(),
      };
      if (body.test !== false) await testModelConnection(nextConfig);
      modelConfig = nextConfig;
      const { apiKey: _apiKey, ...safeConfig } = modelConfig;
      return sendJson(res, { ok: true, config: safeConfig });
    }

    if (url.pathname === '/api/ai/strategy' && req.method === 'POST') {
      const body = await readJson(req);
      const session = await ensureStrategySession(body.sessionId, body.prompt || '');
      await saveSessionMessage(session.sessionId, 'user', body.prompt || '');
      try {
        const candles = await loadBtcUsdtDaily();
        const manifest = buildUpgooseDataManifest(candles);
        const generated = await generateStrategyFromPrompt(body.prompt || '', candles, manifest);
        const config = normalizeBacktestRequest(requireGeneratedConfig(generated.config, generated.raw), candles);
        const backtest = runBacktest(candles, config);
        const report = generated.upgoose
          ? buildUpgooseBacktestReport(manifest, generated.upgoose.strategySpec, generated.upgoose.executionPlan, backtest)
          : null;
        await saveStrategyRun(session.sessionId, body.prompt || '', { ...generated, upgooseReport: report }, backtest);
        await saveSessionMessage(session.sessionId, 'assistant', strategyMessageForStorage(generated, backtest), { strategy: generated, backtest, upgoose: report });
        return sendJson(res, { ok: true, sessionId: session.sessionId, strategy: generated, backtest, upgoose: report });
      } catch (error) {
        if (!body.allowFallback) {
          await saveSessionMessage(session.sessionId, 'system', error.message || String(error), { error: error.message || String(error) });
        }
        throw error;
      }
    }

    if (url.pathname === '/api/ai/strategy/direct' && req.method === 'POST') {
      const body = await readJson(req);
      const session = await ensureStrategySession(body.sessionId, body.prompt || '');
      try {
        const candles = await loadBtcUsdtDaily();
        const manifest = buildUpgooseDataManifest(candles);
        const generated = normalizeExternalStrategy(body.strategy, body.raw || '', body.model || modelConfig.model, manifest);
        const config = normalizeBacktestRequest(requireGeneratedConfig(generated.config, generated.raw), candles);
        const backtest = runBacktest(candles, config);
        const report = generated.upgoose
          ? buildUpgooseBacktestReport(manifest, generated.upgoose.strategySpec, generated.upgoose.executionPlan, backtest)
          : null;
        await saveStrategyRun(session.sessionId, body.prompt || '', { ...generated, upgooseReport: report }, backtest);
        await saveSessionMessage(session.sessionId, 'assistant', strategyMessageForStorage(generated, backtest), { strategy: generated, backtest, upgoose: report, source: 'browser_direct' });
        return sendJson(res, { ok: true, sessionId: session.sessionId, strategy: generated, backtest, upgoose: report });
      } catch (error) {
        await saveSessionMessage(session.sessionId, 'system', error.message || String(error), { error: error.message || String(error), source: 'browser_direct' });
        throw error;
      }
    }

    if (url.pathname === '/api/sessions' && req.method === 'GET') {
      return sendJson(res, { ok: true, sessions: await listStrategySessions() });
    }

    if (url.pathname.startsWith('/api/sessions/') && req.method === 'GET') {
      const sessionId = decodeURIComponent(url.pathname.replace('/api/sessions/', ''));
      const detail = await loadStrategySession(sessionId);
      if (!detail.session) return sendJson(res, { ok: false, error: '策略记录不存在' }, 404);
      return sendJson(res, { ok: true, ...detail });
    }

    if (url.pathname.startsWith('/api/sessions/') && req.method === 'DELETE') {
      const sessionId = decodeURIComponent(url.pathname.replace('/api/sessions/', ''));
      await deleteStrategySession(sessionId);
      return sendJson(res, { ok: true });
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
    with latest_import as (
      select import_id, asset_symbol, source, source_ticker, timespan, from_date, to_date, rows_inserted, created_at
      from public.market_data_imports
      where asset_symbol = 'BTC/USDT'
        and timespan = '1 day'
        and status = 'done'
        and rows_inserted > 0
      order by created_at desc, import_id desc
      limit 1
    )
    select
      d.date::text as time,
      d.open::float8 as open,
      d.high::float8 as high,
      d.low::float8 as low,
      d.close::float8 as close,
      coalesce(d.volume, 0)::float8 as volume,
      i.import_id::text as import_id,
      i.source as import_source,
      i.source_ticker as import_ticker,
      i.from_date::text as import_from,
      i.to_date::text as import_to,
      i.rows_inserted::text as import_rows
    from latest_import i
    join public.assets a on a.symbol = i.asset_symbol
    join public.market_daily d on d.asset_id = a.asset_id
      and d.date between i.from_date and i.to_date
    order by d.date asc
  `;
  const rows = await psqlRows(sql);
  if (!rows.length) throw new Error('market_data_imports 中没有可用的 BTC/USDT 成功导入记录。');
  return rows.map((row) => ({
    time: row.time,
    open: Number(row.open),
    high: Number(row.high),
    low: Number(row.low),
    close: Number(row.close),
    volume: Number(row.volume),
    import: {
      importId: Number(row.import_id),
      source: row.import_source,
      ticker: row.import_ticker,
      from: row.import_from,
      to: row.import_to,
      rowsInserted: Number(row.import_rows),
    },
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
    '-c', `select coalesce(json_agg(row_to_json(rows)), '[]'::json) from (${sql}) rows`,
  ];
  const { stdout } = await execFileAsync('psql', args, { env, timeout: 20000, maxBuffer: 1024 * 1024 * 8 });
  return JSON.parse(stdout.trim() || '[]');
}

async function psqlExec(sql) {
  const env = { ...process.env };
  if (pgConfig.password) env.PGPASSWORD = pgConfig.password;
  const args = ['-h', pgConfig.host, '-p', String(pgConfig.port), '-U', pgConfig.user, '-d', pgConfig.database, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c', sql];
  await execFileAsync('psql', args, { env, timeout: 20000, maxBuffer: 1024 * 1024 * 4 });
}

async function ensureAppSchema() {
  await psqlExec(`
    create table if not exists public.app_users (
      user_id text primary key,
      display_name text not null,
      auth_provider text not null default 'anonymous',
      external_subject text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (auth_provider, external_subject)
    );

    create table if not exists public.strategy_sessions (
      session_id text primary key,
      user_id text not null references public.app_users(user_id),
      title text not null,
      status text not null default 'active',
      source_table text not null default 'market_data_imports',
      symbol text not null default 'BTC/USDT',
      model text,
      api_base_url text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );

    create table if not exists public.strategy_messages (
      message_id text primary key,
      session_id text not null references public.strategy_sessions(session_id) on delete cascade,
      role text not null check (role in ('user', 'assistant', 'system')),
      content text not null,
      payload jsonb,
      created_at timestamptz not null default now()
    );

    create table if not exists public.strategy_runs (
      run_id text primary key,
      session_id text not null references public.strategy_sessions(session_id) on delete cascade,
      user_prompt text not null,
      strategy jsonb not null,
      backtest jsonb not null,
      created_at timestamptz not null default now()
    );

    create index if not exists idx_strategy_sessions_user_updated on public.strategy_sessions(user_id, updated_at desc);
    create index if not exists idx_strategy_messages_session_created on public.strategy_messages(session_id, created_at asc);
    create index if not exists idx_strategy_runs_session_created on public.strategy_runs(session_id, created_at desc);

    insert into public.app_users (user_id, display_name, auth_provider, external_subject)
    values ('anonymous', 'Anonymous User', 'anonymous', 'anonymous')
    on conflict (user_id) do nothing;
  `);
}

async function ensureStrategySession(sessionId, prompt) {
  const safeSessionId = String(sessionId || '').trim() || `session-${randomUUID()}`;
  const title = deriveSessionTitle(prompt);
  await psqlExec(`
    insert into public.strategy_sessions (session_id, user_id, title, model, api_base_url)
    values (${sqlLiteral(safeSessionId)}, 'anonymous', ${sqlLiteral(title)}, ${sqlLiteral(modelConfig.model)}, ${sqlLiteral(modelConfig.apiBaseUrl)})
    on conflict (session_id) do update set
      title = case when public.strategy_sessions.title = '新策略会话' then excluded.title else public.strategy_sessions.title end,
      model = excluded.model,
      api_base_url = excluded.api_base_url,
      updated_at = now();
  `);
  return { sessionId: safeSessionId, title };
}

async function saveSessionMessage(sessionId, role, content, payload = null) {
  await psqlExec(`
    insert into public.strategy_messages (message_id, session_id, role, content, payload)
    values (${sqlLiteral(`msg-${randomUUID()}`)}, ${sqlLiteral(sessionId)}, ${sqlLiteral(role)}, ${sqlLiteral(String(content || ''))}, ${jsonLiteral(payload)});
    update public.strategy_sessions set updated_at = now() where session_id = ${sqlLiteral(sessionId)};
  `);
}

async function saveStrategyRun(sessionId, prompt, strategy, backtest) {
  await psqlExec(`
    insert into public.strategy_runs (run_id, session_id, user_prompt, strategy, backtest)
    values (${sqlLiteral(`run-${randomUUID()}`)}, ${sqlLiteral(sessionId)}, ${sqlLiteral(prompt)}, ${jsonLiteral(strategy)}, ${jsonLiteral(backtest)});
  `);
}

async function deleteStrategySession(sessionId) {
  await psqlExec(`delete from public.strategy_sessions where user_id = 'anonymous' and session_id = ${sqlLiteral(sessionId)};`);
}

async function listStrategySessions() {
  return psqlRows(`
    select s.session_id, s.title, s.status, s.symbol, s.model, s.api_base_url,
      s.created_at::text, s.updated_at::text,
      count(m.message_id)::text as message_count,
      max(left(m.content, 120)) filter (where m.created_at = latest.last_message_at) as last_content
    from public.strategy_sessions s
    left join public.strategy_messages m on m.session_id = s.session_id
    left join (
      select session_id, max(created_at) as last_message_at
      from public.strategy_messages
      group by session_id
    ) latest on latest.session_id = s.session_id
    where s.user_id = 'anonymous'
    group by s.session_id, latest.last_message_at
    order by s.updated_at desc
    limit 50
  `);
}

async function loadStrategySession(sessionId) {
  const sessions = await psqlRows(`
    select session_id, title, status, symbol, model, api_base_url, created_at::text, updated_at::text
    from public.strategy_sessions
    where user_id = 'anonymous' and session_id = ${sqlLiteral(sessionId)}
    limit 1
  `);
  const session = sessions[0] || null;
  if (!session) return { session: null, messages: [], latestRun: null };

  const messages = await psqlRows(`
    select message_id, role, content, coalesce(payload::text, '') as payload, created_at::text
    from public.strategy_messages
    where session_id = ${sqlLiteral(sessionId)}
    order by created_at asc
  `);
  const runs = await psqlRows(`
    select run_id, user_prompt, strategy::text as strategy, backtest::text as backtest, created_at::text
    from public.strategy_runs
    where session_id = ${sqlLiteral(sessionId)}
    order by created_at desc
    limit 1
  `);
  const latestRun = runs[0]
    ? { ...runs[0], strategy: parseJsonText(runs[0].strategy), backtest: parseJsonText(runs[0].backtest) }
    : null;

  return {
    session,
    messages: messages.map((message) => ({ ...message, payload: parseJsonText(message.payload) })),
    latestRun,
  };
}

function deriveSessionTitle(prompt) {
  const text = String(prompt || '').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 40) : '新策略会话';
}

function strategyMessageForStorage(strategy, backtest) {
  const metrics = backtest.metrics || {};
  return [
    `策略：${strategy.name || 'AI Generated Strategy'}`,
    strategy.summary || '',
    `回测收益：${formatPct(metrics.totalReturn)}，最大回撤：${formatPct(metrics.maxDrawdown)}，交易次数：${metrics.trades ?? 0}`,
  ].filter(Boolean).join('\n');
}

function sqlLiteral(value) {
  if (value === null || value === undefined || value === '') return 'null';
  return `'${String(value).replace(/'/g, "''")}'`;
}

function jsonLiteral(value) {
  if (value === null || value === undefined) return 'null';
  return `${sqlLiteral(JSON.stringify(value))}::jsonb`;
}

function parseJsonText(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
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
    source: {
      table: 'postgres.public.market_data_imports',
      candleTable: 'postgres.public.market_daily',
      import: first.import,
    },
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
      'BTC/USDT 先读取 public.market_data_imports 最新成功导入记录，再使用对应区间的行情数据。',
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

async function generateStrategyFromPrompt(prompt, candles, manifest = buildUpgooseDataManifest(candles)) {
  if (!prompt.trim()) throw new Error('请输入想要生成的策略。');
  if (!modelConfig.connected || !modelConfig.apiBaseUrl || !modelConfig.apiKey) {
    throw new Error('请先在右侧配置并测试自定义大模型 API 地址与 Key。');
  }

  const data = await callChatCompletions(modelConfig, [
    { role: 'system', content: buildUpgoosePrompt(manifest) },
    { role: 'user', content: prompt },
  ], { json: true, maxTokens: 1600, timeoutMs: 120000 });

  const text = extractModelText(data);
  const parsed = parseStrategyJson(text);
  const { envelope, strategySpec } = normalizeUpgooseModelOutput(parsed, text);
  const executionPlan = compileUpgooseToBacktestConfig(strategySpec, manifest);
  if (!executionPlan.ok) {
    throw new Error(`upgoose 策略无法编译为当前回测引擎：${executionPlan.errors.map((item) => item.message).join('；')}`);
  }
  return {
    name: strategySpec.name || 'AI Generated BTC/USDT Strategy',
    summary: '模型已生成 upgoose v0.1 策略规格，并编译为当前回测参数。',
    rationale: envelope.assumptions,
    config: executionPlan.config,
    raw: text,
    model: modelConfig.model,
    apiBaseUrl: modelConfig.apiBaseUrl,
    upgoose: {
      manifest,
      envelope,
      strategySpec,
      executionPlan,
    },
  };
}

function normalizeModelApiBaseUrl(value) {
  const raw = String(value || '').trim() || 'https://api.openai.com/v1';
  if (!/^https?:\/\//.test(raw)) return raw;
  const trimmed = raw.replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(trimmed)) return trimmed.replace(/\/chat\/completions$/, '');
  if (/\/responses$/.test(trimmed)) return trimmed.replace(/\/responses$/, '');
  if (/\/v1$/.test(trimmed)) return trimmed;
  return `${trimmed}/v1`;
}

function chatCompletionsUrl(apiBaseUrl) {
  return `${String(apiBaseUrl || '').replace(/\/+$/, '')}/chat/completions`;
}

function responsesUrl(apiBaseUrl) {
  return `${String(apiBaseUrl || '').replace(/\/+$/, '')}/responses`;
}

async function testModelConnection(config) {
  const data = await callChatCompletions(config, [
    { role: 'system', content: '你是 API 连通性测试助手。' },
    { role: 'user', content: '返回 ok 两个字。' },
  ], { timeoutMs: 45000 });
  const text = extractModelText(data);
  if (!text.trim()) throw new Error('大模型 API 已响应，但没有返回可读取内容。');
}

async function callChatCompletions(config, messages, options = {}) {
  const { timeoutMs = 30000 } = options;
  const attempts = [
    { endpoint: 'chat', transport: 'fetch', stream: true },
    { endpoint: 'chat', transport: 'curl', stream: true },
    { endpoint: 'chat', transport: 'fetch', stream: false },
    { endpoint: 'chat', transport: 'curl', stream: false },
    { endpoint: 'responses', transport: 'fetch', stream: false },
    { endpoint: 'responses', transport: 'curl', stream: false },
  ];
  const failures = [];

  for (const attempt of attempts) {
    const requestBody = attempt.endpoint === 'responses'
      ? buildResponsesRequestBody(config, messages)
      : buildChatRequestBody(config, messages, attempt.stream);
    try {
      return attempt.transport === 'curl'
        ? await postModelWithCurl(config, attempt.endpoint, requestBody, timeoutMs)
        : await postModelWithFetch(config, attempt.endpoint, requestBody, timeoutMs);
    } catch (error) {
      failures.push(`${attempt.endpoint}/${attempt.transport}${attempt.stream ? '+stream' : ''}: ${describeModelError(error)}`);
      if (error.httpStatus && !isRetryableModelHttpError(error)) throw error;
    }
  }

  throw new Error(`${formatModelFetchError(failures, config)}${await buildModelEndpointHint(config)}`);
}

function buildChatRequestBody(config, messages, stream = false) {
  return {
    model: config.model,
    messages,
    stream,
  };
}

function buildResponsesRequestBody(config, messages) {
  const instructions = messages
    .filter((message) => message.role === 'system')
    .map((message) => String(message.content || ''))
    .join('\n');
  const input = messages
    .filter((message) => message.role !== 'system')
    .map((message) => ({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: String(message.content || ''),
    }));
  return {
    model: config.model,
    ...(instructions ? { instructions } : {}),
    input: input.length ? input : messagesToPlainInput(messages),
  };
}

function messagesToPlainInput(messages) {
  return messages.map((message) => `${message.role}: ${message.content || ''}`).join('\n\n');
}

function modelEndpointUrl(config, endpoint) {
  return endpoint === 'responses' ? responsesUrl(config.apiBaseUrl) : chatCompletionsUrl(config.apiBaseUrl);
}

async function postModelWithFetch(config, endpoint, requestBody, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(modelEndpointUrl(config, endpoint), {
      method: 'POST',
      headers: {
        Accept: requestBody.stream ? 'text/event-stream' : 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });
    return await parseModelResponse(response.status, response.ok, await response.text());
  } catch (error) {
    if (error.httpStatus) throw error;
    error.transport = 'fetch';
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function postModelWithCurl(config, endpoint, requestBody, timeoutMs) {
  try {
    const { stdout } = await execFileAsync('curl', [
      '-sS',
      '--max-time', String(Math.max(1, Math.ceil(timeoutMs / 1000))),
      '-X', 'POST', modelEndpointUrl(config, endpoint),
      '-H', `Accept: ${requestBody.stream ? 'text/event-stream' : 'application/json'}`,
      '-H', 'Content-Type: application/json',
      '-H', `Authorization: Bearer ${config.apiKey}`,
      '--data', JSON.stringify(requestBody),
      '-w', '\n%{http_code}',
    ], { maxBuffer: 1024 * 1024 });
    const marker = stdout.lastIndexOf('\n');
    const status = Number(stdout.slice(marker + 1)) || 0;
    const body = marker >= 0 ? stdout.slice(0, marker) : stdout;
    return await parseModelResponse(status, status >= 200 && status < 300, body);
  } catch (error) {
    error.transport = 'curl';
    throw error;
  }
}

async function parseModelResponse(status, ok, text) {
  let data = {};
  try {
    data = parseModelResponseBody(text);
  } catch (error) {
    if (ok) throw new Error(`大模型 API 返回了非 JSON/SSE 内容：${String(text || '').slice(0, 180)}`);
    data = { message: String(text || '').slice(0, 180) };
  }
  if (!ok) {
    const detail = data.error?.message || data.message || `HTTP ${status}`;
    const error = new Error(`大模型 API 请求失败：${detail}`);
    error.httpStatus = status;
    throw error;
  }
  return data;
}

function parseModelResponseBody(text) {
  const raw = String(text || '').trim();
  if (!raw) return {};
  if (/^data:/m.test(raw)) return parseSseChatCompletion(raw);
  return JSON.parse(raw);
}

function parseSseChatCompletion(raw) {
  let content = '';
  let finishReason = '';
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    const event = JSON.parse(payload);
    const choice = event.choices?.[0] || {};
    const delta = choice.delta || {};
    if (typeof delta.content === 'string') content += delta.content;
    if (typeof choice.message?.content === 'string') content += choice.message.content;
    if (choice.finish_reason) finishReason = choice.finish_reason;
  }
  if (!content.trim()) throw new Error('流式大模型响应没有返回 content。');
  return { choices: [{ message: { content }, finish_reason: finishReason || 'stop' }] };
}

function isRetryableModelHttpError(error) {
  return error.httpStatus === 400 && /response_format|json_object|schema|max_tokens|temperature|stream/i.test(error.message || '');
}

function describeModelError(error) {
  if (error.name === 'AbortError') return 'timeout';
  if (error.httpStatus) return error.message;
  const cause = error.cause || {};
  return [cause.code, cause.message || error.stderr || error.message].filter(Boolean).join(' / ') || 'request failed';
}

function formatModelFetchError(failures, config) {
  const detail = Array.isArray(failures) ? failures.join('；') : describeModelError(failures);
  return `无法连接大模型 API。基础地址：${config.apiBaseUrl}；已尝试 ${chatCompletionsUrl(config.apiBaseUrl)} 的最小流式/非流式请求，并尝试 OpenAI Responses 标准接口 ${responsesUrl(config.apiBaseUrl)}，仍失败。底层错误：${detail}。如果看到 other side closed / Empty reply，表示对端主动断开，不是 30 秒超时。`;
}

async function buildModelEndpointHint(config) {
  const modelsUrl = modelListUrl(config.apiBaseUrl);
  try {
    const { stdout } = await execFileAsync('curl', [
      '-sS',
      '--max-time', '8',
      '-H', 'Accept: application/json',
      '-H', `Authorization: Bearer ${config.apiKey}`,
      '-w', '\n%{http_code}',
      modelsUrl,
    ], { maxBuffer: 1024 * 1024 });
    const marker = stdout.lastIndexOf('\n');
    const status = Number(stdout.slice(marker + 1)) || 0;
    const body = marker >= 0 ? stdout.slice(0, marker) : stdout;
    if (status < 200 || status >= 300) return ` /v1/models 返回 HTTP ${status}：${body.slice(0, 180)}`;
    const data = JSON.parse(body);
    const ids = Array.isArray(data.data) ? data.data.map((item) => item.id).filter(Boolean) : [];
    if (ids.length && !ids.includes(config.model)) {
      return ` /v1/models 可访问，但当前模型名 ${config.model} 不在返回列表中；可用模型示例：${ids.slice(0, 12).join(', ')}。`;
    }
    return ' /v1/models 可访问，Key 基本有效；若 Chat 与 Responses 都失败，请检查该模型渠道是否支持当前模型名，或是否需要在 New API 后台给该 Key/渠道开启对应模型。';
  } catch (error) {
    return ` 同时探测 /v1/models 失败：${describeModelError(error)}。`;
  }
}

function modelListUrl(apiBaseUrl) {
  return `${String(apiBaseUrl || '').replace(/\/+$/, '')}/models`;
}

function extractModelText(data) {
  if (typeof data.output_text === 'string') return data.output_text;
  if (typeof data.content === 'string') return data.content;
  if (Array.isArray(data.output)) {
    const text = data.output.flatMap((item) => item.content || [])
      .map((part) => part.text || part.content || '')
      .join('\n')
      .trim();
    if (text) return text;
  }
  const messageContent = data.choices?.[0]?.message?.content;
  if (typeof messageContent === 'string') return messageContent;
  if (Array.isArray(messageContent)) {
    return messageContent.map((part) => part.text || part.content || '').join('\n').trim();
  }
  return '';
}

function parseStrategyJson(text) {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('大模型没有返回内容。');
  try { return JSON.parse(raw); } catch {}
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    try { return JSON.parse(fenced[1]); } catch {}
  }
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) throw new Error(`大模型未返回可解析的策略 JSON：${raw.slice(0, 180)}`);
  try { return JSON.parse(match[0]); } catch (error) {
    throw new Error(`大模型返回的策略 JSON 格式错误：${error.message}`);
  }
}

function normalizeExternalStrategy(strategy, rawText = '', model = '', manifest = null) {
  const parsed = strategy && typeof strategy === 'object' ? strategy : parseStrategyJson(rawText);
  const raw = rawText || JSON.stringify(parsed);
  if (manifest && looksLikeUpgooseOutput(parsed)) {
    const { envelope, strategySpec } = normalizeUpgooseModelOutput(parsed, raw);
    const executionPlan = compileUpgooseToBacktestConfig(strategySpec, manifest);
    if (!executionPlan.ok) {
      throw new Error(`upgoose 策略无法编译为当前回测引擎：${executionPlan.errors.map((item) => item.message).join('；')}`);
    }
    return {
      name: strategySpec.name || 'Browser Generated BTC/USDT Strategy',
      summary: '浏览器直连模型已生成 upgoose v0.1 策略规格，并编译为当前回测参数。',
      rationale: envelope.assumptions,
      config: executionPlan.config,
      raw,
      model,
      source: 'browser_direct',
      upgoose: {
        manifest,
        envelope,
        strategySpec,
        executionPlan,
      },
    };
  }

  const config = requireGeneratedConfig(parsed.config || parsed, raw);
  return {
    name: parsed.name || 'Browser Generated BTC/USDT Strategy',
    summary: parsed.summary || '浏览器直连大模型生成可执行策略参数。',
    rationale: Array.isArray(parsed.rationale) ? parsed.rationale : [],
    config,
    raw,
    model,
    source: 'browser_direct',
  };
}

function looksLikeUpgooseOutput(parsed) {
  if (!parsed || typeof parsed !== 'object') return false;
  const { envelope, strategySpec } = extractUpgooseModelPayload(parsed);
  return Boolean(
    parsed.status
    || parsed.strategy_spec
    || parsed.envelope
    || envelope.status
    || strategySpec?.upgoose_version === '0.1'
    || strategySpec?.intent?.task === 'backtest_strategy'
  );
}

function requireGeneratedConfig(config, rawText = '') {
  if (!config || typeof config !== 'object') {
    throw new Error(`大模型没有返回 config，已停止回测，避免套用旧默认策略。${rawText ? ` 原始输出：${rawText.slice(0, 180)}` : ''}`);
  }
  const required = ['fastWindow', 'slowWindow', 'rsiWindow', 'rsiCeiling', 'feeBps', 'slippageBps', 'positionSizing'];
  const missing = required.filter((key) => config[key] === undefined || config[key] === null || config[key] === '');
  if (missing.length) {
    throw new Error(`大模型返回的策略缺少必要参数：${missing.join(', ')}。已停止回测，避免套用旧默认策略。`);
  }
  return config;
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
    evidence: ['PostgreSQL public.market_data_imports', 'Backtest assumptions: close-price fill, fee/slippage deduction', 'Compliance mode: research_only'],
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
  const type = filePath.endsWith('.html') ? 'text/html; charset=utf-8'
    : filePath.endsWith('.css') ? 'text/css; charset=utf-8'
    : filePath.endsWith('.js') ? 'application/javascript; charset=utf-8'
    : 'application/octet-stream';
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
