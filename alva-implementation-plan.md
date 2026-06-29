# Alva.ai MVP 12-Week Implementation Plan

## Product Positioning

Alva.ai MVP should be positioned as an AI investment research workflow platform, not an investment adviser and not an auto-trading system.

Core promise: turn investment hypotheses into reusable, monitorable, explainable playbooks with backtests, evidence, and alerts.

## Non-Negotiable Boundaries

- No personalized buy/sell/hold recommendations in MVP.
- No automatic trading or broker execution in MVP.
- Every AI-generated insight must show evidence or state that evidence is insufficient.
- Backtests must show assumptions, sample size, drawdown, costs, and limitations.
- All user-created playbooks and AI outputs must be logged for audit.

## MVP Success Criteria

By the end of 12 weeks, a user can:

1. Create an investing playbook from natural language.
2. Convert the playbook into structured JSON configuration.
3. Run a basic daily-frequency backtest or screen.
4. Monitor a watchlist or theme.
5. Receive an alert when conditions trigger.
6. Read an AI-generated digest with citations/evidence.
7. Reuse or edit the playbook later.

## Phase 1: Weeks 1-2 - Foundation Design

Goal: define the product contract before building.

Deliverables:

- Playbook DSL v0.1
- Core data schema v0.1
- MVP user flow
- Compliance language draft
- First 5 playbook templates
- Engineering backlog for Phase 2

Tasks:

- Define supported asset scope: US equities first.
- Define supported data categories: price, volume, company metadata, basic fundamentals, news/events.
- Define playbook JSON shape.
- Define signal taxonomy.
- Define backtest assumptions.
- Define alert model.
- Define evidence/citation model.
- Define prohibited output patterns.

Exit Criteria:

- A playbook can be represented as JSON.
- Engineering can implement parser, runner, and alert scheduler from the schema.
- Product can explain what the MVP does and does not do.

## Phase 2: Weeks 3-5 - Data, Screener, Backtest

Goal: make the first playbook executable.

Deliverables:

- Market data connector abstraction
- Security master / symbol metadata table
- Daily OHLCV ingestion
- Basic fundamental metrics ingestion
- Screener engine
- Backtest engine v0
- Backtest report page or JSON output

Tasks:

- Select initial data provider.
- Normalize symbol identifiers.
- Build daily data ingestion jobs.
- Implement factor filters: price, volume, market cap, sector, revenue growth, EPS surprise placeholder, valuation metrics.
- Implement rebalancing logic: daily/weekly/monthly.
- Add transaction cost and slippage assumptions.
- Add benchmark comparison.

Exit Criteria:

- User can run a simple strategy such as: screen US semiconductor stocks with positive momentum and revenue growth, rebalance weekly, compare with SPY.

## Phase 3: Weeks 6-7 - AI Digest and Evidence Layer

Goal: make outputs explainable and source-grounded.

Deliverables:

- Document/news ingestion abstraction
- Evidence object schema
- AI digest generator
- Citation renderer
- Hallucination guardrails

Tasks:

- Ingest earnings releases, filings, or news snippets.
- Store source title, URL, timestamp, publisher, extracted facts.
- Build digest prompt templates.
- Require citations for factual claims.
- Add fallback response when evidence is insufficient.

Exit Criteria:

- AI can summarize why a watchlist changed today with supporting source links.

## Phase 4: Weeks 8-9 - Monitoring and Alerts

Goal: turn playbooks into live workflows.

Deliverables:

- Watchlist monitor
- Scheduled playbook runner
- Alert rule engine
- Telegram/email notification integration
- Alert history

Tasks:

- Define trigger operators: crosses above, crosses below, percentage change, new event, signal spike.
- Add frequency controls: hourly, daily, weekly.
- Add deduplication and cooldown.
- Add alert preview and test-send.

Exit Criteria:

- User can create a watchlist and receive alerts when a playbook condition triggers.

## Phase 5: Week 10 - Template Library

Goal: reduce blank-page friction.

Initial templates:

1. Earnings Surprise Tracker
2. AI Infrastructure Theme Tracker
3. High Dividend Quality Screener
4. Analyst Upgrade Monitor
5. Momentum + Volume Breakout Watchlist

Deliverables:

- Template metadata
- Template editor
- Clone/edit workflow
- Template result examples

Exit Criteria:

- New users can start from a template in under 2 minutes.

## Phase 6: Week 11 - Audit, Permissions, Reporting

Goal: make the MVP safer for serious users.

Deliverables:

- User action logs
- AI output logs
- Playbook version history
- Disclaimer and compliance copy
- Exportable report

Tasks:

- Log model version, prompt version, input, output, data snapshot references.
- Add playbook version IDs.
- Add disclaimers to backtests and AI outputs.
- Add PDF/Markdown report export.

Exit Criteria:

- A user can review what was generated, why, and from which data.

## Phase 7: Week 12 - Private Beta

Goal: test whether users actually reuse playbooks.

Beta cohort:

- 10-30 active investors, analysts, or financial content creators.

Metrics:

- Playbooks created per user
- Playbooks reused per week
- Alert open rate
- Digest usefulness rating
- Backtest rerun rate
- Template adoption rate
- False alert complaints

Exit Criteria:

- At least 30% of beta users create or reuse 2+ playbooks.
- Users can clearly describe what Alva helps them do.
- Top 3 missing data sources are identified.

## Phase 1 Immediate Backlog

P0:

- Write Playbook DSL v0.1.
- Write data schema v0.1.
- Write signal taxonomy v0.1.
- Write compliance guardrail draft.
- Write five MVP playbook templates.

P1:

- Choose initial data provider shortlist.
- Define API contracts for playbook parse/run/explain.
- Define UI flow for create, run, monitor, alert.

P2:

- Draft future FinTwit module spec.
- Draft future DCF/Peer Comps module spec.

## Current Assumption

The phrase "pashe" is treated as "phase". Work starts from Phase 1.
