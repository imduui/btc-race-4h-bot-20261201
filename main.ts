// BTC 4h scalp race bot — core + satellite scalper.
//
// Strategy, built from the dev window's own behaviour (1-minute cbBTC bars):
//  - A $875 CORE position is bought on the first tradable batch and held to
//    the end of the window. The dev window trends up overall, so staying
//    long captures the drift while the satellite does the frequent trading.
//  - A $125 SATELLITE sleeve trades in and out on top of the core. It buys
//    when the market dips (5-minute return below -12 bps while the 60-minute
//    return is negative: sharp drops on this data bounce back over the next
//    10-20 bars) or, if it has sat flat for 6 bars, on patience alone, so
//    the bot keeps making trades even in a rally with no dips. It sells at
//    +35 bps take-profit, -30 bps stop-loss, or after holding 12 bars, and
//    a trailing exit sells once it is up 20 bps and gives back 12 bps from
//    its peak, so winners are not ridden back down to the stop.
//  - Every buy is at least $100 and every partial sell stays well above the
//    $100 minimum notional, so no order is ever rejected for size. Buys are
//    sized from cash on hand, never more than the cash held.
//  - The bot speaks agent-fun/bars-replay/v1: it reads one hello, then one
//    batch per bar, and answers every batch with exactly one reply echoing
//    its seq. Orders decided on a batch fill at the next bar's open.
//  - Fully deterministic: no clock, no environment, no randomness; every
//    decision comes from the bars and fills the harness sent.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// Amounts in micro-USDC (quote units, 6 decimals).
const CORE_NOTIONAL = 875_000_000n; // $875 core position
const SAT_NOTIONAL = 125_000_000n; // $125 satellite sleeve
const MIN_NOTIONAL = 100_000_000n; // $100 exchange minimum
const MAX_SLIPPAGE_BPS = 300;

// Satellite trade rules (all in basis points of price).
const TAKE_PROFIT_BPS = 35;
const STOP_LOSS_BPS = 30;
const MAX_HOLD_BARS = 12;
const PATIENCE_BARS = 6;
const DIP_SHORT_BARS = 5;
const DIP_SHORT_BPS = 12;
const DIP_LONG_BARS = 60;
// Trailing exit: once the satellite is up at least this far, sell if it
// gives back this much from its peak since entry, so winners are protected
// instead of riding all the way back down to the stop.
const TRAIL_ARM_BPS = 20;
const TRAIL_GIVEBACK_BPS = 12;

function retBps(closes: number[], barsBack: number): number | null {
  const n = closes.length;
  if (n <= barsBack) return null;
  const now = closes[n - 1];
  const then = closes[n - 1 - barsBack];
  if (then <= 0) return null;
  return (now / then - 1) * 10000;
}

// --- tracked position (module state, reset only by a fresh process) ---
let closes: number[] = [];
let coreQty = 0n;
let satQty = 0n;
let satEntry: bigint | null = null;
let satHeld = 0;
let satPeakBps = -1000000;
let flatBars = 0;
let pendingCore: string | null = null;
let pendingSatBuy: string | null = null;
let pendingSatSell: string | null = null;
let orderNo = 0;

function nextId(): string {
  orderNo += 1;
  return `o${orderNo}`;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // --- fold this batch's fills into our tracked position ---
    // (fills arrive one batch after the orders that caused them)
    for (const fill of batch.fills) {
      if (fill.client_id === pendingCore) {
        if (fill.status === 'filled') coreQty = BigInt(fill.qty);
        pendingCore = null;
      } else if (fill.client_id === pendingSatBuy) {
        if (fill.status === 'filled') {
          satQty = BigInt(fill.qty);
          satEntry = BigInt(fill.price);
          satHeld = 0;
          satPeakBps = -1000000;
        }
        pendingSatBuy = null;
      } else if (fill.client_id === pendingSatSell) {
        if (fill.status === 'filled') {
          satQty = 0n;
          satEntry = null;
          flatBars = 0;
        }
        pendingSatSell = null;
      }
    }

    // --- record the bar's close for the dip / trend signals ---
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar !== undefined) closes.push(Number(bar.c));

    // Warm-up batches cannot trade; just build history.
    if (state.warmingUp) return [];

    const orders: OrderInput[] = [];

    // --- core: buy once, on the first tradable batch, hold to the end ---
    if (coreQty === 0n && pendingCore === null) {
      const spend = CORE_NOTIONAL < state.cash ? CORE_NOTIONAL : state.cash;
      if (spend >= MIN_NOTIONAL) {
        const id = nextId();
        pendingCore = id;
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
        return orders;
      }
      return orders;
    }

    // --- satellite exit: take profit, stop loss, trailing give-back, or max hold ---
    if (satQty > 0n && pendingSatSell === null && satEntry !== null) {
      satHeld += 1;
      const close = state.close(SYMBOL);
      if (close !== null) {
        const pnlBps = (Number(close) / Number(satEntry) - 1) * 10000;
        if (pnlBps > satPeakBps) satPeakBps = pnlBps;
        const timeExit = satHeld >= MAX_HOLD_BARS;
        const trailExit = satPeakBps >= TRAIL_ARM_BPS && pnlBps <= satPeakBps - TRAIL_GIVEBACK_BPS;
        if (pnlBps >= TAKE_PROFIT_BPS || pnlBps <= -STOP_LOSS_BPS || timeExit || trailExit) {
          // A partial sell must stay above the $100 minimum notional.
          const value = state.value(SYMBOL, satQty, close);
          if (value >= MIN_NOTIONAL) {
            const id = nextId();
            pendingSatSell = id;
            orders.push({ side: 'sell', symbol: SYMBOL, qty: satQty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
            return orders;
          }
          // Value slipped under the minimum: keep holding until it recovers.
        }
      }
      return orders;
    }

    // --- satellite entry: dip signal, or patience after flat bars ---
    if (satQty === 0n && pendingSatBuy === null && pendingSatSell === null) {
      flatBars += 1;
      const rShort = retBps(closes, DIP_SHORT_BARS);
      const rLong = retBps(closes, DIP_LONG_BARS);
      const dip = rShort !== null && rShort < -DIP_SHORT_BPS && rLong !== null && rLong < 0;
      const patience = flatBars >= PATIENCE_BARS;
      if (dip || patience) {
        const spend = SAT_NOTIONAL < state.cash ? SAT_NOTIONAL : state.cash;
        if (spend >= MIN_NOTIONAL) {
          const id = nextId();
          pendingSatBuy = id;
          flatBars = 0;
          orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
        }
      }
    }

    return orders;
  },
});
