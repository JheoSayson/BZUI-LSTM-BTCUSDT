// Unit tests for the dummy account and the BUY / SELL / HOLD logic. Run with: npm test  (Node 18+)
import test from 'node:test';
import assert from 'node:assert/strict';
import { VirtualWallet } from '../wallet.js';
import { TradingBot, decideSignal, expectedChangePct, DEFAULT_CONFIG } from '../trading-bot.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not within ${eps} of ${b}`);

test('wallet starts with 10,000 USDT and 0 BTC, holding cash', () => {
  const w = new VirtualWallet();
  assert.equal(w.usdt, 10000);
  assert.equal(w.btc, 0);
  assert.equal(w.position, 'CASH');
  assert.equal(w.equity, 10000);
  assert.equal(w.pnl, 0);
});

test('buy moves USDT into BTC and equity/PnL follow the mark price', () => {
  const w = new VirtualWallet();
  const t = w.buy(0.01, 50000, { changePct: 0.1 });
  assert.equal(t.side, 'BUY');
  near(w.usdt, 9500);
  near(w.btc, 0.01);
  assert.equal(w.position, 'BTC');
  near(w.equity, 10000); // valued at the execution price, nothing gained yet
  w.markToMarket(51000);
  near(w.equity, 10010);
  near(w.pnl, 10);
  near(w.pnlPct, 0.1);
});

test('wallet refuses to overspend USDT or oversell BTC', () => {
  const w = new VirtualWallet();
  assert.equal(w.buy(1, 50000), null); // would cost 50,000 USDT
  assert.equal(w.sell(0.01, 50000), null); // no BTC held
  assert.equal(w.usdt, 10000);
  assert.equal(w.btc, 0);
  assert.equal(w.history.length, 0);
});

test('a buy then sell at the same price returns to the starting equity (no fees)', () => {
  const w = new VirtualWallet();
  w.buy(0.01, 50000);
  w.sell(0.01, 50000);
  near(w.usdt, 10000);
  assert.equal(w.btc, 0);
  near(w.pnl, 0);
});

test('fees are deducted from the order', () => {
  const w = new VirtualWallet({ feeRate: 0.001 });
  const t = w.buy(0.01, 50000);
  near(t.fee, 0.5);
  near(w.usdt, 10000 - 500 - 0.5);
});

test('reset restores the starting balances and clears history', () => {
  const w = new VirtualWallet();
  w.buy(0.01, 50000);
  w.reset();
  assert.equal(w.usdt, 10000);
  assert.equal(w.btc, 0);
  assert.equal(w.history.length, 0);
  assert.equal(w.pnl, 0);
});

const base = { thresholdPct: 0.05, price: 50000, usdt: 10000, btc: 0, tradeSizeBtc: 0.01, minQtyBtc: 0.00001 };

test('decideSignal: BUY above +threshold, SELL below -threshold, HOLD inside', () => {
  assert.equal(decideSignal({ ...base, changePct: 0.06 }).signal, 'BUY');
  assert.equal(decideSignal({ ...base, changePct: -0.06, btc: 0.02 }).signal, 'SELL');
  assert.equal(decideSignal({ ...base, changePct: 0.05 }).signal, 'HOLD'); // exactly at the threshold does not exceed it
  assert.equal(decideSignal({ ...base, changePct: -0.03, btc: 0.02 }).signal, 'HOLD');
});

test('decideSignal: SELL needs BTC held, BUY needs USDT, quantity shrinks to what is available', () => {
  assert.equal(decideSignal({ ...base, changePct: -0.2, btc: 0 }).signal, 'HOLD');
  assert.equal(decideSignal({ ...base, changePct: 0.2, usdt: 0 }).signal, 'HOLD');
  const partialSell = decideSignal({ ...base, changePct: -0.2, btc: 0.004 });
  assert.equal(partialSell.signal, 'SELL');
  near(partialSell.qty, 0.004);
  const partialBuy = decideSignal({ ...base, changePct: 0.2, usdt: 250 });
  assert.equal(partialBuy.signal, 'BUY');
  near(partialBuy.qty, 0.005);
  assert.equal(decideSignal({ ...base, changePct: NaN }).signal, 'HOLD');
});

test('expectedChangePct compares the forecast with the latest close', () => {
  near(expectedChangePct(50025, 50000), 0.05);
  near(expectedChangePct(49950, 50000), -0.1);
});

test('bot only trades while running, once per closed candle', () => {
  const bot = new TradingBot();
  const tick = (key, forecastPrice) => bot.onTick({ key, candleTime: 1, lastClose: 50000, forecastPrice, forecastStep: 20 });

  assert.equal(tick('1s:1', 50100), null); // stopped: no decision, but equity is still marked
  assert.equal(bot.wallet.history.length, 0);

  bot.start();
  const first = tick('1s:1', 50100); // +0.2 %
  assert.equal(first.signal, 'BUY');
  assert.equal(tick('1s:1', 50100), null); // same candle again: ignored
  assert.equal(bot.wallet.history.length, 1);

  const second = tick('1s:2', 49900); // -0.2 %
  assert.equal(second.signal, 'SELL');
  assert.equal(tick('1s:3', 50001).signal, 'HOLD'); // +0.002 %

  assert.deepEqual(bot.counts, { BUY: 1, SELL: 1, HOLD: 1 });
  const [buy, sell] = bot.wallet.history;
  assert.equal(buy.price, 50000);
  near(buy.qty, DEFAULT_CONFIG.tradeSizeBtc);
  near(buy.changePct, 0.2);
  near(buy.usdtAfter, 9500);
  near(sell.usdtAfter, 10000);
  assert.equal(sell.btcAfter, 0);
});

test('bot reset stops the bot and restores the account', () => {
  const bot = new TradingBot();
  bot.start();
  bot.onTick({ key: 'a', lastClose: 50000, forecastPrice: 50100 });
  assert.equal(bot.wallet.history.length, 1);
  bot.reset();
  assert.equal(bot.running, false);
  assert.equal(bot.wallet.usdt, 10000);
  assert.equal(bot.wallet.history.length, 0);
  assert.deepEqual(bot.counts, { BUY: 0, SELL: 0, HOLD: 0 });
  assert.equal(bot.lastDecision, null);
});
