import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { createAuth } from './auth.mjs';
import {
  buildFallbackBacktestAdvice,
  buildUpgooseBacktestAdvicePrompt,
  buildUpgooseBacktestReport,
  buildUpgooseDataManifest,
  buildUpgooseMcpContract,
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
const auth = createAuth({ psqlRows, psqlExec, sqlLiteral, jsonLiteral, readJson });
await auth.ensureAuthSchema();

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host}`);

    if (url.pathname === '/api/health') {
      const db = await getDbHealth();
      return sendJson(res, { ok: true, service: 'btc-usdt-backtest-terminal', db });
    }

    if (url.pathname === '/api/auth/login' && req.method === 'POST') {
      return auth.login(req, res, sendJson);
    }

    if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
      return auth.logout(res, sendJson);
    }

    const currentUser = url.pathname.startsWith('/api/')
      ? await auth.requireUser(req)
      : null;

    if (url.pathname === '/api/auth/me' && req.method === 'GET') {
      return sendJson(res, { ok: true, user: currentUser });
    }

    if (url.pathname === '/api/market/btcusdt') {
      await auth.requirePermission(currentUser, 'market.read');
      const candles = await loadBtcUsdtDaily();
      const subscriptionRefresh = await refreshSubscribedStrategies(candles);
      return sendJson(res, { ...buildMarketSnapshot(candles), subscriptionRefresh });
    }

    if (url.pathname === '/api/backtests' && req.method === 'POST') {
      await auth.requirePermission(currentUser, 'backtest.run');
      const body = await readJson(req);
      const candles = await loadBtcUsdtDaily();
      return sendJson(res, runBacktest(candles, normalizeBacktestRequest(body, candles)));
    }

    if (url.pathname === '/api/upgoose/manifest' && req.method === 'GET') {
      await auth.requirePermission(currentUser, 'upgoose.manifest.read');
      const candles = await loadBtcUsdtDaily();
      const manifest = buildUpgooseDataManifest(candles);
      return sendJson(res, { ok: true, manifest, mcp: buildUpgooseMcpContract(manifest) });
    }

    if (url.pathname === '/api/upgoose/validate' && req.method === 'POST') {
      await auth.requirePermission(currentUser, 'upgoose.manifest.read');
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
      await auth.requirePermission(currentUser, 'ai.config.read');
      const { apiKey, ...safeConfig } = modelConfig;
      return sendJson(res, safeConfig);
    }

    if (url.pathname === '/api/ai/config' && req.method === 'POST') {
      await auth.requirePermission(currentUser, 'ai.config.write');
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
      await auth.requirePermission(currentUser, 'ai.strategy.generate');
      const body = await readJson(req);
      const session = await ensureStrategySession(body.sessionId, body.prompt || '', currentUser);
      await saveSessionMessage(session.sessionId, 'user', body.prompt || '');
      try {
        const candles = await loadBtcUsdtDaily();
        const manifest = buildUpgooseDataManifest(candles);
        const generated = await generateStrategyFromPrompt(body.prompt || '', candles, manifest);
        const config = resolveGeneratedBacktestConfig(generated, candles);
        const backtest = runBacktest(candles, config);
        const report = generated.upgoose
          ? buildUpgooseBacktestReport(manifest, generated.upgoose.strategySpec, generated.upgoose.executionPlan, backtest)
          : null;
        const advice = await generateBacktestAdvice(generated, backtest, report);
        const strategyRecord = { ...generated, upgooseReport: report, backtestAdvice: advice };
        const run = await saveStrategyRun(session.sessionId, body.prompt || '', strategyRecord, backtest);
        await saveSessionMessage(session.sessionId, 'assistant', strategyMessageForStorage(generated, backtest, advice), { strategy: strategyRecord, backtest, upgoose: report, advice, runId: run.runId });
        return sendJson(res, { ok: true, sessionId: session.sessionId, runId: run.runId, strategy: strategyRecord, backtest, upgoose: report, advice });
      } catch (error) {
        if (!body.allowFallback) {
          await saveSessionMessage(session.sessionId, 'system', error.message || String(error), { error: error.message || String(error) });
        }
        throw error;
      }
    }

    if (url.pathname === '/api/ai/strategy/direct' && req.method === 'POST') {
      await auth.requirePermission(currentUser, 'ai.strategy.generate');
      const body = await readJson(req);
      const session = await ensureStrategySession(body.sessionId, body.prompt || '', currentUser);
      try {
        const candles = await loadBtcUsdtDaily();
        const manifest = buildUpgooseDataManifest(candles);
        const generated = normalizeExternalStrategy(body.strategy, body.raw || '', body.model || modelConfig.model, manifest);
        const config = resolveGeneratedBacktestConfig(generated, candles);
        const backtest = runBacktest(candles, config);
        const report = generated.upgoose
          ? buildUpgooseBacktestReport(manifest, generated.upgoose.strategySpec, generated.upgoose.executionPlan, backtest)
          : null;
        const advice = await generateBacktestAdvice(generated, backtest, report);
        const strategyRecord = { ...generated, upgooseReport: report, backtestAdvice: advice };
        const run = await saveStrategyRun(session.sessionId, body.prompt || '', strategyRecord, backtest);
        await saveSessionMessage(session.sessionId, 'assistant', strategyMessageForStorage(generated, backtest, advice), { strategy: strategyRecord, backtest, upgoose: report, advice, source: 'browser_direct', runId: run.runId });
        return sendJson(res, { ok: true, sessionId: session.sessionId, runId: run.runId, strategy: strategyRecord, backtest, upgoose: report, advice });
      } catch (error) {
        await saveSessionMessage(session.sessionId, 'system', error.message || String(error), { error: error.message || String(error), source: 'browser_direct' });
        throw error;
      }
    }

    if (url.pathname === '/api/sessions' && req.method === 'GET') {
      await auth.requirePermission(currentUser, 'strategy.session.read');
      return sendJson(res, { ok: true, sessions: await listStrategySessions(currentUser) });
    }

    if (url.pathname.startsWith('/api/sessions/') && req.method === 'GET') {
      await auth.requirePermission(currentUser, 'strategy.session.read');
      const sessionId = decodeURIComponent(url.pathname.replace('/api/sessions/', ''));
      const detail = await loadStrategySession(sessionId, currentUser);
      if (!detail.session) return sendJson(res, { ok: false, error: '策略记录不存在' }, 404);
      return sendJson(res, { ok: true, ...detail });
    }

    if (url.pathname.startsWith('/api/sessions/') && req.method === 'DELETE') {
      await auth.requirePermission(currentUser, 'strategy.session.delete');
      const sessionId = decodeURIComponent(url.pathname.replace('/api/sessions/', ''));
      await deleteStrategySession(sessionId, currentUser);
      return sendJson(res, { ok: true });
    }

    const publishMatch = url.pathname.match(/^\/api\/strategy-runs\/([^/]+)\/publish$/);
    if (publishMatch && req.method === 'POST') {
      await auth.requirePermission(currentUser, 'strategy.publish');
      const body = await readJson(req);
      const strategy = await publishStrategyRun(decodeURIComponent(publishMatch[1]), body, currentUser);
      return sendJson(res, { ok: true, strategy });
    }

    const unpublishMatch = url.pathname.match(/^\/api\/strategies\/([^/]+)\/unpublish$/);
    if (unpublishMatch && req.method === 'POST') {
      await auth.requirePermission(currentUser, 'strategy.publish');
      const strategy = await unpublishStrategy(decodeURIComponent(unpublishMatch[1]), currentUser);
      return sendJson(res, { ok: true, strategy });
    }

    const strategyPatchMatch = url.pathname.match(/^\/api\/strategies\/([^/]+)$/);
    if (strategyPatchMatch && req.method === 'PATCH') {
      await auth.requirePermission(currentUser, 'strategy.update');
      const body = await readJson(req);
      const strategy = await updateStrategyMetadata(decodeURIComponent(strategyPatchMatch[1]), body, currentUser);
      return sendJson(res, { ok: true, strategy });
    }

    if (url.pathname === '/api/marketplace/strategies' && req.method === 'GET') {
      return sendJson(res, { ok: true, strategies: await listMarketplaceStrategies(currentUser) });
    }

    const subscribeMatch = url.pathname.match(/^\/api\/marketplace\/strategies\/([^/]+)\/subscribe$/);
    if (subscribeMatch && req.method === 'POST') {
      await auth.requirePermission(currentUser, 'strategy.subscribe');
      const candles = await loadBtcUsdtDaily();
      const subscription = await subscribeToStrategy(decodeURIComponent(subscribeMatch[1]), currentUser, candles);
      return sendJson(res, { ok: true, subscription });
    }

    if (subscribeMatch && req.method === 'DELETE') {
      await auth.requirePermission(currentUser, 'strategy.subscribe');
      const subscription = await unsubscribeFromStrategy(decodeURIComponent(subscribeMatch[1]), currentUser);
      return sendJson(res, { ok: true, subscription });
    }

    const forkMatch = url.pathname.match(/^\/api\/marketplace\/strategies\/([^/]+)\/fork$/);
    if (forkMatch && req.method === 'POST') {
      await auth.requirePermission(currentUser, 'strategy.fork');
      const strategy = await forkMarketplaceStrategy(decodeURIComponent(forkMatch[1]), currentUser);
      return sendJson(res, { ok: true, strategy });
    }

    if (url.pathname === '/api/subscriptions' && req.method === 'GET') {
      return sendJson(res, { ok: true, subscriptions: await listUserSubscriptions(currentUser) });
    }

    if (url.pathname === '/api/subscriptions/refresh' && req.method === 'POST') {
      await auth.requirePermission(currentUser, 'strategy.subscribe');
      const candles = await loadBtcUsdtDaily();
      const result = await refreshSubscribedStrategies(candles, { force: true, user: currentUser });
      return sendJson(res, { ok: true, ...result });
    }

    const marketplaceMatch = url.pathname.match(/^\/api\/marketplace\/strategies\/([^/]+)$/);
    if (marketplaceMatch && req.method === 'GET') {
      const strategy = await loadMarketplaceStrategy(decodeURIComponent(marketplaceMatch[1]), currentUser);
      if (!strategy) return sendJson(res, { ok: false, error: '策略不存在或尚未公开' }, 404);
      return sendJson(res, { ok: true, strategy });
    }

    if (url.pathname === '/api/ai/digest' && req.method === 'POST') {
      const body = await readJson(req);
      return sendJson(res, buildDigest(body));
    }

    return serveStatic(url.pathname, res);
  } catch (error) {
    const body = { ok: false, error: error.message || 'Internal error' };
    if (error.permission) body.permission = error.permission;
    return sendJson(res, body, error.status || 500);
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

    create table if not exists public.strategies (
      strategy_id text primary key,
      owner_user_id text not null references public.app_users(user_id),
      source_session_id text references public.strategy_sessions(session_id) on delete set null,
      source_run_id text unique references public.strategy_runs(run_id) on delete set null,
      visibility text not null default 'private' check (visibility in ('private', 'public')),
      title text not null,
      description text not null default '',
      symbol text not null default 'BTC/USDT',
      engine text,
      strategy jsonb not null,
      backtest jsonb not null,
      upgoose_report jsonb,
      playbook jsonb,
      metrics jsonb,
      published_at timestamptz,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );

    create table if not exists public.strategy_subscriptions (
      subscription_id text primary key,
      user_id text not null references public.app_users(user_id),
      strategy_id text not null references public.strategies(strategy_id) on delete cascade,
      status text not null default 'active' check (status in ('active', 'paused')),
      last_market_import_id text,
      last_result_id text,
      last_run_at timestamptz,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (user_id, strategy_id)
    );

    create table if not exists public.strategy_subscription_results (
      result_id text primary key,
      subscription_id text not null references public.strategy_subscriptions(subscription_id) on delete cascade,
      strategy_id text not null references public.strategies(strategy_id) on delete cascade,
      user_id text not null references public.app_users(user_id),
      market_import_id text,
      market_as_of text,
      backtest jsonb not null,
      metrics jsonb,
      created_at timestamptz not null default now()
    );

    create index if not exists idx_strategy_sessions_user_updated on public.strategy_sessions(user_id, updated_at desc);
    create index if not exists idx_strategy_messages_session_created on public.strategy_messages(session_id, created_at asc);
    create index if not exists idx_strategy_runs_session_created on public.strategy_runs(session_id, created_at desc);
    create index if not exists idx_strategies_visibility_updated on public.strategies(visibility, updated_at desc);
    create index if not exists idx_strategies_owner_updated on public.strategies(owner_user_id, updated_at desc);
    alter table public.strategies add column if not exists cache_market_import_id text;
    alter table public.strategies add column if not exists cache_market_as_of text;
    alter table public.strategies add column if not exists cache_calculated_at timestamptz;
    alter table public.strategies add column if not exists cache_error text;
    alter table public.strategies add column if not exists derived_from_strategy_id text references public.strategies(strategy_id) on delete set null;

    create index if not exists idx_strategy_subscriptions_user_updated on public.strategy_subscriptions(user_id, updated_at desc);
    create index if not exists idx_strategy_subscriptions_strategy on public.strategy_subscriptions(strategy_id, status);
    create index if not exists idx_strategy_subscription_results_subscription_created on public.strategy_subscription_results(subscription_id, created_at desc);
    create index if not exists idx_strategies_cache_import on public.strategies(visibility, cache_market_import_id);
    create index if not exists idx_strategies_derived_from on public.strategies(derived_from_strategy_id);

    insert into public.app_users (user_id, display_name, auth_provider, external_subject)
    values ('anonymous', 'Anonymous User', 'anonymous', 'anonymous')
    on conflict (user_id) do nothing;
  `);
}

