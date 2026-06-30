export type UpgooseVersion = "0.1";

export type UpgooseTask = "backtest_strategy";
export type UpgooseLanguage = "zh-CN" | "en-US";
export type UpgooseAssetClass = "crypto";
export type UpgooseVenue = "spot";
export type UpgooseSymbol = "BTC/USDT";
export type UpgooseTimeframe = "1d";
export type UpgooseField = "open" | "high" | "low" | "close" | "volume";
export type UpgooseIndicatorKind = "sma" | "rsi";
export type UpgooseOperator = ">" | ">=" | "<" | "<=" | "=" | "!=" | "crosses_above" | "crosses_below";
export type UpgooseFillPrice = "close";
export type UpgooseComplianceMode = "research_only";

export type UpgooseDataManifest = {
  upgoose_version: UpgooseVersion;
  source: {
    id: string;
    description: string;
  };
  asset_scope: UpgooseAssetScope;
  available_range: {
    start_date: string;
    end_date: string;
    rows: number;
  };
  available_fields: UpgooseField[];
  supported_indicators: UpgooseIndicatorKind[];
  supported_operators: UpgooseOperator[];
  execution_capabilities: {
    fill_prices: UpgooseFillPrice[];
    supports_fractional_position_sizing: boolean;
    supports_shorting: false;
    supports_live_trading: false;
  };
  constraints: {
    min_indicator_window: number;
    max_indicator_window: number;
    max_warmup_bars: number;
  };
};

export type UpgooseStrategySpec = {
  upgoose_version: UpgooseVersion;
  intent: {
    task: UpgooseTask;
    language: UpgooseLanguage;
  };
  asset_scope: UpgooseAssetScope;
  data_requirements: {
    fields: UpgooseField[];
    start_date: string;
    end_date: string;
    warmup_bars: number;
  };
  indicators: UpgooseIndicator[];
  rules: {
    entry: UpgooseRuleGroup;
    exit: UpgooseRuleGroup;
  };
  portfolio: {
    initial_capital: number;
    position_sizing: {
      type: "fraction_of_equity";
      value: number;
    };
  };
  execution_assumptions: {
    price: UpgooseFillPrice;
    fee_bps: number;
    slippage_bps: number;
  };
  compliance: {
    mode: UpgooseComplianceMode;
    no_personalized_advice: true;
    show_backtest_disclaimer: true;
  };
};

export type UpgooseAssetScope = {
  asset_class: UpgooseAssetClass;
  venue: UpgooseVenue;
  symbols: UpgooseSymbol[];
  timeframe: UpgooseTimeframe;
};

export type UpgooseIndicator = {
  id: string;
  kind: UpgooseIndicatorKind;
  source: UpgooseField;
  window: number;
};

export type UpgooseRuleGroup =
  | { all: UpgooseRuleCondition[]; any?: never }
  | { any: UpgooseRuleCondition[]; all?: never };

export type UpgooseRuleCondition = {
  left: string;
  op: UpgooseOperator;
  right: string | number;
};

export type UpgooseExecutionPlan =
  | {
      ok: true;
      engine: "btc_usdt_ma_rsi_v1";
      config: {
        symbol: UpgooseSymbol;
        startDate: string;
        endDate: string;
        initialCapital: number;
        fastWindow: number;
        slowWindow: number;
        rsiWindow: number;
        rsiCeiling: number;
        feeBps: number;
        slippageBps: number;
        positionSizing: number;
      };
      warnings: string[];
    }
  | {
      ok: false;
      errors: UpgooseValidationError[];
      warnings: string[];
    };

export type UpgooseValidationError = {
  code:
    | "INVALID_SCHEMA"
    | "UNSUPPORTED_ASSET"
    | "UNSUPPORTED_INDICATOR"
    | "UNSUPPORTED_RULE"
    | "OUT_OF_RANGE"
    | "MISSING_REQUIRED_FIELD"
    | "COMPLIANCE_VIOLATION";
  message: string;
  path?: string;
};

export type UpgooseBacktestReport = {
  ok: boolean;
  upgoose_version: UpgooseVersion;
  source_manifest: UpgooseDataManifest;
  strategy_spec: UpgooseStrategySpec;
  execution_plan: UpgooseExecutionPlan;
  metrics?: {
    initial_capital: number;
    final_value: number;
    total_return: number;
    buy_hold_return: number;
    max_drawdown: number;
    annualized_volatility: number;
    trades: number;
    sample_size: number;
  };
  trades?: Array<{
    date: string;
    side: "BUY" | "SELL";
    price: number;
    reason: string;
  }>;
  assumptions: string[];
  limitations: string[];
};
