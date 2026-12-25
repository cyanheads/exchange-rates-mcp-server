# exchange-rates-mcp-server — Design

## MCP Surface

### Tools

| Name | Description | Key Inputs | Annotations |
|:-----|:------------|:-----------|:------------|
| `fx_convert_currency` | Convert an amount between any two currencies at the latest or a historical rate. Returns the converted amount, rate used, rate date, and whether the date was snapped to the prior published date (a weekend, a holiday, or a day whose fix is not yet published). Cross-rates are triangulated through EUR automatically. The primary tool for agent-driven FX workflows. | `base_currency`, `quote_currency`, `amount`, `date?` | `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: true` |
| `fx_get_rate` | Get the exchange rate for a currency pair on a date (default: latest). Returns the rate, the actual rate date (may differ from the requested date when it was a weekend, a holiday, or a day whose fix is not yet published), and source provenance. Use when the agent wants the rate number without doing a conversion. | `base_currency`, `quote_currency`, `date?` | `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: true` |
| `fx_get_timeseries` | Inclusive daily series with full observed-range summary, optional `summarize_by` (`month`/`quarter`/`year`) `period_summaries`, and missing-leg coverage notices. Preview limit defaults/clamps to 500; 0 returns summary inline without auto-staging. Continue inline with `next_start_date` and a positive limit. Long ranges with a positive limit stage automatically (falling back inline at the canvas cap); explicit `canvas_id` or `stage: true` always stages complete rows. Every table has a unique suffix and retains prior registrations. | `base_currency`, `quote_currency`, `start_date`, `end_date`, `canvas_id?`, `stage?`, `limit?`, `summarize_by?` | `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: true` |
| `fx_get_rates` | All available rates for one base currency in a single snapshot (default: latest). Useful for bulk comparison and seeding downstream tools. Returns a map of quote currency → rate, the actual snapshot date, and `date_snapped`. `symbols`, when sent, must be non-empty; when some requested symbols lack data on that date, returns observed `rates` with `missing_symbols` and a coverage notice. | `base_currency`, `date?`, `symbols?` | `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: true` |
| `fx_list_currencies` | Current discovery with names, count, source, as_of and optional official coverage outer bounds. include_retired adds historical market codes and all statutory euro predecessors on the official configuration. Appended codes carry `retired: true`. as_of is read uncached on every call; the currency list and metadata are cached daily; metadata failure is disclosed without failing discovery. | `include_retired?` | `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: true` |
| `fx_dataframe_describe` | List DataCanvas tables and columns from a prior `fx_get_timeseries` call that returned a `canvas_id`. Required first step before `fx_dataframe_query`. | `canvas_id` | `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: false` |
| `fx_dataframe_query` | Run a SQL SELECT against a DataCanvas table produced by `fx_get_timeseries`. Supports aggregations, GROUP BY, and JOINs across multiple registered tables. Returns at most `row_limit` rows (default 150, max the configured canvas row cap, 10,000 by default) on both surfaces; a truncated result carries a `notice` with the `ORDER BY … LIMIT … OFFSET …` paging shape. Markdown table cells are escaped. | `canvas_id`, `query`, `row_limit?` | `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: false` |
| `fx_dataframe_drop` | Permanently remove one staged table or view from a DataCanvas. Deletes staged analytical data only; upstream rate data is untouched and the series can be re-staged. Opt-in via `FX_ENABLE_CANVAS_DROP`; registered with `disabledTool()` while the flag is off. | `canvas_id`, `table_name` | `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`, `openWorldHint: false` |

### Error Contracts

`base` and `quote` identify the currency pair. `fx_get_rate` and `fx_convert_currency` also accept `from` and `to`. All three pair tools accept `from_currency` and `to_currency`. `symbol` identifies the single quote on the rate and series tools. These aliases preserve values and canonical schemas. Duplicate spellings are rejected.

Domain failures to declare as `errors: [{ reason, code, when }]` on each tool. Baseline errors (`InternalError`, `ServiceUnavailable`, `Timeout`, `ValidationError`) bubble automatically and are not listed.

