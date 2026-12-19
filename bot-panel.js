// Connects the TradingBot to the dashboard: reads the controls, feeds the bot on every tick, renders the readouts.
import { TradingBot, DEFAULT_CONFIG } from './trading-bot.js';

const MAX_ROWS = 100; // newest trades shown in the table; the full history stays in memory

const fmtUsdt = (v) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtBtc = (v) => v.toFixed(5);
const fmtPct = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(3)}%`;
const fmtSigned = (v) => `${v >= 0 ? '+' : '-'}${fmtUsdt(Math.abs(v))}`;

export function createBotPanel(doc = document) {
  const $ = (id) => doc.getElementById(id);
  const els = {
    status: $('bot-status'),
    start: $('bot-start'),
    stop: $('bot-stop'),
    reset: $('bot-reset'),
    threshold: $('bot-threshold'),
    size: $('bot-size'),
    target: $('bot-target'),
    initial: $('bot-initial'),
    usdt: $('bot-usdt'),
    btc: $('bot-btc'),
    position: $('bot-position'),
    equity: $('bot-equity'),
    pnl: $('bot-pnl'),
    pnlPct: $('bot-pnl-pct'),
    signal: $('bot-signal'),
    counts: $('bot-counts'),
    trades: $('bot-trades'),
  };

  const bot = new TradingBot();
  let renderedTrades = -1; // forces the first table render

  const num = (el, fallback, min) => {
    const raw = el.value.trim();
    const v = Number(raw);
    return raw !== '' && Number.isFinite(v) && v >= min ? v : fallback;
  };

  /** Reads the strategy controls; blank or invalid values fall back to the defaults. */
  function readConfig() {
    return {
      thresholdPct: num(els.threshold, DEFAULT_CONFIG.thresholdPct, 0),
      tradeSizeBtc: num(els.size, DEFAULT_CONFIG.tradeSizeBtc, DEFAULT_CONFIG.minQtyBtc),
      forecastStep: Math.floor(num(els.target, DEFAULT_CONFIG.forecastStep, 1)),
    };
  }

  const cell = (text, cls) => {
    const td = doc.createElement('td');
    td.textContent = text;
    if (cls) td.className = cls;
    return td;
  };

  function renderTrades() {
    const history = bot.wallet.history;
    if (renderedTrades === history.length) return;
    renderedTrades = history.length;
    els.trades.replaceChildren();
    if (!history.length) {
      const tr = doc.createElement('tr');
      const td = cell('No simulated trades yet. Press Start and wait for a closed candle that passes the threshold.', 'bot-empty');
      td.colSpan = 9;
      tr.append(td);
      els.trades.append(tr);
      return;
    }
    for (const t of history.slice(-MAX_ROWS).reverse()) {
      const tr = doc.createElement('tr');
      const time = cell(new Date(t.time).toLocaleTimeString());
      time.title = new Date(t.time).toISOString();
      tr.append(
        cell(String(t.id)),
        time,
        cell(t.side, t.side === 'BUY' ? 'bot-buy' : 'bot-sell'),
        cell(fmtUsdt(t.price)),
        cell(fmtBtc(t.qty)),
        cell(t.changePct === null ? '-' : fmtPct(t.changePct)),
        cell(fmtUsdt(t.usdtAfter)),
        cell(fmtBtc(t.btcAfter)),
        cell(fmtUsdt(t.equityAfter)),
      );
      els.trades.append(tr);
    }
  }

  function describeLast() {
    const d = bot.lastDecision;
    if (!d) return bot.running ? 'Waiting for a closed candle…' : 'Bot is stopped. Press Start to evaluate each new closed candle.';
    const at = new Date(d.time).toLocaleTimeString();
    const order = d.trade ? `${d.signal} ${fmtBtc(d.trade.qty)} BTC @ ${fmtUsdt(d.trade.price)} USDT` : d.signal;
    return `Last signal (${at}): ${order} · ${d.reason}`;
  }

  function render() {
    const w = bot.wallet;
    els.status.textContent = bot.running ? 'Running' : 'Stopped';
    els.status.dataset.state = bot.running ? 'running' : 'stopped';
    els.start.disabled = bot.running;
    els.stop.disabled = !bot.running;

    els.initial.textContent = `${fmtUsdt(w.initialUsdt)} USDT · ${fmtBtc(w.initialBtc)} BTC`;
    els.usdt.textContent = fmtUsdt(w.usdt);
    els.btc.textContent = fmtBtc(w.btc);
    els.position.textContent = w.position === 'BTC' ? 'Holding BTC' : 'Holding cash';
    els.equity.textContent = fmtUsdt(w.equity);
    const sign = w.pnl > 0.005 ? 'pos' : w.pnl < -0.005 ? 'neg' : 'flat';
    els.pnl.textContent = fmtSigned(w.pnl);
    els.pnl.dataset.sign = sign;
    els.pnlPct.textContent = fmtPct(w.pnlPct);
    els.pnlPct.dataset.sign = sign;

    els.signal.textContent = describeLast();
    const c = bot.counts;
    els.counts.textContent = `Candles evaluated: ${c.BUY + c.SELL + c.HOLD} · BUY ${c.BUY} · SELL ${c.SELL} · HOLD ${c.HOLD}`;
    renderTrades();
  }

  els.start.addEventListener('click', () => {
    bot.start();
    render();
  });
  els.stop.addEventListener('click', () => {
    bot.stop();
    render();
  });
  els.reset.addEventListener('click', () => {
    bot.reset();
    renderedTrades = -1;
    render();
  });

  render();

  return {
    bot,
    /** Call once per live tick with the latest closed candles and the LSTM forecast. */
    update({ candles, forecast, interval }) {
      try {
        const last = candles[candles.length - 1];
        if (!last) return;
        bot.setConfig(readConfig());
        const step = Math.max(1, Math.min(bot.config.forecastStep, forecast.length));
        bot.onTick({
          key: `${interval}:${last.time}`,
          candleTime: last.time,
          lastClose: last.c, // same value as closes[closes.length - 1] in app.js
          forecastPrice: forecast[step - 1],
          forecastStep: step,
        });
        render();
      } catch (err) {
        els.signal.textContent = `Bot error: ${err.message}`;
      }
    },
  };
}
