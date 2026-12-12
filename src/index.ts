#!/usr/bin/env node
/**
 * Usage:
 *   run            Loop forever, running a cycle every schedule.interval_minutes
 *   once           Run a single cycle (for Windows Task Scheduler / cron)
 *   check          Show the index, matching rules and planned orders; never trades
 *   instruments Q  Search tradable instruments by name/ticker (e.g. "bitcoin")
 * Options:
 *   --config <file>  Instructions file (default: instructions.yaml)
 *   --data <dir>     State, trade log and bot log directory (default: data)
 */
import { join } from "node:path";
import { ConfigError, describeRule, loadConfig, ruleMatches, type Config } from "./config.js";
import { planOrder, runCycle } from "./engine.js";
import { fetchFearGreed } from "./fng.js";
import { createLogger, type Logger } from "./logger.js";
import { State } from "./state.js";
import { sleep, Trading212Client } from "./trading212.js";

function parseArgs(argv: string[]) {
  const opts = { command: "", positional: [] as string[], config: "instructions.yaml", data: "data" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--config") opts.config = argv[++i] ?? opts.config;
    else if (a === "--data") opts.data = argv[++i] ?? opts.data;
    else if (!opts.command) opts.command = a;
    else opts.positional.push(a);
  }
  return opts;
}

function loadEnv() {
  try {
    process.loadEnvFile(".env");
  } catch {
    // No .env file: rely on real environment variables.
  }
}

function makeClient(config: Pick<Config, "environment">): Trading212Client {
  const key = process.env.T212_API_KEY;
  const secret = process.env.T212_API_SECRET;
  if (!key || !secret) throw new ConfigError("Set T212_API_KEY and T212_API_SECRET (in .env or the environment)");
  return new Trading212Client(key, secret, config.environment);
}

/** Refuses real-money trading unless explicitly unlocked outside the instructions file. */
function assertLiveAllowed(config: Config) {
  if (config.environment === "live" && !config.dryRun && process.env.T212_ALLOW_LIVE !== "yes")
    throw new ConfigError("Instructions ask for live trading with dry_run: false. Set T212_ALLOW_LIVE=yes to allow real-money orders.");
}

async function cycle(opts: ReturnType<typeof parseArgs>, log: Logger): Promise<Config> {
  const config = loadConfig(opts.config); // reloaded each cycle so edits apply without restarting
  assertLiveAllowed(config);
  await runCycle(config, makeClient(config), new State(opts.data), log);
  return config;
}

async function main() {
  loadEnv();
  const opts = parseArgs(process.argv.slice(2));
  const log = createLogger(join(opts.data, "bot.log"));

  switch (opts.command) {
    case "once":
      await cycle(opts, log);
      return;

    case "run": {
      let stopping = false;
      process.on("SIGINT", () => {
        if (stopping) process.exit(130);
        stopping = true;
        log.info("Stopping after the current cycle (Ctrl+C again to force)");
      });
      log.info(`Bot started with ${opts.config}`);
      while (!stopping) {
        let intervalMinutes = 60;
        try {
          intervalMinutes = (await cycle(opts, log)).intervalMinutes;
        } catch (e) {
          log.error(`Cycle failed: ${(e as Error).message}`);
          try {
            intervalMinutes = loadConfig(opts.config).intervalMinutes;
          } catch {
            /* keep default */
          }
        }
        log.info(`Next run in ${intervalMinutes} minute(s)`);
        const until = Date.now() + intervalMinutes * 60_000;
        while (!stopping && Date.now() < until) await sleep(Math.min(1_000, until - Date.now()));
      }
      return;
    }

    case "check": {
      const config = loadConfig(opts.config);
      const fng = await fetchFearGreed();
      console.log(`Fear & Greed: ${fng.value} (${fng.classification})`);
      console.log(`Mode: ${config.environment}${config.dryRun ? " (dry run)" : " (REAL ORDERS)"}, ticker ${config.ticker}, every ${config.intervalMinutes} min\n`);
      const client = makeClient(config);
      const [position, summary] = await Promise.all([client.position(config.ticker), client.accountSummary()]);
      console.log(`Cash available: ${summary.cash.availableToTrade} ${summary.currency}`);
      console.log(position ? `Position: ${position.quantity} @ ${position.currentPrice} ${position.instrument.currency}` : "Position: none");
      console.log("\nRules:");
      for (const rule of config.rules) {
        const hit = ruleMatches(rule, fng);
        let line = `  ${hit ? "MATCH" : "  -  "} ${rule.name}: ${rule.action} when ${describeRule(rule)}`;
        if (hit) {
          const plan = planOrder(rule, config, position, summary);
          line += plan.kind === "order"
            ? ` -> ${rule.action} ${plan.quantity}${plan.estValue !== undefined ? ` (~${plan.estValue.toFixed(2)} ${summary.currency})` : ""}${plan.notes.length ? ` [${plan.notes.join("; ")}]` : ""}`
            : ` -> skip: ${plan.reason}`;
        }
        console.log(line);
      }
      return;
    }

    case "instruments": {
      const query = opts.positional.join(" ").toLowerCase();
      let env: Config["environment"] = "demo";
      try {
        env = loadConfig(opts.config).environment;
      } catch {
        /* no instructions yet: use demo */
      }
      const all = await makeClient({ environment: env }).instruments();
      const hits = all.filter((i) => !query || [i.ticker, i.name, i.shortName, i.type].some((f) => f?.toLowerCase().includes(query)));
      for (const i of hits.slice(0, 50)) console.log(`${String(i.ticker).padEnd(20)} ${String(i.type ?? "").padEnd(15)} ${String(i.currencyCode ?? "").padEnd(4)} ${i.name ?? ""}`);
      console.log(`\n${hits.length} match(es)${hits.length > 50 ? ", first 50 shown" : ""}`);
      return;
    }

    default:
      console.log("Commands: run | once | check | instruments <search>   Options: --config <file> --data <dir>");
      process.exitCode = opts.command ? 1 : 0;
  }
}

main().catch((e) => {
  console.error(e instanceof ConfigError ? `Config error: ${e.message}` : e);
  process.exitCode = 1;
});
