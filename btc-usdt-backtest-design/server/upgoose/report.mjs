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

export function buildUpgooseBacktestAdvicePrompt(strategy, backtest, report) {
  const payload = {
    strategy: {
      name: strategy?.name,
      summary: strategy?.summary,
      config: strategy?.config,
      upgoose_strategy_spec: strategy?.upgoose?.strategySpec || report?.strategy_spec,
    },
    backtest: {
      metrics: backtest?.metrics,
      trades_sample: Array.isArray(backtest?.trades) ? backtest.trades.slice(0, 12) : [],
      limitations: backtest?.limitations,
    },
    upgoose_report: report ? {
      ok: report.ok,
      execution_plan: report.execution_plan,
      limitations: report.limitations,
    } : null,
  };

  return [
    '你是 upgoose 回测复盘助手。你的任务是根据策略语义和回测盈亏，给出下一步可测试的策略变体建议。',
    '必须只输出 JSON object，不要 Markdown，不要代码块。',
    '输出字段必须包含 summary、diagnosis、suggestions、risk_notes。',
    'suggestions 必须是 3 个可回测变体，每项包含 title、change、rationale、expected_effect。',
    '建议必须围绕参数、过滤条件、入场价触发、止盈止损、仓位或确认逻辑做可回测修改。',
    '不要给真实交易建议，不要建议实盘买卖；只讨论研究回测下一步。',
    `context: ${JSON.stringify(payload)}`,
  ].join('\n');
}

export function buildFallbackBacktestAdvice(strategy, backtest) {
  const metrics = backtest?.metrics || {};
  const totalReturn = Number(metrics.totalReturn || 0);
  const buyHoldReturn = Number(metrics.buyHoldReturn || 0);
  const trades = Number(metrics.trades || 0);
  const underperformed = Number.isFinite(totalReturn) && Number.isFinite(buyHoldReturn) && totalReturn < buyHoldReturn;
  const lostMoney = Number.isFinite(totalReturn) && totalReturn < 0;

  if (trades === 0) {
    return {
      ok: true,
      source: 'fallback',
      summary: '本次回测没有产生交易，下一步应优先放宽触发条件，确认策略能进入市场样本。',
      diagnosis: '入场条件可能过于严格，或者多重确认条件在当前 BTC/USDT 日线数据上很少同时出现。',
      suggestions: [
        {
          title: '放宽 RSI 超卖阈值',
          change: '把 RSI<30 放宽到 RSI<35。',
          rationale: '很多均值回归策略需要先保证有足够触发样本，再评估过滤器是否有效。',
          expected_effect: '提高入场次数，便于观察收益、回撤和胜率变化。',
        },
        {
          title: '改用盘中低点触发布林下轨',
          change: '把“收盘价刺破下轨”改成“最低价刺破下轨”。',
          rationale: '布林带回踩策略常看 intraday low，收盘价条件可能错过日内触底反弹。',
          expected_effect: '增加触发机会，但可能引入更多假突破。',
        },
        {
          title: '暂时移除 ADX 震荡过滤',
          change: '保留 BOLL + RSI，但去掉 ADX<25 震荡过滤。',
          rationale: 'ADX 过滤可能和超卖/止跌确认叠加后过度收紧。',
          expected_effect: '检查核心 BOLL + RSI 逻辑是否本身有效。',
        },
      ],
      risk_notes: ['这是研究回测建议，不构成真实交易建议。'],
    };
  }

  if (lostMoney || underperformed) {
    return {
      ok: true,
      source: 'fallback',
      summary: '本次回测表现偏弱，下一步应拆解过滤器和止损参数，判断亏损来自入场过早、过滤过严还是止损过近。',
      diagnosis: '策略相对买入持有或自身收益表现不足，可能需要减少假信号或调整均值回归触发方式。',
      suggestions: [
        {
          title: '保留核心均值回归，移除震荡过滤',
          change: '保留 BOLL + RSI，但去掉 ADX<25 震荡过滤。',
          rationale: '先验证核心超卖反弹逻辑，再单独评估 ADX 过滤是否改善结果。',
          expected_effect: '提高交易次数，观察过滤器是否拖累收益。',
        },
        {
          title: '放宽 RSI 入场条件',
          change: '把 RSI<30 放宽到 RSI<35。',
          rationale: '过低 RSI 可能导致入场过晚，错过一部分均值回归弹性。',
          expected_effect: '增加早期入场机会，但需要关注回撤是否扩大。',
        },
        {
          title: '调整价格触发口径',
          change: '把“收盘价刺破下轨”改成“最低价刺破下轨”。',
          rationale: '日线收盘确认更保守，最低价触发更贴近交易所盘中回踩场景。',
          expected_effect: '可能改善入场价格，也可能增加噪声交易。',
        },
      ],
      risk_notes: ['这是研究回测建议，不构成真实交易建议。'],
    };
  }

  return {
    ok: true,
    source: 'fallback',
    summary: '本次回测为正收益，下一步应做稳健性测试，确认结果不是单一参数偶然有效。',
    diagnosis: '策略具备初步可研究价值，但仍需检查参数敏感性、交易成本和样本分段表现。',
    suggestions: [
      {
        title: '测试更宽松 RSI 变体',
        change: '把 RSI<30 放宽到 RSI<35。',
        rationale: '验证收益是否依赖极端超卖条件。',
        expected_effect: '增加样本量，观察收益和回撤是否保持稳定。',
      },
      {
        title: '测试更严格止盈条件',
        change: '保留触碰布林中轨止盈，同时要求 RSI 回升到 50 以上。',
        rationale: '减少弱反弹过早离场或假反弹信号。',
        expected_effect: '可能提高单笔质量，但降低交易频率。',
      },
      {
        title: '测试交易成本压力',
        change: '把 feeBps 和 slippageBps 各提高 50% 做压力测试。',
        rationale: '确认策略收益不是被低成本假设放大的。',
        expected_effect: '衡量策略在更保守成交假设下的稳定性。',
      },
    ],
    risk_notes: ['这是研究回测建议，不构成真实交易建议。'],
  };
}
