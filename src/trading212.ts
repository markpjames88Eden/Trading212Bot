/** Minimal Trading 212 Public API (v0) client. */

export type Environment = "demo" | "live";

const BASE_URLS: Record<Environment, string> = {
  demo: "https://demo.trading212.com/api/v0",
  live: "https://live.trading212.com/api/v0",
};

export interface AccountSummary {
  id: number;
  currency: string;
  totalValue: number;
  cash: { availableToTrade: number; inPies: number; reservedForOrders: number };
  investments?: Record<string, number>;
}

export interface Position {
  instrument: { ticker: string; name: string; isin: string; currency: string };
  quantity: number;
  quantityAvailableForTrading: number;
  quantityInPies: number;
  averagePricePaid: number;
  /** In the instrument's currency. */
  currentPrice: number;
  /** In the account currency. */
  walletImpact?: { currency: string; currentValue: number; totalCost: number; unrealizedProfitLoss: number };
}

export interface Order {
  id: number;
  ticker: string;
  side: "BUY" | "SELL";
  type: string;
  status: string;
  quantity: number;
  filledQuantity?: number;
  filledValue?: number;
  createdAt: string;
}

export interface Instrument {
  ticker: string;
  name: string;
  shortName?: string;
  type: string;
  currencyCode: string;
  isin?: string;
}

export class Trading212Error extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

export class Trading212Client {
  private readonly auth: string;
  private readonly base: string;

  constructor(apiKey: string, apiSecret: string, readonly environment: Environment, private readonly timeoutMs = 30_000) {
    this.auth = "Basic " + Buffer.from(`${apiKey}:${apiSecret}`).toString("base64");
    this.base = BASE_URLS[environment];
  }

  private async request<T>(method: "GET" | "POST", path: string, body?: unknown, query?: Record<string, string>): Promise<T> {
    const url = this.base + path + (query ? "?" + new URLSearchParams(query).toString() : "");
    const headers: Record<string, string> = { Authorization: this.auth, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    // GETs are retried when rate limited. POSTs never are: order placement is
    // not idempotent, so a retry could create a duplicate order.
    const attempts = method === "GET" ? 3 : 1;
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      const text = await res.text();
      if (res.ok) return (text ? JSON.parse(text) : undefined) as T;
      if (res.status === 429 && attempt < attempts) {
        const waitMs = retryAfterMs(res.headers);
        console.warn(`Rate limited on ${method} ${path}, waiting ${Math.round(waitMs / 1000)}s`);
        await sleep(waitMs);
        continue;
      }
      throw new Trading212Error(`${method} ${path} -> HTTP ${res.status}: ${text}`, res.status);
    }
  }

  accountSummary(): Promise<AccountSummary> {
    return this.request("GET", "/equity/account/summary");
  }

  async positions(): Promise<Position[]> {
    return (await this.request<Position[] | undefined>("GET", "/equity/positions")) ?? [];
  }

  async position(ticker: string): Promise<Position | undefined> {
    const result = await this.request<Position[] | Position | undefined>("GET", "/equity/positions", undefined, { ticker });
    const items = Array.isArray(result) ? result : result ? [result] : [];
    return items.find((p) => p.instrument?.ticker === ticker);
  }

  /** Positive quantity buys, negative quantity sells. */
  placeMarketOrder(ticker: string, quantity: number): Promise<Order> {
    return this.request("POST", "/equity/orders/market", { ticker, quantity });
  }

  async instruments(): Promise<Instrument[]> {
    return (await this.request<Instrument[] | undefined>("GET", "/equity/metadata/instruments")) ?? [];
  }
}

function retryAfterMs(headers: Headers): number {
  const reset = Number(headers.get("x-ratelimit-reset"));
  if (!Number.isFinite(reset) || reset <= 0) return 5_000;
  return Math.min(60_000, Math.max(1_000, reset * 1000 - Date.now()));
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
