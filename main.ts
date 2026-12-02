// Long-only momentum rotation across the four xStocks. Every 60 bars the three
// symbols with the best 300-bar return are held at equal weight; a symbol outside
// that set is sold, and the ones inside are trimmed or topped up to their weight.
// Sells go out one reply before the buys, because a reply's sell proceeds only
// land at the next bar's open and never fund a buy of the same reply.
import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 300; // 5 hours of 1-minute bars: slow enough to ride a trend, not the noise
const REBALANCE = 60; // hourly review; faster churns fees the dev window never repaid
const TOP_N = 3; // three of four names: a 50/50 pair paid more in turnover than it caught
const MAX_SLIP_BPS = 10_000;

// Closes per symbol, one entry per batch, so index == seq and seq - LOOKBACK lines up.
const closes = new Map<string, bigint[]>();
let symbols: string[] = [];
// Targets whose buys wait for the sells of the previous reply to settle.
let pendingTargets: string[] | null = null;
// qty = value * 10^(qty_scale + price_scale) / (price * 10^quote_scale), precomputed per symbol.
const qtyMul = new Map<string, bigint>();
const qtyDiv = new Map<string, bigint>();

// a's LOOKBACK return beats b's iff a.seq * b.seq-300 > b.seq * a.seq-300: exact, no division.
function better(a: string, b: string, seq: number): boolean {
  const ca = closes.get(a)!;
  const cb = closes.get(b)!;
  return ca[seq] * cb[seq - LOOKBACK] > cb[seq] * ca[seq - LOOKBACK];
}

function targets(state: BarsState): string[] {
  const seq = state.seq;
  const up = symbols.filter((s) => {
    const c = closes.get(s)!;
    return c[seq] > c[seq - LOOKBACK]; // momentum only: nothing that fell over the window
  });
  up.sort((a, b) => (better(a, b, seq) ? -1 : better(b, a, seq) ? 1 : 0));
  return up.slice(0, TOP_N);
}

// Equal weight, but never above the cap: 10_000 / TOP_N would breach it if TOP_N fell to 1.
function targetBps(state: BarsState): bigint {
  const even = Math.floor(10_000 / TOP_N);
  return BigInt(Math.min(state.hello.caps.max_weight_bps, even));
}

function targetValue(state: BarsState): bigint {
  return (targetBps(state) * state.equity) / 10_000n;
}

function qtyFor(state: BarsState, s: string, value: bigint, price: bigint): bigint {
  return (value * qtyMul.get(s)!) / (price * qtyDiv.get(s)!);
}

// Buy each target up to its weight, largest first claim on the cash actually held.
function buyOrders(state: BarsState, pick: string[], value: bigint): OrderInput[] {
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  let cash = state.cash;
  const orders: OrderInput[] = [];
  for (const s of pick) {
    const held = state.positions.get(s)?.qty ?? 0n;
    let need = value - state.value(s, held);
    if (need > cash) need = cash;
    if (need < minNotional) continue; // the market would reject it below_min_notional
    cash -= need;
    orders.push({ side: 'buy', symbol: s, notional_quote_units: need, max_slippage_bps: MAX_SLIP_BPS });
  }
  return orders;
}

await runBars({
  onHello(state: BarsState) {
    symbols = state.hello.symbols.map((s) => s.symbol);
    for (const s of symbols) {
      closes.set(s, []);
      const h = state.symbols.get(s)!;
      qtyMul.set(s, 10n ** BigInt(h.qty_scale + h.price_scale));
      qtyDiv.set(s, 10n ** BigInt(state.hello.capital.quote_scale));
    }
  },
  onBatch(state: BarsState): OrderInput[] {
    // One close per batch keeps index == seq; a missing bar carries the last price forward.
    for (const s of symbols) {
      const arr = closes.get(s)!;
      const c = state.close(s);
      arr.push(c ?? (arr.length > 0 ? arr[arr.length - 1]! : 0n));
    }
    if (state.warmingUp) return [];

    const value = targetValue(state);
    const orders: OrderInput[] = [];
    if (pendingTargets !== null) {
      // The previous reply's sells filled at this bar's open, so state.cash is real now.
      orders.push(...buyOrders(state, pendingTargets, value));
      pendingTargets = null;
    }

    if (state.seq >= LOOKBACK && state.seq % REBALANCE === 0) {
      const pick = targets(state);
      const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
      let sold = false;
      for (const [s, p] of state.positions) {
        const price = state.close(s);
        if (price === null) continue;
        // Trim to the weight, or to zero when the symbol left the target set.
        const keep = pick.includes(s) ? qtyFor(state, s, value, price) : 0n;
        if (p.qty <= keep) continue;
        const qty = p.qty - keep;
        if (state.value(s, qty, price) < minNotional) continue; // dust: not worth a fee
        orders.push({ side: 'sell', symbol: s, qty, max_slippage_bps: MAX_SLIP_BPS });
        sold = true;
      }
      // Sell-first: when sells are sent the buys wait for the cash they raise.
      if (sold) pendingTargets = pick;
      else orders.push(...buyOrders(state, pick, value));
    }

    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
