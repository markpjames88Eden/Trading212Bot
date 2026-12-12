/** Persists rule cooldowns and appends an audit log of every order decision. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface TradeRow {
  rule: string;
  action: string;
  fngValue: number;
  fngClass: string;
  ticker: string;
  quantity: number;
  estValue: string;
  orderId: string;
  status: string;
  note: string;
}

const CSV_COLUMNS = ["timeUtc", "environment", "dryRun", "rule", "action", "fngValue", "fngClass", "ticker", "quantity", "estValue", "orderId", "status", "note"] as const;

export class State {
  private readonly stateFile: string;
  private readonly tradesFile: string;
  private data: { lastTrade: Record<string, number> };

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.stateFile = join(dataDir, "state.json");
    this.tradesFile = join(dataDir, "trades.csv");
    this.data = existsSync(this.stateFile) ? JSON.parse(readFileSync(this.stateFile, "utf8")) : { lastTrade: {} };
    this.data.lastTrade ??= {};
  }

  // Dry-run cooldowns are kept apart so switching to real trading starts clean.
  private static key(rule: string, env: string, dryRun: boolean) {
    return `${env}:${dryRun ? "dry" : "real"}:${rule}`;
  }

  hoursSinceLast(rule: string, env: string, dryRun: boolean): number | undefined {
    const ts = this.data.lastTrade[State.key(rule, env, dryRun)];
    return ts === undefined ? undefined : (Date.now() - ts) / 3_600_000;
  }

  record(env: string, dryRun: boolean, row: TradeRow, startCooldown = true): void {
    if (startCooldown) {
      this.data.lastTrade[State.key(row.rule, env, dryRun)] = Date.now();
      writeFileSync(this.stateFile, JSON.stringify(this.data, null, 2));
    }

    const full: Record<string, unknown> = { timeUtc: new Date().toISOString(), environment: env, dryRun, ...row };
    const line = CSV_COLUMNS.map((c) => csvCell(full[c])).join(",") + "\n";
    if (!existsSync(this.tradesFile)) appendFileSync(this.tradesFile, CSV_COLUMNS.join(",") + "\n");
    appendFileSync(this.tradesFile, line);
  }
}

function csvCell(v: unknown): string {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
