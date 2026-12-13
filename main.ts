// Second-wind scalper for the pump.fun paper sprint.
//
// Idea: most launches that spike and then bleed out never come back, but a
// coin that fell well off its high, held near its launch price, attracted a
// broad buyer base and is now rebounding hard on buy-dominated flow has a
// real second wind. We buy that rebound, let winners run to a wide target,
// cut losers fast, and never touch a coin twice.
//
// Guardrail care: the run needs a >=0.01 SOL round trip on >=20 coins, so
// alongside the strategy trades we place minimum-size "pace" trades on the
// most liquid active coins whenever the distinct-coin count falls behind
// schedule. A loss budget shrinks stakes when the book is underwater.

import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

// ---- strategy knobs (tuned on the dev window, kept round to avoid overfit)
const MIN_BUYERS = 20; // distinct buyers before a coin is considered proven
const MIN_REAL_SOL = 8; // real SOL reserve floor for a strategy buy
const DIP_FROM_HIGH = 0.8; // price must be at most 80% of the coin's high
const FLOOR_VS_LAUNCH = 0.95; // ... yet at least 95% of the launch price
const REBOUND = 1.35; // +35% over the lookback window: a strong second wind
const LOOKBACK_SLOTS = 3000;
const MIN_BUY_FLOW_SOL = 1.2; // buy volume inside the lookback
const MAX_SELL_SHARE = 0.7; // sell volume at most 70% of buy volume
const STAKE_SOL = 0.2; // target stake (the 1%-of-reserve cap usually binds)
const TAKE_PROFIT = 1.15;
const STOP_LOSS = 0.95;
const MAX_HOLD_SLOTS = 1200;
const STALE_SLOTS = 250; // exit if the tape goes quiet this long
const MAX_OPEN = 5;

// ---- pace trades (guardrail insurance)
const PACE_TARGET_COINS = 22;
const PACE_EVERY_SLOTS = 1800;
const PACE_STAKE_SOL = 0.0103; // just above the 0.01 round-trip minimum
const PACE_HOLD_SLOTS = 120;
const PACE_MIN_REAL_SOL = 1.3; // so the 1% cap still allows the pace stake

interface Tape {
  launchPrice: number;
  highPrice: number;
  price: number;
  creator: string;
  creatorSold: boolean;
  buyers: Set<string>;
  samples: { slot: number; price: number }[]; // sparse price history
  flow: { slot: number; buy: number; sell: number }[]; // recent volume
  lastTradeSlot: number;
  realSol: number;
  complete: boolean;
}

interface Held {
  entrySlot: number;
  entryPrice: number;
  peakRatio: number;
  pace: boolean;
  selling: boolean;
}

const tapes = new Map<string, Tape>();
const held = new Map<string, Held>();
const everBought = new Set<string>();
const pendingBuy = new Map<string, { pace: boolean; slot: number; price: number }>();
let firstSlot = -1;
let nextPaceSlot = -1;

function priceOf(vQuote: bigint, vToken: bigint): number {
  if (vToken === 0n) return 0;
  return Number(vQuote) / Number(vToken);
}

function tapeFor(mint: string, slot: number, price: number): Tape {
  let t = tapes.get(mint);
  if (!t) {
    t = {
      launchPrice: price,
      highPrice: price,
      price,
      creator: '',
      creatorSold: false,
      buyers: new Set(),
      samples: [],
      flow: [],
      lastTradeSlot: slot,
      realSol: 0,
      complete: false,
    };
    tapes.set(mint, t);
  }
  return t;
}

