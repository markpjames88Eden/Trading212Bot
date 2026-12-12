/** One evaluation cycle: read the index, pick matching rules, size and place orders. */
import { describeRule, ruleMatches, type Config, type Rule } from "./config.js";
import { fetchFearGreed, type FearGreed } from "./fng.js";
import type { Logger } from "./logger.js";
import type { State } from "./state.js";
import { Trading212Error, type AccountSummary, type Position, type Trading212Client } from "./trading212.js";

export type OrderPlan =
  | { kind: "order"; quantity: number; estValue?: number; notes: string[] }
  | { kind: "skip"; reason: string };

/** Price per unit in the account currency, if it can be worked out from a held position. */
export function accountPrice(position: Position | undefined, accountCurrency: string): number | undefined {
  if (!position || position.quantity <= 0) return undefined;
  if (position.walletImpact && position.walletImpact.currentValue > 0) return position.walletImpact.currentValue / position.quantity;
  if (position.instrument.currency === accountCurrency) return position.currentPrice;
  return undefined;
}

export function floorTo(x: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.floor(x * f + 1e-9) / f;
}

/**
 * Works out the order size for a rule, applying the safety limits. Pure function.
 * The Trading 212 API has no quote endpoint and no orders-by-value, so prices come
 * from the existing position when there is one.
 */
export function planOrder(rule: Rule, config: Config, position: Position | undefined, summary: AccountSummary): OrderPlan {
  const { limits, quantityDecimals } = config;
  const price = accountPrice(position, summary.currency);
  const notes: string[] = [];

  if (rule.action === "sell") {
    const available = position?.quantityAvailableForTrading ?? 0;
    if (available <= 0) return { kind: "skip", reason: "no position available to sell" };
    let qty = rule.quantity ?? (available * (rule.percentOfPosition ?? 0)) / 100;
    if (qty > available) {
      notes.push(`capped to available ${available}`);
      qty = available;
    }
    qty = floorTo(qty, quantityDecimals);
    if (qty <= 0) return { kind: "skip", reason: `sell quantity rounds to 0 at ${quantityDecimals} decimals` };
    return { kind: "order", quantity: qty, estValue: price === undefined ? undefined : qty * price, notes };
  }

  // ---- buy
  if (price === undefined) {
    if (rule.quantity === undefined)
      return { kind: "skip", reason: "buy by amount needs a price, and there is no position to take one from: use quantity for the first buy" };
    const hasValueLimits = limits.maxOrderValue !== undefined || limits.maxPositionValue !== undefined || limits.minCashReserve > 0;
    if (hasValueLimits && !limits.allowUnpricedFirstBuy)
      return { kind: "skip", reason: "price unknown (no position held), so value limits cannot be checked: set limits.allow_unpriced_first_buy: true to allow this first buy" };
    const qty = floorTo(rule.quantity, quantityDecimals);
    if (qty <= 0) return { kind: "skip", reason: `buy quantity rounds to 0 at ${quantityDecimals} decimals` };
    return { kind: "order", quantity: qty, notes: ["price unknown: value limits not applied"] };
  }

  let qty = rule.quantity ?? (rule.amount ?? 0) / price;

  if (limits.maxOrderValue !== undefined && qty * price > limits.maxOrderValue) {
    qty = limits.maxOrderValue / price;
    notes.push(`capped by max_order_value ${limits.maxOrderValue}`);
  }

  const spendable = summary.cash.availableToTrade - limits.minCashReserve;
  if (spendable <= 0) return { kind: "skip", reason: `cash ${summary.cash.availableToTrade} is at or below min_cash_reserve ${limits.minCashReserve}` };
  if (qty * price > spendable) {
    qty = spendable / price;
    notes.push(`capped by cash (keeping reserve ${limits.minCashReserve})`);
  }

  if (limits.maxPositionValue !== undefined) {
    const held = position?.walletImpact?.currentValue ?? (position ? position.quantity * price : 0);
    const room = limits.maxPositionValue - held;
    if (room <= 0) return { kind: "skip", reason: `position value ${held.toFixed(2)} already at max_position_value ${limits.maxPositionValue}` };
    if (qty * price > room) {
      qty = room / price;
      notes.push(`capped by max_position_value ${limits.maxPositionValue}`);
    }
  }

  qty = floorTo(qty, quantityDecimals);
  if (qty <= 0) return { kind: "skip", reason: `buy quantity rounds to 0 at ${quantityDecimals} decimals` };
  return { kind: "order", quantity: qty, estValue: qty * price, notes };
}

