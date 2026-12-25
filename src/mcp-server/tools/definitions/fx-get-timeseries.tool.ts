/**
 * @fileoverview fx_get_timeseries — historical daily rates for a currency pair over a date range.
 * @module mcp-server/tools/definitions/fx-get-timeseries.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import {
  CanvasIdSchema,
  type CanvasInstance,
  type ColumnSchema,
  spillover,
} from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '@/config/server-config.js';
import {
  fixedRatesSchema,
  formatFixedRates,
  RATE_SOURCE_DESCRIPTION,
  RATE_TYPE_DESCRIPTION,
} from '@/mcp-server/tools/statutory-rate-output.js';
import { getCanvas } from '@/services/canvas/canvas-accessor.js';
import {
  coverageSentence,
  failureOf,
  unsupportedCurrencyCodesOf,
} from '@/services/frankfurter/errors.js';
import {
  ECB_START_DATE,
  getFrankfurterService,
  isIsoDate,
  supportedBeforeV1,
} from '@/services/frankfurter/frankfurter-service.js';
import { redenominationNotice } from '@/services/frankfurter/redenomination.js';
import {
  MARKET_PROVENANCE,
  statutoryProvenance,
} from '@/services/frankfurter/statutory-euro-rates.js';
import type { SeriesRow, TimeSeriesResult } from '@/services/frankfurter/types.js';

/**
 * Most publication days one inline response carries — roughly two Frankfurter v1 years, ~21 KB
 * serialized across both response surfaces. Rows are date-keyed, so the continuation
 * is the next start_date rather than an offset.
 */
const INLINE_PAGE_SIZE = 500;

/** spillover()'s inline preview budget, in serialized characters (~10k tokens). */
const PREVIEW_CHARS = 40_000;

/**
 * Whether `rows` overflow the preview budget by spillover()'s own measure: the running
 * sum of each row's `JSON.stringify` length passing {@link PREVIEW_CHARS}. Deciding first
 * means an inline-fit series never acquires a canvas, so it still answers at the tenant
 * canvas cap. Mirrors spillover() until it can acquire lazily (cyanheads/mcp-ts-core#501).
 */
const overflowsPreview = (rows: readonly SeriesRow[]) => {
  let chars = 0;
  for (const row of rows) {
    chars += JSON.stringify(row).length;
    if (chars > PREVIEW_CHARS) return true;
  }
  return false;
};

type SummarizeBy = 'month' | 'quarter' | 'year';

interface SeriesSummary {
  change_pct: number;
  first: { rate: number; date: string };
  last: { rate: number; date: string };
  max: { rate: number; date: string };
  mean: number;
  min: { rate: number; date: string };
}

const observation = (row: SeriesRow) => ({ rate: row.rate, date: row.date });

/**
 * Compute full-interval summary statistics for chronologically ordered rows.
 * Ties on min/max retain the earliest observation date; change_pct is 0 for flat/single-day periods.
 */
const summarizeRows = (rows: readonly SeriesRow[]): SeriesSummary | undefined => {
  const first = rows[0];
  if (!first) return;
  let total = 0;
  let min = first;
  let max = first;
  let last = first;
  for (const row of rows) {
    total += row.rate;
    if (row.rate < min.rate) min = row;
    if (row.rate > max.rate) max = row;
    last = row;
  }
  return {
    mean: total / rows.length,
    min: observation(min),
    max: observation(max),
    first: observation(first),
    last: observation(last),
    change_pct: ((last.rate - first.rate) / first.rate) * 100,
  };
};

const periodKey = (date: string, by: SummarizeBy): string => {
  if (by === 'year') return date.slice(0, 4);
  if (by === 'month') return date.slice(0, 7);
  const month = Number(date.slice(5, 7));
  return `${date.slice(0, 4)}-Q${Math.ceil(month / 3)}`;
};

/** Group chronologically ordered rows into calendar period summaries, omitting empty periods. */
const summarizeByPeriod = (rows: readonly SeriesRow[], by: SummarizeBy) => {
  if (rows.length === 0) return;
  const periods: Array<{ period: string; rate_count: number } & SeriesSummary> = [];
  for (const [period, group] of Map.groupBy(rows, (row) => periodKey(row.date, by))) {
    const stats = summarizeRows(group);
    if (stats) periods.push({ period, rate_count: group.length, ...stats });
  }
  return periods;
};

