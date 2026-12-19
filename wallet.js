// Simulated (paper-trading) account for the lab.
// Everything lives in this JavaScript object: no exchange account, API key, testnet or real funds are involved.

const BTC_DP = 8;
const USDT_DP = 8;

export const roundTo = (value, dp) => Math.round(value * 10 ** dp) / 10 ** dp;
/** Rounds down; the tiny nudge keeps values like 0.01 * 1e8 = 999999.9999… from flooring one unit too low. */
export const floorTo = (value, dp) => Math.floor(value * 10 ** dp + 1e-6) / 10 ** dp;

export class VirtualWallet {
  /**
   * @param {object} opts
   * @param {number} [opts.initialUsdt=10000] starting virtual cash
   * @param {number} [opts.initialBtc=0]      starting virtual BTC
   * @param {number} [opts.feeRate=0]         fraction charged on each order's notional (0.001 = 0.1 %)
   */
  constructor({ initialUsdt = 10000, initialBtc = 0, feeRate = 0 } = {}) {
    this.initialUsdt = initialUsdt;
    this.initialBtc = initialBtc;
    this.feeRate = feeRate;
    this.reset();
  }

  /** Restores the starting balances and clears the trade history (for repeated test runs). */
  reset() {
    this.usdt = this.initialUsdt;
    this.btc = this.initialBtc;
    this.markPrice = null; // latest price used to value BTC
    // With no starting BTC the baseline is known now; otherwise it is fixed at the first mark price.
    this.startEquity = this.initialBtc === 0 ? this.initialUsdt : null;
    this.history = []; // in-memory trade history, oldest first
  }

  /** 'BTC' while holding BTC, 'CASH' while fully in USDT. */
  get position() {
    return this.btc >= 1e-8 ? 'BTC' : 'CASH';
  }

  /** Values the BTC balance at the latest price so equity and PnL stay live between orders. */
  markToMarket(price) {
    if (!Number.isFinite(price) || price <= 0) return;
    this.markPrice = price;
    if (this.startEquity === null) this.startEquity = this.equity;
  }

  /** Total portfolio value in USDT. */
  get equity() {
    return this.usdt + this.btc * (this.markPrice ?? 0);
  }

  /** Net profit/loss in USDT versus the starting equity. */
  get pnl() {
    return this.startEquity === null ? 0 : this.equity - this.startEquity;
  }

  get pnlPct() {
    return this.startEquity ? (this.pnl / this.startEquity) * 100 : 0;
  }

  /** Spends USDT to buy `qty` BTC at `price`. Returns the trade record, or null if it cannot be afforded. */
  buy(qty, price, info = {}) {
    qty = floorTo(qty, BTC_DP);
    if (!(qty > 0) || !(price > 0)) return null;
    const cost = qty * price;
    const fee = cost * this.feeRate;
    if (cost + fee > this.usdt + 1e-9) return null; // never spend USDT we do not have
    this.usdt = roundTo(Math.max(0, this.usdt - cost - fee), USDT_DP);
    this.btc = roundTo(this.btc + qty, BTC_DP);
    return this.#record('BUY', qty, price, fee, info);
  }

  /** Sells `qty` BTC at `price` for USDT. Returns the trade record, or null if that much BTC is not held. */
  sell(qty, price, info = {}) {
    qty = floorTo(qty, BTC_DP);
    if (!(qty > 0) || !(price > 0) || qty > this.btc + 1e-12) return null; // never sell BTC we do not have
    const proceeds = qty * price;
    const fee = proceeds * this.feeRate;
    this.usdt = roundTo(this.usdt + proceeds - fee, USDT_DP);
    this.btc = roundTo(Math.max(0, this.btc - qty), BTC_DP);
    return this.#record('SELL', qty, price, fee, info);
  }

  #record(side, qty, price, fee, info) {
    this.markToMarket(price);
    const trade = {
      id: this.history.length + 1,
      time: info.time ?? Date.now(),   // when the simulated order was executed
      candleTime: info.candleTime ?? null, // open time of the closed candle that triggered it
      side,
      price,
      qty,
      notional: qty * price,
      fee,
      forecastPrice: info.forecastPrice ?? null,
      forecastStep: info.forecastStep ?? null,
      changePct: info.changePct ?? null, // forecast change vs. the latest close, in percent
      usdtAfter: this.usdt,
      btcAfter: this.btc,
      equityAfter: this.equity,
    };
    this.history.push(trade);
    return trade;
  }
}