export async function runCycle(config: Config, client: Trading212Client, state: State, log: Logger): Promise<void> {
  const mode = `${config.environment}${config.dryRun ? " (dry run)" : ""}`;
  const fng = await fetchFearGreed();
  log.info(`Fear & Greed: ${fng.value} (${fng.classification}), mode: ${mode}, ticker: ${config.ticker}`);

  const due: Rule[] = [];
  for (const rule of config.rules) {
    if (!ruleMatches(rule, fng)) continue;
    const since = state.hoursSinceLast(rule.name, config.environment, config.dryRun);
    if (since !== undefined && since < rule.cooldownHours) {
      log.info(`Rule '${rule.name}' matches but is cooling down (${since.toFixed(1)}h of ${rule.cooldownHours}h)`);
      continue;
    }
    due.push(rule);
    if (config.firstMatchOnly) break;
  }
  if (!due.length) {
    log.info("No rule to act on this cycle");
    return;
  }

  for (const rule of due) {
    await executeRule(rule, fng, config, client, state, log);
  }
}

async function executeRule(rule: Rule, fng: FearGreed, config: Config, client: Trading212Client, state: State, log: Logger) {
  log.info(`Rule '${rule.name}' triggered (${describeRule(rule)}): ${rule.action}`);
  const [position, summary] = await Promise.all([client.position(config.ticker), client.accountSummary()]);
  const plan = planOrder(rule, config, position, summary);
  if (plan.kind === "skip") {
    log.warn(`Rule '${rule.name}' skipped: ${plan.reason}`);
    return;
  }

  const signed = rule.action === "buy" ? plan.quantity : -plan.quantity;
  const est = plan.estValue === undefined ? "unknown" : `${plan.estValue.toFixed(2)} ${summary.currency}`;
  const notes = plan.notes.join("; ");
  const base = { rule: rule.name, action: rule.action, fngValue: fng.value, fngClass: fng.classification, ticker: config.ticker, quantity: plan.quantity, estValue: est, note: notes };

  if (config.dryRun) {
    log.info(`[DRY RUN] Would place market ${rule.action} of ${plan.quantity} ${config.ticker} (est. ${est})${notes ? ` [${notes}]` : ""}`);
    state.record(config.environment, true, { ...base, orderId: "", status: "DRY_RUN" });
    return;
  }

  try {
    const order = await client.placeMarketOrder(config.ticker, signed);
    log.info(`Placed market ${rule.action} of ${plan.quantity} ${config.ticker}: order ${order.id}, status ${order.status}`);
    state.record(config.environment, false, { ...base, orderId: String(order.id), status: order.status });
  } catch (e) {
    // A clear rejection (4xx) did not create an order, so it may be retried next
    // cycle. A timeout, 5xx or network error might have created one, so start the
    // cooldown to avoid a duplicate order.
    const status = e instanceof Trading212Error ? e.status : undefined;
    const ambiguous = status === undefined || status === 408 || status >= 500;
    log.error(`Order for rule '${rule.name}' failed: ${(e as Error).message}${ambiguous ? " (outcome uncertain: check Trading 212; cooldown started)" : ""}`);
    state.record(config.environment, false, { ...base, orderId: "", status: ambiguous ? "UNCERTAIN" : "REJECTED", note: `${notes} ${(e as Error).message}`.trim() }, ambiguous);
  }
}