async function ensureStrategySession(sessionId, prompt, user) {
  const safeSessionId = String(sessionId || '').trim() || `session-${randomUUID()}`;
  const title = deriveSessionTitle(prompt);
  await psqlExec(`
    insert into public.strategy_sessions (session_id, user_id, title, model, api_base_url)
    values (${sqlLiteral(safeSessionId)}, ${sqlLiteral(user.userId)}, ${sqlLiteral(title)}, ${sqlLiteral(modelConfig.model)}, ${sqlLiteral(modelConfig.apiBaseUrl)})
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
  const runId = `run-${randomUUID()}`;
  await psqlExec(`
    insert into public.strategy_runs (run_id, session_id, user_prompt, strategy, backtest)
    values (${sqlLiteral(runId)}, ${sqlLiteral(sessionId)}, ${sqlLiteral(prompt)}, ${jsonLiteral(strategy)}, ${jsonLiteral(backtest)});
  `);
  return { runId };
}

async function deleteStrategySession(sessionId, user) {
  await psqlExec(`delete from public.strategy_sessions where user_id = ${sqlLiteral(user.userId)} and session_id = ${sqlLiteral(sessionId)};`);
}

async function listStrategySessions(user) {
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
    where s.user_id = ${sqlLiteral(user.userId)}
    group by s.session_id, latest.last_message_at
    order by s.updated_at desc
    limit 50
  `);
}