| Tool | `reason` | Code | When |
|:-----|:---------|:-----|:-----|
| `fx_convert_currency` | `invalid_date_format` | `ValidationError` | `date` is not a real calendar date written as YYYY-MM-DD |
| `fx_convert_currency` | `amount_out_of_range` | `ValidationError` | The converted amount exceeds the finite numeric range |
| `fx_convert_currency` | `unsupported_currency` | `ValidationError` | `base_currency` or `quote_currency` is not available in current discovery or the served historical data |
| `fx_convert_currency` | `date_out_of_range` | `ValidationError` | `date` precedes available market or statutory rates, or is in the future |
| `fx_convert_currency` | `upstream_no_data` | `NotFound` | Both currencies are supported but Frankfurter v1 has no observation for a requested currency on this date |
| `fx_get_rate` | `invalid_date_format` | `ValidationError` | `date` is not a real calendar date written as YYYY-MM-DD |
| `fx_get_rate` | `unsupported_currency` | `ValidationError` | `base_currency` or `quote_currency` is not available in current discovery or the served historical data |
| `fx_get_rate` | `date_out_of_range` | `ValidationError` | `date` precedes available market or statutory rates, or is in the future |
| `fx_get_rate` | `upstream_no_data` | `NotFound` | Both currencies are supported but Frankfurter v1 has no observation for a requested currency on this date |
| `fx_get_rates` | `invalid_date_format` | `ValidationError` | `date` is not a real calendar date written as YYYY-MM-DD |
| `fx_get_rates` | `unsupported_currency` | `ValidationError` | `base_currency` or an entry in `symbols` is not available in current discovery or the served historical data |
| `fx_get_rates` | `date_out_of_range` | `ValidationError` | `date` precedes available market or statutory rates, or is in the future |
| `fx_get_rates` | `upstream_no_data` | `NotFound` | Every requested currency is supported but Frankfurter v1 has no observation for `base_currency` or for any requested symbol on this date |
| `fx_get_timeseries` | `invalid_date_format` | `ValidationError` | `start_date` or `end_date` is not a real calendar date written as YYYY-MM-DD |
| `fx_get_timeseries` | `unsupported_currency` | `ValidationError` | `base_currency` or `quote_currency` is not available in current discovery or the served historical data |
| `fx_get_timeseries` | `date_out_of_range` | `ValidationError` | the requested interval precedes the applicable rate history or ends in the future |
| `fx_get_timeseries` | `invalid_range` | `ValidationError` | `start_date` is after `end_date` |
| `fx_get_timeseries` | `upstream_no_data` | `NotFound` | Both currencies are supported but Frankfurter v1 has no observation for a requested currency across this range |
| `fx_get_timeseries` | `canvas_not_found` | `NotFound` | An explicitly supplied canvas_id does not exist or has expired |
| `fx_get_timeseries` | `canvas_unavailable` | `ServiceUnavailable` | canvas_id or stage: true requests staging with DataCanvas disabled |
| `fx_dataframe_describe` | `canvas_not_found` | `NotFound` | `canvas_id` does not exist or has been evicted |
| `fx_dataframe_query` | `canvas_not_found` | `NotFound` | `canvas_id` does not exist or has been evicted |
| `fx_dataframe_query` | `missing_table` | `NotFound` | The SQL references a table that is not staged on this canvas, or whose TTL expired |
| `fx_dataframe_query` | `invalid_query` | `ValidationError` | SQL is not one read-only SELECT over the staged tables (a write, a file read, a denied function, a syntax error, an unknown column) or fails on the staged values |
| `fx_dataframe_drop` | `canvas_not_found` | `NotFound` | `canvas_id` does not exist or has been evicted |
| `fx_dataframe_drop` | `canvas_unavailable` | `ServiceUnavailable` | DataCanvas is not configured on this deployment |

