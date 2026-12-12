# Trading 212 Fear & Greed bot

A scheduled bot that reads the [Crypto Fear & Greed Index](https://alternative.me/crypto/fear-and-greed-index/) and places market orders through the [Trading 212 Public API](https://docs.trading212.com/api). The rules are set in a YAML instructions file.

> **Risk warning.** This places real orders when configured for live trading. Start on `demo` with `dry_run: true`. The Trading 212 API is in beta.

## Limits of the Trading 212 API

- **Invest and Stocks ISA accounts only.** CFD accounts, where Trading 212 offers direct crypto, are not available through the API. Trade whatever crypto exposure your Invest account offers, such as a Bitcoin ETP. Find tickers with `npm run instruments -- bitcoin`.
- **No price quotes and no orders by value.** The bot works out the price from your existing position. Before you hold any, use a `quantity` rule for the first buy (see `allow_unpriced_first_buy`).
- Exchange-traded products only fill during their exchange's trading hours.

## Setup

Requires Node.js 22 or later (`winget install OpenJS.NodeJS.LTS`).

```powershell
npm install
copy .env.example .env                           # add your API key and secret
copy instructions.example.yaml instructions.yaml # edit the rules and ticker
npm test
npm run check                                    # index, matching rules, planned orders; never trades
```

Create the API key in the Trading 212 app under Settings > API (Beta). Demo and live accounts have separate keys. Give the key the scopes `account`, `portfolio`, `metadata`, `orders:read` and `orders:execute`.

## Running

| Command | What it does |
|---|---|
| `npm start` | Runs a cycle every `schedule.interval_minutes` until you stop it with Ctrl+C |
| `npm run once` | Runs one cycle and exits; use this from a scheduler |
| `npm run check` | Shows a plan without trading |
| `npm run instruments -- <search>` | Searches the instruments you can trade |

To run on Windows Task Scheduler instead of keeping a terminal open:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\register-task.ps1 -EveryHours 4
```

Add `--config <file>` or `--data <dir>` after `--` to use a different instructions file or data folder.

## Instructions file

See [instructions.example.yaml](instructions.example.yaml) for every option, with comments. In outline:

```yaml
account:  { environment: demo, dry_run: true }
instrument: { ticker: "XXXX_EQ", quantity_decimals: 4 }
schedule: { interval_minutes: 240 }
limits:   { max_order_value: 100, min_cash_reserve: 50, max_position_value: 1000 }
rules:
  - { name: Buy extreme fear, action: buy,  fng_max: 15, amount: 100, cooldown_hours: 24 }
  - { name: Trim greed,       action: sell, fng_min: 80, percent_of_position: 25, cooldown_hours: 72 }
```

The bot re-reads the file every cycle, so edits apply without restarting.

## Safety features

- Defaults to `demo` and `dry_run: true`.
- Real-money trading needs **all** of `environment: live`, `dry_run: false` and the environment variable `T212_ALLOW_LIVE=yes`.
- Every buy is capped by `max_order_value`, `min_cash_reserve` and `max_position_value`. Sells never exceed the quantity available.
- `cooldown_hours` on each rule stops it from repeating every cycle. Dry-run and real cooldowns are tracked separately.
- Order requests are never retried automatically, because the API does not deduplicate them. If an order times out or fails with a server error, the bot logs the outcome as uncertain and starts the cooldown. If an order is clearly rejected, the bot tries again on the next cycle.

## Files written

- `data/bot.log`: log of every cycle
- `data/trades.csv`: every order decision (dry run, placed, rejected or uncertain)
- `data/state.json`: cooldown timestamps
