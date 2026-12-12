/** Crypto Fear & Greed Index (alternative.me). */

const FNG_URL = "https://api.alternative.me/fng/?limit=1";

export interface FearGreed {
  /** 0 (extreme fear) .. 100 (extreme greed) */
  value: number;
  /** "Extreme Fear" | "Fear" | "Neutral" | "Greed" | "Extreme Greed" */
  classification: string;
  /** Unix seconds of the reading. */
  timestamp: number;
}

export async function fetchFearGreed(timeoutMs = 15_000): Promise<FearGreed> {
  const res = await fetch(FNG_URL, {
    headers: { "User-Agent": "t212-fng-bot" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Fear & Greed API -> HTTP ${res.status}`);
  const body = (await res.json()) as {
    data?: { value: string; value_classification: string; timestamp: string }[];
  };
  const item = body.data?.[0];
  if (!item) throw new Error("Fear & Greed API returned no data");
  const value = Number(item.value);
  if (!Number.isFinite(value)) throw new Error(`Fear & Greed API returned bad value: ${item.value}`);
  return { value, classification: item.value_classification, timestamp: Number(item.timestamp) };
}
