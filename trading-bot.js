// Turns LSTM forecasts into BUY / SELL / HOLD decisions and executes them on the in-code VirtualWallet.
// No DOM and no network access here, so the logic can be unit-tested in Node.
import { VirtualWallet, floorTo } from './wallet.js';

export const DEFAULT_CONFIG = {
  initialUsdt: 10000,  // starting virtual cash
  initialBtc: 0,       // starting virtual BTC
  feeRate: 0,          // per-order fee as a fraction of notional (0.001 = 0.1 %); 0 keeps the lab arithmetic simple
  thresholdPct: 0.05,  // act only when |forecast change| exceeds this many percent (BUY above +T, SELL below -T)
  tradeSizeBtc: 0.01,  // fixed order size in BTC
  forecastStep: 20,    // which forecast candle to compare with the last close (1 = next candle, 20 = end of horizon)
  minQtyBtc: 0.00001,  // smallest order, like Binance's BTC lot size
};

const fmtPct = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(3)}%`;

/** Expected move, in percent, from the latest closed candle price to the forecast price. */
export const expectedChangePct = (forecastPrice, lastClose) => ((forecastPrice - lastClose) / lastClose) * 100;

/**
 * BUY  when the forecast change is above +threshold and virtual USDT can pay for at least the minimum order.
 * SELL when the forecast change is below -threshold and virtual BTC is held.
 * HOLD otherwise.
 * The quantity is the fixed trade size, reduced if needed to what the wallet can afford or holds.
 */
export function decideSignal({ changePct, thresholdPct, price, usdt, btc, tradeSizeBtc, feeRate = 0, minQtyBtc }) {
  const t = thresholdPct.toFixed(3);
  if (!Number.isFinite(changePct)) return { signal: 'HOLD', qty: 0, reason: 'no forecast available yet' };

  if (changePct > thresholdPct) {
    const affordable = floorTo(usdt / (price * (1 + feeRate)), 8);
    const qty = Math.min(tradeSizeBtc, affordable);
    if (qty < minQtyBtc) {
      return { signal: 'HOLD', qty: 0, reason: `forecast ${fmtPct(changePct)} is above +${t}% but there is not enough virtual USDT` };
    }
    return { signal: 'BUY', qty, reason: `forecast ${fmtPct(changePct)} is above +${t}%` };
  }

  if (changePct < -thresholdPct) {
    const qty = Math.min(tradeSizeBtc, floorTo(btc, 8));
    if (qty < minQtyBtc) {
      return { signal: 'HOLD', qty: 0, reason: `forecast ${fmtPct(changePct)} is below -${t}% but no virtual BTC is held` };
    }
    return { signal: 'SELL', qty, reason: `forecast ${fmtPct(changePct)} is below -${t}%` };
  }

  return { signal: 'HOLD', qty: 0, reason: `forecast ${fmtPct(changePct)} is within ±${t}%` };
}

export class TradingBot {
  constructor(config = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.wallet = new VirtualWallet(this.config);
    this.running = false;
    this.lastKey = null; // identifies the last closed candle that was evaluated, so each candle is acted on once
    this.counts = { BUY: 0, SELL: 0, HOLD: 0 };
    this.lastDecision = null;
  }

  setConfig(partial) {
    Object.assign(this.config, partial);
  }

  /** Begins evaluating closed candles; the newest one is evaluated on the next tick. */
  start() {
    this.running = true;
    this.lastKey = null;
  }

  stop() {
    this.running = false;
  }

  /** Stops the bot and restores the dummy account to its starting balances. */
  reset() {
    this.running = false;
    this.lastKey = null;
    this.wallet.reset();
    this.counts = { BUY: 0, SELL: 0, HOLD: 0 };
    this.lastDecision = null;
  }

  /**
   * Call on every live tick. Always re-values the wallet at the latest close; while running, makes one
   * decision per newly closed candle and executes it at that candle's close price.
   * @param {object} tick
   * @param {string} tick.key             unique id of the latest closed candle (e.g. `${interval}:${openTime}`)
   * @param {number} tick.lastClose       latest closed candle price (closes[closes.length - 1])
   * @param {number} tick.forecastPrice   LSTM forecast price to compare against it
   * @returns the decision made on this tick, or null if no new candle was evaluated
   */
  onTick({ key, candleTime = null, lastClose, forecastPrice, forecastStep = this.config.forecastStep, now = Date.now() }) {
    this.wallet.markToMarket(lastClose);
    if (!this.running || key === this.lastKey) return null;
    this.lastKey = key;

    const changePct = expectedChangePct(forecastPrice, lastClose);
    const decision = decideSignal({
      changePct,
      thresholdPct: this.config.thresholdPct,
      price: lastClose,
      usdt: this.wallet.usdt,
      btc: this.wallet.btc,
      tradeSizeBtc: this.config.tradeSizeBtc,
      feeRate: this.wallet.feeRate,
      minQtyBtc: this.config.minQtyBtc,
    });

    let trade = null;
    const info = { time: now, candleTime, forecastPrice, forecastStep, changePct };
    if (decision.signal === 'BUY') trade = this.wallet.buy(decision.qty, lastClose, info);
    else if (decision.signal === 'SELL') trade = this.wallet.sell(decision.qty, lastClose, info);

    // If the wallet refused the order, count the candle as a HOLD rather than a trade.
    const signal = decision.signal !== 'HOLD' && !trade ? 'HOLD' : decision.signal;
    this.counts[signal] += 1;
    this.lastDecision = { ...decision, signal, changePct, forecastPrice, lastClose, time: now, trade };
    return this.lastDecision;
  }
}
