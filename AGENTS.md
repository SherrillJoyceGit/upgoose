# Repository Guidelines

## 项目结构与模块组织

本仓库包含 upgoose 策略/回测契约，以及一个 BTC/USDT 回测演示应用。

- `btc-usdt-backtest-design/` 是可运行的 Web 应用。
- `btc-usdt-backtest-design/server/` 存放 Node HTTP API。
- `btc-usdt-backtest-design/server/upgoose/` 存放 upgoose 的 manifest、schema、compiler、report 和 prompt 模块。
- `btc-usdt-backtest-design/app.js`、`styles.css`、`index.html` 是浏览器端界面。
- `upgoose/`、`playbook-schema.ts`、`playbook-json-schema.json` 及相关 Markdown 文件记录共享 schema 与规划契约。
- `sample-playbooks.json` 提供 playbook 示例数据。

## 构建、测试与本地开发命令

除特别说明外，应用命令在 `btc-usdt-backtest-design/` 目录下执行。

- `npm start`：启动本地服务，入口为 `node server/index.mjs`。
- `npm run check`：对服务端入口做 Node 语法检查。
- `node --check server/upgoose/*.mjs`：检查 upgoose 模块语法。
- `./deploy.sh`：在仓库根目录执行本地检查、同步远端、重启服务，并验证健康接口。

使用 `.env.example` 作为本地配置模板。数据库与模型凭证只放在 `.env`，不要提交到仓库。

## 编码风格与命名约定

应用使用 ES modules（`"type": "module"`）。优先使用 Node 标准库，避免为少量逻辑新增依赖。保持职责清晰：请求路由放在 `server/index.mjs`，策略契约逻辑放在 `server/upgoose/`。

JavaScript 和 TypeScript 使用两个空格缩进。命名沿用现有风格：函数与变量使用 camelCase，导出的 TypeScript 类型使用 PascalCase，文件名使用小写短横线形式，例如 `strategy-library.mjs`。

## 测试指南

当前仓库没有完整测试套件。修改应用代码前，至少运行 `npm run check` 和 `node --check server/upgoose/*.mjs`。涉及 API 行为时，启动服务并检查 `/api/health` 与 `/api/upgoose/manifest`。

新增验证、解析、编译等非平凡逻辑时，补一个最小可运行检查，确保行为回归时会失败。

## Commit 与 Pull Request 指南

近期提交使用简短祈使句，常见 `feat:`、`chore:` 等 Conventional Commit 前缀。标题要具体，例如 `feat: expand upgoose strategy contract`。

PR 应包含简要变更说明、已运行的命令或冒烟检查；UI 改动附截图或简短录屏。有关联 issue 或规划文档时请链接，并明确说明部署或环境变量变化。
