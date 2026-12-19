# LSTM Paper-Trading Bot (BTC/USDT)

A browser-based paper-trading bot that turns the live price forecasts of a tiny, from-scratch LSTM into simulated BUY / SELL / HOLD orders on the BTC/USDT spot pair. It extends the [`msuiit-ph/BZUI-LSTM-BTCUSDT`](https://github.com/msuiit-ph/BZUI-LSTM-BTCUSDT) forecasting dashboard and was built for the laboratory activity *Building and Testing an LSTM Crypto Trading Bot (BTC/USDT)*.

> **Safety rule.** The trading account is a plain JavaScript object that lives in the page. No cryptocurrency exchange account, testnet account, API key or real money is created or used anywhere in this project. The only network calls are read-only requests to Binance's public market-data endpoint, which needs no key.

> Educational project only. A 14-parameter LSTM trained on short-interval prices is not a reliable trading signal, and nothing here is financial advice.

## Contents

1. [Project overview](#1-project-overview)
2. [Dummy account and trading strategy](#2-dummy-account-and-trading-strategy)
3. [How to run](#3-how-to-run)
4. [Test results and screenshots](#4-test-results-and-screenshots)
5. [Automated tests](#5-automated-tests)
6. [Limitations](#6-limitations)
7. [Credits](#7-credits)

---

## 1. Project overview

### What the reference application does

The reference repository is a forecasting dashboard. Every second, `app.js` fetches the latest closed `BTCUSDT` candles from the Binance public klines API, converts prices to normalized percentage changes (z-scores), trains a single-cell LSTM (`TinyLSTM`) with backpropagation through time on a sliding window, and recursively projects the next 20 candle prices. It draws the forecast on a chart, shows the live LSTM cell and an unrolled network graph, and reports the model's MAPE against a repeat-last-close baseline.

### What this project adds

The forecasting pipeline is reused unchanged. `trainAndForecast()` in `app.js` still produces the forecast array; the new code sits on top of it and decides what to do with each forecast.

```mermaid
flowchart LR
  A[Binance public klines] --> B[fetchCandles: closed candles only]
  B --> C["trainAndForecast() + TinyLSTM"]
  B --> E[latest closed price]
  C --> D[forecast prices]
  D --> F["decideSignal(): BUY / SELL / HOLD"]
  E --> F
  F -->|BUY or SELL| G[VirtualWallet executes at the close price]
  F -->|HOLD| H[Dashboard readouts]
  G --> I[Trade history]
  I --> H
```

| File | Status | Role |
| --- | --- | --- |
| `index.html` | edited | Adds a "Paper-trading bot · dummy account" card in the existing bzUI style: Start / Stop / Reset, strategy controls, live balances, equity, net PnL, and a table of executed trades. |
| `app.js` | edited (3 lines) | Creates the bot panel and calls `botPanel.update(...)` on every tick, right after the forecast is computed. `trainAndForecast()` is not modified. |
| `wallet.js` | **new** | `VirtualWallet`: the in-code dummy account, order execution and trade history. |
| `trading-bot.js` | **new** | `decideSignal()` (threshold rules) and `TradingBot` (one decision per closed candle, executes orders on the wallet). No DOM, no network. |
| `bot-panel.js` | **new** | Reads the controls, feeds the bot on every tick and renders the readouts and trades table. |
| `tests/trading-bot.test.js` | **new** | Unit tests for the wallet and the signal logic. |
| `tiny-lstm.js`, `unroll-graph.js` | unchanged | LSTM implementation and network visualization from the reference. |

---

## 2. Dummy account and trading strategy

### 2.1 Virtual wallet design

`VirtualWallet` in [`wallet.js`](./wallet.js) holds the whole account in memory. Nothing is stored in a database, in `localStorage` or on a server, so reloading the page also resets the account.

| State | Meaning |
| --- | --- |
| `usdt` | Virtual cash balance. Starts at **10,000.00**. |
| `btc` | Virtual BTC balance. Starts at **0.00000**. |
| `position` | `CASH` while no BTC is held, `BTC` while holding BTC. |
| `equity` | Total portfolio value in USDT: `usdt + btc × latestClose`. Re-valued on every tick, so it moves with the market between orders. |
| `pnl`, `pnlPct` | Net profit/loss: `equity − startingEquity` (and as a percentage of it). |
| `history` | In-memory list of every executed trade. |

Safeguards in `buy()` and `sell()`: an order is rejected if it would spend more USDT than is available or sell more BTC than is held, quantities are rounded down to 8 decimals, and balances are rounded to 8 decimals after each order to avoid floating-point drift.

Each entry in `history` records the execution time, the candle that triggered it, side, price, quantity, notional, fee, the forecast price, the forecast change in percent, and the USDT, BTC and equity balances after the order.

`reset()` restores the starting balances and clears the history. In the UI, **Reset account** also stops the bot, so every test run is *Reset → Start*.

### 2.2 BUY / SELL / HOLD rules

On each newly closed candle the bot computes the expected move:

```
changePct = (forecastPrice − lastClose) / lastClose × 100
```

`lastClose` is the latest closed candle price (`closes[closes.length - 1]` in `app.js`), and `forecastPrice` is the forecast value at the chosen *forecast target* (see below). With a threshold `T` (percent):

| Condition | Signal |
| --- | --- |
| `changePct > +T` and enough virtual USDT to buy at least the minimum order | **BUY** |
| `changePct < −T` and virtual BTC is held | **SELL** |
| anything else (inside ±T, no USDT to buy, or no BTC to sell) | **HOLD** |

A move of exactly `T` does not count as exceeding it. The threshold exists to stop the bot from over-trading on noise.

**Order sizing.** Every order uses a fixed quantity (`tradeSizeBtc`, default 0.01 BTC), reduced if necessary to what the wallet can afford (BUY) or holds (SELL). Orders below the minimum quantity (0.00001 BTC) are skipped and counted as HOLD.

**Execution.** A BUY or SELL is filled instantly at the latest closed candle's close price: USDT is debited and BTC credited (or the reverse), and the trade is appended to the history.

**One decision per closed candle.** The dashboard ticks every second, but the model only retrains when a new closed candle arrives. The bot mirrors that: it makes at most one decision per closed candle, and it never evaluates the same candle twice. When Start is pressed, the newest closed candle is evaluated on the next tick.

**Forecast target.** The strategy compares the last close with one point of the 20-step forecast, selectable in the UI (next candle, +5, +10 or +20; default **+20**). The reason is practical: on 1-second candles the next-candle predicted move is only a few thousandths of a percent, so a ±0.05 % threshold would almost never trigger. The +20 forecast accumulates 20 predicted steps and produces moves large enough to act on.

### 2.3 Hyperparameters

| Parameter | Value | Where | Purpose |
| --- | --- | --- | --- |
| `SYMBOL` | `BTCUSDT` | `app.js` | Spot pair fetched from the public klines endpoint. |
| Timeframe (`INTERVAL`) | `1s` (default, selectable 1s to 1d) | dropdown | Candle interval. Short intervals give faster closed-candle trades for testing. |
| Candles loaded | 300 (selectable 100 to 1000) | dropdown | Training data size. |
| `WINDOW` | 20 candles (selectable 5 to 60) | dropdown | Past candles fed into the LSTM. |
| `HORIZON` | 20 steps | `app.js` | Future candles forecast. |
| `EPOCHS_PER_CANDLE` | 30 | `app.js` | BPTT passes each time a new closed candle arrives. |
| `LR` | 0.005 | `app.js` | Learning rate. |
| `TICK_MS` | 1000 ms | `app.js` | Refresh rate of the live loop. |
| Initial balance | 10,000.00 USDT, 0 BTC | `wallet.js` | Starting virtual capital. |
| Threshold `T` | ±0.05 % | UI / `trading-bot.js` | Minimum predicted move to trade. |
| Trade size | 0.01 BTC | UI / `trading-bot.js` | Fixed order quantity. |
| Forecast target | +20 candles | UI / `trading-bot.js` | Forecast point compared with the last close. |
| Fee rate | 0 | `trading-bot.js` | No trading fees, to keep the lab arithmetic simple. Set `feeRate: 0.001` to model a 0.1 % fee. |
| Minimum order | 0.00001 BTC | `trading-bot.js` | Smallest order, matching Binance's BTC lot size. |

> **TODO:** if you changed any value for your test run (timeframe, window, threshold, trade size, target), list the exact values in section 4.1.

---

## 3. How to run

### Requirements

- A modern desktop browser (Chrome, Edge, Firefox or Safari).
- An internet connection: the page loads the bzUI library from jsDelivr and candles from `api.binance.com`.
- [Git](https://git-scm.com/). Node.js 18+ is needed only to run the unit tests or `npx serve`.

### Steps

1. **Clone the repository.**
   ```bash
   git clone https://github.com/<your-username>/<your-repo-name>.git
   cd <your-repo-name>
   ```
2. **Serve the folder over HTTP.** Opening `index.html` directly (a `file://` address) will not work, because the page uses ES modules. Use any one of:
   - **VS Code Live Server:** open the folder in VS Code, right-click `index.html`, then *Open with Live Server*.
   - **Python:** `python -m http.server 8000`
   - **Node:** `npx serve .`
3. **Open the dashboard** in your browser (for Python: <http://localhost:8000>). The chart should fill with live BTC/USDT candles and an LSTM forecast within a few seconds.
4. **Pick a timeframe** such as `1 second` or `1 minute`, and let the model train on a few candles.
5. **Press Start** in the *Paper-trading bot* card. The badge changes to *Running*, and the bot evaluates each new closed candle.
6. **Watch the readouts.** Balances, equity and net PnL update every second, and each executed BUY or SELL appears at the top of the trades table.
7. **Press Stop** to pause the bot, or **Reset account** to stop it and restore 10,000 USDT / 0 BTC before another run.

**No trades appearing?** That is normal when forecasts stay inside the threshold. The *Last signal* line shows why each candle was a HOLD. Try lowering the threshold (for example `0.01`), choosing a longer timeframe such as 1 minute, or waiting for more candles.

---

## 4. Test results and screenshots

### 4.1 Test configuration

> **TODO:** fill in the values you actually used.

| Setting | Value |
| --- | --- |
| Date and time of the run | `December 20, 1:49:30 AM` |
| Timeframe | `[1 second]` |
| Candles loaded / window size | `[300]` / `[20]` |
| Threshold ±T | `[0.05 %]` |
| Trade size | `[0.01 BTC]` |
| Forecast target | `[+20 candles]` |
| Run length | `[2 minutes, 149 candles evaluated]` |

### 4.2 Screenshot 1: dummy account and portfolio summary

Initial and updated virtual balances (USDT, BTC), total equity and net profit/loss.

![Dummy account and portfolio summary](screenshots/01-account-summary.png)

### 4.3 Screenshot 2: simulated trade execution log

Automated BUY and SELL orders triggered by the LSTM forecast, with timestamps, execution prices, quantities and predicted percentage moves.

![Simulated trade execution log](screenshots/02-trade-log.png)

### 4.4 Screenshot 3: LSTM forecast chart and network visualizations

BTC/USDT chart with the LSTM forecast overlay, next to the live gate and unrolled network views.

![LSTM forecast chart and network visualizations](screenshots/03-forecast-chart.png)

### 4.5 Observed trades

> **TODO:** copy your trades from the table in Screenshot 2 (oldest first).

| # | Time | Side | Price (USDT) | Qty (BTC) | Forecast Δ | USDT after | BTC after | Equity after |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `[1:49:21]` | BUY | `[46,822.13]` | `[0.01000]` | `[+0.130%]` | `[3,323.63]` | `[0.13000]` | `[10,000.60]` |
| 2 | `[1:49:22]` | BUY | `[46,822.33]` | `[0.01000]` | `[+0.136%]` | `[3,445.63]` | `[0.14000]` | `[10,000.76]` |

Final state: `[46,827.91]` USDT, `[0.00358]` BTC, equity `[10,001.72]` USDT, net PnL `[+3.88]` USDT (`[+0.039]` %), with `[149]` candles evaluated (`[22]` BUY, `[0]` SELL, `[127]` HOLD).

### 4.6 Analysis

**Trades.** In this run (1-second candles, 300 candles loaded, window 20, threshold ±0.05 %, 0.01 BTC per order, +20-candle forecast target) the bot evaluated 149 closed candles and made 22 BUY, 0 SELL and 127 HOLD decisions, so the threshold filtered out about 85 % of candles. Every BUY was triggered by a forecast between +0.11 % and +0.14 % above the last close, at prices around 46,822 to 46,828 USDT. The last order (#22) bought only 0.00358 BTC because just 167.86 USDT was left. The wallet then held 0.21358 BTC and 0.00 USDT, so no further BUY was possible, and no SELL fired because later forecasts stayed inside the threshold (the last signal was HOLD at −0.023 %). The result was a total equity of 10,003.88 USDT and a net PnL of +3.88 USDT (+0.039 %). This profit is unrealized, because no position was ever sold.

**Model predictions.** The Prediction check over 213 predicted candles shows an LSTM MAPE of 0.004 % against 0.003 % for the repeat-last-close baseline, so the LSTM did not beat the naive baseline. At 1-second resolution the price barely moves, so both errors are tiny and the "LSTM predicted" points sit almost on top of the actual price (latest predicted 46,833.76 vs actual 46,833.92). The forecast direction was right during the buying burst, but its size was too large: it predicted about +0.12 % within 20 candles, while the price had risen only about 0.02 % by the time of Screenshot 2 (the price implied by the equity and BTC balance). By Screenshot 3 the forecast had turned slightly downward (46,833.92 to 46,820.98, about −0.03 %). The small profit therefore reflects a mildly rising market, not proven predictive skill.

**Strategy behavior and improvements.** The threshold prevented trading on most candles, but it could not stop a long run of same-direction orders: the forecast stayed bullish for many consecutive candles, each candle triggered a fresh BUY, and the bot ended up fully invested. A position limit or a cooldown between trades would reduce this. Fees also matter: a 0.1 % fee on roughly 10,000 USDT of purchases would cost about 10 USDT, more than the 3.88 USDT gain, so the run would likely show a loss. Because this was a short run (about two and a half minutes) on noisy 1-second data with randomly initialized weights, it says little about real profitability.

---

## 5. Automated tests

The wallet and signal logic have unit tests (Node 18+, no dependencies):

```bash
npm test
```

They cover the starting balances, buy/sell accounting, equity and PnL, refusal to overspend or oversell, fees, reset, the threshold rules (including the exact-threshold edge case), quantity limits, and the once-per-candle behavior of the bot.

---

## 6. Limitations

- The model has 14 parameters and is retrained in the browser on each new candle, starting from random weights, so results differ from run to run.
- Short-interval prices are noisy and close to random, so small forecast errors can look like a trend and trades can lose money.
- Orders fill instantly at the candle's close price. There is no slippage, no order book and (by default) no fees, so simulated results are more optimistic than real trading would be.
- The dummy account lives only in the open page. Reloading resets it, and the bot only trades while the page is open.

## 7. Credits

- Forecasting dashboard, `TinyLSTM` and network visualizations: [`msuiit-ph/BZUI-LSTM-BTCUSDT`](https://github.com/msuiit-ph/BZUI-LSTM-BTCUSDT) (see [LICENSE](./LICENSE)).
- UI components and charts: [bzUI](https://github.com/bonezegei/bzUI).
- Market data: Binance public `/api/v3/klines` endpoint (no API key).