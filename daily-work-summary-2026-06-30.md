# 2026-06-30 工作总结

## 服务部署与运维

- 将 `btc-usdt-backtest-design` 服务部署到 HW 服务器 `/opt/btc-usdt-backtest-design`。
- 安装并确认远端运行依赖，包括 Node.js、npm、PostgreSQL `psql` 客户端。
- 创建并启用 `btc-usdt-backtest.service` systemd 服务，支持开机启动和失败自动重启。
- 将服务从默认 `4173` 端口切换到 `80` 端口，并清理旧的 `upgoose` 占用进程。
- 保留远端 `.env`，避免覆盖数据库密码和运行端口配置。
- 多次完成线上验证：服务 `active`、开机 `enabled`、80 端口监听、首页 HTTP 200、`/api/health` 返回 `ok`。

## 自动发布脚本

- 新增并完善 `deploy.sh`，后续可在本地工作区直接执行 `./deploy.sh` 自动发布。
- 脚本覆盖完整发布流程：
  - 本地语法检查。
  - 同步 `btc-usdt-backtest-design` 到 HW。
  - 排除 `.env`、`node_modules`、`.DS_Store`。
  - 修正远端权限。
  - 确保 `PORT=80`。
  - 重载并重启 systemd 服务。
  - 验证 `/api/health`。

## 产品与前端改动

- 完善 BTC/USDT 回测终端体验，包括图表交互、回测结果展示和页面样式。
- 新增模型广场相关能力，支持更完整的模型配置、策略生成和交互流程。
- 修复若干前端交互和策略运行问题，提升页面稳定性。

## upgoose 策略能力

- 新增 upgoose 策略 manifest 支持，向前端和模型暴露可用数据、字段、指标、操作符和执行能力。
- 增强策略生成协议，新增虚拟 MCP contract：`upgoose.create_strategy_spec`。
- 扩展 upgoose 自定义策略能力：
  - 新增 `rolling_std`、`boll`、`bollinger` 等指标支持。
  - 新增 `touches_above`、`touches_below` 操作符。
  - 支持 `prev.*`、`close_1` 等历史字段引用。
  - 支持表达式对象的 `add`、`sub`、`mul`、`div` 运算。
  - 支持部分 K 线形态判断，如 bullish/bearish candle、engulfing、lower shadow。
  - 支持延迟确认条件和连续条件判断。
- 增强模型输出解析，兼容 MCP tool result、嵌套 result、arguments、content tool_result 等形态。

## 安全与配置

- 清理数据库密码处理方式，保持真实密码仅通过远端 `.env` 或运行环境提供。
- 避免将敏感配置写入仓库。
- 发布流程默认保留远端 `.env`，降低误覆盖风险。

## 今日提交记录

- `4245ad2` Update backtest app workflow
- `c86755c` Add backtest chart styling
- `2680238` Sanitize database credentials and ignore secrets
- `2315bc1` Add upgoose strategy manifest support
- `38cd16a` Improve upgoose chart interactions and deploy script
- `cd5f52a` Add model marketplace and bug fixes

## 本次待提交内容

- 补充今日工作总结文档。
- 继续增强模型/upgoose 协议契约与策略执行能力。
- 提交当前未提交的服务端和前端改动。