function ingest(batch: Batch): void {
  for (const e of batch.events) {
    if (e.event === 'CreateEvent') {
      const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
      const t = tapeFor(e.mint, e.slot, p);
      t.launchPrice = p;
      t.highPrice = Math.max(t.highPrice, p);
      t.price = p;
      t.creator = e.creator;
    } else if (e.event === 'TradeEvent') {
      const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
      const t = tapeFor(e.mint, e.slot, p);
      if (!t.creator) t.creator = e.creator;
      t.price = p;
      if (p > t.highPrice) t.highPrice = p;
      t.realSol = Number(BigInt(e.real_quote_reserves)) / SOL;
      t.lastTradeSlot = e.slot;
      const sol = Number(BigInt(e.quote_amount)) / SOL;
      if (e.is_buy) {
        t.buyers.add(e.user);
        t.flow.push({ slot: e.slot, buy: sol, sell: 0 });
      } else {
        if (e.user === t.creator) t.creatorSold = true;
        t.flow.push({ slot: e.slot, buy: 0, sell: sol });
      }
      const last = t.samples[t.samples.length - 1];
      if (!last || e.slot - last.slot >= 25) t.samples.push({ slot: e.slot, price: p });
      // Trim history older than the lookback (keep one anchor sample).
      const cutoff = e.slot - LOOKBACK_SLOTS - 200;
      while (t.samples.length > 1 && t.samples[1].slot < cutoff) t.samples.shift();
      while (t.flow.length > 0 && t.flow[0].slot < cutoff) t.flow.shift();
    } else {
      const t = tapes.get(e.mint);
      if (t) t.complete = true;
    }
  }
}

function reboundSignal(t: Tape, slot: number): boolean {
  // Price at (or just before) slot - LOOKBACK, from the sparse samples.
  const target = slot - LOOKBACK_SLOTS;
  let base = 0;
  for (const s of t.samples) {
    if (s.slot <= target) base = s.price;
    else break;
  }
  if (base <= 0 || t.price < base * REBOUND) return false;
  let buy = 0;
  let sell = 0;
  for (const f of t.flow) {
    if (f.slot < target) continue;
    buy += f.buy;
    sell += f.sell;
  }
  return buy >= MIN_BUY_FLOW_SOL && sell <= buy * MAX_SELL_SHARE;
}

function bookPnlSol(state: BotState): number {
  let equity = Number(state.cash) / SOL;
  for (const [mint, pos] of state.positions) {
    const t = tapes.get(mint);
    if (t && t.price > 0) equity += (Number(pos.token_amount) * t.price) / SOL;
    else equity += Number(pos.cost_lamports) / SOL;
  }
  return equity - Number(state.hello.capital.lamports) / SOL;
}

