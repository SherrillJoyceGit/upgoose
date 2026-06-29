export type AssetClass = "equity";
export type Region = "US";
export type SignalType = "market" | "fundamental" | "event" | "watchlist" | "social" | "options" | "macro";
export type Operator = ">" | ">=" | "<" | "<=" | "=" | "!=" | "contains" | "crosses_above" | "crosses_below";
export type RebalanceFrequency = "daily" | "weekly" | "monthly";
export type MonitorFrequency = "hourly" | "daily" | "weekly";
export type AlertChannel = "telegram" | "email" | "webhook";
export type OutputMode = "research_only";

export type AssetScope = {
  asset_class: AssetClass;
  region: Region;
  universe: string;
  symbols?: string[];
};

export type PlaybookSignal = {
  id: string;
  type: SignalType;
  metric: string;
  operator: Operator;
  value?: number | string | boolean;
  keywords?: string[];
  lookback_days?: number;
};

export type BacktestConfig = {
  enabled: boolean;
  start_date?: string;
  end_date?: string;
  rebalance?: RebalanceFrequency;
  benchmark?: string;
  transaction_cost_bps?: number;
  slippage_bps?: number;
};

export type MonitorConfig = {
  enabled: boolean;
  frequency?: MonitorFrequency;
  timezone?: string;
};

export type AlertConfig = {
  channel: AlertChannel;
  condition: string;
  cooldown_hours?: number;
};

export type AiDigestConfig = {
  enabled: boolean;
  require_citations: boolean;
  tone?: "research_assistant" | "brief" | "analyst";
};

export type ComplianceConfig = {
  output_mode: OutputMode;
  disallow_personalized_advice: boolean;
  show_backtest_disclaimer: boolean;
};

export type Playbook = {
  id: string;
  name: string;
  description: string;
  asset_scope: AssetScope;
  signals: PlaybookSignal[];
  backtest?: BacktestConfig;
  monitor?: MonitorConfig;
  alerts?: AlertConfig[];
  ai_digest?: AiDigestConfig;
  compliance: ComplianceConfig;
};

export type ValidationResult = {
  ok: boolean;
  errors: string[];
};

const allowedSignalTypes = new Set<SignalType>([
  "market",
  "fundamental",
  "event",
  "watchlist",
  "social",
  "options",
  "macro",
]);

const allowedOperators = new Set<Operator>([
  ">",
  ">=",
  "<",
  "<=",
  "=",
  "!=",
  "contains",
  "crosses_above",
  "crosses_below",
]);

export function validatePlaybook(input: unknown): ValidationResult {
  const errors: string[] = [];
  const playbook = input as Partial<Playbook>;

  if (!playbook || typeof playbook !== "object") {
    return { ok: false, errors: ["Playbook must be an object."] };
  }

  requireString(errors, playbook.id, "id");
  requireString(errors, playbook.name, "name");
  requireString(errors, playbook.description, "description");

  if (!playbook.asset_scope) {
    errors.push("asset_scope is required.");
  } else {
    if (playbook.asset_scope.asset_class !== "equity") errors.push("asset_scope.asset_class must be equity in MVP.");
    if (playbook.asset_scope.region !== "US") errors.push("asset_scope.region must be US in MVP.");
    requireString(errors, playbook.asset_scope.universe, "asset_scope.universe");
    if (playbook.asset_scope.symbols && !Array.isArray(playbook.asset_scope.symbols)) {
      errors.push("asset_scope.symbols must be an array when provided.");
    }
  }

  if (!Array.isArray(playbook.signals) || playbook.signals.length === 0) {
    errors.push("signals must contain at least one signal.");
  } else {
    playbook.signals.forEach((signal, index) => validateSignal(errors, signal, index));
  }

  if (!playbook.compliance) {
    errors.push("compliance is required.");
  } else {
    if (playbook.compliance.output_mode !== "research_only") errors.push("compliance.output_mode must be research_only.");
    if (playbook.compliance.disallow_personalized_advice !== true) {
      errors.push("compliance.disallow_personalized_advice must be true.");
    }
    if (playbook.compliance.show_backtest_disclaimer !== true) {
      errors.push("compliance.show_backtest_disclaimer must be true.");
    }
  }

  return { ok: errors.length === 0, errors };
}

function validateSignal(errors: string[], signal: Partial<PlaybookSignal>, index: number) {
  const prefix = `signals[${index}]`;
  requireString(errors, signal.id, `${prefix}.id`);
  requireString(errors, signal.metric, `${prefix}.metric`);

  if (!allowedSignalTypes.has(signal.type as SignalType)) {
    errors.push(`${prefix}.type is unsupported.`);
  }
  if (!allowedOperators.has(signal.operator as Operator)) {
    errors.push(`${prefix}.operator is unsupported.`);
  }
}

function requireString(errors: string[], value: unknown, field: string) {
  if (typeof value !== "string" || value.trim() === "") {
    errors.push(`${field} is required and must be a non-empty string.`);
  }
}
