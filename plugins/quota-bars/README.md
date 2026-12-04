# quota-bars

Animated provider quota bars in the omp status line.

```
session ░░░░░ 2% 4h · weekly █░░░░ 24% 2d
5h ███████ 99% 5m · 7d █░░░░ 17% 6d
```

Shows **only the active model's provider**. Labels come from the provider: `5h`/`7d` for
Anthropic, `session`/`weekly` for ollama-cloud (or `credit` on USD-allowance plans).

## Install

```bash
omp plugin marketplace add Qeme/omp-plugins
omp plugin install quota-bars@team-omp
```

Then point your status line at the extension (one time):

```bash
omp config set statusLine.preset custom
omp config set statusLine.rightSegments '["status","token_total","cost","context_pct"]'
omp config set statusLine.showHookStatus false
```

Restart omp. The bar appears in the composer's top border.

The install step only places the module; the three `statusLine.*` settings are yours to
apply, since a plugin cannot write another app's config.

`statusLine.showHookStatus false` is optional: it stops extension statuses from being
repeated as lines under the composer while `status` is in the segment list. Skip it if you
want other extensions' statuses in the footer too.

### Without the marketplace

Copy `usage-bar.ts` to `~/.omp/agent/extensions/` (or a repo's `.omp/extensions/`) and
apply the same three settings.

## Why an extension

omp's built-in `usage` status segment only prints a percentage — it has no bar mode. Its
ollama usage provider is also a stub that returns `limits: []` ("Ollama does not expose a
standalone quota usage API"), even though `https://ollama.com/api/balance` does return
session/weekly limits. This extension draws the bars itself and reads that endpoint
directly for ollama-cloud.

## Requirements

- omp with extension support (`ctx.ui.setStatus`, `ctx.models`, `ctx.setInterval`).
- Credentials for the provider you want to track:
  - Anthropic — a normal `/login`; counts come from omp's own usage reports.
  - ollama-cloud — an `ollama.com` API key reachable through `modelRegistry.getApiKey`.
- Terminal width: the status segment is dropped whole rather than clipped, so on a narrow
  terminal `paint()` drops trailing bars to fit (`process.stdout.columns - 90`). Below
  roughly 140 columns you may see only the first bar.

## Tuning

Top of `usage-bar.ts`:

| Constant       | Default | Meaning                                            |
| -------------- | ------- | -------------------------------------------------- |
| `WIDTH`        | `5`     | Track cells per bar. `8` for a chunkier bar.       |
| `ANIM_MS`      | `120`   | Animation tick. Lower is smoother and busier.      |
| `DATA_MS`      | `30000` | Refetch interval once data is flowing.             |
| `RETRY_MS`     | `1500`  | First retry after a failed or empty fetch.         |
| `RETRY_MAX_MS` | `15000` | Backoff ceiling while fetches keep failing.        |
| `EASE`         | `0.35`  | Fraction of the gap closed per tick.               |

Both endpoints allow 10 req/min, so the retry path tops out at 4/min.
A failed fetch retries on its own with backoff, and `agent_start` / `turn_start` /
`message_start` force an immediate retry — so a credential that hydrates late, or a
network blip at startup, fills the bar in without waiting for the next 30 s poll.

Colours match omp's own usage segment: green under 50%, yellow from 50%, red from 80%.
The `until()` helper prints one unit (`4h`, `2d`); add minutes back there if you want
`4h18m`.

## Refresh and stale data

The bar holds its last good numbers on screen rather than blanking:

- A thrown error, a non-OK status (401 while omp rotates a token), or `reports()`
  returning `null` all leave the previous bars untouched. Only a successful answer
  replaces them.
- While a refresh keeps failing, the displayed numbers are simply older than
  `DATA_MS`; the reset countdown keeps ticking down, so a stale bar still reads plausibly.
- A provider that answers successfully with no quota windows (no subscription, spend-only
  account) does clear the bars, because "no quota" is the truth and not a fetch failure.

omp's own usage store follows the same principle: it keeps last-good reports for 24 hours
after the last successful fetch, so a transient failure does not erase history.

## Known limits

- Uses `modelRegistry.authStorage.usage.reports()`, which is not part of the documented
  extension API. If an omp update changes it, the bar disappears silently — the built-in
  `usage` segment is the fallback (add `usage` back to `rightSegments`).
- One `ollama.com` key per machine is assumed for the balance call. With several
  ollama-cloud accounts the balance is not keyed per account.
- The bar is not clickable and has no hover card; it re-renders from a timer only.
