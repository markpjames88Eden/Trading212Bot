/** Loads and validates the instructions file (YAML). */
import { readFileSync, existsSync } from "node:fs";
import { parse } from "yaml";
import type { FearGreed } from "./fng.js";
import type { Environment } from "./trading212.js";

export class ConfigError extends Error {}

export interface Rule {
  name: string;
  action: "buy" | "sell";
  fngMin?: number;
  fngMax?: number;
  /** Lower-cased classifications, e.g. ["extreme fear"]. Empty = any. */
  classifications: string[];
  /** Buy: value in account currency. */
  amount?: number;
  /** Buy/sell: number of shares/units. */
  quantity?: number;
  /** Sell: percentage of the holding. */
  percentOfPosition?: number;
  cooldownHours: number;
}

export interface Limits {
  maxOrderValue?: number;
  minCashReserve: number;
  maxPositionValue?: number;
  allowUnpricedFirstBuy: boolean;
}

export interface Config {
  environment: Environment;
  dryRun: boolean;
  ticker: string;
  quantityDecimals: number;
  intervalMinutes: number;
  firstMatchOnly: boolean;
  limits: Limits;
  rules: Rule[];
}

export function ruleMatches(rule: Rule, fng: FearGreed): boolean {
  if (rule.fngMin !== undefined && fng.value < rule.fngMin) return false;
  if (rule.fngMax !== undefined && fng.value > rule.fngMax) return false;
  if (rule.classifications.length && !rule.classifications.includes(fng.classification.toLowerCase())) return false;
  return true;
}

export function describeRule(rule: Rule): string {
  const parts: string[] = [];
  if (rule.fngMin !== undefined) parts.push(`FNG >= ${rule.fngMin}`);
  if (rule.fngMax !== undefined) parts.push(`FNG <= ${rule.fngMax}`);
  if (rule.classifications.length) parts.push(`classification in ${rule.classifications.join("/")}`);
  return parts.join(" and ") || "always";
}

export function loadConfig(path: string): Config {
  if (!existsSync(path)) throw new ConfigError(`Instructions file not found: ${path}`);
  let raw: any;
  try {
    raw = parse(readFileSync(path, "utf8")) ?? {};
  } catch (e) {
    throw new ConfigError(`${path}: invalid YAML: ${(e as Error).message}`);
  }
  return parseConfig(raw);
}

export function parseConfig(raw: any): Config {
  const account = raw.account ?? {};
  const instrument = raw.instrument ?? {};
  const schedule = raw.schedule ?? {};
  const limits = raw.limits ?? {};

  const environment = String(account.environment ?? "demo").toLowerCase() as Environment;
  if (environment !== "demo" && environment !== "live") throw new ConfigError("account.environment must be 'demo' or 'live'");

  const ticker = instrument.ticker;
  if (!ticker) throw new ConfigError("instrument.ticker is required (find one with: npm run instruments -- <search>)");

  const intervalMinutes = num(schedule.interval_minutes, "schedule.interval_minutes") ?? 60;
  if (intervalMinutes < 1) throw new ConfigError("schedule.interval_minutes must be at least 1");

  const rulesRaw: any[] = Array.isArray(raw.rules) ? raw.rules : [];
  if (!rulesRaw.length) throw new ConfigError("At least one entry under 'rules' is required");

  return {
    environment,
    dryRun: bool(account.dry_run, "account.dry_run") ?? true,
    ticker: String(ticker),
    quantityDecimals: num(instrument.quantity_decimals, "instrument.quantity_decimals") ?? 4,
    intervalMinutes,
    firstMatchOnly: bool(raw.first_match_only, "first_match_only") ?? true,
    limits: {
      maxOrderValue: num(limits.max_order_value, "limits.max_order_value"),
      minCashReserve: num(limits.min_cash_reserve, "limits.min_cash_reserve") ?? 0,
      maxPositionValue: num(limits.max_position_value, "limits.max_position_value"),
      allowUnpricedFirstBuy: bool(limits.allow_unpriced_first_buy, "limits.allow_unpriced_first_buy") ?? false,
    },
    rules: rulesRaw.map((r, i) => parseRule(r ?? {}, i + 1)),
  };
}

function parseRule(r: any, index: number): Rule {
  const name = String(r.name ?? `rule ${index}`);
  const action = String(r.action ?? "").toLowerCase() as Rule["action"];
  if (action !== "buy" && action !== "sell") throw new ConfigError(`Rule '${name}': action must be 'buy' or 'sell'`);

  const cls = r.classification === undefined ? [] : Array.isArray(r.classification) ? r.classification : [r.classification];
  const rule: Rule = {
    name,
    action,
    fngMin: num(r.fng_min, `${name}.fng_min`),
    fngMax: num(r.fng_max, `${name}.fng_max`),
    classifications: cls.map((c: unknown) => String(c).toLowerCase()),
    amount: num(r.amount, `${name}.amount`),
    quantity: num(r.quantity, `${name}.quantity`),
    percentOfPosition: num(r.percent_of_position, `${name}.percent_of_position`),
    cooldownHours: num(r.cooldown_hours, `${name}.cooldown_hours`) ?? 24,
  };

  const sizing = [rule.amount, rule.quantity, rule.percentOfPosition].filter((x) => x !== undefined);
  if (sizing.length !== 1) throw new ConfigError(`Rule '${name}': set exactly one of amount, quantity, percent_of_position`);
  if (action === "buy" && rule.percentOfPosition !== undefined)
    throw new ConfigError(`Rule '${name}': buy rules use amount or quantity, not percent_of_position`);
  if (action === "sell" && rule.amount !== undefined)
    throw new ConfigError(`Rule '${name}': sell rules use quantity or percent_of_position, not amount`);
  if (rule.percentOfPosition !== undefined && !(rule.percentOfPosition > 0 && rule.percentOfPosition <= 100))
    throw new ConfigError(`Rule '${name}': percent_of_position must be greater than 0 and at most 100`);
  if ((rule.amount ?? 1) <= 0 || (rule.quantity ?? 1) <= 0) throw new ConfigError(`Rule '${name}': amount/quantity must be positive`);
  return rule;
}

function num(v: unknown, field: string): number | undefined {
  if (v === undefined || v === null) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new ConfigError(`${field} must be a number, got ${JSON.stringify(v)}`);
  return n;
}

function bool(v: unknown, field: string): boolean | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") throw new ConfigError(`${field} must be true or false, got ${JSON.stringify(v)}`);
  return v;
}