Every `unsupported_currency` rejection names the input `field` and sorted `accepted_codes` and `rejected_codes`, with optional `currency_windows` historical guidance for known metadata codes. Market legs use current discovery for latest requests and the raw EUR observations for historical requests (on a filtered official-base range, an unknown-currency rejection fetches `/{start_date}?base=EUR` so `accepted_codes` lists that snapshot's full historical set). Retired currencies remain available on their observation dates. For `fx_get_rates` with `symbols`, when some requested symbols resolve and others lack data on that date, the call succeeds with observed `rates`, sorted deduplicated `missing_symbols`, and a coverage notice (including ECB bounds when metadata is available); `upstream_no_data` fires only when `base_currency` or every requested symbol lacks an observation. Otherwise a currently supported currency absent from historical data is `upstream_no_data`, with `field` and sorted deduplicated `missing_codes` from the served snapshot, plus `currency_windows` and one sentence per code placing the requested date or range against its coverage bounds (begins, ends, or inside bounds that can contain gaps); an unknown code retains `unsupported_currency` precedence. The bounds come from the coverage metadata, fetched on a cold cache exactly as `unsupported_currency` does it (one 1-second request, no retries); without metadata the error is unchanged. The caller cannot guess a start date or tell an interior gap from a late start, and the metadata is already cached for the other rejection. An HTTP 404 without a snapshot carries no invented attribution. No historical currency already returned by an unfiltered snapshot is removed.

Schema-level argument rejections include empty `symbols`, non-positive `amount`, and non-positive, fractional or nonnumeric `row_limit`. Positive integral row limits above the configured canvas row cap (`CANVAS_DEFAULT_ROW_LIMIT`, 10,000 by default) are accepted and clamped with a notice naming requested/effective values; truncation notices compose with it and SQL paging uses the effective limit. Currency values are trimmed and uppercased. All date inputs are trimmed once in tool handlers before validation; advertised date patterns remain JSON Schema metadata. On the three point tools, an omitted, blank, or whitespace-only `date` resolves to `latest` (trimmed literal `latest` is accepted; uppercase `LATEST` stays `invalid_date_format`). Required range dates (`start_date`, `end_date`) reject blank, whitespace-only, `latest`, malformed, or impossible calendar dates with typed `invalid_date_format`. Future-range recovery recommends end_date today or earlier, never omission.

Recovery hints: `unsupported_currency` → "Call `fx_list_currencies` to get valid codes"; `invalid_date_format` → "Pass an ISO 8601 calendar date in YYYY-MM-DD form"; `date_out_of_range` → "History starts 1999-01-04; omit `date` for latest"; `upstream_no_data` → "Request a date inside the currency's coverage bounds (`currency_windows`, or `fx_list_currencies`); bounds can contain gaps, so widen the range with `fx_get_timeseries` to find observed dates" (the range tool words it for a range); `missing_table` → "Call `fx_dataframe_describe` to list the staged tables"; `canvas_not_found` → "Re-run `fx_get_timeseries` to obtain a fresh `canvas_id`" for the dataframe reads, "Supply a live canvas ID from a recent response, set `stage: true` without `canvas_id` to stage on a new canvas, or omit both for automatic staging or inline paging" on `fx_get_timeseries`, or "This canvas is absent or expired; no cleanup is needed" for drop; `invalid_query` → the SQL gate's own hint for the refusal, followed by "`fx_dataframe_describe` lists the staged tables and their columns."; `canvas_unavailable` → "Omit `canvas_id` and `stage` to get the series inline; if the reply has `next_start_date`, continue from it." on `fx_get_timeseries`, or "Self-hosted operators can enable DataCanvas by setting `CANVAS_PROVIDER_TYPE=duckdb`." for drop.

### Resources

| URI Template | Description | Pagination |
|:-------------|:------------|:-----------|
| `fx://currencies` | All supported currencies as a stable reference document. Injectable context for clients that support resources. | None — bounded list (~30 entries) |
| `fx://rates/latest/{base}` | Latest rates snapshot for a base currency as a stable URI. | None |

### Prompts

*(none — purely data/action-oriented server)*

---

## Overview

The default source combines Frankfurter v1 market observations with the 21 fixed rates in Council Regulation (EC) No 2866/98 as amended. For custom Frankfurter endpoints the supplied observations determine availability and provenance.

Market-only responses identify `source: "Frankfurter v1"` and `rate_type: "Daily rate (Frankfurter v1)"`. Frankfurter payloads do not identify individual providers. For an explicit legacy euro currency, `fixed_rates` identifies each statutory factor used. A mixed result also identifies the market source and any difference between the statutory and market dates.

Pair rates use local division of same-date EUR legs, avoiding rounded upstream cross-rates. Point tools flag upstream-snapped dates; ranges retain only observations inside the inclusive requested window.

Fills a fleet gap: `coingecko` is crypto, `finnhub` is equities. This is the fiat FX leg. Composes naturally with both: multi-asset portfolio valuation needs all three.

---

## Requirements

- Convert any amount between any two supported currencies at latest or historical rates
- Cross-rate triangulation: any pair works, not just EUR-base pairs
- Historical coverage: 1999-01-04 through the latest served daily snapshot; availability varies by currency
- Time-series retrieval for charting, trend analysis, and rate comparison
- Date semantics: when a requested date has no fix (a weekend, a holiday, or a day whose fix is not yet published), document the actual rate date returned — never silently snap without surfacing it
- Rate provenance in every response: `source`, `rate_date`, `rate_type`
- `fx_list_currencies` for disambiguation before conversion
- DataCanvas integration on `fx_get_timeseries` for ranges >90 days or analytical workflows
- No API key required (Frankfurter is keyless)
- All tools read-only — no writes, no auth scopes needed
- Rate provenance identifies Frankfurter v1 without inferring individual providers

---

## Services

| Service | Wraps | Used By |
|:--------|:------|:--------|
| `FrankfurterService` | Frankfurter API (`https://api.frankfurter.dev/v1`) | Five rate/currency tools and both resources |

Caller cancellation reaches validation, fetch, body consumption and retry backoff. `fetchJson` validates every parsed v1 JSON body against Zod schemas (`PointResponseSchema`, `SeriesResponseSchema`, `CurrencyMapSchema`), failing non-retryably with `serializationError` on non-JSON or unexpected shapes, and wraps requests in `withRetry` with `deadlineMs: 12_000` (up to 2 retries, 500 ms base delay, 10 s per-attempt timeout). Optional official ECB metadata uses one 1-second request without retries. Discovery, currency errors and partial-coverage notices can use it. A metadata outage leaves the underlying market result available.

---

## Config

| Env Var | Required | Description |
|:--------|:---------|:------------|
| `FRANKFURTER_BASE_URL` | No | Override Frankfurter base URL. Default: `https://api.frankfurter.dev/v1`. Useful for local testing or self-hosted Frankfurter. |
| `FX_TIMESERIES_CANVAS_THRESHOLD_DAYS` | No | Day-count threshold for automatic DataCanvas staging; without `canvas_id` or `stage: true`, series within the preview budget or with `limit: 0` remain inline. Explicit `canvas_id` or `stage: true` always requests staging. Default: `90`. |
| `FX_ENABLE_CANVAS_DROP` | No | Opt in to staged-table deletion. Default: `false`. Registration reads this field non-throwingly with its schema; setup validates the full server config. |

No API keys required.

---

## Implementation Order

1. **Config** — `src/config/server-config.ts` with Zod schema for env vars above
2. **FrankfurterService** — init/accessor, typed response shapes, retry wrapper, abortable fetch with per-attempt timeout, error classification
3. **`fx_list_currencies`** — simplest tool; confirms service wiring
4. **`fx_get_rates`** — bulk snapshot; validates `base` + `symbols` filtering logic
5. **`fx_get_rate`** — single pair; validates cross-rate math + date-snap detection
6. **`fx_convert_currency`** — builds on `fx_get_rate`; adds amount multiplication + snapped-date flag
7. **`fx_get_timeseries`** — date range; DataCanvas integration for long ranges
8. **`fx_dataframe_describe` + `fx_dataframe_query`** — paired canvas tools
9. **Resources** — `fx://currencies`, `fx://rates/latest/{base}`

Each step is independently testable.

---

## Domain Mapping

| Noun | Operations → Tools |
|:-----|:-------------------|
| Currency | list (→ `fx_list_currencies`), validate-code-inline |
| Rate (point-in-time) | get-for-pair (→ `fx_get_rate`), get-all-for-base (→ `fx_get_rates`) |
| Conversion | convert-amount (→ `fx_convert_currency`) |
| Rate series | get-range (→ `fx_get_timeseries`), query-series (→ `fx_dataframe_query`) |

---

## Workflow Analysis

**`fx_convert_currency`** (one market snapshot when needed, plus a currency-list read for cold latest validation)

| # | Call | Purpose | Note |
|:--|:-----|:--------|:-----|
| 1 | `GET /v1/{date}?base=EUR` | Fetch all EUR legs and historical membership | `latest` if no date given |
| — | *(no extra call)* | Divide quote leg by base leg locally; EUR = 1 | No intermediate rounding |

**`fx_get_timeseries`** (a market range when needed, optional historical coverage lookup and optional canvas registration)

| # | Call | Purpose | Note |
|:--|:-----|:--------|:-----|
| 1 | `GET /v1/{start}..{end}?base=EUR` (+ `&symbols=<legs>,USD` on official base) | Fetch the EUR range (filtered to market-needed legs plus `USD` anchor on official base; unfiltered on custom bases) | Same-date legs and missing-coverage detection from one response; unknown-currency errors on filtered official ranges fetch `GET /v1/{start}?base=EUR` for `accepted_codes` |
| 2 | Canvas register | Register rows as a DuckDB table | Explicit `canvas_id` or `stage: true` always stages; otherwise `limit > 0`, day count > threshold (~90), and rows exceed the preview budget (falls back inline if the active canvas cap is reached) |

Output includes `base_currency`, `quote_currency`, clipped `start_date`/`end_date` (requested bounds when empty), `rates`, full-range `rate_count`, optional full-range `summary`, optional `period_summaries` (when `summarize_by` is set and `rate_count > 0`), `truncated`, optional inline `next_start_date`, `rate_type`, `source` and `spilled`. Staged results also return `canvas_id`, the actual unique `table_name`, and a notice naming `fx_dataframe_describe` then `fx_dataframe_query`. `truncated` is true only when the preview omits observations; complete short/empty explicit previews are false.

**`fx_dataframe_query`** output schema: `rows` (at most the effective `row_limit`), `row_count` (length of `rows`), `truncated` (the query produced more than the effective limit), `canvas_id`, and a `notice` when clamped or truncated. Clamp notices name requested/effective values; truncation notices give the `ORDER BY <column> LIMIT <n> OFFSET <m>` shape for the next page.

---

## Design Decisions

**Local EUR-leg calculation.** Divide the quote leg by the base leg without intermediate rounding. EUR is 1. A market leg comes from the EUR observation (unfiltered on snapshots and custom-base ranges, or filtered with `symbols=` plus `USD` calendar anchor on official-base ranges). An explicit legacy leg uses its irrevocable factor on and after its adoption date. The point request date decides which factor applies even when the market fix snaps back.

**One market-data request per snapshot or range.** Point snapshots and custom-base ranges read one unfiltered EUR response for market legs and historical membership. Official-base ranges filter `symbols=` to the pair's market-needed legs plus `USD` as a calendar anchor (`USD` appears on every ECB publication day since 1999-01-04, preserving missing-coverage counts and weekend-in-gap attribution at ~10–18× smaller payloads); only when a filtered official-base range rejects an unknown currency does the error path fetch `/{start_date}?base=EUR` to supply full historical `accepted_codes`. Latest market validation uses cached `/currencies`. Fully statutory requests need no rate fetch. Discovery reads `as_of` uncached from `/latest?base=EUR` on each call so it follows publication of the next fix. Currency membership and successful optional metadata reads are cached for a day.

**Ranges clip after historical membership validation.** Raw served dates prove availability, including an upstream-snapped date before a weekend-only request. Only observations inside the inclusive requested window are emitted. Point tools expose the actual rate date and date_snapped.

**Bulk quote membership.** An unfiltered snapshot returns its served currencies except the base. An explicit symbol list can request statutory currencies or the base itself. When some requested symbols resolve and others lack data on a historical date, `fx_get_rates` succeeds with the observed `rates`, sorted deduplicated `missing_symbols`, and a coverage notice; `upstream_no_data` fires only when `base_currency` or every requested symbol lacks an observation.

**No amount param threading into `fx_get_rate`.** The idea spec draws a clean line: `fx_get_rate` is "what is the rate?", `fx_convert_currency` is "how much do I get?". Conflating them (as the Frankfurter `amount` param allows) would make `fx_get_rate` a fuzzy alias of `fx_convert_currency`. The tools stay focused.

**Inline time-series pages continue from `start_date`, not an offset or cursor.** Rows are keyed by date and the tool already takes `start_date`, so returning the first unreturned date as `next_start_date` makes paging deterministic with no new input, and a continuation can never drift onto the wrong series the way a stale offset can. The 500-day page is ~21 KB serialized across both surfaces; `rate_count` stays the total for the range each call requested.

**`fx_dataframe_query` defaults `row_limit` to 150.** Every returned row renders on both surfaces — about 125 B/row serialized for the staged `date`/`rate` table — so 150 rows measure ~19 KB on the wire, inside the framework's 24 KB outline budget, where 200 rows measure ~25 KB. The maximum is the configured `CANVAS_DEFAULT_ROW_LIMIT` (10,000 by default), read per call: the canvas refuses any `rowLimit` above it, so a larger `row_limit` clamps to the cap with a notice instead of failing, and a deployment that lowers the cap below 150 clamps the default too.

**`fx_dataframe_query` forwards the SQL gate's own hint.** The canvas layer stamps a recovery hint that fits each refusal (a denied function, a file read, a non-SELECT, an engine error class), where the declared hint only points at `fx_dataframe_describe`. The `invalid_query` recovery is the gate's hint followed by the declared one; without a gate hint the declared one reaches the wire alone.

**Automatic and explicit staging.** Without `canvas_id` or `stage: true`, automatic staging requires `limit > 0`, day count > threshold (default 90), and observations exceeding the 40,000-character preview budget. `limit: 0` skips automatic staging and returns inline without acquiring a canvas. Whether rows overflow the preview is measured first, by `spillover()`'s own measure, so an inline-fit series never acquires a canvas and still answers at the tenant canvas cap; this holds until `spillover()` can acquire lazily (cyanheads/mcp-ts-core#501). If acquiring a canvas for automatic staging hits `canvas_capacity_exhausted`, the call falls back inline with a notice instructing callers to pass an existing `canvas_id`. When DataCanvas is disabled, the canvas-off SQL notice (`SQL staging is off on this server, so the series is returned inline and spilled is false. Continue with next_start_date.`) is emitted only when a positive-limit, over-threshold, preview-overflowing series is truncated inline, and never names unregistered dataframe tools or `CANVAS_PROVIDER_TYPE`. Explicit `canvas_id` or `stage: true` bypasses both decisions (and `limit: 0`) and registers directly with a declared schema, including empty results and `rate DOUBLE`. Every registration uses a fresh identifier suffix rather than replacing an older pair table; repeated and concurrent registrations retain each handle. Unknown explicit IDs fail `canvas_not_found` and disabled staging fails `canvas_unavailable`. Cleanup only targets the attempted new table or a newly acquired unused canvas.

**`stage` stages on a new canvas.** Comparing two pairs in SQL needs both series on one canvas, but a short range without canvas_id stays inline and an explicit canvas_id must already exist, so the first series had no way to obtain one. `stage: true` without canvas_id acquires a new canvas and stages through the explicit branch, returning its canvas_id; the caller passes that canvas_id, not stage again, for the next series, since fx_dataframe_query reads one canvas at a time. canvas_id keeps its meaning and always stages, so `stage: false` does not cancel it. A failed or cancelled call releases the canvas it acquired. Disabled DataCanvas fails canvas_unavailable for either input.

**Full-range statistics precede delivery.** Compute optional `summary` (and optional `period_summaries` when `summarize_by` is `"month"`, `"quarter"`, or `"year"`) once over all clipped rows before previewing, paging, or staging. `summary` contains mean, min/max/first/last rate/date pairs, and `change_pct = (last − first) / first × 100`. Each entry in `period_summaries` carries `period` (`YYYY-MM`, `YYYY-Q1`..`YYYY-Q4`, or `YYYY`), `rate_count`, and the same statistics for that calendar period; periods with no observations are omitted. Equal extrema select the earliest date. Empty results omit both `summary` and `period_summaries`; singletons and identities have zero movement. A continuation summarizes its own shorter requested interval. The mean is an unweighted arithmetic average of daily observations, not a tax-authority or accounting-policy prescription. Both response surfaces render every statistic and date (`period_summaries` as a Markdown table on `content[]`), and staging notices distinguish complete short/empty previews from partial previews.

**Canvas cleanup follows acquisition ownership.** A staging failure or cancellation releases a newly acquired canvas because no usable handle reaches the caller, and so does a spillover() that measures a fit after all. A successful spill retains it, and a supplied existing canvas is never dropped by this cleanup.

**DataCanvas on by default, except in the MCPB bundle.** `src/index.ts` sets `CANVAS_PROVIDER_TYPE` to `duckdb` when it is unset or empty, after the framework loads `.env`, so npm, Docker, and plugin installs get SQL over long series without configuration and `none` still opts out. The bundle strips DuckDB's native binding to stay portable, so `manifest.json` pins `none`: it starts cleanly and pages long ranges inline instead of failing on the first spill.

**Direct market-data retrieval.** Point snapshots and custom-base ranges read one unfiltered EUR response; official-base ranges filter `symbols=` to the pair's market legs plus `USD` as a calendar anchor. Statutory factors are small, fixed by law and resolved locally.

**Rate provenance.** Preserve `Frankfurter v1` for market observations. For a statutory conversion identify the legal source, its effective leg and any market leg used alongside it. A statutory-only point uses the requested date. A statutory-only interval contributes calendar days, including on weekends. RON and TRY observations before their 2005 redenominations require a notice that identifies their units.

**`fx_list_currencies` as a plain array, not a map.** Returning `[{ code, name }]` rather than `{ USD: "United States Dollar" }` makes it naturally sortable in `format()` and easier for agents to iterate or filter for display. The Frankfurter `/currencies` endpoint returns a flat object, so the service normalizes to an array.

---

**Coverage and delivery.** Count each clipped publication day missing one or both legs once. Track the affected currencies separately, since their first and last holes may differ. The optional metadata lookup can explain missing days using each code’s own outer bounds. It cannot establish that every intervening date is missing. Compose the coverage and unit notices with clamp, empty and delivery notices.

**Caller-controlled previews.** `limit` is a nonnegative integer, default 500, visibly clamped at 500. `limit: 0` is summary-only (returning `summary` and any `period_summaries` with empty `rates`) and skips automatic staging without acquiring a canvas; explicit `canvas_id` or `stage: true` still stages the full table even with `limit: 0`. For positive limits, `limit` bounds inline pages and staged previews without affecting source rows, `summary`, `period_summaries`, counts, bounds, or the complete staged table. Nonempty inline zero-limit continuation points to the first observation and requires a positive limit to advance; staged results continue through SQL.

**Historical discovery.** `fx_list_currencies` with `include_retired=true` merges the statutory catalog with current v1 membership and optional ECB coverage. Each appended currency is marked `retired: true`. Adoption dates and legal factors remain available if the coverage lookup fails. The current-only resource uses market discovery.

**Conversion precision.** Market conversions return the JavaScript-number product `amount * rate`. For statutory legs the original factors are applied through EUR, `(amount / baseLeg) * quoteLeg`, without rounding to currency units. If `amount / baseLeg` is zero, subnormal, or infinite, use `amount * rate` to preserve the result when representable. Identity preserves the amount.

## Known Limitations

- **Market data.** Frankfurter v1 supplies observed rates. Optional official ECB currency metadata supplies historical coverage bounds. Statutory euro factors come from the regulation and remain available when optional metadata is missing.
- **Daily data.** Market quotes use the latest served publication date. A wholly statutory result uses the requested day, or today in UTC for `latest`.
- **Historical start: 1999-01-04.** Dates before that return `{"message":"not found"}`.
- **Market attribution.** Frankfurter v1 payloads do not identify individual providers.
- **BGN was present in 2024 data but absent in 2026 data.** The currency set can change over time as currencies enter/exit ECB scope; `fx_list_currencies` reflects the current set.

---

## API Reference

**Base URL:** `https://api.frankfurter.dev/v1`

| Endpoint | Params | Notes |
|:---------|:-------|:------|
| `GET /currencies` | — | Returns `{ code: name }` map |
| `GET /latest` | `base`, `symbols`, `amount` | Returns latest fix. `date` in response = actual rate date. |
| `GET /{date}` | `base`, `symbols`, `amount` | Date format: `YYYY-MM-DD`. A date with no published fix (weekend, TARGET holiday, or the day's fix not yet published) snaps silently to the prior published date. |
| `GET /{start}..{end}` | `base`, `symbols`, `amount` | Range query. `rates` keyed by date string (business days only). |

**Error shape:** `{ "message": "not found" }` — flat, no code field. HTTP 200 on valid requests; 4xx on malformed routes.

**Date-snap behavior:** Querying a Saturday returns the Friday rate but with `"date": "YYYY-MM-DD"` set to Friday — the API does not indicate the snap. The same happens for a TARGET holiday and for a same-day request made before that day's fix is published. The server detects the snap by comparing requested date vs returned date, and its wording names all three causes without asserting one.

**Rate limits:** Not documented; Cloudflare-fronted. Observed < 200ms per call. Cache headers: `Cache-Control: public, max-age=86400` on latest; no caching on historical.