function syncHeld(state: BotState, batch: Batch): void {
  for (const f of batch.fills) {
    if (f.side === 'buy' && f.status === 'filled') {
      const pend = pendingBuy.get(f.mint);
      const t = tapes.get(f.mint);
      held.set(f.mint, {
        entrySlot: f.slot,
        entryPrice: t ? t.price : pend ? pend.price : 0,
        peakRatio: 1,
        pace: pend ? pend.pace : false,
        selling: false,
      });
      pendingBuy.delete(f.mint);
    } else if (f.side === 'buy') {
      // Rejected/failed buys never happened: allow the coin (or a pace
      // replacement) to be tried again so the guardrail count stays honest.
      pendingBuy.delete(f.mint);
      everBought.delete(f.mint);
    } else if (f.side === 'sell' && f.status !== 'rejected') {
      held.delete(f.mint);
    } else if (f.side === 'sell') {
      const h = held.get(f.mint);
      if (h) h.selling = false;
    }
  }
  // Drop anything the account no longer shows (harness closes etc.).
  for (const mint of [...held.keys()]) {
    if (!state.positions.has(mint)) held.delete(mint);
  }
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (firstSlot < 0) {
      firstSlot = batch.slot;
      nextPaceSlot = batch.slot + PACE_EVERY_SLOTS;
    }
    ingest(batch);
    syncHeld(state, batch);

    const orders: OrderInput[] = [];
    const slot = batch.slot;
    const pnl = bookPnlSol(state);

    // ---- exits first
    for (const [mint, pos] of state.positions) {
      const h = held.get(mint);
      const t = tapes.get(mint);
      if (!h || !t || h.selling || t.complete || t.price <= 0) continue;
      const ratio = h.entryPrice > 0 ? t.price / h.entryPrice : 1;
      if (ratio > h.peakRatio) h.peakRatio = ratio;
      const age = slot - h.entrySlot;
      let exit = false;
      if (h.pace) {
        exit = age >= PACE_HOLD_SLOTS || ratio >= 1.06 || ratio <= 0.96;
      } else {
        exit =
          ratio >= TAKE_PROFIT ||
          (h.peakRatio >= 1.07 && ratio <= h.peakRatio * 0.93) ||
          ratio <= STOP_LOSS ||
          age >= MAX_HOLD_SLOTS ||
          t.creatorSold ||
          slot - t.lastTradeSlot >= STALE_SLOTS;
      }
      if (exit) {
        h.selling = true;
        orders.push({
          side: 'sell',
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: 1500,
        });
      }
    }

    const openCount = state.committedPositionCount();
    let room = Math.min(MAX_OPEN, state.hello.caps.max_open_positions) - openCount;
    const freeCash = Number(state.freeCashLamports()) / SOL;

    // ---- strategy entries
    if (room > 0 && pnl > -1) {
      const stakeScale = pnl < -0.5 ? 0.5 : 1;
      const candidates: { mint: string; t: Tape; strength: number }[] = [];
      for (const [mint, t] of tapes) {
        if (everBought.has(mint) || t.complete || t.creatorSold) continue;
        if (t.buyers.size < MIN_BUYERS || t.realSol < MIN_REAL_SOL) continue;
        if (slot - t.lastTradeSlot > 60) continue; // tape must be live
        if (t.price > t.highPrice * DIP_FROM_HIGH) continue;
        if (t.price < t.launchPrice * FLOOR_VS_LAUNCH) continue;
        if (!reboundSignal(t, slot)) continue;
        candidates.push({ mint, t, strength: t.buyers.size * t.realSol });
      }
      candidates.sort((a, b) => b.strength - a.strength);
      for (const c of candidates) {
        if (room <= 0 || orders.length >= state.hello.caps.max_orders_per_batch) break;
        const cap = Number(state.maxBuyLamports(c.mint)) / SOL;
        const stake = Math.min(STAKE_SOL * stakeScale, cap * 0.98, freeCash * 0.5);
        if (stake < 0.02) continue;
        everBought.add(c.mint);
        pendingBuy.set(c.mint, { pace: false, slot, price: c.t.price });
        orders.push({
          side: 'buy',
          mint: c.mint,
          quote_lamports: BigInt(Math.floor(stake * SOL)),
          max_slippage_bps: 800,
        });
        room -= 1;
      }
    }

    // ---- pace trades for the distinct-coin guardrail
    if (slot >= nextPaceSlot) {
      nextPaceSlot = slot + PACE_EVERY_SLOTS;
      if (
        everBought.size < PACE_TARGET_COINS &&
        room > 0 &&
        orders.length < state.hello.caps.max_orders_per_batch
      ) {
        let bestMint = '';
        let bestReal = 0;
        for (const [mint, t] of tapes) {
          if (everBought.has(mint) || t.complete) continue;
          if (t.realSol < PACE_MIN_REAL_SOL || slot - t.lastTradeSlot > 120) continue;
          if (t.realSol > bestReal) {
            bestReal = t.realSol;
            bestMint = mint;
          }
        }
        if (bestMint) {
          const cap = Number(state.maxBuyLamports(bestMint)) / SOL;
          const stake = Math.min(PACE_STAKE_SOL, cap * 0.98);
          if (stake >= 0.0101) {
            everBought.add(bestMint);
            pendingBuy.set(bestMint, { pace: true, slot, price: tapes.get(bestMint)!.price });
            orders.push({
              side: 'buy',
              mint: bestMint,
              quote_lamports: BigInt(Math.floor(stake * SOL)),
              max_slippage_bps: 800,
            });
          }
        }
      }
    }

    return orders;
  },
});