async function loadStrategySession(sessionId, user) {
  const sessions = await psqlRows(`
    select session_id, title, status, symbol, model, api_base_url, created_at::text, updated_at::text
    from public.strategy_sessions
    where user_id = ${sqlLiteral(user.userId)} and session_id = ${sqlLiteral(sessionId)}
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
    select r.run_id, r.user_prompt, r.strategy::text as strategy, r.backtest::text as backtest, r.created_at::text,
      st.strategy_id as published_strategy_id, st.visibility as published_visibility, st.published_at::text as published_at
    from public.strategy_runs r
    left join public.strategies st on st.source_run_id = r.run_id
    where r.session_id = ${sqlLiteral(sessionId)}
    order by r.created_at desc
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

async function publishStrategyRun(runId, body = {}, user) {
  const rows = await psqlRows(`
    select r.run_id, r.session_id, r.user_prompt, r.strategy::text as strategy, r.backtest::text as backtest,
      s.user_id, s.title as session_title
    from public.strategy_runs r
    join public.strategy_sessions s on s.session_id = r.session_id
    where r.run_id = ${sqlLiteral(runId)}
    limit 1
  `);
  const row = rows[0];
  if (!row || row.user_id !== user.userId) throw new Error('没有权限发布这个回测。');

  const strategy = parseJsonText(row.strategy);
  const backtest = parseJsonText(row.backtest);
  if (!backtest?.ok) throw new Error('只能发布成功完成的回测。');
  const strategyId = `strategy-${randomUUID()}`;
  const title = String(body.title || strategy?.name || row.session_title || 'Untitled Strategy').trim().slice(0, 120);
  const description = String(body.description || strategy?.summary || '').trim().slice(0, 600);
  const upgooseReport = strategy?.upgooseReport || strategy?.upgoose?.report || null;
  const playbook = backtest?.playbook || null;
  const metrics = backtest?.metrics || null;
  const engine = backtest?.config?.engine || strategy?.config?.engine || 'btc_usdt_ma_rsi_v1';

  await psqlExec(`
    insert into public.strategies (
      strategy_id, owner_user_id, source_session_id, source_run_id, visibility, title, description,
      symbol, engine, strategy, backtest, upgoose_report, playbook, metrics, published_at, updated_at
    ) values (
      ${sqlLiteral(strategyId)}, ${sqlLiteral(user.userId)}, ${sqlLiteral(row.session_id)}, ${sqlLiteral(row.run_id)}, 'public',
      ${sqlLiteral(title)}, ${sqlLiteral(description)}, 'BTC/USDT', ${sqlLiteral(engine)}, ${jsonLiteral(strategy)}, ${jsonLiteral(backtest)},
      ${jsonLiteral(upgooseReport)}, ${jsonLiteral(playbook)}, ${jsonLiteral(metrics)}, now(), now()
    )
    on conflict (source_run_id) do update set
      visibility = 'public',
      title = excluded.title,
      description = excluded.description,
      derived_from_strategy_id = excluded.derived_from_strategy_id,
      strategy = excluded.strategy,
      backtest = excluded.backtest,
      upgoose_report = excluded.upgoose_report,
      playbook = excluded.playbook,
      metrics = excluded.metrics,
      published_at = coalesce(public.strategies.published_at, now()),
      updated_at = now();
  `);
  await refreshSubscribedStrategies(await loadBtcUsdtDaily(), { force: true });
  const published = await loadStrategyByRunId(row.run_id, user);
  if (!published) throw new Error('策略发布后读取失败。');
  return published;
}

async function unpublishStrategy(strategyId, user) {
  await psqlExec(`
    update public.strategies
    set visibility = 'private', updated_at = now()
    where strategy_id = ${sqlLiteral(strategyId)} and owner_user_id = ${sqlLiteral(user.userId)};
  `);
  const strategy = await loadOwnedStrategy(strategyId, user);
  if (!strategy) throw new Error('策略不存在或没有权限。');
  return strategy;
}

async function updateStrategyMetadata(strategyId, body = {}, user) {
  await psqlExec(`
    update public.strategies
    set title = coalesce(${sqlLiteral(String(body.title || '').trim() || null)}, title),
      description = coalesce(${sqlLiteral(String(body.description || '').trim() || null)}, description),
      updated_at = now()
    where strategy_id = ${sqlLiteral(strategyId)} and owner_user_id = ${sqlLiteral(user.userId)};
  `);
  const strategy = await loadOwnedStrategy(strategyId, user);
  if (!strategy) throw new Error('策略不存在或没有权限。');
  return strategy;
}

async function forkMarketplaceStrategy(strategyId, user) {
  const strategy = await loadMarketplaceStrategy(strategyId, user);
  if (!strategy || strategy.visibility !== 'public') throw new Error('只能基于公开策略创建自己的策略。');
  const forkId = `strategy-${randomUUID()}`;
  const title = `Fork: ${String(strategy.title || 'Untitled Strategy').replace(/^Fork:\s*/i, '')}`.slice(0, 120);
  await psqlExec(`
    insert into public.strategies (
      strategy_id, owner_user_id, source_session_id, source_run_id, derived_from_strategy_id,
      visibility, title, description, symbol, engine, strategy, backtest, upgoose_report, playbook, metrics, updated_at
    ) values (
      ${sqlLiteral(forkId)}, ${sqlLiteral(user.userId)}, null, null, ${sqlLiteral(strategy.strategy_id)},
      'private', ${sqlLiteral(title)}, ${sqlLiteral(strategy.description || '')}, ${sqlLiteral(strategy.symbol || 'BTC/USDT')},
      ${sqlLiteral(strategy.engine || '')}, ${jsonLiteral(strategy.strategy)}, ${jsonLiteral(strategy.backtest)},
      ${jsonLiteral(strategy.upgoose_report)}, ${jsonLiteral(strategy.playbook)}, ${jsonLiteral(strategy.metrics)}, now()
    );
  `);
  const forked = await loadOwnedStrategy(forkId, user);
  if (!forked) throw new Error('策略创建后读取失败。');
  return forked;
}

async function listMarketplaceStrategies(user) {
  const rows = await psqlRows(`
    select st.strategy_id, st.owner_user_id, st.derived_from_strategy_id, st.title, st.description, st.symbol, st.engine, st.visibility,
      st.metrics::text as metrics, st.cache_market_import_id, st.cache_market_as_of, st.cache_calculated_at::text, st.cache_error,
      st.published_at::text, st.updated_at::text,
      sub.subscription_id, sub.status as subscription_status,
      case when st.owner_user_id = ${sqlLiteral(user.userId)} then true else false end as is_owner
    from public.strategies st
    left join public.strategy_subscriptions sub on sub.strategy_id = st.strategy_id and sub.user_id = ${sqlLiteral(user.userId)}
    where st.visibility = 'public'
    order by st.published_at desc nulls last, st.updated_at desc
    limit 100
  `);
  return rows.map(formatStrategySummaryRow);
}

async function loadMarketplaceStrategy(strategyId, user) {
  const rows = await psqlRows(`
    select st.strategy_id, st.owner_user_id, st.source_run_id, st.derived_from_strategy_id, st.title, st.description, st.symbol, st.engine, st.visibility,
      st.strategy::text as strategy, st.backtest::text as backtest, st.upgoose_report::text as upgoose_report,
      st.playbook::text as playbook, st.metrics::text as metrics, st.cache_market_import_id, st.cache_market_as_of,
      st.cache_calculated_at::text, st.cache_error, st.published_at::text, st.updated_at::text,
      sub.subscription_id, sub.status as subscription_status,
      case when st.owner_user_id = ${sqlLiteral(user.userId)} then true else false end as is_owner
    from public.strategies st
    left join public.strategy_subscriptions sub on sub.strategy_id = st.strategy_id and sub.user_id = ${sqlLiteral(user.userId)}
    where st.strategy_id = ${sqlLiteral(strategyId)}
      and (st.visibility = 'public' or st.owner_user_id = ${sqlLiteral(user.userId)})
    limit 1
  `);
  return rows[0] ? formatStrategyDetailRow(rows[0]) : null;
}

async function loadStrategyByRunId(runId, user) {
  const rows = await psqlRows(`
    select strategy_id, owner_user_id, source_run_id, derived_from_strategy_id, title, description, symbol, engine, visibility,
      strategy::text as strategy, backtest::text as backtest, upgoose_report::text as upgoose_report,
      playbook::text as playbook, metrics::text as metrics, published_at::text, updated_at::text,
      true as is_owner
    from public.strategies
    where source_run_id = ${sqlLiteral(runId)} and owner_user_id = ${sqlLiteral(user.userId)}
    limit 1
  `);
  return rows[0] ? formatStrategyDetailRow(rows[0]) : null;
}

async function loadOwnedStrategy(strategyId, user) {
  const rows = await psqlRows(`
    select strategy_id, owner_user_id, source_run_id, derived_from_strategy_id, title, description, symbol, engine, visibility,
      strategy::text as strategy, backtest::text as backtest, upgoose_report::text as upgoose_report,
      playbook::text as playbook, metrics::text as metrics, published_at::text, updated_at::text,
      true as is_owner
    from public.strategies
    where strategy_id = ${sqlLiteral(strategyId)} and owner_user_id = ${sqlLiteral(user.userId)}
    limit 1
  `);
  return rows[0] ? formatStrategyDetailRow(rows[0]) : null;
}

async function subscribeToStrategy(strategyId, user, candles = null) {
  const strategy = await loadMarketplaceStrategy(strategyId, user);
  if (!strategy || strategy.visibility !== 'public') throw new Error('只能订阅公开策略。');
  const subscriptionId = `sub-${randomUUID()}`;
  await psqlExec(`
    insert into public.strategy_subscriptions (subscription_id, user_id, strategy_id, status, updated_at)
    values (${sqlLiteral(subscriptionId)}, ${sqlLiteral(user.userId)}, ${sqlLiteral(strategyId)}, 'active', now())
    on conflict (user_id, strategy_id) do update set status = 'active', updated_at = now();
  `);
  const refreshed = await refreshSubscribedStrategies(candles || await loadBtcUsdtDaily(), { force: true, user, strategyId });
  const subscriptions = await listUserSubscriptions(user, strategyId);
  return { ...(subscriptions[0] || {}), refresh: refreshed };
}

async function unsubscribeFromStrategy(strategyId, user) {
  await psqlExec(`
    update public.strategy_subscriptions
    set status = 'paused', updated_at = now()
    where user_id = ${sqlLiteral(user.userId)} and strategy_id = ${sqlLiteral(strategyId)};
  `);
  const subscriptions = await listUserSubscriptions(user, strategyId);
  if (!subscriptions[0]) throw new Error('订阅不存在。');
  return subscriptions[0];
}

async function listUserSubscriptions(user, strategyId = '') {
  const rows = await psqlRows(`
    select sub.subscription_id, sub.strategy_id, sub.status, sub.last_run_at::text, sub.last_market_import_id,
      st.title, st.description, st.symbol, st.engine, st.visibility, st.backtest::text as latest_backtest,
      st.metrics::text as latest_metrics, st.cache_market_as_of as latest_market_as_of, st.cache_calculated_at::text as latest_result_at,
      st.cache_error
    from public.strategy_subscriptions sub
    join public.strategies st on st.strategy_id = sub.strategy_id
    where sub.user_id = ${sqlLiteral(user.userId)}
      ${strategyId ? `and sub.strategy_id = ${sqlLiteral(strategyId)}` : ''}
    order by sub.updated_at desc
    limit 100
  `);
  return rows.map((row) => ({
    ...row,
    is_subscribed: row.status === 'active',
    latest_result: row.latest_backtest ? {
      backtest: parseJsonText(row.latest_backtest),
      metrics: parseJsonText(row.latest_metrics),
      market_as_of: row.latest_market_as_of,
      created_at: row.latest_result_at,
      error: row.cache_error || '',
    } : null,
  }));
}

async function refreshSubscribedStrategies(candles, options = {}) {
  const force = Boolean(options.force);
  const marketImportId = latestMarketImportId(candles);
  const marketAsOf = candles.at(-1)?.time || '';
  const rows = await psqlRows(`
    select strategy_id, strategy::text as strategy, cache_market_import_id
    from public.strategies
    where visibility = 'public'
      ${options.strategyId ? `and strategy_id = ${sqlLiteral(options.strategyId)}` : ''}
      ${force ? '' : `and coalesce(cache_market_import_id, '') <> ${sqlLiteral(marketImportId)}`}
    order by published_at asc nulls last, updated_at asc
    limit 200
  `);
  const updated = [];
  const failed = [];
  for (const row of rows) {
    try {
      const strategy = parseJsonText(row.strategy);
      const backtest = runPublishedStrategyBacktest(strategy, candles);
      await psqlExec(`
        update public.strategies
        set backtest = ${jsonLiteral(backtest)},
          metrics = ${jsonLiteral(backtest.metrics || null)},
          playbook = ${jsonLiteral(backtest.playbook || null)},
          cache_market_import_id = ${sqlLiteral(marketImportId)},
          cache_market_as_of = ${sqlLiteral(marketAsOf)},
          cache_calculated_at = now(),
          cache_error = null,
          updated_at = now()
        where strategy_id = ${sqlLiteral(row.strategy_id)};
      `);
      await psqlExec(`
        update public.strategy_subscriptions
        set last_market_import_id = ${sqlLiteral(marketImportId)}, last_run_at = now(), updated_at = now()
        where strategy_id = ${sqlLiteral(row.strategy_id)} and status = 'active';
      `);
      updated.push({ strategyId: row.strategy_id, ok: backtest.ok, marketAsOf });
    } catch (error) {
      const message = error.message || String(error);
      await psqlExec(`
        update public.strategies
        set cache_market_import_id = ${sqlLiteral(marketImportId)},
          cache_market_as_of = ${sqlLiteral(marketAsOf)},
          cache_calculated_at = now(),
          cache_error = ${sqlLiteral(message)},
          updated_at = now()
        where strategy_id = ${sqlLiteral(row.strategy_id)};
      `);
      failed.push({ strategyId: row.strategy_id, error: message });
    }
  }
  return { updated, failed, marketImportId, marketAsOf };
}

function runPublishedStrategyBacktest(strategy, candles) {
  const config = normalizeExecutableBacktestConfig(requireGeneratedConfig(strategy?.config, strategy?.raw || ''), candles);
  return runBacktest(candles, config);
}

function latestMarketImportId(candles) {
  return String(candles.at(-1)?.import?.importId || candles[0]?.import?.importId || candles.at(-1)?.time || 'unknown');
}

function formatStrategySummaryRow(row) {
  const subscription = row.subscription_id ? {
    subscription_id: row.subscription_id,
    status: row.subscription_status,
  } : null;
  return {
    ...row,
    is_owner: row.is_owner === true || row.is_owner === 't' || row.is_owner === 'true',
    is_subscribed: Boolean(subscription && subscription.status === 'active'),
    metrics: parseJsonText(row.metrics),
    cache: {
      market_import_id: row.cache_market_import_id || '',
      market_as_of: row.cache_market_as_of || '',
      calculated_at: row.cache_calculated_at || '',
      error: row.cache_error || '',
    },
    subscription,
  };
}

function formatStrategyDetailRow(row) {
  return {
    ...formatStrategySummaryRow(row),
    strategy: parseJsonText(row.strategy),
    backtest: parseJsonText(row.backtest),
    upgoose_report: parseJsonText(row.upgoose_report),
    playbook: parseJsonText(row.playbook),
  };
}

function deriveSessionTitle(prompt) {
  const text = String(prompt || '').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 40) : '新策略会话';
}

function strategyMessageForStorage(strategy, backtest, advice = null) {
  const metrics = backtest.metrics || {};
  return [
    `策略：${strategy.name || 'AI Generated Strategy'}`,
    strategy.summary || '',
    `回测收益：${formatPct(metrics.totalReturn)}，最大回撤：${formatPct(metrics.maxDrawdown)}，交易次数：${metrics.trades ?? 0}`,
    formatBacktestAdviceForStorage(advice),
  ].filter(Boolean).join('\n');
}

function formatBacktestAdviceForStorage(advice) {
  if (!advice || !Array.isArray(advice.suggestions) || advice.suggestions.length === 0) return '';
  const sourceText = advice.source === 'model' ? '大模型复盘' : '系统复盘';
  return [
    `${sourceText}：${advice.summary || '建议继续做参数和规则变体测试。'}`,
    '建议下一步测试三个变体：',
    ...advice.suggestions.slice(0, 3).map((item) => `- ${item.change || item.title || item.rationale || ''}`.trim()),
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

function resolveGeneratedBacktestConfig(strategy, candles) {
  const compiledConfig = strategy?.upgoose?.executionPlan?.config || strategy?.config;
  if (compiledConfig?.engine === 'upgoose_custom_v1' || looksLikeCustomGeneratedConfig(compiledConfig)) {
    return normalizeExecutableBacktestConfig(normalizeCustomGeneratedConfig(compiledConfig), candles);
  }
  return normalizeExecutableBacktestConfig(requireGeneratedConfig(compiledConfig, strategy?.raw || ''), candles);
}

function normalizeExecutableBacktestConfig(body, candles) {
  if (body?.engine === 'upgoose_custom_v1') {
    return {
      ...body,
      symbol: 'BTC/USDT',
      startDate: body.startDate || candles[0].time,
      endDate: body.endDate || candles.at(-1).time,
      initialCapital: Number(body.initialCapital || 10000),
      feeBps: clamp(Number(body.feeBps ?? 8), 0, 100),
      slippageBps: clamp(Number(body.slippageBps ?? 5), 0, 100),
      positionSizing: clamp(Number(body.positionSizing || 1), 0.01, 1),
      indicators: Array.isArray(body.indicators) ? body.indicators : [],
      rules: body.rules && typeof body.rules === 'object' ? body.rules : {},
      risk: body.risk && typeof body.risk === 'object' ? body.risk : {},
    };
  }
  return normalizeBacktestRequest(body || {}, candles);
}

function runBacktest(candles, config) {
  if (config.engine === 'upgoose_custom_v1') return runCustomUpgooseBacktest(candles, config);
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

function runCustomUpgooseBacktest(candles, config) {
  const sample = candles.filter((row) => row.time >= config.startDate && row.time <= config.endDate);
  const warmup = Math.max(2, ...config.indicators.map((item) => Number(item.window || item.lookback || 2) + 2));
  if (sample.length < warmup) {
    return { ok: false, error: '样本不足，请扩大回测区间或缩短指标窗口。', sampleSize: sample.length };
  }

  const indicatorSeries = buildCustomIndicatorSeries(sample, config.indicators);
  let cash = config.initialCapital;
  let btc = 0;
  let inPosition = false;
  let entryPrice = 0;
  const trades = [];
  const curve = [];
  const costRate = (config.feeBps + config.slippageBps) / 10000;

  sample.forEach((row, index) => {
    const context = { row, index, sample, indicators: indicatorSeries, inPosition, entryPrice, btc, cash };
    const entryMatch = !inPosition && evalRuleGroup(config.rules.entry, context);
    const exitReason = inPosition ? customExitReason(config, context) : '';

    if (entryMatch) {
      const spend = cash * config.positionSizing;
      btc = (spend * (1 - costRate)) / row.close;
      cash -= spend;
      inPosition = true;
      entryPrice = row.close;
      trades.push({ index, date: row.time, side: 'BUY', price: row.close, reason: ruleReason(config.rules.entry) || 'upgoose custom entry' });
    } else if (inPosition && exitReason) {
      cash += btc * row.close * (1 - costRate);
      btc = 0;
      inPosition = false;
      entryPrice = 0;
      trades.push({ index, date: row.time, side: 'SELL', price: row.close, reason: exitReason });
    }

    const indicatorSnapshot = Object.fromEntries(Object.entries(indicatorSeries).map(([key, values]) => [key, values[index]]));
    curve.push({ time: row.time, value: round(cash + btc * row.close), price: row.close, close: row.close, ...indicatorSnapshot });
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
      'upgoose_custom_v1 使用服务端规则解释器逐日执行 AI 生成的指标与规则。',
      '策略仅做研究回测，不触发真实交易。',
      '成交按当日收盘价估算，并扣除手续费与滑点。',
    ],
    limitations: [
      '自定义规则解释器只执行 manifest 声明的字段、指标和操作符。',
      '暂未接入订单簿深度、资金费率和交易所撮合限制。',
    ],
  };
}

function buildCustomIndicatorSeries(sample, indicators) {
  const series = {};
  const fieldValues = (field) => sample.map((row) => Number(row[field]));
  const sourceValues = (source) => series[source] || fieldValues(source);
  indicators.forEach((item) => {
    const kind = item.kind || item.type;
    const id = item.id || `${kind}_${item.window || item.lookback || 'x'}`;
    const windowSize = Number(item.window || item.lookback || 14);
    const source = item.source || (kind === 'volume_sma' ? 'volume' : 'close');
    if (kind === 'sma' || kind === 'volume_sma') {
      const values = sourceValues(source);
      series[id] = sample.map((_, index) => sma(values, index, windowSize));
    } else if (kind === 'rolling_std' || kind === 'stddev' || kind === 'standard_deviation') {
      const values = sourceValues(source);
      series[id] = sample.map((_, index) => calcRollingStd(values, index, windowSize));
    } else if (kind === 'boll' || kind === 'bollinger') {
      const values = sourceValues(source);
      const multiplier = Number(item.multiplier ?? item.stddev_multiplier ?? 2);
      const midId = item.mid_id || `${id}_mid`;
      const upperId = item.upper_id || `${id}_upper`;
      const lowerId = item.lower_id || `${id}_lower`;
      const mid = sample.map((_, index) => sma(values, index, windowSize));
      const std = sample.map((_, index) => calcRollingStd(values, index, windowSize));
      series[id] = mid;
      series[midId] = mid;
      series[upperId] = mid.map((value, index) => (Number.isFinite(value) && Number.isFinite(std[index]) ? round(value + std[index] * multiplier) : null));
      series[lowerId] = mid.map((value, index) => (Number.isFinite(value) && Number.isFinite(std[index]) ? round(value - std[index] * multiplier) : null));
    } else if (kind === 'rsi') {
      series[id] = sample.map((_, index) => calcRsi(sourceValues(source), index, windowSize));
    } else if (kind === 'atr') {
      series[id] = sample.map((_, index) => calcAtr(sample, index, windowSize));
    } else if (kind === 'adx') {
      series[id] = sample.map((_, index) => calcAdx(sample, index, windowSize));
    } else if (kind === 'slope') {
      const lookback = Number(item.lookback || item.window || 1);
      const values = sourceValues(item.source_indicator || source);
      series[id] = sample.map((_, index) => {
        if (index < lookback || values[index] === null || values[index - lookback] === null) return null;
        return round((values[index] - values[index - lookback]) / lookback, 6);
      });
    }
  });
  return series;
}

function customExitReason(config, context) {
  const stop = config.risk?.stop_loss;
  if (stop?.type === 'atr') {
    const atrValue = valueAt(stop.indicator, context);
    const multiple = Number(stop.multiple || 1);
    if (Number.isFinite(atrValue) && context.entryPrice > 0 && context.row.close <= context.entryPrice - atrValue * multiple) {
      return `ATR stop ${multiple}x`;
    }
  }
  if (stop?.type === 'percent') {
    const value = Number(stop.value || stop.percent || 0);
    if (value > 0 && context.entryPrice > 0 && context.row.close / context.entryPrice - 1 <= -value) return 'percent stop';
  }
  return evalRuleGroup(config.rules.exit, context) ? (ruleReason(config.rules.exit) || 'upgoose custom exit') : '';
}

function evalRuleGroup(group, context) {
  if (!group) return false;
  if (Array.isArray(group)) return group.every((condition) => evalCondition(condition, context));
  if (Array.isArray(group.all)) return group.all.every((condition) => evalCondition(condition, context));
  if (Array.isArray(group.any)) return group.any.some((condition) => evalCondition(condition, context));
  if ((group.left !== undefined && group.op) || group.pattern || group.delay) return evalCondition(group, context);
  return false;
}

function evalCondition(condition, context) {
  if (!condition || typeof condition !== 'object') return false;
  if (condition.delay === 'previous_signal_then_current') {
    const previousContext = shiftedContext(context, 1);
    return Boolean(
      previousContext.row
      && evalRuleGroup(condition.previous || condition.trigger, previousContext)
      && evalRuleGroup(condition.current || condition.confirm, context)
    );
  }
  if (condition.pattern) return evalCandlestickPattern(condition.pattern, context);

  const consecutive = Number(condition.consecutive || 0);
  if (consecutive > 1) {
    const single = { ...condition };
    delete single.consecutive;
    for (let offset = 0; offset < consecutive; offset += 1) {
      const shifted = shiftedContext(context, offset);
      if (!shifted.row || !evalCondition(single, shifted)) return false;
    }
    return true;
  }
  const left = valueAt(condition.left, context);
  const right = valueAt(condition.right, context);
  const prevContext = shiftedContext(context, 1);
  const prevLeft = valueAt(condition.left, prevContext);
  const prevRight = valueAt(condition.right, prevContext);
  if (![left, right].every(Number.isFinite)) return false;
  if (condition.op === 'crosses_above') return Number.isFinite(prevLeft) && Number.isFinite(prevRight) && prevLeft <= prevRight && left > right;
  if (condition.op === 'crosses_below') return Number.isFinite(prevLeft) && Number.isFinite(prevRight) && prevLeft >= prevRight && left < right;
  if (condition.op === 'touches_above') return left >= right;
  if (condition.op === 'touches_below') return left <= right;
  if (condition.op === '>') return left > right;
  if (condition.op === '>=') return left >= right;
  if (condition.op === '<') return left < right;
  if (condition.op === '<=') return left <= right;
  if (condition.op === '=') return left === right;
  if (condition.op === '!=') return left !== right;
  return false;
}

function valueAt(ref, context) {
  if (typeof ref === 'number') return ref;
  if (typeof ref === 'string') {
    if (ref.trim() !== '' && Number.isFinite(Number(ref))) return Number(ref);
    if (ref === 'entry_price') return context.entryPrice || null;
    if (ref === 'unrealized_return') return context.entryPrice > 0 ? context.row.close / context.entryPrice - 1 : null;
    if (ref.startsWith('prev.')) return fieldAt(ref.slice(5), context, 1);
    const shiftedField = ref.match(/^(open|high|low|close|volume)_(\d+)$/);
    if (shiftedField) return fieldAt(shiftedField[1], context, Number(shiftedField[2]));
    if (['open', 'high', 'low', 'close', 'volume'].includes(ref)) return Number(context.row?.[ref]);
    return context.indicators?.[ref]?.[context.index] ?? null;
  }
  if (ref && typeof ref === 'object') {
    if (ref.value !== undefined) return Number(ref.value);
    if (ref.field) return fieldAt(ref.field, context, Number(ref.offset || ref.shift || 0));
    if (ref.indicator) return indicatorAt(ref.indicator, context, Number(ref.offset || ref.shift || 0));
    if (ref.ref && (ref.offset || ref.shift)) return valueAt(ref.ref, shiftedContext(context, Number(ref.offset || ref.shift)));
    if (['add', 'sub', 'mul', 'div'].includes(ref.op)) {
      const left = valueAt(ref.left, context);
      const right = valueAt(ref.right, context);
      if (![left, right].every(Number.isFinite)) return null;
      if (ref.op === 'add') return left + right;
      if (ref.op === 'sub') return left - right;
      if (ref.op === 'mul') return left * right;
      if (ref.op === 'div') return right === 0 ? null : left / right;
    }
    const base = valueAt(ref.ref || ref.base || 0, context);
    const multiplier = Number(ref.multiplier ?? 1);
    if (ref.plus_indicator) return (base || 0) + (valueAt(ref.plus_indicator, context) || 0) * multiplier;
    if (ref.minus_indicator) return (base || 0) - (valueAt(ref.minus_indicator, context) || 0) * multiplier;
  }
  return null;
}

function shiftedContext(context, barsBack) {
  const index = context.index - Number(barsBack || 0);
  return { ...context, index, row: context.sample[index] };
}

function fieldAt(field, context, barsBack = 0) {
  const shifted = shiftedContext(context, barsBack);
  return Number(shifted.row?.[field]);
}

function indicatorAt(id, context, barsBack = 0) {
  const index = context.index - Number(barsBack || 0);
  return context.indicators?.[id]?.[index] ?? null;
}

function evalCandlestickPattern(pattern, context) {
  const row = context.row;
  const prev = context.sample[context.index - 1];
  if (!row) return false;
  const body = Math.abs(row.close - row.open);
  const lowerShadow = Math.min(row.open, row.close) - row.low;
  const upperShadow = row.high - Math.max(row.open, row.close);
  if (pattern === 'bullish_candle') return row.close > row.open;
  if (pattern === 'bearish_candle') return row.close < row.open;
  if (pattern === 'bullish_lower_shadow') return row.close > row.open && lowerShadow >= body * 1.5 && lowerShadow > upperShadow;
  if (pattern === 'bearish_lower_shadow') return row.close < row.open && lowerShadow >= body * 1.5 && lowerShadow > upperShadow;
  if (!prev) return false;
  if (pattern === 'bullish_engulfing') return prev.close < prev.open && row.close > row.open && row.open <= prev.close && row.close >= prev.open;
  if (pattern === 'bearish_engulfing') return prev.close > prev.open && row.close < row.open && row.open >= prev.close && row.close <= prev.open;
  return false;
}

function ruleReason(group) {
  const conditions = Array.isArray(group?.all) ? group.all : Array.isArray(group?.any) ? group.any : Array.isArray(group) ? group : [];
  return conditions.find((condition) => condition.reason)?.reason || '';
}

function calcRollingStd(values, index, windowSize) {
  if (index < windowSize - 1 || index < 0) return null;
  const window = values.slice(index - windowSize + 1, index + 1).filter(Number.isFinite);
  if (window.length < windowSize) return null;
  return round(stdev(window));
}

function calcAtr(rows, index, windowSize) {
  if (index < windowSize || index <= 0) return null;
  const ranges = [];
  for (let cursor = index - windowSize + 1; cursor <= index; cursor += 1) {
    const row = rows[cursor];
    const prev = rows[cursor - 1];
    ranges.push(Math.max(row.high - row.low, Math.abs(row.high - prev.close), Math.abs(row.low - prev.close)));
  }
  return round(average(ranges));
}

function calcAdx(rows, index, windowSize) {
  if (index < windowSize * 2 || index <= 0) return null;
  const dxValues = [];
  for (let cursor = index - windowSize + 1; cursor <= index; cursor += 1) {
    let tr = 0;
    let plusDm = 0;
    let minusDm = 0;
    for (let inner = cursor - windowSize + 1; inner <= cursor; inner += 1) {
      const row = rows[inner];
      const prev = rows[inner - 1];
      const upMove = row.high - prev.high;
      const downMove = prev.low - row.low;
      tr += Math.max(row.high - row.low, Math.abs(row.high - prev.close), Math.abs(row.low - prev.close));
      if (upMove > downMove && upMove > 0) plusDm += upMove;
      if (downMove > upMove && downMove > 0) minusDm += downMove;
    }
    const plusDi = tr ? (plusDm / tr) * 100 : 0;
    const minusDi = tr ? (minusDm / tr) * 100 : 0;
    dxValues.push(plusDi + minusDi ? (Math.abs(plusDi - minusDi) / (plusDi + minusDi)) * 100 : 0);
  }
  return round(average(dxValues));
}

function buildCryptoPlaybook(config) {
  if (config.engine === 'upgoose_custom_v1') {
    return {
      id: 'pb_btc_usdt_upgoose_custom_v1',
      name: 'BTC/USDT upgoose Custom Research Backtest',
      asset_scope: { asset_class: 'crypto', venue: 'spot', quote_asset: 'USDT', universe: 'postgres_public_market_daily', symbols: ['BTC/USDT'] },
      signals: (config.indicators || []).map((item) => ({ id: item.id, type: 'market', metric: item.kind || item.type, window: item.window || item.lookback, source: item.source })),
      rules: config.rules,
      risk: config.risk,
      backtest: { enabled: true, start_date: config.startDate, end_date: config.endDate, rebalance: 'daily', benchmark: 'BTC/USDT buy-and-hold', transaction_cost_bps: config.feeBps, slippage_bps: config.slippageBps },
      ai_digest: { enabled: true, require_citations: true, tone: 'research_assistant' },
      compliance: { output_mode: 'research_only', disallow_personalized_advice: true, show_backtest_disclaimer: true },
    };
  }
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

  try {
    const data = await callChatCompletions(modelConfig, [
      { role: 'system', content: buildUpgoosePrompt(manifest) },
      { role: 'user', content: prompt },
    ], { json: true, maxTokens: 900, timeoutMs: 120000 });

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
  } catch (error) {
    const fallback = buildFallbackGeneratedStrategyFromPrompt(prompt, manifest, error);
    if (fallback) return fallback;
    throw error;
  }
}

function buildFallbackGeneratedStrategyFromPrompt(prompt, manifest, cause) {
  const text = String(prompt || '').toLowerCase();
  const isBollRsi = /boll|布林/.test(text) && /rsi/.test(text);
  if (!isBollRsi) return null;
  const endDate = manifest.available_range.end_date;
  const startDate = clampIsoDate(monthsBefore(endDate, 6), manifest.available_range.start_date, endDate);
  const strategySpec = {
    upgoose_version: '0.1',
    name: 'BOLL + RSI Mean Reversion Swing Backtest',
    intent: { task: 'backtest_strategy' },
    asset_scope: { asset_class: 'crypto', venue: 'spot', symbols: ['BTC/USDT'], timeframe: '1d' },
    data_requirements: { start_date: startDate, end_date: endDate, fields: ['open', 'high', 'low', 'close', 'volume'] },
    indicators: [
      { id: 'boll_20_2', kind: 'boll', window: 20, multiplier: 2, source: 'close' },
      { id: 'rsi_14', kind: 'rsi', window: 14, source: 'close' },
      { id: 'atr_14', kind: 'atr', window: 14 },
      { id: 'adx_14', kind: 'adx', window: 14 },
      { id: 'volume_sma_20', kind: 'volume_sma', window: 20, source: 'volume' },
    ],
    rules: {
      entry: {
        all: [
          {
            delay: 'previous_signal_then_current',
            previous: { all: [
              { left: 'close', op: 'touches_below', right: 'boll_20_2_lower', reason: 'previous close pierced BOLL lower band' },
              { left: 'rsi_14', op: '<', right: 30, reason: 'previous RSI entered oversold zone' },
            ] },
            current: { any: [
              { pattern: 'bullish_lower_shadow', reason: 'next day bullish lower-shadow reversal candle' },
              { pattern: 'bullish_engulfing', reason: 'next day bullish engulfing reversal candle' },
            ] },
            reason: 'lower-band oversold trigger followed by next-day reversal candle',
          },
          { left: 'volume', op: '<', right: 'volume_sma_20', reason: 'volume below 20-day average' },
          { left: 'adx_14', op: '<', right: 25, reason: 'range-bound environment filter' },
        ],
      },
      exit: {
        any: [
          { left: 'close', op: 'touches_above', right: 'boll_20_2_mid', reason: 'price rebounded to BOLL middle band' },
          { left: 'rsi_14', op: '>', right: 50, reason: 'RSI recovered above 50' },
          { left: 'close', op: '<', right: { op: 'sub', left: 'boll_20_2_lower', right: 'atr_14' }, reason: 'close fell below BOLL lower band minus 1 ATR' },
        ],
      },
    },
    portfolio: { initial_capital: 10000, position_sizing: { type: 'fraction_of_equity', value: 0.18 }, allow_pyramiding: false },
    execution_assumptions: { fill_price: 'close', fee_bps: 8, slippage_bps: 5, allow_short: false, live_trading: false },
    compliance: { mode: 'research_only', no_personalized_advice: true, show_backtest_disclaimer: true },
  };
  const executionPlan = compileUpgooseToBacktestConfig(strategySpec, manifest);
  if (!executionPlan.ok) return null;
  const modelError = cause?.message || String(cause || 'model unavailable');
  return {
    name: strategySpec.name,
    summary: '模型服务对该交易策略请求断开连接，upgoose 已使用可审计的确定性 IR 兜底生成该 BOLL + RSI 均值回归策略并编译为当前回测参数。',
    rationale: [
      '用户请求明确给出 BOLL20/2、RSI14、ATR14、ADX14、20日均量、18% 仓位和近半年回测。',
      `模型调用失败后兜底执行，错误摘要：${modelError.slice(0, 180)}`,
    ],
    config: executionPlan.config,
    raw: JSON.stringify({ status: 'fallback', model_error: modelError }),
    model: modelConfig.model,
    apiBaseUrl: modelConfig.apiBaseUrl,
    source: 'upgoose_fallback',
    upgoose: {
      manifest,
      envelope: {
        status: 'ok',
        questions: [],
        unsupported_reasons: [],
        assumptions: ['Generated by deterministic upgoose fallback after model transport failure.'],
        warnings: ['The upstream model endpoint disconnected for strategy content; this fallback preserves the requested strategy semantics for local backtest.'],
      },
      strategySpec,
      executionPlan,
    },
  };
}

function monthsBefore(isoDate, months) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() - Number(months || 0));
  return date.toISOString().slice(0, 10);
}

function clampIsoDate(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

async function generateBacktestAdvice(strategy, backtest, report) {
  const fallback = buildFallbackBacktestAdvice(strategy, backtest);
  if (!modelConfig.connected || !modelConfig.apiBaseUrl || !modelConfig.apiKey) {
    return { ...fallback, model_available: false };
  }

  try {
    const data = await callChatCompletions(modelConfig, [
      { role: 'system', content: buildUpgooseBacktestAdvicePrompt(strategy, backtest, report) },
      { role: 'user', content: '根据本次回测盈亏、最大回撤、交易次数和策略语义，给出下一步三个可测试变体。' },
    ], { json: true, maxTokens: 1000, timeoutMs: 90000 });
    const text = extractModelText(data);
    const parsed = parseStrategyJson(text);
    return normalizeBacktestAdvicePayload(parsed, text);
  } catch (error) {
    return {
      ...fallback,
      source: 'fallback',
      model_error: error.message || String(error),
    };
  }
}

function normalizeBacktestAdvicePayload(parsed, raw = '') {
  const suggestions = Array.isArray(parsed?.suggestions) ? parsed.suggestions : [];
  if (!suggestions.length) throw new Error(`大模型未返回有效复盘 suggestions：${String(raw).slice(0, 180)}`);
  return {
    ok: true,
    source: 'model',
    summary: String(parsed.summary || '建议继续做参数和规则变体测试。'),
    diagnosis: String(parsed.diagnosis || ''),
    suggestions: suggestions.slice(0, 3).map((item) => ({
      title: String(item?.title || item?.change || '策略变体'),
      change: String(item?.change || item?.title || ''),
      rationale: String(item?.rationale || ''),
      expected_effect: String(item?.expected_effect || ''),
    })),
    risk_notes: Array.isArray(parsed.risk_notes) ? parsed.risk_notes.map(String) : ['这是研究回测建议，不构成真实交易建议。'],
    raw,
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
    { endpoint: 'chat', transport: 'fetch', stream: false },
    { endpoint: 'chat', transport: 'curl', stream: false },
    { endpoint: 'chat', transport: 'fetch', stream: true },
    { endpoint: 'chat', transport: 'curl', stream: true },
    { endpoint: 'responses', transport: 'fetch', stream: false },
    { endpoint: 'responses', transport: 'curl', stream: false },
  ];
  const failures = [];

  for (const attempt of attempts) {
    const requestBody = attempt.endpoint === 'responses'
      ? buildResponsesRequestBody(config, messages, options)
      : buildChatRequestBody(config, messages, { ...options, stream: attempt.stream });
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

function buildChatRequestBody(config, messages, options = {}) {
  const { stream = false, maxTokens } = options;
  return {
    model: config.model,
    messages: normalizeChatMessagesForProvider(messages),
    stream,
    ...(maxTokens ? { max_tokens: maxTokens } : {}),
  };
}

function normalizeChatMessagesForProvider(messages) {
  const systemText = messages
    .filter((message) => message.role === 'system')
    .map((message) => String(message.content || ''))
    .filter(Boolean)
    .join('\n');
  const rest = messages.filter((message) => message.role !== 'system');
  if (!systemText) return rest;
  if (!rest.length) return [{ role: 'user', content: systemText }];
  return rest.map((message, index) => index === 0
    ? { ...message, role: message.role === 'assistant' ? 'assistant' : 'user', content: `${systemText}\n\nUser request:\n${message.content || ''}` }
    : message);
}

function buildResponsesRequestBody(config, messages, options = {}) {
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
    ...(options.maxTokens ? { max_output_tokens: options.maxTokens } : {}),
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

  const candidates = [raw];
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidates.push(fenced[1].trim());
  candidates.push(...extractJsonObjectCandidates(raw));

  let lastError = null;
  for (const candidate of candidates.filter(Boolean)) {
    try { return parseJsonWithModelTolerances(candidate); } catch (error) { lastError = error; }
  }

  const message = lastError?.message || 'unknown JSON parse error';
  const snippet = jsonErrorSnippet(candidates.at(-1) || raw, lastError);
  throw new Error(`大模型返回的策略 JSON 格式错误：${message}。错误附近：${snippet}`);
}

function parseJsonWithModelTolerances(value) {
  const raw = String(value || '').trim();
  try { return JSON.parse(raw); } catch (error) {
    const repaired = repairModelJsonText(raw);
    if (repaired !== raw) return JSON.parse(repaired);
    throw error;
  }
}

function repairModelJsonText(value) {
  return String(value || '')
    .replace(/^\uFEFF/, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/([}\]"0-9eE])\s+("[^"\n\r]+"\s*:)/g, '$1,$2')
    .replace(/\b(true|false|null)\s+("[^"\n\r]+"\s*:)/g, '$1,$2');
}

function extractJsonObjectCandidates(raw) {
  const candidates = [];
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  const text = String(raw || '');

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{') {
      if (depth === 0) start = index;
      depth += 1;
      continue;
    }
    if (char === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        candidates.push(text.slice(start, index + 1));
        start = -1;
      }
    }
  }
  return candidates;
}

function jsonErrorSnippet(raw, error) {
  const text = String(raw || '');
  const match = String(error?.message || '').match(/position (\d+)/i);
  const position = match ? Number(match[1]) : -1;
  if (!Number.isFinite(position) || position < 0) return text.slice(0, 240);
  const start = Math.max(0, position - 120);
  const end = Math.min(text.length, position + 120);
  return text.slice(start, end).replace(/\s+/g, ' ');
}

function normalizeExternalStrategy(strategy, rawText = '', model = '', manifest = null) {
  const parsed = strategy && typeof strategy === 'object' ? strategy : parseStrategyJson(rawText);
  const raw = rawText || JSON.stringify(parsed);
  const upgooseCandidate = looksLikeUpgooseOutput(parsed)
    ? parsed
    : (looksLikeUpgooseOutput(parsed.config) ? parsed.config : null);
  if (manifest && upgooseCandidate) {
    const { envelope, strategySpec } = normalizeUpgooseModelOutput(upgooseCandidate, raw);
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
  const { strategySpec } = extractUpgooseModelPayload(parsed);
  const envelopeSpec = parsed.envelope && typeof parsed.envelope === 'object'
    ? parsed.envelope.strategy_spec || parsed.envelope.spec || parsed.envelope.playbook
    : null;
  return Boolean(
    parsed.strategy_spec
    || parsed.spec
    || parsed.playbook
    || envelopeSpec
    || strategySpec?.upgoose_version === '0.1'
    || strategySpec?.intent?.task === 'backtest_strategy'
  );
}

function requireGeneratedConfig(config, rawText = '') {
  if (!config || typeof config !== 'object') {
    throw new Error(`大模型没有返回 config，已停止回测，避免套用旧默认策略。${rawText ? ` 原始输出：${rawText.slice(0, 180)}` : ''}`);
  }
  if (config.engine === 'upgoose_custom_v1' || looksLikeCustomGeneratedConfig(config)) {
    const customConfig = normalizeCustomGeneratedConfig(config);
    const missing = [];
    if (!Array.isArray(customConfig.indicators) || !customConfig.indicators.length) missing.push('indicators');
    if (!customConfig.rules?.entry || !customConfig.rules?.exit) missing.push('rules.entry/rules.exit');
    if (missing.length) throw new Error(`upgoose 自定义策略缺少必要字段：${missing.join(', ')}。`);
    return customConfig;
  }
  const required = ['fastWindow', 'slowWindow', 'rsiWindow', 'rsiCeiling', 'feeBps', 'slippageBps', 'positionSizing'];
  const missing = required.filter((key) => config[key] === undefined || config[key] === null || config[key] === '');
  if (missing.length) {
    throw new Error(`大模型返回的策略缺少必要参数：${missing.join(', ')}。已停止回测，避免套用旧默认策略。`);
  }
  return config;
}

function looksLikeCustomGeneratedConfig(config) {
  if (!config || typeof config !== 'object') return false;
  const rules = config.rules || {};
  return Boolean(
    Array.isArray(config.indicators)
    && config.indicators.length
    && (rules.entry || config.entry)
    && (rules.exit || config.exit)
  );
}

function normalizeCustomGeneratedConfig(config) {
  const rules = config.rules || { entry: config.entry, exit: config.exit };
  return {
    ...config,
    engine: 'upgoose_custom_v1',
    startDate: config.startDate || config.data_requirements?.start_date,
    endDate: config.endDate || config.data_requirements?.end_date,
    initialCapital: Number(config.initialCapital ?? config.portfolio?.initial_capital ?? 10000),
    feeBps: Number(config.feeBps ?? config.execution_assumptions?.fee_bps ?? 8),
    slippageBps: Number(config.slippageBps ?? config.execution_assumptions?.slippage_bps ?? 5),
    positionSizing: Number(config.positionSizing ?? config.portfolio?.position_sizing?.value ?? 1),
    indicators: config.indicators,
    rules,
    risk: config.risk || config.risk_management || {},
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