/**
 * Column types of a staged series, matching `SeriesRow`. Declared rather than sniffed
 * from the preview: a series whose leading rates are whole numbers (an identity pair
 * is 1 every day) would otherwise stage `rate` as BIGINT.
 */
const SERIES_SCHEMA: ColumnSchema[] = [
  { name: 'date', type: 'VARCHAR', nullable: false },
  { name: 'rate', type: 'DOUBLE', nullable: false },
  { name: 'base_currency', type: 'VARCHAR', nullable: false },
  { name: 'quote_currency', type: 'VARCHAR', nullable: false },
];

export const fxGetTimeseries = tool('fx_get_timeseries', {
  inputAliases: {
    base: 'base_currency',
    quote: 'quote_currency',
    from_currency: 'base_currency',
    to_currency: 'quote_currency',
    symbol: 'quote_currency',
  },
  description: `Get historical rates over an inclusive date range. Market-dependent rates appear on Frankfurter v1 publication days with both legs available. Statutory euro factors apply to legacy currencies from adoption, with calendar-day rows when a statutory currency is paired with EUR or another active statutory currency. Missing-leg publication days produce coverage notices. summary covers all observations: arithmetic mean, earliest tied extrema, endpoints and percentage change. Set summarize_by ("month", "quarter", or "year") to also return chronological period_summaries over the full requested range; pair with limit: 0 for period rollups without daily rows or staging. limit bounds returned rows (default/max ${INLINE_PAGE_SIZE}); 0 returns summary only and skips automatic staging. Continue inline with next_start_date, the same end_date and a positive limit. With a positive limit, long ranges (>90 days by default) stage automatically beyond the 40,000-character preview budget, falling back inline if the active canvas cap is reached. canvas_id, or stage: true on a new canvas, always stages the complete series, including limit: 0 and short/empty results; either fails without DataCanvas, and an unknown canvas_id fails. Pass the returned canvas_id to stage another series beside it. Each registration preserves earlier tables with a unique table_name. spilled=true returns canvas_id and table_name; use fx_dataframe_describe then fx_dataframe_query for SQL. Without DataCanvas, omit canvas_id and stage to page inline.`,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  input: z.object({
    base_currency: z
      .string()
      .describe(
        'ISO 4217 base currency code (e.g. USD). Call fx_list_currencies to get valid codes.',
      ),
    quote_currency: z
      .string()
      .describe(
        'ISO 4217 quote currency code (e.g. EUR). Call fx_list_currencies to get valid codes.',
      ),
    start_date: z
      .string()
      .meta({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })
      .describe(
        'ISO 8601 start date (YYYY-MM-DD). Frankfurter v1 data starts 1999-01-04; fixed-only rates start at euro adoption. The first observation can be later than this start.',
      ),
    end_date: z
      .string()
      .meta({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })
      .describe(
        'ISO 8601 end date (YYYY-MM-DD). Must be >= start_date. Future dates are not supported.',
      ),
    canvas_id: CanvasIdSchema.optional().describe(
      'Existing canvas ID from a prior call; stages the complete series on it even for short or empty results, whatever stage says. Every call creates a uniquely named table. Omit it and set stage: true to stage on a new canvas; omit both for automatic staging or inline paging.',
    ),
    stage: z
      .boolean()
      .default(false)
      .describe(
        'true stages the complete series even when short or empty: on canvas_id when given, otherwise on a new canvas whose canvas_id is returned. To stage another series beside it, pass that canvas_id rather than stage: true again, since fx_dataframe_query reads one canvas at a time. false keeps automatic staging; canvas_id always stages.',
      ),
    limit: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Maximum observations returned in rates, default 500, clamped to 500. Use 0 for summary only (skips automatic staging; explicit canvas_id or stage: true still stages); continue inline with a positive limit. Does not affect summary, period_summaries, counts, bounds or the complete staged table.',
      ),
    summarize_by: z
      .enum(['month', 'quarter', 'year'])
      .optional()
      .describe(
        'Optional period rollup ("month", "quarter", or "year") returning period_summaries over all observed days in the requested range before limit, paging, or staging. Pair with limit: 0 for period statistics without daily rows or automatic staging.',
      ),
  }),
  output: z.object({
    base_currency: z.string().describe('Base currency code.'),
    quote_currency: z.string().describe('Quote currency code.'),
    start_date: z
      .string()
      .describe(
        'First observation date inside the requested range, including when limit is 0. Equals the requested start when the series is empty.',
      ),
    end_date: z
      .string()
      .describe(
        'Last observation date inside the requested range. Equals the requested end when the series is empty. It can extend beyond the returned preview.',
      ),
    rates: z
      .record(z.string(), z.number())
      .describe(
        'Date → rate map in date order, observed days inside the requested range only. Bounded by limit (default/max 500), and by the character budget for automatically staged previews. Empty for limit 0 or no observations. Inline partial results continue with next_start_date and a positive limit; staged tables retain every observation.',
      ),
    rate_count: z
      .number()
      .describe(
        'Total observation days inside the requested range. Includes all observations when rates is truncated. On a continuation it counts observations from that start_date onward.',
      ),
    summary: z
      .object({
        mean: z
          .number()
          .describe(
            'Unweighted arithmetic mean of all daily observations in the requested range; not an accounting-policy prescription.',
          ),
        min: z
          .object({
            rate: z.number().describe('Lowest rate.'),
            date: z.string().describe('Earliest date with the lowest rate.'),
          })
          .describe('Minimum observation.'),
        max: z
          .object({
            rate: z.number().describe('Highest rate.'),
            date: z.string().describe('Earliest date with the highest rate.'),
          })
          .describe('Maximum observation.'),
        first: z
          .object({
            rate: z.number().describe('First rate.'),
            date: z.string().describe('First observation date.'),
          })
          .describe('Chronologically first observation.'),
        last: z
          .object({
            rate: z.number().describe('Last rate.'),
            date: z.string().describe('Last observation date.'),
          })
          .describe('Chronologically last observation.'),
        change_pct: z.number().describe('Percentage change from first to last observation.'),
      })
      .optional()
      .describe(
        'Statistics over all observed days in the full clipped requested range before limit, paging or staging; omitted for empty ranges. Missing-leg coverage notices describe excluded served days. Continuations summarize their own requested interval.',
      ),
    period_summaries: z
      .array(
        z
          .object({
            period: z
              .string()
              .describe(
                'Calendar period key: YYYY-MM for month, YYYY-Q1 through YYYY-Q4 for quarter, or YYYY for year.',
              ),
            rate_count: z.number().describe('Number of observed days in this period (>= 1).'),
            mean: z
              .number()
              .describe(
                'Unweighted arithmetic mean of daily observations in this period; not an accounting-policy prescription.',
              ),
            min: z
              .object({
                rate: z.number().describe('Lowest rate in this period.'),
                date: z.string().describe('Earliest date with the lowest rate in this period.'),
              })
              .describe('Minimum observation in this period.'),
            max: z
              .object({
                rate: z.number().describe('Highest rate in this period.'),
                date: z.string().describe('Earliest date with the highest rate in this period.'),
              })
              .describe('Maximum observation in this period.'),
            first: z
              .object({
                rate: z.number().describe('First rate in this period.'),
                date: z.string().describe('First observation date in this period.'),
              })
              .describe('Chronologically first observation in this period.'),
            last: z
              .object({
                rate: z.number().describe('Last rate in this period (period-end rate).'),
                date: z.string().describe('Last observation date in this period.'),
              })
              .describe('Chronologically last observation in this period.'),
            change_pct: z
              .number()
              .describe(
                'Percentage change from first to last observation in this period (0 for single-observation or flat periods).',
              ),
          })
          .describe('Summary statistics for one calendar period with at least one observation.'),
      )
      .optional()
      .describe(
        'Chronological per-period statistics over all observed days in the full clipped requested range before limit, paging, or staging; present only when summarize_by is set and rate_count > 0. Periods with no observations are omitted.',
      ),
    truncated: z
      .boolean()
      .describe(
        'True when rates holds only part of the series: an inline page (next_start_date continues ' +
          'it) or a spilled preview (spilled is true). False when rates holds every observation ' +
          'in the requested range.',
      ),
    next_start_date: z
      .string()
      .optional()
      .describe(
        'Present only when an inline page was cut short: the first observation date not in rates. ' +
          'Pass it as start_date with the same end_date and a positive limit to get the next page. For limit 0 it is the first observation. Absent on the final page and staged results.',
      ),
    rate_type: z.string().describe(RATE_TYPE_DESCRIPTION),
    source: z.string().describe(RATE_SOURCE_DESCRIPTION),
    fixed_rates: fixedRatesSchema,
    spilled: z
      .boolean()
      .describe(
        'True when the complete result was staged on DataCanvas, either explicitly through canvas_id or stage: true, or automatically when limit is positive, the range exceeds the threshold and preview budget, and canvas capacity allows.',
      ),
    canvas_id: z
      .string()
      .optional()
      .describe(
        'Canvas ID — present when spilled is true. Pass to fx_dataframe_describe to inspect the ' +
          'staged table, then to fx_dataframe_query to run SQL.',
      ),
    table_name: z
      .string()
      .optional()
      .describe(
        'Canvas table name — present when spilled is true. Use it as the FROM target in ' +
          'fx_dataframe_query SQL; fx_dataframe_describe lists its columns.',
      ),
  }),

  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Discloses missing currency observations and known coverage bounds, restated historical units, and empty, clamped, paged or staged delivery.',
      ),
  },

  errors: [
    {
      reason: 'invalid_date_format',
      code: JsonRpcErrorCode.ValidationError,
      when: 'start_date or end_date is not a real calendar date written as YYYY-MM-DD.',
      recovery: 'Pass ISO 8601 calendar dates in YYYY-MM-DD form, for example 2024-06-01.',
    },
    {
      reason: 'unsupported_currency',
      code: JsonRpcErrorCode.ValidationError,
      when: 'base_currency or quote_currency is not available in the current discovery or served historical data.',
      recovery: 'Call fx_list_currencies to get the list of valid currency codes.',
    },
    {
      reason: 'date_out_of_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'start_date precedes 1999-01-04 without an applicable fixed-only rate, or end_date is in the future.',
      recovery: "Use start_date on or after 1999-01-04 and end_date on or before today's date.",
    },
    {
      reason: 'invalid_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'start_date is after end_date.',
      recovery: 'Ensure start_date is before or equal to end_date.',
    },
    {
      reason: 'upstream_no_data',
      code: JsonRpcErrorCode.NotFound,
      when: 'Both currencies are supported but Frankfurter v1 has no observation for a requested currency across this range.',
      recovery:
        "Request a range inside the currency's coverage bounds (currency_windows, or fx_list_currencies); bounds can contain gaps, so widen the range to find observed dates.",
    },
    {
      reason: 'canvas_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'An explicitly supplied canvas_id does not exist or has expired.',
      recovery:
        'Supply a live canvas ID from a recent response, set stage: true without canvas_id to stage on a new canvas, or omit both for automatic staging or inline paging.',
    },
    {
      reason: 'canvas_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'canvas_id or stage: true requests staging on a deployment with DataCanvas disabled.',
      recovery:
        'Omit canvas_id and stage to get the series inline; if the reply has next_start_date, continue from it.',
    },
  ],

  async handler(input, ctx) {
    const service = getFrankfurterService();
    const config = getServerConfig();
    const today = new Date().toISOString().slice(0, 10);
    const startDate = input.start_date.trim();
    const endDate = input.end_date.trim();

    /**
     * Format first. Every check below — the Frankfurter v1 epoch bound, the future bound, and
     * the start/end ordering — is a lexicographic string comparison, so a malformed
     * date silently reads as an out-of-range or reversed range instead of a bad date.
     */
    for (const [field, value] of [
      ['start_date', startDate],
      ['end_date', endDate],
    ] as const) {
      if (!isIsoDate(value)) {
        throw ctx.fail(
          'invalid_date_format',
          `${field} "${value}" is not a valid YYYY-MM-DD calendar date.`,
          { field },
        );
      }
    }

    if (
      startDate < ECB_START_DATE &&
      !supportedBeforeV1(startDate, input.base_currency, [input.quote_currency])
    ) {
      throw ctx.fail(
        'date_out_of_range',
        `start_date ${startDate} is before Frankfurter v1 data start ${ECB_START_DATE}.`,
      );
    }
    if (endDate > today) {
      throw ctx.fail('date_out_of_range', `end_date ${endDate} is in the future.`);
    }
    if (startDate > endDate) {
      throw ctx.fail('invalid_range', `start_date ${startDate} is after end_date ${endDate}.`);
    }

    // Compute calendar days to decide inline vs spillover
    const msPerDay = 86_400_000;
    const dayCount = (new Date(endDate).getTime() - new Date(startDate).getTime()) / msPerDay + 1;

    const canvas = getCanvas();
    /** canvas_id stages whatever stage says; stage alone stages on a new canvas. */
    const explicit = input.canvas_id !== undefined || input.stage;
    /** A deployment setting, not a data outcome: refuse before spending an upstream request. */
    if (explicit && canvas == null) {
      throw ctx.fail('canvas_unavailable', 'Explicit staging requires DataCanvas on this server.');
    }

    const base = input.base_currency.trim().toUpperCase();
    const quote = input.quote_currency.trim().toUpperCase();
    let series: TimeSeriesResult;
    try {
      series = await service.getTimeSeries(
        input.base_currency,
        input.quote_currency,
        startDate,
        endDate,
        ctx.signal,
      );
    } catch (err) {
      ctx.signal.throwIfAborted();
      const failure = failureOf(err);
      if (failure?.reason === 'unsupported_currency') {
        throw ctx.fail('unsupported_currency', (err as Error).message, {
          field: failure.field,
          ...unsupportedCurrencyCodesOf(err),
        });
      }
      if (failure?.reason === 'upstream_no_data') {
        throw ctx.fail(
          'upstream_no_data',
          failure.missing_codes
            ? (err as Error).message
            : `Frankfurter v1 returned no ${base}/${quote} rates between ${startDate} and ${endDate}.`,
          { ...failure },
        );
      }
      throw err;
    }

    const { rows, startDate: actualStart, endDate: actualEnd, statutory } = series;
    const provenance = statutory ? statutoryProvenance(statutory.market) : MARKET_PROVENANCE;
    const observationDays = statutory ? 'observation days' : 'publication days';
    const limit = Math.min(input.limit ?? INLINE_PAGE_SIZE, INLINE_PAGE_SIZE);
    const notices: string[] = [];
    if (input.limit !== undefined && input.limit > INLINE_PAGE_SIZE)
      notices.push(`limit=${input.limit} was clamped to ${INLINE_PAGE_SIZE}.`);
    if (series.missingCoverage) {
      const coverage = series.missingCoverage;
      const codes = coverage.codes.map(({ code }) => code).join(', ');
      const days = coverage.count === 1 ? 'publication day' : 'publication days';
      const dates =
        coverage.firstDate === coverage.lastDate
          ? `on ${coverage.firstDate}`
          : `from ${coverage.firstDate} through ${coverage.lastDate}`;
      notices.push(
        `Missing coverage on ${coverage.count} served ${days} ${dates}. Currencies missing on one or more of those days: ${codes}.`,
      );
      for (const { start, end, window } of coverage.codes) {
        if (window) notices.push(coverageSentence({ start, end }, window, 'served-days'));
      }
      notices.push(
        'Summary statistics cover observed days only; weekends, holidays and dates outside the requested window are not counted as missing coverage.',
      );
    }
    if (rows[0]) {
      const units = redenominationNotice(rows[0].date, [base, quote]);
      if (units) notices.push(units);
    }
    if (rows.length === 0)
      notices.push(
        `Frankfurter v1 returned no ${base}/${quote} observation between ${startDate} and ${endDate}. Weekends, holidays, a fix not yet published and currency-specific gaps can leave a valid window empty. Widen the range to look for publication days.`,
      );
    const notice = (message: string) => {
      notices.push(message);
      ctx.enrich.notice(notices.join(' '));
    };

    ctx.log.info('Fetched timeseries', {
      base,
      quote,
      start: actualStart,
      end: actualEnd,
      points: rows.length,
      dayCount,
    });

    const exceedsThreshold = dayCount > config.timeseriesCanvasThresholdDays;
    const summary = summarizeRows(rows);
    const periodSummaries = input.summarize_by
      ? summarizeByPeriod(rows, input.summarize_by)
      : undefined;

    /** Fields every branch below returns identically — only rates/count/paging/spill differ. */
    const envelope = {
      base_currency: base,
      quote_currency: quote,
      start_date: actualStart,
      end_date: actualEnd,
      rate_type: provenance.rateType,
      source: provenance.source,
      ...(statutory && { fixed_rates: statutory.fixedRates }),
      ...(summary && { summary }),
      ...(periodSummaries && { period_summaries: periodSummaries }),
    };

    const shouldAutoStage = !explicit && limit > 0 && exceedsThreshold && overflowsPreview(rows);
    let capacityFallback = false;

    if (canvas != null && (explicit || shouldAutoStage)) {
      const schema: ColumnSchema[] = statutory
        ? [...SERIES_SCHEMA, { name: 'source', type: 'VARCHAR', nullable: false }]
        : SERIES_SCHEMA;
      let instance: CanvasInstance | undefined;
      try {
        instance = await canvas.acquire(input.canvas_id, ctx);
      } catch (err) {
        /**
         * The registry's own re-stage hint would win over the declared recovery, which
         * names stage: true — re-raise through the contract so the declared one reaches the wire.
         */
        if (err instanceof McpError && err.data?.reason === 'canvas_not_found') {
          throw ctx.fail(
            'canvas_not_found',
            `Canvas "${input.canvas_id}" not found or has expired.`,
            undefined,
            { cause: err },
          );
        }
        if (
          !explicit &&
          err instanceof McpError &&
          err.data?.reason === 'canvas_capacity_exhausted'
        ) {
          capacityFallback = true;
          ctx.log.info('Canvas cap reached during automatic staging; returning inline', {
            base,
            quote,
            rowCount: rows.length,
          });
        } else {
          throw err;
        }
      }
      if (instance) {
        const tableName = `fx_${envelope.base_currency.toLowerCase()}_${envelope.quote_currency.toLowerCase()}_${crypto.randomUUID().replaceAll('-', '')}`;
        let retained = false;
        try {
          ctx.signal.throwIfAborted();
          if (explicit) {
            const handle = await instance.registerTable(tableName, rows, {
              schema,
              signal: ctx.signal,
            });
            ctx.signal.throwIfAborted();
            const preview = rows.slice(0, limit);
            const truncated = preview.length < rows.length;
            notice(
              `Staged ${rows.length} rows to table "${handle.tableName}" on canvas ${instance.canvasId}. Call fx_dataframe_describe to inspect its columns, then fx_dataframe_query to run SQL over the full series. rates holds ${truncated ? 'a preview' : 'every observation'}.`,
            );
            retained = true;
            return {
              ...envelope,
              rates: Object.fromEntries(preview.map((row) => [row.date, row.rate])),
              rate_count: rows.length,
              truncated,
              spilled: true,
              canvas_id: instance.canvasId,
              table_name: handle.tableName,
            };
          }
          const spillResult = await spillover({
            canvas: instance,
            source: rows,
            schema,
            tableName,
            previewChars: PREVIEW_CHARS,
            signal: ctx.signal,
          });
          ctx.signal.throwIfAborted();

          ctx.log.info('Spilled to canvas', {
            canvasId: instance.canvasId,
            tableName,
            rowCount: rows.length,
            spilled: spillResult.spilled,
          });

          if (spillResult.spilled) {
            const { rowCount, tableName: stagedTable } = spillResult.handle;
            notice(
              `Staged ${rowCount} rows to table "${stagedTable}" on canvas ${instance.canvasId} — call fx_dataframe_describe to inspect its columns, then fx_dataframe_query to run SQL over the full series. rates holds only a preview.`,
            );
            retained = true;
            return {
              ...envelope,
              rates: Object.fromEntries(
                spillResult.previewRows.slice(0, limit).map((row) => [row.date, row.rate]),
              ),
              rate_count: rowCount,
              truncated: true,
              spilled: true,
              canvas_id: instance.canvasId,
              table_name: stagedTable,
            };
          }
          // spillover() measured a fit after all (its measure drifted from overflowsPreview), so nothing was staged — page it inline below.
        } finally {
          if (explicit && !retained) await instance.drop(tableName);
          if (instance.isNew && !retained) await canvas.drop(instance.canvasId, ctx);
        }
      }
    }

    const page = rows.slice(0, limit);
    const nextRow = rows[limit];

    /**
     * An empty series, a page cut short, or a series that would have staged automatically
     * but fell back inline needs clear caller-actionable wording on both surfaces.
     * The dataframe tools are unregistered without a canvas, so canvas-off notices never name them.
     */
    const unstaged =
      canvas == null && nextRow !== undefined && shouldAutoStage
        ? 'SQL staging is off on this server, so the series is returned inline and spilled is false. Continue with next_start_date.'
        : undefined;

    if (rows.length === 0) {
      ctx.enrich.notice(notices.join(' '));
    } else {
      if (nextRow) {
        notices.push(
          `rates holds the first ${page.length} of ${rows.length} ${statutory ? observationDays : `observed ${observationDays}`}${page.length ? ` (${page[0]?.date} to ${page.at(-1)?.date})` : ' (summary only)'}. Call fx_get_timeseries again with start_date=${nextRow.date} and end_date=${endDate} and a positive limit for the next page.`,
        );
      }
      if (capacityFallback) {
        notices.push(
          'Automatic staging was skipped because the active canvas cap was reached, so the series is returned inline and spilled is false. Pass an existing canvas_id from a prior call to stage this series on it.',
        );
      } else if (unstaged) {
        notices.push(unstaged);
      }
      if (notices.length > 0) ctx.enrich.notice(notices.join(' '));
    }

    return {
      ...envelope,
      rates: Object.fromEntries(page.map((row) => [row.date, row.rate])),
      rate_count: rows.length,
      truncated: nextRow !== undefined,
      ...(nextRow && { next_start_date: nextRow.date }),
      spilled: false,
    };
  },

  format: (result) => {
    const rateEntries = Object.entries(result.rates).sort(([a], [b]) => a.localeCompare(b));
    const lines: string[] = [
      `**${result.base_currency}/${result.quote_currency} time series** — ${result.start_date} to ${result.end_date}`,
      `*${result.rate_count} ${result.fixed_rates ? 'calendar or publication-day' : 'publication-day'} data points in range · ${result.rate_type} · ${result.source} · spilled: ${result.spilled}*`,
      `*${rateEntries.length} shown · truncated: ${result.truncated}` +
        (result.next_start_date ? ` · next_start_date: ${result.next_start_date}*` : '*'),
    ];
    if (result.fixed_rates) {
      lines.push(formatFixedRates(result.fixed_rates).trimStart());
      lines.push(
        'Each fixed factor applies from its effective date. Calendar dates appear when the pair is fixed; market observations use publication dates.',
      );
    }

    if (result.spilled) {
      lines.push(
        `\n📊 **Result staged on DataCanvas**`,
        `Canvas ID: \`${result.canvas_id}\``,
        `Table: \`${result.table_name}\``,
        `Call fx_dataframe_describe with this canvas_id to inspect the table columns, then fx_dataframe_query for SQL over the full series. ${result.truncated ? 'Preview' : 'Complete observations'} (${rateEntries.length} shown):`,
      );
    }

    if (result.summary) {
      const summary = result.summary;
      lines.push(
        `Mean: ${summary.mean} (unweighted arithmetic average of daily observations; not a tax-authority or accounting-policy prescription).`,
        `Min: ${summary.min.rate} on ${summary.min.date}; max: ${summary.max.rate} on ${summary.max.date}.`,
        `First: ${summary.first.rate} on ${summary.first.date}; last: ${summary.last.rate} on ${summary.last.date}; change_pct: ${summary.change_pct}.`,
      );
    }

    if (result.period_summaries && result.period_summaries.length > 0) {
      lines.push(
        '',
        '| Period | Count | Mean | Min | Max | First | Last | Change % |',
        '| --- | ---: | ---: | --- | --- | --- | --- | ---: |',
      );
      for (const p of result.period_summaries) {
        lines.push(
          `| ${p.period} | ${p.rate_count} | ${p.mean} | ${p.min.rate} (${p.min.date}) | ${p.max.rate} (${p.max.date}) | ${p.first.rate} (${p.first.date}) | ${p.last.rate} (${p.last.date}) | ${p.change_pct} |`,
        );
      }
    }

    if (rateEntries.length > 0) {
      lines.push('');
      for (const [date, rate] of rateEntries) {
        lines.push(`${date}: ${rate}`);
      }
    }

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
