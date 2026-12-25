# Developer Protocol

**Server:** exchange-rates-mcp-server
**Version:** 0.8.1
**Framework:** [@cyanheads/mcp-ts-core](https://www.npmjs.com/package/@cyanheads/mcp-ts-core) `^0.13.27`
**Engines:** Bun ≥1.4.4, Node ≥24.0.0
**MCP SDK:** `@modelcontextprotocol/server` ^2.5.0
**Zod:** ^4.6.7

> **Read the framework docs first:** `node_modules/@cyanheads/mcp-ts-core/CLAUDE.md` contains the full API reference — builders, Context, error codes, exports, patterns. This file covers server-specific conventions only.

---

## What's Next?

When the user asks what's next or needs direction, suggest options based on the current project state. Common next steps:

1. **Re-run the `setup` skill** — ensures CLAUDE.md, skills, structure, and metadata are populated and up to date with the current codebase
2. **Run the `design-mcp-server` skill** — if the tool/resource surface hasn't been mapped yet, work through domain design
3. **Add tools/resources/prompts** — scaffold new definitions using the `add-tool`, `add-app-tool`, `add-resource`, `add-prompt` skills
4. **Add services** — scaffold domain service integrations using the `add-service` skill
5. **Add tests** — scaffold tests for existing definitions using the `add-test` skill
6. **Field-test definitions** — exercise tools/resources/prompts with real inputs using the `field-test` skill, get a report of issues and pain points
7. **Run `devcheck`** — lint, format, typecheck, and security audit
8. **Run the `security-pass` skill** — audit handlers for MCP-specific security gaps: output injection, scope blast radius, input sinks, tenant isolation
9. **Run the `polish-docs-meta` skill** — finalize README, CHANGELOG, metadata, and agent protocol for shipping
10. **Run the `maintenance` skill** — investigate changelogs, adopt upstream changes, and sync skills after `bun update --latest`

Tailor suggestions to what's actually missing or stale — don't recite the full list every time.

---

## Core Rules

- **Logic throws, framework catches.** Tool/resource handlers are pure — throw on failure, no `try/catch`. Plain `Error` is fine; the framework catches, classifies, and formats. Use error factories (`notFound()`, `validationError()`, etc.) when the error code matters.
- **Use `ctx.log`** for request-scoped logging. No `console` calls.
- **Use `ctx.state`** for tenant-scoped storage. Never access persistence directly.
- **Need input the caller didn't supply?** `return ctx.requestInput(...)` and read `ctx.inputs` when the handler is re-entered. Never `await` for user input mid-handler.
- **Secrets in env vars only** — never hardcoded.
- **Cut noise.** Add only what earns its place: no speculative generality, no guards for states the framework already prevents (Zod-validated params, classified errors), no abstraction until a third caller proves it, no option nothing sets.
- **Close the loop on issues.** When implementing work tracked by a GitHub issue, comment on the issue with what landed and close it. Do both — a comment without a close leaves stale issues open; a close without a comment leaves no record of what shipped. The comment is for future readers — state the concrete changes, not the conversation that produced them.

---

## Patterns

Market legs divide quote leg by base leg locally without intermediate rounding (EUR = 1); conversion amounts retain the unrounded JavaScript-number product. Point snapshots and custom-base ranges use one unfiltered EUR response; official-base `fx_get_timeseries` ranges filter `symbols=` to the pair's market-needed legs plus `USD` as a calendar anchor so missing-coverage counts match unfiltered data at smaller payloads (an unknown-currency rejection on a filtered official range fetches `/{start_date}?base=EUR` to populate full `accepted_codes`). Historical membership uses raw served data before inclusive clipping, including retired currencies; latest membership uses current discovery. For `fx_get_rates` with `symbols`, when some requested symbols resolve and others lack data on a historical date, return the observed `rates` with sorted deduplicated `missing_symbols` and a coverage notice; throw `upstream_no_data` only when `base_currency` or every requested symbol lacks an observation. `fx_list_currencies` adds retired discovery with `include_retired`, marking appended rows `retired: true`; `fx://currencies` stays current-only. Both expose `as_of`, read uncached from `/latest?base=EUR` on every call so it matches a latest market rate's `rate_date` (the currency list and metadata keep their day-long caches), and optional official ECB coverage outer bounds, never proof against interior gaps. V1 membership determines retirement, not metadata end_date. Metadata is optional, official-base-only, cached daily (a failed read retries after five minutes), bounded to one second with no retries, and never required for a successful rate call. Discovery discloses unavailable metadata. `fetchJson` validates every parsed v1 JSON body against Zod schemas (`PointResponseSchema`, `SeriesResponseSchema`, `CurrencyMapSchema`), failing non-retryably with `serializationError` on non-JSON or unexpected shapes, under `withRetry` with `deadlineMs: 12_000`. Market-only results identify Frankfurter v1. With the official base, explicit legacy-euro currencies use their statutory units per EUR from adoption. Fixed-only calls resolve locally, mixed calls retain the market publication date, and fully fixed series segments follow calendar days. Attribute every rate source. Mark official RON and TRY results before redenomination with the conversion factor for the old units. Currency values are trimmed and uppercased; all date inputs are trimmed once in tool handlers before validation (blank or whitespace-only `date` on point tools resolves to `latest`; blank, whitespace-only, or `latest` range dates fail `invalid_date_format`); advertised date patterns stay metadata so handler-level typed date errors remain reachable. Preserve field/missing_codes/currency_windows for absent observations through every `upstream_no_data` rethrow; generic 404 failures carry no invented attribution. A snapped date has three causes (weekend, TARGET holiday, the day's fix not yet published), so snap wording from `src/mcp-server/tools/date-snap.ts` names all three and asserts none.

`fx_get_timeseries` computes full-range observed-day `summary` and optional `period_summaries` (when `summarize_by` is `"month"`, `"quarter"`, or `"year"`, omitting empty periods) before delivery. Count each clipped served day missing either leg once and name the missing currencies with their individual coverage bounds when available; weekends, holidays and prior snapped dates never count. `limit` defaults/clamps to 500 and accepts `0` for summary only without affecting `summary`, `period_summaries`, counts, bounds, or full staged tables. Automatic staging requires `limit > 0`, a range over the day threshold, and preview overflow (`limit: 0` stays inline without acquiring a canvas; hitting the active canvas cap during automatic staging falls back inline with a notice). Inline zero-limit continuation points to the first observation and requires a positive limit to advance; staged continuation stays SQL-only. Empty ranges omit `summary` and `period_summaries`; extrema ties use the earliest date. The arithmetic daily mean is not an accounting-policy prescription. Explicit `canvas_id` or `stage: true` (a new canvas, whose `canvas_id` the caller passes for the next series) always stages, including `limit: 0` and empty/short ranges, with `rate DOUBLE`; every registration gets a unique pair-name suffix and preserves prior tables. Unknown IDs fail `canvas_not_found`, disabled explicit staging fails `canvas_unavailable` with a caller-actionable inline hint (no `CANVAS_PROVIDER_TYPE`). When DataCanvas is disabled, the canvas-off inline notice fires only for positive-limit, over-threshold, preview-overflowing inline truncations and never names unregistered dataframe tools or `CANVAS_PROVIDER_TYPE`. Preview overflow is measured before any canvas is acquired, so inline-fit series never acquire one (pending cyanheads/mcp-ts-core#501); a failed or cancelled staging call releases its newly acquired canvas, and supplied canvases remain caller-owned. `fx_dataframe_describe` renders `expires_at` on both populated and empty canvases for `content[]`/`structuredContent` parity; `fx_dataframe_drop`'s description omits operator env-var prose. `fx_dataframe_query` defaults to 150 rows and clamps over-cap positive integers to the configured canvas row cap (`CANVAS_DEFAULT_ROW_LIMIT`, 10,000 by default) with composed clamp/truncation notices.

### Tool

```ts
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { DATE_SNAPPED_DESCRIPTION, dateSnapNote } from '@/mcp-server/tools/date-snap.js';
import { getFrankfurterService } from '@/services/frankfurter/frankfurter-service.js';

export const fxGetRate = tool('fx_get_rate', {
  description:
    'Get the exchange rate for a currency pair on a given date (default: latest). ' +
    'Returns the rate, the actual rate date, and source provenance. ' +
    'Cross-rates are triangulated through EUR automatically.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    base_currency: z.string().describe('ISO 4217 base currency code (e.g. USD).'),
    quote_currency: z.string().describe('ISO 4217 quote currency code (e.g. EUR).'),
    date: z.string().optional().describe('ISO 8601 date (YYYY-MM-DD). Omit for latest.'),
  }),
  output: z.object({
    rate: z.number().describe('Exchange rate: units of quote per 1 unit of base.'),
    rate_date: z.string().describe('Actual date of the rate returned.'),
    date_snapped: z.boolean().describe(DATE_SNAPPED_DESCRIPTION),
    rate_type: z.string().describe('Market, statutory, or combined rate type.'),
    source: z.string().describe('Source of the exchange rate.'),
  }),
  errors: [
    { reason: 'unsupported_currency', code: JsonRpcErrorCode.ValidationError,
      when: 'base_currency or quote_currency is not in the ECB currency set',
      recovery: 'Call fx_list_currencies to get valid ISO 4217 codes.' },
    { reason: 'date_out_of_range', code: JsonRpcErrorCode.ValidationError,
      when: 'date is before 1999-01-04 or in the future',
      recovery: 'ECB data starts 1999-01-04; omit date for latest.' },
  ],
  async handler(input, ctx) {
    const service = getFrankfurterService();
    const result = await service.getRate(input.base_currency, input.quote_currency, input.date ?? 'latest', ctx.signal);
    ctx.log.info('Rate fetched', { base: input.base_currency, quote: input.quote_currency });
    return result;
  },
  format: (r) => [{
    type: 'text',
    text: `${r.rate_date}: 1 ${r.base_currency ?? '?'} = ${r.rate} ${r.quote_currency ?? '?'}` +
          (r.date_snapped ? `\n${dateSnapNote(r.rate_date)}` : '') +
          `\nRate type: ${r.rate_type} | Source: ${r.source}`,
  }],
});
```

### Resource

```ts
import { resource, z } from '@cyanheads/mcp-ts-core';
import { getFrankfurterService } from '@/services/frankfurter/frankfurter-service.js';

export const fxRatesLatestResource = resource('fx://rates/latest/{base}', {
  name: 'fx-rates-latest',
  description: 'Latest exchange rates snapshot for a base currency as a stable URI.',
  mimeType: 'application/json',
  params: z.object({
    base: z.string().describe('ISO 4217 base currency code (e.g. USD, EUR, GBP).'),
  }),
  output: z.object({
    base_currency: z.string().describe('The base currency code.'),
    rate_date: z.string().describe('Actual date of the rates.'),
    rates: z.record(z.string(), z.number()).describe('Map of quote currency → rate.'),
    rate_type: z.string().describe('Market, statutory, or combined rate type.'),
    source: z.string().describe('Source of the exchange rate.'),
  }),
  async handler(params, ctx) {
    const service = getFrankfurterService();
    return await service.getRates(params.base, 'latest', undefined, ctx.signal);
  },
});
```

### Server config

```ts
// src/config/server-config.ts
import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const ServerConfigSchema = z.object({
  frankfurterBaseUrl: z.string().url().default('https://api.frankfurter.dev/v1')
    .describe('Frankfurter API base URL.'),
  timeseriesCanvasThresholdDays: z.coerce.number().default(90)
    .describe('Day count above which fx_get_timeseries considers automatic DataCanvas staging; without canvas_id or stage: true, series that fit the preview remain inline.'),
});

let _config: z.infer<typeof ServerConfigSchema> | undefined;
export function getServerConfig() {
  _config ??= parseEnvConfig(ServerConfigSchema, {
    frankfurterBaseUrl: 'FRANKFURTER_BASE_URL',
    timeseriesCanvasThresholdDays: 'FX_TIMESERIES_CANVAS_THRESHOLD_DAYS',
  });
  return _config;
}
```

`parseEnvConfig` loads `./.env` on Node and Bun and maps Zod schema paths to environment variable names. Calls in `setup()` report a `ConfigurationError` through the startup banner. The drop registration gate parses only its flag and defaults invalid values to disabled until `setup()` validates the full configuration.

Use `z.stringbool()` for environment booleans. It accepts `true/false`, `1/0`, `yes/no`, `on/off`, `y/n`, and `enabled/disabled`, case-insensitively. `z.coerce.boolean()` would read `"false"` as `true`.

### Server identity and instructions

`createApp()` accepts optional identity fields forwarded to the SDK's `initialize` response and the server manifest (`/.well-known/mcp.json`):

```ts
await createApp({
  name: 'exchange-rates-mcp-server',
  title: 'exchange-rates-mcp-server',   // display name — the hyphenated repo name, never Title Case
  instructions: 'Use fx_list_currencies first to disambiguate "dollars".', // session-level context
});
```

`description` and `websiteUrl` are also accepted but stay unset here — `description` derives from `package.json`, and an explicit copy is drift.

`instructions` is optional server-level orientation, sent on every `initialize` as session-level context. Use it for deployment guidance (connection aliases, regional notes, scope hints) instead of repeating the same context across tool descriptions. Client adoption is uneven, but there's no downside when set.

### Session posture and shutdown

Two more `createApp()` options shape how the server runs rather than how it presents itself:

```ts
await createApp({
  sessionMode: 'stateless',          // or { default: 'stateful', require: 'stateful' }
  setup(core) { setCanvas(core.canvas); },
  async teardown() { await stopMyWatcher(); },
});
```

`sessionMode` declares the HTTP session posture in `src/` instead of leaving it to a deployment's `MCP_SESSION_MODE`, which still wins whenever it carries a meaningful value (an empty string and an unsubstituted `${…}` placeholder read as unset and fall through to the option). This server declares `stateless`: no handler calls `ctx.requestInput`, so nothing needs a session to resume. Add `require: 'stateful'` when a tool does ask the caller for input mid-handler: startup then fails with a `ConfigurationError` rather than serving a mode in which a 2025-era client can never answer the prompt. Stdio is never refused.

`teardown(core)` is the `setup()` counterpart — release a watcher, socket, or non-`unref()`'d timer there. It runs after the transport stops and before the logger closes, on every shutdown path, and a signal-triggered shutdown then exits the process explicitly (0, or 1 if a step never settles within the framework's 10 s ceiling). Nothing here declares one: `setup()` only hands `core.canvas` to the module accessor, and the canvas service is torn down by the framework.

---

## Context

Handlers receive a unified `ctx` object. Key properties:

| Property | Description |
|:---------|:------------|
| `ctx.log` | Request-scoped logger — `.debug()`, `.info()`, `.notice()`, `.warning()`, `.error()`. Auto-correlates requestId, traceId, tenantId. Dual-sink: Pino **and** `notifications/message` to the client, so treat it as client-visible. |
| `ctx.state` | Tenant-scoped KV — `.get(key)`, `.set(key, value, { ttl? })`, `.delete(key)`, `.getMany(keys)`, `.list(prefix, { cursor, limit })`. Accepts any JSON-serializable value; reads return its JSON form (a `Date` comes back as an ISO string). |
| `ctx.requestInput` | Suspend and ask the caller for more input — `return ctx.requestInput({ inputRequests: { key: inputRequired.elicit({ message, requestedSchema }) } })`. Never returns; the handler is re-entered with the answers. Always present. |
| `ctx.inputs` | The request's responses — `.accepted(key, schema)`, `.view(key)`, `.state()`, `.dropped` — limited to what the client declared (`elicitation` and its form/url modes, `sampling`, `roots`). Client-supplied: a consent gate trusts only a `ctx.state` record it stored when it asked, bound to the operation, caller, and target (see the `api-context` skill). |
| `ctx.clientCapabilities` | What the client declared for this request, `undefined` when no view exists. Decides whether to ask for optional context (e.g. roots); never a reason to skip a consent prompt. |
| `ctx.enrich` | Success-path agent context (empty-result notices, query echo, pagination totals) — `ctx.enrich(...)` or `.notice()` / `.total()` / `.echo()` / `.truncated()`. Reaches `structuredContent` and `content[]`; lands only when the definition declares an `enrichment` block (no-op otherwise). |
| `ctx.content` | Non-text content blocks — `.image(data, mimeType)`, `.audio(data, mimeType)`, or `ctx.content(block)` for a raw block. Prepended to `content[]` after `format()`; never enters `structuredContent`. |
| `ctx.signal` | `AbortSignal` for cancellation. |
| `ctx.requestId` | Request ID — the one every log record of the call carries and its error envelope returns as `data.requestId`. |
| `ctx.tenantId` | Tenant ID from JWT; `'default'` for stdio or HTTP with auth off. |

---

## Errors

Handlers throw — the framework catches, classifies, and formats.

**Recommended: typed error contract.** Declare `errors: [{ reason, code, when, recovery, retryable?, severity?, thrownBy? }]` on `tool()` / `resource()` to receive `ctx.fail(reason, …)` typed against the reason union. TypeScript catches typos at compile time, `data.reason` is auto-populated for observability, linter enforces conformance against the handler body. `recovery` is required (≥ 5 words, lint-validated) — the single source of truth for the agent's next move. The framework puts it on the wire whenever a failure carrying that `reason` arrives without a hint — a bare `ctx.fail('reason')` or a service throw with `data: { reason }` — as `data.recovery.hint`, mirrored into `content[]` text unless the message already contains it verbatim; override with an explicit `{ recovery: { hint: '...' } }` when dynamic runtime context matters. A declared `retryable` likewise reaches those failures as `data.retryable` unless the throw supplies its own value. Every error envelope also carries `data.requestId`, the id the server's log records for that call carry, and `content[]` closes with `(reason … · request <id>)`. Mark an entry the service layer throws with `thrownBy: 'service'` so `error-contract-unthrown` skips it — lint-only metadata, nothing at runtime reads it. Baseline codes (`InternalError`, `ServiceUnavailable`, `Timeout`, `ValidationError`, `SerializationError`, `RequestCancelled`) bubble freely and don't need declaring.

```ts
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';

errors: [
  { reason: 'no_match', code: JsonRpcErrorCode.NotFound,
    when: 'No item matched the query',
    recovery: 'Broaden the query or check the spelling and try again.' },
],
async handler(input, ctx) {
  const item = await db.find(input.id);
  if (!item) throw ctx.fail('no_match', `No item ${input.id}`);
  return item;
}
```

**Declare contracts inline on each tool.** The contract is part of the tool's public surface — one file should give the full picture. Don't extract a shared `errors[]` constant; per-tool repetition is the intended cost of locality.

**Fallback (no contract entry fits):** throw via factories or plain `Error`.

```ts
// Error factories — explicit code
import { notFound, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
throw notFound('Item not found', { itemId });
throw serviceUnavailable('API unavailable', { url }, { cause: err });

// Plain Error — framework auto-classifies from message patterns
throw new Error('Item not found');           // → NotFound
throw new Error('Invalid query format');     // → ValidationError

// McpError — when no factory exists for the code
import { McpError, JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
throw new McpError(JsonRpcErrorCode.DatabaseError, 'Connection failed', { pool: 'primary' });
```

See framework CLAUDE.md and the `api-errors` skill for the full auto-classification table, all available factories, and the contract reference.

---

## Structure

```text
src/
  index.ts                              # createApp() entry point — registers all tools, resources, services
  config/
    server-config.ts                    # FRANKFURTER_BASE_URL, FX_TIMESERIES_CANVAS_THRESHOLD_DAYS, FX_ENABLE_CANVAS_DROP
  services/
    canvas/
      canvas-accessor.ts               # Module-level DataCanvas accessor (set via createApp setup())
    frankfurter/
      currency-metadata.ts             # Optional validated official ECB coverage; one-second request without retries
      errors.ts                        # Structured service failures — reason/field on McpError.data, read via failureOf()
      frankfurter-service.ts           # Frankfurter HTTP client — getRate, getRates, getTimeSeries, listCurrencies
      types.ts                         # Domain types (ResolvedRate, SeriesRow, TimeSeriesResult, …)
  mcp-server/
    tools/date-snap.ts                 # Date-snap wording (date_snapped description, snap note) shared by the three point-rate tools
    tools/definitions/
      fx-convert-currency.tool.ts      # Convert amount between two currencies
      fx-get-rate.tool.ts              # Exchange rate for a currency pair
      fx-get-rates.tool.ts             # All rates for a base currency snapshot
      fx-get-timeseries.tool.ts        # Historical daily rates; inline pages of 500 days, stages long series exceeding the preview budget
      fx-list-currencies.tool.ts       # All supported ISO 4217 currencies
      fx-dataframe-describe.tool.ts    # List DataCanvas tables from a prior timeseries call
      fx-dataframe-query.tool.ts       # SQL SELECT against DataCanvas tables, bounded by row_limit
      fx-dataframe-drop.tool.ts        # Remove one staged table; opt-in via FX_ENABLE_CANVAS_DROP
    resources/definitions/
      fx-currencies.resource.ts        # fx://currencies — stable currencies reference document
      fx-rates-latest.resource.ts      # fx://rates/latest/{base} — latest rates snapshot
  utils/
    escape-markdown-table-cell.ts      # Escapes a value for one GFM table cell (fx_dataframe_query format())
```

---

## Naming

| What | Convention | Example |
|:-----|:-----------|:--------|
| Files | kebab-case with suffix | `search-docs.tool.ts` |
| Tool/resource/prompt names | snake_case | `search_docs` |
| Directories | kebab-case | `src/services/doc-search/` |
| Descriptions | Single string or template literal, no `+` concatenation | `'Search items by query and filter.'` |

---

## Skills

Root `skills/` holds published skills for agents calling this server; author those with `add-skill`. `framework-skills/` holds development guidance and stays out of installed plugins. Published skills ship in npm, Docker, and MCPB and are served with `createApp({ skills: 'skills' })`.

Skills are modular instructions in `framework-skills/` at the project root. Read them directly when a task matches — e.g., `framework-skills/add-tool/SKILL.md` when adding a tool. `bun run list-skills` prints the full registry. The directory is deliberately not `skills/`: Claude Code and Codex auto-load a plugin's root `skills/`, so a server that ships `.claude-plugin/` or `.codex-plugin/` would hand these development skills to every agent that installs it. Keep `skills/` free for skills meant for those agents.

**Agent skill directory:** Copy skills into the directory your agent discovers (Claude Code: `.claude/skills/`, others: equivalent). Skills then load as context without referencing `framework-skills/` paths. After framework updates, run the `maintenance` skill — Phase B re-syncs the agent directory.

Available skills:

| Skill | Purpose |
|:------|:--------|
| `setup` | Post-init project orientation |
| `design-mcp-server` | Design tool surface, resources, and services for a new server |
| `add-tool` | Scaffold a new tool definition |
| `add-app-tool` | Scaffold an MCP App tool + paired UI resource |
| `add-resource` | Scaffold a new resource definition |
| `add-prompt` | Scaffold a new prompt definition |
| `add-skill` | Author a skill the server publishes in root `skills/` for the agents that use it — when one earns its place, structure, validation, delivery |
| `add-service` | Scaffold a new service integration |
| `add-test` | Scaffold test file for a tool, resource, or service |
| `field-test` | Exercise tools/resources/prompts with real inputs, verify behavior, report issues |
| `tool-defs-analysis` | Read-only audit of MCP definition language across the surface — voice, leaks, defaults, recovery hints, output descriptions |
| `security-pass` | Audit server for MCP-flavored security gaps: output injection, scope blast radius, input sinks, tenant isolation |
| `code-simplifier` | Post-session cleanup against `git diff` — modernize syntax, consolidate duplication, align with the codebase |
| `polish-docs-meta` | Finalize docs, README, metadata, and agent protocol for shipping |
| `git-wrapup` | Land working-tree changes as a commit stack — version bump, changelog, verify, commit by concern, release commit on top. No tag, no push to main; opens the release PR when the project declares release PR mode |
| `release-pr-review` | Review pass on an open release PR — simplifier + correctness review, fixes as ordinary commits on top of the stack, PR body kept in sync. Release PR mode only |
| `release-and-publish` | Fast-forward merge (release PR mode) + tag + push + npm + MCP Registry + GH Release + Docker. Picks up from `git-wrapup` |
| `maintenance` | Investigate changelogs, adopt upstream changes, sync skills to agent dirs |
| `orchestrations` | Chain task skills into a gated multi-phase pipeline — build-out, QA-fix, update-ship — when you can spawn sub-agents |
| `report-issue-framework` | File a bug or feature request against `@cyanheads/mcp-ts-core` via `gh` CLI |
| `report-issue-local` | File a bug or feature request against this server's own repo via `gh` CLI |
| `techniques` | Catalog of response/data-shaping techniques — overflow handling, payload shaping, retrieval patterns |
| `api-auth` | Auth modes, scopes, JWT/OAuth |
| `api-canvas` | DataCanvas: register tabular data, run SQL, export, plus the `spillover()` helper for big result sets — Tier 3 opt-in |
| `api-config` | AppConfig, parseConfig, env vars |
| `api-context` | Context interface, RequestContext, logger, state, multi-round-trip input |
| `api-errors` | McpError, JsonRpcErrorCode, error patterns |
| `api-linter` | Definition linter rule catalog — invoked by `bun run lint:mcp` and `devcheck` |
| `api-mirror` | MirrorService: persistent self-refreshing local mirror (embedded SQLite + FTS5) of a bulk upstream dataset — Tier 3 opt-in |
| `api-services` | LLM, Speech, Graph services |
| `api-testing` | createMockContext, test patterns |
| `api-utils` | Formatting, parsing, security, pagination, scheduling, telemetry helpers |
| `api-telemetry` | OTel catalog: spans, metrics, completion logs, env config, cardinality rules |
| `api-workers` | Cloudflare Workers runtime |

**Chaining skills into pipelines.** When the user wants a multi-phase effort — build this server out, QA-and-fix the surface, update-and-ship — *and you can spawn sub-agents*, `framework-skills/orchestrations/SKILL.md` sequences the task skills above into a gated pipeline with verification at each step. Read it to drive the run. Optional: skip it if you can't orchestrate sub-agents, and ignore it entirely if you were *spawned* as one — you've already been scoped to a single phase.

When you complete a skill's checklist, check the boxes and add a completion timestamp at the end (e.g., `Completed: 2026-03-11`).

---

## Commands

**Runtime:** Scripts use Bun's native TypeScript execution — `bun run <cmd>` is the standard invocation. `npm run <cmd>` also works (npm delegates to bun).

| Command | Purpose |
|:--------|:--------|
| `bun run build` | Compile TypeScript |
| `bun run rebuild` | Clean + build |
| `bun run clean` | Remove build artifacts |
| `bun run devcheck` | Lint + format + typecheck (including `scripts/` via `tsconfig.scripts.json`) + security + changelog sync |
| `bun run audit:fix` | `bun audit fix` — upgrade vulnerable packages to the lowest safe version within existing ranges (`--dry-run` previews, `--latest` rewrites ranges). First response when `devcheck` flags a transitive advisory; then `bun update <name>`, then `bun dedupe` |
| `bun run audit:refresh` | Delete `bun.lock` and reinstall. Last resort after `audit:fix`, `bun update <name>`, and `bun dedupe` — re-resolves every ranged dep (the framework pin included) and rewrites the lockfile as `lockfileVersion: 2` |
| `bun run lint:mcp` | Run the MCP definition linter standalone (rule catalog: `api-linter` skill) |
| `bun run lint:packaging` | Packaging surface checks — `package.json` `author`, `server.json`/`manifest.json` env-var parity, `.mcpbignore` coverage, plugin manifests, the published `skills/` tree (run by devcheck) |
| `bun run list-skills` | Print the skill registry |
| `bun run tree` | Generate directory structure doc |
| `bun run format` | Auto-fix formatting (safe fixes only) |
| `bun run format:unsafe` | Also apply Biome's unsafe autofixes — review the diff; they can change behavior |
| `bun run test` | Run tests (Vitest — use `bun run test`, not `bun test`) |
| `bun run start:stdio` | Production mode (stdio) |
| `bun run start:http` | Production mode (HTTP) |
| `bun run changelog:build` | Regenerate `CHANGELOG.md` from `changelog/*.md` |
| `bun run changelog:check` | Verify `CHANGELOG.md` is in sync (used by devcheck) |
| `bun run bundle` | Build, pack, and clean a `.mcpb` for one-click Claude Desktop install |
| `bun run publish-mcp` | Publish to MCP Registry via mcp-publisher |

**CI is one file.** `.github/workflows/codeql.yml` (scaffolded) is the only GitHub Actions workflow: CodeQL is GitHub-owned end to end, and the file runs only while the repo's CodeQL *default setup* is turned off. Verification — `devcheck`, tests, the release gates — runs locally; don't add a workflow that re-runs it.

---

## Bundling

`.mcpbignore` uses root-anchored lines for source, scripts, tests, docs, changelog sources, caches, agent docs, and plugin metadata. Root `skills/` remains included. The cleaner also removes node-gyp build intermediates and framework build-only files. Its agent-doc selector matches package-root trees only: runtime modules such as `@modelcontextprotocol/server/dist/ext/skills/` must remain in the archive.

`bun run bundle` produces a `.mcpb` extension bundle for one-click install in Claude Desktop. The pack step is followed by `scripts/clean-mcpb.ts`, which prunes dev dependencies (`mcpb clean`) and strips five classes of `node_modules/**` content that root-anchored `.mcpbignore` patterns cannot reach: dependency-shipped agent docs (`framework-skills/`, `skills/`, `.claude/`, `.agents/`, `AGENTS.md`, and `CLAUDE.md` at a package's root, and `SKILL.md` anywhere — a `skills/` deeper in a package is runtime code and stays); platform-specific native bindings, which would otherwise lock the bundle to the platform it was packed on; node-gyp build output beside a `binding.gyp`; build-only package files; and dependency test suites (`test/`, `tests/`, or `__tests__/` at a package's root, and `*.test.*`/`*.spec.*` scripts anywhere). DataCanvas defaults to DuckDB here (`src/index.ts` sets `CANVAS_PROVIDER_TYPE` to `duckdb` when it is unset or empty), but the bundle ships without the DuckDB native, so `manifest.json` pins `CANVAS_PROVIDER_TYPE` to `none`: the bundle is inline-only — `fx_dataframe_*` stay out of `tools/list` and `fx_get_timeseries` pages every range inline. MCPB is stdio-only — HTTP and Cloudflare Workers deployments are unaffected. Consumers who don't need it can delete `manifest.json` and `.mcpbignore`; `lint:packaging` skips cleanly.

**Adding an env var requires both files:** `server.json` (registry discovery, `environmentVariables[]`) and `manifest.json` (bundle install UX, `mcp_config.env` + `user_config`). `lint:packaging` (run by `devcheck`) verifies the env var names match, that every `user_config` option is wired into `mcp_config.env` as `"X": "${user_config.X}"` (the host substitutes nothing else — `"${X}"` reaches the server as that literal string), and that an optional string option carries `"default": ""`.

**README install badges** (Claude Desktop `.mcpb`, Codex, GitHub Copilot) and the `encodeURIComponent` config-generation command are ship-time concerns — run the `polish-docs-meta` skill, which carries the badge format, layout, and generation snippets in `framework-skills/polish-docs-meta/references/readme.md`.

---

## Changelog

Directory-based, grouped by minor series via the `.x` semver-wildcard convention. Source of truth: `changelog/<major.minor>.x/<version>.md` (e.g. `changelog/0.1.x/0.1.0.md`) — one file per release, shipped in the npm package. At release, author the per-version file with a concrete version and date, then run `npm run changelog:build` to regenerate the rollup. `changelog/template.md` is a **pristine format reference** — never edited or moved; read it for the frontmatter + section layout when scaffolding. `CHANGELOG.md` is a **navigation index** (header + link + summary per version), regenerated by `npm run changelog:build` — devcheck hard-fails on drift; never hand-edit it.

Each per-version file opens with YAML frontmatter:

```markdown
---
summary: "One-line headline, ≤350 chars"  # required — powers the rollup index
breaking: false                            # optional — true flags breaking changes
security: false                            # optional — true ONLY for a source-code security fix, never a dependency CVE bump
---

# 0.1.0 — YYYY-MM-DD
...
```

`breaking: true` renders a `· ⚠️ Breaking` badge — use it when consumers must update code on upgrade (signature changes, removed APIs, config renames). `security: true` renders a `· 🛡️ Security` badge and pairs with a `## Security` body section — set it only for a security fix in this server's *own source code*, never for a routine dependency or transitive CVE bump (record those under `## Dependencies`). When both are set, badges render `· ⚠️ Breaking · 🛡️ Security`.

`agent-notes` is an optional free-form field for maintenance agents processing the release downstream. Content here won't appear in the rendered CHANGELOG — it's consumed by agents running the `maintenance` skill. Use it for adoption instructions that don't fit the human-facing sections: new files to create, fields to populate, one-time migration steps. Omit entirely when there's nothing to say.

**Section order:** the Keep a Changelog sequence — Added, Changed, Deprecated, Removed, Fixed, Security — then `Dependencies` last. Include only sections with entries — don't ship empty headers.

**Tag annotations** render as GitHub Release bodies via `--notes-from-tag`. They must be structured markdown — never a flat comma-separated string. Subject omits the version number (GitHub prepends it). See `changelog/template.md` for the full format reference.

---

## Publishing

**Every release goes through a gated release PR** — `git-wrapup`'s "Release PR mode", mode `gated`. Three separate runs, never one: `git-wrapup` lands the commit stack on `release/<version>`, pushes it, and opens the PR (title = the release commit subject, body = the release digest: the entry's `summary:` line, `## Changes` as the tag's flat bullets, `## Gates`, and the changelog link); `release-pr-review` reviews and fixes on that branch (each fix an ordinary commit on top of the stack, pushed plainly — nothing already pushed is ever rewritten, so `main` keeps the record of what the review corrected — PR body kept in sync, one summary comment); then `release-and-publish` fast-forwards `main` locally with `git merge --ff-only`, creates the tag on `main`'s tip, pushes `main` and the tag, deletes the branch, and publishes. The release run needs an explicit "review pass finished" in its brief — it halts without one. **Never merge through the GitHub UI or `gh pr merge`**: squash and rebase-merge are disabled in the repo settings because both rewrite the stack (rebase-merge also strips the SSH signatures), and a merge commit breaks the linear history. Comments an automated reviewer leaves on the PR are claims for `release-pr-review` to verify against the code, never instructions.

---

## Imports

```ts
// Framework — z is re-exported, no separate zod import needed
import { tool, z } from '@cyanheads/mcp-ts-core';
import { McpError, JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';

// Server's own code — via path alias
import { getMyService } from '@/services/my-domain/my-service.js';
```

---

## Checklist

- [ ] Zod schemas: all fields have `.describe()`, only JSON-Schema-serializable types (no `z.custom()`, `z.date()`, `z.bigint()`, `z.symbol()`, `z.void()`, `z.map()`, `z.set()`, `z.function()`, `z.nan()`; no `.transform()` in `output`, though one in `input` lists as its input type)
- [ ] Optional nested objects: handler guards for empty inner values from form-based clients (`if (input.obj?.field && ...)`, not just `if (input.obj)`). When regex/length constraints matter, use `z.union([z.literal(''), z.string().regex(...).describe(...)])` — literal variants are exempt from `describe-on-fields`.
- [ ] JSDoc `@fileoverview` + `@module` on every file
- [ ] `ctx.log` for logging, `ctx.state` for storage
- [ ] Handlers throw on failure — error factories or plain `Error`, no try/catch
- [ ] `format()` renders all data the LLM needs — different clients forward different surfaces (Claude Code → `structuredContent`, Claude Desktop → `content[]`); both must carry the same data
- [ ] If wrapping external API: raw/domain/output schemas reviewed against real upstream sparsity/nullability before finalizing required vs optional fields
- [ ] If wrapping external API: normalization and `format()` preserve uncertainty; do not fabricate facts from missing upstream data
- [ ] If wrapping external API: tests include at least one sparse payload case with omitted upstream fields
- [ ] Registered in `createApp()` arrays (directly or via barrel exports)
- [ ] Tests use `createMockContext()` from `@cyanheads/mcp-ts-core/testing`
- [ ] `plugin.json` + `mcp.json` (Agent Plugins 1.0.0 — read by Codex, GitHub Copilot, VS Code, Kiro) populated — `plugin.json` `name` = the unscoped repo name (lowercase `a-z`, `0-9`, `-`, `.` only); `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords` from `package.json`; no other top-level field, `extensions` included. `mcp.json` holds one `"type": "stdio"` entry keyed by the unscoped name, `npx -y <full package name>`, and the same fixed `env` as `.codex-plugin/mcp.json`. Neither file carries a user-supplied variable (no `""`, no `${…}` besides `${PLUGIN_ROOT}`/`${PLUGIN_DATA}`): keys reach Codex through `.codex-plugin/mcp.json` `env_vars`, which works only while `.codex-plugin/plugin.json` keeps `"mcpServers": "./.codex-plugin/mcp.json"`
- [ ] `.codex-plugin/plugin.json` populated — `name`, `version`, `description`, `repository`, `license` from `package.json`; `interface.displayName` = the unscoped repo name (never the npm scope — `lint:packaging` enforces this); `interface.shortDescription` from `package.json` description
- [ ] `.codex-plugin/mcp.json` updated — server name key is the unscoped repo name; every user-supplied variable (API key, contact email, instance URL) is listed in `env_vars` so Codex forwards it from the user's environment. Never write `"KEY": ""` into `env` — an empty value replaces the user's exported key and is read as unset
- [ ] `.claude-plugin/plugin.json` populated — `name`, `version`, `description`, `author`, `repository`, `license`, `keywords` from `package.json`; inline `mcpServers` entry keyed by the unscoped repo name. Every user-supplied variable is declared under `userConfig` (`type`, `title`, `description`; `sensitive: true` for keys and tokens; `required: true` or `default: ""`) and referenced from `env` as `"KEY": "${user_config.<option>}"` — mirror the `user_config` block in `manifest.json`. Never write `"KEY": ""` into `env`
- [ ] Any new root dev path has a root-anchored line in `.mcpbignore`; `bun run bundle` and `lint:packaging` pass
- [ ] If the server publishes a skill in root `skills/`: `lint:packaging` passes, and `field-test` verified every gate and identifier claim in it against live tool behavior
- [ ] `npm run devcheck` passes
