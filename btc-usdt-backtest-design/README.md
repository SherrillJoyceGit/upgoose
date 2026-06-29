# BTC/USDT Backtest Terminal

一个可启动的 BTC/USDT 回测 Web 原型，前端为深色交易终端界面，后端通过 `psql` 连接 PostgreSQL RDS 读取真实 `public.market_daily` 数据。

## 启动

不要把真实数据库密码写入文件。启动前在 shell 中设置环境变量：

```bash
cd btc-usdt-backtest-design
export PGHOST=pgm-6weo23jpff7mz866qo.pgsql.japan.rds.aliyuncs.com
export PGPORT=5432
export PGUSER=samplerole
export PGDATABASE=postgres
export PGPASSWORD='你的数据库密码'
npm start
```

默认端口是 `4173`，浏览器打开：

```text
http://localhost:4173
```

## 已实现接口

- `GET /api/health`：检查服务和数据库连接。
- `GET /api/market/btcusdt`：读取 BTC/USDT 日线行情、区间、最新价、收益、波动和回撤。
- `POST /api/backtests`：运行 MA crossover + RSI filter 回测。
- `GET /api/ai/config`：查看大模型连接状态。
- `POST /api/ai/config`：保存大模型 API 地址、key mask 和模型名。
- `POST /api/ai/digest`：生成研究摘要。

## 数据来源

当前使用：

- database: `postgres`
- schema/table: `public.assets`, `public.market_daily`
- symbol: `BTC/USDT`
- asset_id: `2`
- sample: 182 daily candles, `2025-12-29` to `2026-06-28`

## 安全边界

- 数据库密码通过 `PGPASSWORD` 环境变量传入，不写入仓库。
- 大模型 API key 当前只在进程内保存 mask，不持久化明文。
- 系统仅做研究回测，不提供个性化投资建议，不执行真实交易。
