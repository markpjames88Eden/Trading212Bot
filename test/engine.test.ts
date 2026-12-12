import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigError, parseConfig, ruleMatches, type Config } from "../src/config.js";
import { floorTo, planOrder } from "../src/engine.js";
import type { AccountSummary, Position } from "../src/trading212.js";

const baseRaw = {
  account: { environment: "demo", dry_run: true },
  instrument: { ticker: "BTCE_EQ", quantity_decimals: 2 },
  limits: { max_order_value: 100, min_cash_reserve: 50, max_position_value: 1000 },
  rules: [
    { name: "buy fear", action: "buy", fng_max: 25, amount: 80 },
    { name: "sell greed", action: "sell", fng_min: 75, percent_of_position: 50 },
  ],
};

const cfg = (over: object = {}): Config => parseConfig({ ...baseRaw, ...over });
const summary = (cash: number): AccountSummary => ({ id: 1, currency: "GBP", totalValue: cash, cash: { availableToTrade: cash, inPies: 0, reservedForOrders: 0 } });
const position = (qty: number, valueGbp: number): Position => ({
  instrument: { ticker: "BTCE_EQ", name: "BTC ETP", isin: "X", currency: "EUR" },
  quantity: qty,
  quantityAvailableForTrading: qty,
  quantityInPies: 0,
  averagePricePaid: 1,
  currentPrice: 999, // instrument currency: must not be used for GBP sizing
  walletImpact: { currency: "GBP", currentValue: valueGbp, totalCost: valueGbp, unrealizedProfitLoss: 0 },
});

test("rule matching uses inclusive bounds and classification", () => {
  const [buy, sell] = cfg().rules;
  assert.ok(ruleMatches(buy!, { value: 25, classification: "Fear", timestamp: 0 }));
  assert.ok(!ruleMatches(buy!, { value: 26, classification: "Fear", timestamp: 0 }));
  assert.ok(ruleMatches(sell!, { value: 75, classification: "Greed", timestamp: 0 }));
  const c = cfg({ rules: [{ action: "buy", classification: "Extreme Fear", quantity: 1 }] });
  assert.ok(ruleMatches(c.rules[0]!, { value: 5, classification: "Extreme Fear", timestamp: 0 }));
  assert.ok(!ruleMatches(c.rules[0]!, { value: 5, classification: "Fear", timestamp: 0 }));
});

test("config validation rejects bad rules", () => {
  assert.throws(() => cfg({ rules: [{ action: "buy", amount: 1, quantity: 1 }] }), ConfigError);
  assert.throws(() => cfg({ rules: [{ action: "buy", percent_of_position: 10 }] }), ConfigError);
  assert.throws(() => cfg({ rules: [{ action: "sell", amount: 10 }] }), ConfigError);
  assert.throws(() => cfg({ rules: [{ action: "hold", amount: 10 }] }), ConfigError);
  assert.throws(() => cfg({ instrument: {} }), ConfigError);
  assert.throws(() => cfg({ account: { environment: "paper" } }), ConfigError);
  assert.equal(cfg().dryRun, true);
});

test("buy by amount uses account-currency price from walletImpact", () => {
  // 10 units worth 200 GBP -> 20 GBP each; 80 GBP buys 4.
  const plan = planOrder(cfg().rules[0]!, cfg(), position(10, 200), summary(1000));
  assert.deepEqual(plan, { kind: "order", quantity: 4, estValue: 80, notes: [] });
});

test("buy is capped by max_order_value, cash reserve and max_position_value", () => {
  const big = cfg({ rules: [{ name: "b", action: "buy", amount: 500 }] });
  let plan = planOrder(big.rules[0]!, big, position(10, 200), summary(1000));
  assert.equal(plan.kind === "order" && plan.quantity, 5); // max_order_value 100 / 20

  plan = planOrder(big.rules[0]!, big, position(10, 200), summary(110));
  assert.equal(plan.kind === "order" && plan.quantity, 3); // (110 - 50 reserve) / 20

  plan = planOrder(big.rules[0]!, big, position(48, 960), summary(1000));
  assert.equal(plan.kind === "order" && plan.quantity, 2); // room 40 / 20

  plan = planOrder(big.rules[0]!, big, position(50, 1000), summary(1000));
  assert.equal(plan.kind, "skip");

  plan = planOrder(big.rules[0]!, big, position(10, 200), summary(40));
  assert.equal(plan.kind, "skip");
});

test("buy without a position needs quantity and, with limits, explicit permission", () => {
  const c = cfg();
  assert.equal(planOrder(c.rules[0]!, c, undefined, summary(1000)).kind, "skip");
  const q = cfg({ rules: [{ action: "buy", quantity: 1.239 }] });
  assert.equal(planOrder(q.rules[0]!, q, undefined, summary(1000)).kind, "skip");
  const allowed = cfg({ rules: [{ action: "buy", quantity: 1.239 }], limits: { ...baseRaw.limits, allow_unpriced_first_buy: true } });
  const plan = planOrder(allowed.rules[0]!, allowed, undefined, summary(1000));
  assert.equal(plan.kind === "order" && plan.quantity, 1.23);
});

test("sell uses percent of available quantity and never oversells", () => {
  const c = cfg();
  const plan = planOrder(c.rules[1]!, c, position(3, 60), summary(0));
  assert.equal(plan.kind === "order" && plan.quantity, 1.5);
  assert.equal(planOrder(c.rules[1]!, c, undefined, summary(0)).kind, "skip");
  const q = cfg({ rules: [{ action: "sell", quantity: 10 }] });
  const capped = planOrder(q.rules[0]!, q, position(3, 60), summary(0));
  assert.equal(capped.kind === "order" && capped.quantity, 3);
});

test("floorTo rounds down", () => {
  assert.equal(floorTo(1.239, 2), 1.23);
  assert.equal(floorTo(0.3 * 3, 1), 0.9);
  assert.equal(floorTo(5.9, 0), 5);
});
