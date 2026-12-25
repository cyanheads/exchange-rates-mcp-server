/**
 * @fileoverview Tests for fx_get_timeseries tool.
 * @module tests/tools/fx-get-timeseries.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fxGetTimeseries } from '@/mcp-server/tools/definitions/fx-get-timeseries.tool.js';
import * as canvasModule from '@/services/canvas/canvas-accessor.js';
import { unsupportedCurrency, upstreamNoData } from '@/services/frankfurter/errors.js';
import * as serviceModule from '@/services/frankfurter/frankfurter-service.js';

// Module-level mock for spillover so we can control the canvas spill path
vi.mock('@cyanheads/mcp-ts-core/canvas', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@cyanheads/mcp-ts-core/canvas')>();
  return {
    ...actual,
    spillover: vi.fn(),
  };
});

import * as canvasCore from '@cyanheads/mcp-ts-core/canvas';

const mockGetTimeSeries = vi.fn();
vi.spyOn(serviceModule, 'getFrankfurterService').mockReturnValue({
  getTimeSeries: mockGetTimeSeries,
} as unknown as ReturnType<typeof serviceModule.getFrankfurterService>);

const mockGetCanvas = vi.spyOn(canvasModule, 'getCanvas');

/**
 * The service clips the series to the requested window before it returns, so
 * the bounds it reports are always inside that window — mirror that here.
 */
const buildSeriesResponse = (
  start: string,
  end: string,
  rows: Array<{ date: string; rate: number }>,
  quote = 'EUR',
) => ({
  rows: rows.map((r) => ({
    date: r.date,
    rate: r.rate,
    base_currency: 'USD',
    quote_currency: quote,
  })),
  startDate: rows[0]?.date ?? start,
  endDate: rows.at(-1)?.date ?? end,
});

describe('fx_get_timeseries', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCanvas.mockReturnValue(undefined); // no canvas unless a test supplies one
  });

  it('returns inline rates for short range (no canvas)', async () => {
    const rows = [
      { date: '2024-06-03', rate: 0.91 },
      { date: '2024-06-04', rate: 0.92 },
    ];
    mockGetTimeSeries.mockResolvedValue(buildSeriesResponse('2024-06-03', '2024-06-04', rows));

    const ctx = createMockContext({ errors: fxGetTimeseries.errors });
    const result = await fxGetTimeseries.handler(
      {
        base_currency: 'USD',
        quote_currency: 'EUR',
        start_date: '2024-06-03',
        end_date: '2024-06-04',
        stage: false,
      },
      ctx,
    );

    expect(result.spilled).toBe(false);
    expect(result.base_currency).toBe('USD');
    expect(result.quote_currency).toBe('EUR');
    expect(result.start_date).toBe('2024-06-03');
    expect(result.end_date).toBe('2024-06-04');
    expect(result.rates['2024-06-03']).toBe(0.91);
    expect(result.rate_count).toBe(2);
    expect(result.summary).toEqual({
      mean: 0.915,
      min: { rate: 0.91, date: '2024-06-03' },
      max: { rate: 0.92, date: '2024-06-04' },
      first: { rate: 0.91, date: '2024-06-03' },
      last: { rate: 0.92, date: '2024-06-04' },
      change_pct: ((0.92 - 0.91) / 0.91) * 100,
    });
    expect(result.canvas_id).toBeUndefined();
    expect(result.truncated).toBe(false);
    expect(result.next_start_date).toBeUndefined();
    expect(getEnrichment(ctx).notice).toBeUndefined();
  });

  describe('stage input', () => {
    const shortInput = {
      base_currency: 'USD',
      quote_currency: 'EUR',
      start_date: '2024-06-03',
      end_date: '2024-06-04',
    };
    const shortRows = [
      { date: '2024-06-03', rate: 0.91 },
      { date: '2024-06-04', rate: 0.92 },
    ];

    it('defaults to false, advertises that default, and rejects a non-boolean', () => {
      expect(fxGetTimeseries.input.parse(shortInput)).toEqual({ ...shortInput, stage: false });
      expect(fxGetTimeseries.input.safeParse({ ...shortInput, stage: 'yes' }).success).toBe(false);
      const schema = z.toJSONSchema(fxGetTimeseries.input, { io: 'input' }) as unknown as {
        properties: Record<string, { type?: string; default?: unknown; description?: string }>;
      };
      expect(schema.properties.stage).toMatchObject({ type: 'boolean', default: false });
      expect(schema.properties.stage?.description).toBe(
        'true stages the complete series even when short or empty: on canvas_id when given, otherwise on a new canvas whose canvas_id is returned. To stage another series beside it, pass that canvas_id rather than stage: true again, since fx_dataframe_query reads one canvas at a time. false keeps automatic staging; canvas_id always stages.',
      );
    });

    it('omitted or false leaves a short range inline and never touches the canvas', async () => {
      const acquire = vi.fn();
      mockGetCanvas.mockReturnValue({ acquire } as unknown as ReturnType<
        typeof canvasModule.getCanvas
      >);
      mockGetTimeSeries.mockResolvedValue(
        buildSeriesResponse('2024-06-03', '2024-06-04', shortRows),
      );
      const omitted = await runToolContract(fxGetTimeseries, shortInput);
      const off = await runToolContract(fxGetTimeseries, { ...shortInput, stage: false });
      expect(off).toEqual(omitted);
      expect(off.structuredContent).toMatchObject({
        spilled: false,
        truncated: false,
        rate_count: 2,
        rates: { '2024-06-03': 0.91, '2024-06-04': 0.92 },
      });
      expect(off.structuredContent).not.toHaveProperty('canvas_id');
      expect(acquire).not.toHaveBeenCalled();
    });

    it('fails canvas_unavailable with DataCanvas off, naming both staging inputs without an env var', async () => {
      mockGetTimeSeries.mockResolvedValue(
        buildSeriesResponse('2024-06-03', '2024-06-04', shortRows),
      );
      const result = await runToolContract(fxGetTimeseries, { ...shortInput, stage: true });
      expect(result.isError).toBe(true);
      const hint =
        'Omit canvas_id and stage to get the series inline; if the reply has next_start_date, continue from it.';
      const error = (
        result.structuredContent as { error: { message: string; data: Record<string, unknown> } }
      ).error;
      expect(error.message).toBe('Explicit staging requires DataCanvas on this server.');
      expect(error.data).toMatchObject({ reason: 'canvas_unavailable', recovery: { hint } });
      const text = result.content.map((block) => (block as { text: string }).text).join('\n');
      expect(text).toContain(hint);
      expect(text).not.toContain('CANVAS_PROVIDER_TYPE');
      expect(mockGetTimeSeries).not.toHaveBeenCalled();
    });
  });

  it('returns an empty series with a notice when the range holds no publication day', async () => {
    // Saturday-only window: the service clips Frankfurter's snap back to 2024-05-31 away.
    mockGetTimeSeries.mockResolvedValue(buildSeriesResponse('2024-06-01', '2024-06-01', []));

    const ctx = createMockContext({ errors: fxGetTimeseries.errors });
    const result = await fxGetTimeseries.handler(
      {
        base_currency: 'USD',
        quote_currency: 'EUR',
        start_date: '2024-06-01',
        end_date: '2024-06-01',
        stage: false,
      },
      ctx,
    );

    expect(result.rates).toEqual({});
    expect(result).not.toHaveProperty('summary');
    expect(result.rate_count).toBe(0);
    // The echoed window never leaks the prior business day the upstream snapped to.
    expect(result.start_date).toBe('2024-06-01');
    expect(result.end_date).toBe('2024-06-01');
    expect(getEnrichment(ctx).notice).toBe(
      'Frankfurter v1 returned no USD/EUR observation between 2024-06-01 and 2024-06-01. Weekends, holidays, a fix not yet published and currency-specific gaps can leave a valid window empty. Widen the range to look for publication days.',
    );
  });

  it('never echoes a date outside the requested range', async () => {
    // Range opens on a Saturday; only the in-range weekdays survive.
    mockGetTimeSeries.mockResolvedValue(
      buildSeriesResponse('2024-06-01', '2024-06-05', [
        { date: '2024-06-03', rate: 0.91 },
        { date: '2024-06-04', rate: 0.92 },
        { date: '2024-06-05', rate: 0.93 },
      ]),
    );

    const ctx = createMockContext({ errors: fxGetTimeseries.errors });
    const result = await fxGetTimeseries.handler(
      {
        base_currency: 'USD',
        quote_currency: 'EUR',
        start_date: '2024-06-01',
        end_date: '2024-06-05',
        stage: false,
      },
      ctx,
    );

    for (const date of [result.start_date, result.end_date, ...Object.keys(result.rates)]) {
      expect(date >= '2024-06-01' && date <= '2024-06-05').toBe(true);
    }
    expect(result.rates['2024-05-31']).toBeUndefined();
    expect(result.rate_count).toBe(3);
  });

  it('returns a rate of 1 per publication day for an identity pair', async () => {
    mockGetTimeSeries.mockResolvedValue(
      buildSeriesResponse(
        '2024-06-03',
        '2024-06-05',
        [
          { date: '2024-06-03', rate: 1 },
          { date: '2024-06-04', rate: 1 },
          { date: '2024-06-05', rate: 1 },
        ],
        'USD',
      ),
    );

    const ctx = createMockContext({ errors: fxGetTimeseries.errors });
    const result = await fxGetTimeseries.handler(
      {
        base_currency: 'USD',
        quote_currency: 'USD',
        start_date: '2024-06-03',
        end_date: '2024-06-05',
        stage: false,
      },
      ctx,
    );

    expect(Object.values(result.rates)).toEqual([1, 1, 1]);
    expect(result.rate_count).toBe(3);
    expect(result.base_currency).toBe('USD');
    expect(result.quote_currency).toBe('USD');
    expect(result.summary).toMatchObject({
      mean: 1,
      change_pct: 0,
      min: { rate: 1, date: '2024-06-03' },
      max: { rate: 1, date: '2024-06-03' },
      last: { date: '2024-06-05' },
    });
  });

  it('omits any SQL-off notice for a complete over-threshold range that fits the preview with no canvas', async () => {
    const rows = Array.from({ length: 130 }, (_, i) => ({
      date: new Date(Date.UTC(2023, 0, 2 + i)).toISOString().slice(0, 10),
      rate: 0.9 + i * 0.001,
    }));
    mockGetTimeSeries.mockResolvedValue(buildSeriesResponse('2023-01-02', rows[129]!.date, rows));
    mockGetCanvas.mockReturnValue(undefined);

    const ctx = createMockContext({ errors: fxGetTimeseries.errors });
    const result = await fxGetTimeseries.handler(
      {
        base_currency: 'USD',
        quote_currency: 'EUR',
        start_date: '2023-01-02',
        end_date: rows[129]!.date,
        stage: false,
      },
      ctx,
    );

    expect(result.spilled).toBe(false);
    expect(result.rate_count).toBe(130);
    expect(Object.keys(result.rates)).toHaveLength(130);
    expect(result.truncated).toBe(false);
    expect(result.next_start_date).toBeUndefined();
    expect(getEnrichment(ctx).notice).toBeUndefined();
  });

  it('omits any SQL-off notice for a complete-page preview-overflowing range with no canvas', async () => {
    // 461 rows with 15-digit rates exceed 40,000 serialized chars yet fit in one 500-row inline page.
    const rows = Array.from({ length: 461 }, (_, i) => ({
      date: new Date(Date.UTC(2023, 0, 2 + i)).toISOString().slice(0, 10),
      rate: Number(`0.781234567${String(100000 + i)}`),
    }));
    const fullRows = rows.map((r) => ({ ...r, base_currency: 'USD', quote_currency: 'GBP' }));
    expect(fullRows.reduce((sum, r) => sum + JSON.stringify(r).length, 0)).toBeGreaterThan(40_000);
    mockGetTimeSeries.mockResolvedValue(
      buildSeriesResponse('2023-01-02', rows.at(-1)!.date, rows, 'GBP'),
    );
    mockGetCanvas.mockReturnValue(undefined);

    const ctx = createMockContext({ errors: fxGetTimeseries.errors });
    const result = await fxGetTimeseries.handler(
      {
        base_currency: 'USD',
        quote_currency: 'GBP',
        start_date: '2023-01-02',
        end_date: rows.at(-1)!.date,
        stage: false,
      },
      ctx,
    );

    expect(result.spilled).toBe(false);
    expect(result.rate_count).toBe(461);
    expect(Object.keys(result.rates)).toHaveLength(461);
    expect(result.truncated).toBe(false);
    expect(result.next_start_date).toBeUndefined();
    expect(getEnrichment(ctx).notice).toBeUndefined();
  });

  it('omits the SQL-off sentence when truncated but preview fits or when limit is 0 with no canvas', async () => {
    // 130 rows over 130 days: exceeds 90-day threshold, fits 40k preview, truncated by limit=50.
    const previewFitRows = Array.from({ length: 130 }, (_, i) => ({
      date: new Date(Date.UTC(2023, 0, 2 + i)).toISOString().slice(0, 10),
      rate: 0.9 + i * 0.001,
    }));
    mockGetTimeSeries.mockResolvedValueOnce(
      buildSeriesResponse('2023-01-02', previewFitRows.at(-1)!.date, previewFitRows),
    );
    const fitCtx = createMockContext({ errors: fxGetTimeseries.errors });
    const fitResult = await fxGetTimeseries.handler(
      {
        base_currency: 'USD',
        quote_currency: 'EUR',
        start_date: '2023-01-02',
        end_date: previewFitRows.at(-1)!.date,
        limit: 50,
        stage: false,
      },
      fitCtx,
    );
    expect(fitResult.truncated).toBe(true);
    expect(fitResult.next_start_date).toBe(previewFitRows[50]!.date);
    const fitNotice = getEnrichment(fitCtx).notice as string;
    expect(fitNotice).toContain(`start_date=${previewFitRows[50]!.date}`);
    expect(fitNotice).not.toContain('SQL staging');
    expect(fitNotice).not.toContain('CANVAS_PROVIDER_TYPE');

    // 600 rows > 40k chars with limit=0: summary-only, must not emit SQL-off sentence.
    const largeRows = Array.from({ length: 600 }, (_, i) => ({
      date: new Date(Date.UTC(2023, 0, 2 + i)).toISOString().slice(0, 10),
      rate: 0.9 + i * 0.001,
    }));
    mockGetTimeSeries.mockResolvedValueOnce(
      buildSeriesResponse('2023-01-02', largeRows.at(-1)!.date, largeRows),
    );
    const zeroCtx = createMockContext({ errors: fxGetTimeseries.errors });
    const zeroResult = await fxGetTimeseries.handler(
      {
        base_currency: 'USD',
        quote_currency: 'EUR',
        start_date: '2023-01-02',
        end_date: largeRows.at(-1)!.date,
        limit: 0,
        stage: false,
      },
      zeroCtx,
    );
    expect(zeroResult.truncated).toBe(true);
    expect(zeroResult.next_start_date).toBe(largeRows[0]!.date);
    expect(zeroResult.rates).toEqual({});
    const zeroNotice = getEnrichment(zeroCtx).notice as string;
    expect(zeroNotice).toContain('summary only');
    expect(zeroNotice).not.toContain('SQL staging');
    expect(zeroNotice).not.toContain('CANVAS_PROVIDER_TYPE');
  });

  it('throws date_out_of_range for start before ECB start', async () => {
    const ctx = createMockContext({ errors: fxGetTimeseries.errors });
    await expect(
      fxGetTimeseries.handler(
        {
          base_currency: 'USD',
          quote_currency: 'EUR',
          start_date: '1990-01-01',
          end_date: '2024-01-01',
          stage: false,
        },
        ctx,
      ),
    ).rejects.toMatchObject({ data: { reason: 'date_out_of_range' } });
  });

  it('throws invalid_range when start is after end', async () => {
    const ctx = createMockContext({ errors: fxGetTimeseries.errors });
    await expect(
      fxGetTimeseries.handler(
        {
          base_currency: 'USD',
          quote_currency: 'EUR',
          start_date: '2024-06-04',
          end_date: '2024-06-01',
          stage: false,
        },
        ctx,
      ),
    ).rejects.toMatchObject({ data: { reason: 'invalid_range' } });
  });

  it.each([
    ['base_currency', { base_currency: 'XYZ', quote_currency: 'EUR' }],
    ['quote_currency', { base_currency: 'USD', quote_currency: 'XYZ' }],
  ] as const)(
    'throws unsupported_currency naming %s and forwarding both code lists',
    async (field, pair) => {
      const accepted = ['EUR', 'GBP', 'USD'];
      mockGetTimeSeries.mockRejectedValue(unsupportedCurrency(field, ['XYZ'], accepted));
      const ctx = createMockContext({ errors: fxGetTimeseries.errors });
      await expect(
        fxGetTimeseries.handler(
          { ...pair, start_date: '2024-01-01', end_date: '2024-06-01', stage: false },
          ctx,
        ),
      ).rejects.toMatchObject({
        data: {
          accepted_codes: accepted,
          field,
          reason: 'unsupported_currency',
          rejected_codes: ['XYZ'],
        },
        message: `${field} "XYZ" is not available in this Frankfurter v1 currency set. Accepted: EUR, GBP, USD.`,
      });
    },
  );

  it('throws invalid_date_format for a malformed start_date, never invalid_range', async () => {
    const ctx = createMockContext({ errors: fxGetTimeseries.errors });
    await expect(
      fxGetTimeseries.handler(
        {
          base_currency: 'USD',
          quote_currency: 'EUR',
          start_date: '2024-6-1',
          end_date: '2024-06-10',
          stage: false,
        },
        ctx,
      ),
    ).rejects.toMatchObject({
      data: {
        field: 'start_date',
        reason: 'invalid_date_format',
      },
    });
    expect(mockGetTimeSeries).not.toHaveBeenCalled();
  });

  it('throws invalid_date_format for a malformed end_date', async () => {
    const ctx = createMockContext({ errors: fxGetTimeseries.errors });
    await expect(
      fxGetTimeseries.handler(
        {
          base_currency: 'USD',
          quote_currency: 'EUR',
          start_date: '2024-06-01',
          end_date: '2024-06-31',
          stage: false,
        },
        ctx,
      ),
    ).rejects.toMatchObject({ data: { field: 'end_date', reason: 'invalid_date_format' } });
  });

  it.each([
    '',
    '   ',
    '\t \n',
    'latest',
    ' latest ',
    'LATEST',
    '12/24/2026',
    '2026-2-1',
    '2026-02-31',
  ])(
    'rejects invalid range date %j on start_date and end_date with exact field and recovery hint on both surfaces',
    async (badDate) => {
      for (const field of ['start_date', 'end_date'] as const) {
        const wire = await runToolContract(fxGetTimeseries, {
          base_currency: 'USD',
          quote_currency: 'EUR',
          start_date: field === 'start_date' ? badDate : '2024-06-01',
          end_date: field === 'end_date' ? badDate : '2024-06-05',
        });
        expect(wire.isError).toBe(true);
        expect(mockGetTimeSeries).not.toHaveBeenCalled();
        const error = (
          wire.structuredContent as { error: { message: string; data: Record<string, unknown> } }
        ).error;
        expect(error.data).toMatchObject({
          field,
          reason: 'invalid_date_format',
          recovery: {
            hint: 'Pass ISO 8601 calendar dates in YYYY-MM-DD form, for example 2024-06-01.',
          },
        });
        expect(error.message).toBe(
          `${field} "${badDate.trim()}" is not a valid YYYY-MM-DD calendar date.`,
        );
        const text = wire.content.map((block) => (block as { text: string }).text).join('\n');
        expect(text).toContain('invalid_date_format');
        expect(text).toContain(field);
      }
    },
  );

  describe('range date trimming (#59)', () => {
    it('trims start_date and end_date with padded currencies, summarize_by, limit: 0, and continuation notice on both surfaces', async () => {
      mockGetTimeSeries.mockResolvedValue(
        buildSeriesResponse('2024-06-03', '2024-06-05', [
          { date: '2024-06-03', rate: 0.91 },
          { date: '2024-06-04', rate: 0.92 },
          { date: '2024-06-05', rate: 0.93 },
        ]),
      );
      const wire = await runToolContract(fxGetTimeseries, {
        base_currency: ' usd ',
        quote_currency: ' eur ',
        start_date: ' 2024-06-03 ',
        end_date: '\t2024-06-05\n',
        summarize_by: 'month',
        limit: 0,
      });
      expect(wire.isError).toBeFalsy();
      expect(mockGetTimeSeries).toHaveBeenCalledWith(
        ' usd ',
        ' eur ',
        '2024-06-03',
        '2024-06-05',
        expect.any(AbortSignal),
      );
      expect(wire.structuredContent).toMatchObject({
        base_currency: 'USD',
        quote_currency: 'EUR',
        start_date: '2024-06-03',
        end_date: '2024-06-05',
        rates: {},
        rate_count: 3,
        truncated: true,
        next_start_date: '2024-06-03',
        period_summaries: [
          {
            period: '2024-06',
            rate_count: 3,
            min: { rate: 0.91, date: '2024-06-03' },
            max: { rate: 0.93, date: '2024-06-05' },
          },
        ],
      });
      const expectedContinue =
        'Call fx_get_timeseries again with start_date=2024-06-03 and end_date=2024-06-05 and a positive limit for the next page.';
      expect((wire.structuredContent as { notice: string }).notice).toContain(expectedContinue);
      const text = wire.content.map((block) => (block as { text: string }).text).join('\n');
      expect(text).toContain('**USD/EUR time series** — 2024-06-03 to 2024-06-05');
      expect(text).toContain('| 2024-06 | 3 |');
      expect(text).toContain(expectedContinue);
    });

    it('uses trimmed dates in empty-window and upstream_no_data messages on both surfaces', async () => {
      mockGetTimeSeries.mockResolvedValue(buildSeriesResponse('2024-06-01', '2024-06-01', []));
      const empty = await runToolContract(fxGetTimeseries, {
        base_currency: ' usd ',
        quote_currency: ' eur ',
        start_date: ' 2024-06-01 ',
        end_date: ' 2024-06-01 ',
      });
      expect(empty.isError).toBeFalsy();
      const emptyMsg =
        'Frankfurter v1 returned no USD/EUR observation between 2024-06-01 and 2024-06-01.';
      expect((empty.structuredContent as { notice: string }).notice).toContain(emptyMsg);
      expect(empty.content.map((block) => (block as { text: string }).text).join('\n')).toContain(
        emptyMsg,
      );

      mockGetTimeSeries.mockRejectedValue(upstreamNoData());
      const missing = await runToolContract(fxGetTimeseries, {
        base_currency: ' ils ',
        quote_currency: ' eur ',
        start_date: ' 2000-01-04 ',
        end_date: ' 2000-02-04 ',
      });
      expect(missing.isError).toBe(true);
      const noDataMsg =
        'Frankfurter v1 returned no ILS/EUR rates between 2000-01-04 and 2000-02-04.';
      const error = (
        missing.structuredContent as { error: { message: string; data: Record<string, unknown> } }
      ).error;
      expect(error.message).toBe(noDataMsg);
      expect(error.data).toMatchObject({ reason: 'upstream_no_data' });
      expect(missing.content.map((block) => (block as { text: string }).text).join('\n')).toContain(
        noDataMsg,
      );
    });

    it.each([
      {
        label: 'start_date before ECB start',
        start_date: ' 1990-01-01 ',
        end_date: ' 2024-01-01 ',
        reason: 'date_out_of_range',
        message: 'start_date 1990-01-01 is before Frankfurter v1 data start 1999-01-04.',
      },
      {
        label: 'end_date in the future',
        start_date: ' 2024-01-01 ',
        end_date: ' 2099-01-01 ',
        reason: 'date_out_of_range',
        message: 'end_date 2099-01-01 is in the future.',
      },
      {
        label: 'reversed range',
        start_date: ' 2024-06-04 ',
        end_date: ' 2024-06-01 ',
        reason: 'invalid_range',
        message: 'start_date 2024-06-04 is after end_date 2024-06-01.',
      },
    ])(
      'trims padded dates before range checks for $label',
      async ({ start_date, end_date, reason, message }) => {
        const wire = await runToolContract(fxGetTimeseries, {
          base_currency: 'USD',
          quote_currency: 'EUR',
          start_date,
          end_date,
        });
        expect(wire.isError).toBe(true);
        expect(mockGetTimeSeries).not.toHaveBeenCalled();
        const error = (
          wire.structuredContent as { error: { message: string; data: Record<string, unknown> } }
        ).error;
        expect(error.data).toMatchObject({ reason });
        expect(error.message).toBe(message);
      },
    );

    it('computes dayCount from trimmed dates so long padded ranges still auto-stage', async () => {
      const rows = Array.from({ length: 600 }, (_, i) => ({
        date: new Date(Date.UTC(2023, 0, 2 + i)).toISOString().slice(0, 10),
        rate: 0.9 + i * 0.001,
      }));
      const last = rows.at(-1)!.date;
      mockGetTimeSeries.mockResolvedValue(buildSeriesResponse('2023-01-02', last, rows));
      mockGetCanvas.mockReturnValue({
        acquire: vi.fn().mockResolvedValue({
          canvasId: 'abc1234567',
          isNew: true,
          expiresAt: '2026-06-05T00:00:00.000Z',
          query: vi.fn(),
        }),
      } as unknown as ReturnType<typeof canvasModule.getCanvas>);
      vi.mocked(canvasCore.spillover).mockResolvedValue({
        spilled: true,
        previewRows: rows.slice(0, 5),
        handle: { tableName: 'fx_usd_eur_trimmed', rowCount: 600 },
        truncated: false,
      } as unknown as Awaited<ReturnType<typeof canvasCore.spillover>>);

      const wire = await runToolContract(fxGetTimeseries, {
        base_currency: 'USD',
        quote_currency: 'EUR',
        start_date: ' 2023-01-02 ',
        end_date: ` ${last} `,
      });
      expect(wire.isError).toBeFalsy();
      expect(wire.structuredContent).toMatchObject({
        spilled: true,
        canvas_id: 'abc1234567',
        table_name: 'fx_usd_eur_trimmed',
        rate_count: 600,
      });
    });
  });

  /** A bodiless 404 names no code, so the tool's message names the pair and range it asked for. */
  it('throws upstream_no_data when the ECB published no rates across the range, naming the pair and range on both surfaces', async () => {
    mockGetTimeSeries.mockRejectedValue(upstreamNoData());
    const message = 'Frankfurter v1 returned no ILS/EUR rates between 2000-01-04 and 2000-02-04.';
    const result = await runToolContract(fxGetTimeseries, {
      base_currency: ' ils ',
      quote_currency: 'eur',
      start_date: '2000-01-04',
      end_date: '2000-02-04',
    });
    expect(result.isError).toBe(true);
    const error = (
      result.structuredContent as { error: { message: string; data: Record<string, unknown> } }
    ).error;
    expect(error.message).toBe(message);
    expect(error.data).toMatchObject({ reason: 'upstream_no_data' });
    expect(error.data).not.toHaveProperty('missing_codes');
    expect(result.content.map((block) => (block as { text: string }).text).join('\n')).toContain(
      message,
    );
  });

  it('format renders spilled=false correctly', () => {
    const result = {
      base_currency: 'USD',
      quote_currency: 'EUR',
      start_date: '2024-06-03',
      end_date: '2024-06-04',
      rates: { '2024-06-03': 0.91, '2024-06-04': 0.92 },
      rate_count: 2,
      truncated: false,
      rate_type: 'Daily rate (Frankfurter v1)',
      source: 'Frankfurter v1',
      spilled: false,
    };
    const content = fxGetTimeseries.format!(result);
    const text = (content[0] as { text: string }).text;
    expect(text).toContain('USD/EUR');
    expect(text).toContain('2024-06-03');
    expect(text).toContain('spilled: false');
    expect(text).toContain('truncated: false');
    expect(text).toContain('0.91');
    expect(text).not.toContain('next_start_date');
  });

  it('spills to canvas when range exceeds threshold and preview budget and canvas is enabled', async () => {
    // A 600-day series: past the default 90-day threshold and the 40,000-character preview budget.
    const rows = Array.from({ length: 600 }, (_, i) => ({
      date: new Date(Date.UTC(2023, 0, 2 + i)).toISOString().slice(0, 10),
      rate: 0.9 + i * 0.001,
    }));
    const last = rows.at(-1)!.date;
    mockGetTimeSeries.mockResolvedValue(buildSeriesResponse('2023-01-02', last, rows));

    const mockInstance = {
      canvasId: 'abc1234567',
      isNew: true,
      expiresAt: '2026-06-05T00:00:00.000Z',
      query: vi.fn(),
    };
    const mockCanvasAcquire = vi.fn().mockResolvedValue(mockInstance);
    mockGetCanvas.mockReturnValue({
      acquire: mockCanvasAcquire,
    } as unknown as ReturnType<typeof canvasModule.getCanvas>);

    // Mock spillover to return a spilled result with a handle
    vi.mocked(canvasCore.spillover).mockResolvedValue({
      spilled: true,
      previewRows: rows.slice(0, 5),
      handle: { tableName: 'fx_usd_eur', rowCount: 600 },
      truncated: false,
    } as unknown as Awaited<ReturnType<typeof canvasCore.spillover>>);

    const ctx = createMockContext({ errors: fxGetTimeseries.errors });
    const result = await fxGetTimeseries.handler(
      {
        base_currency: 'USD',
        quote_currency: 'EUR',
        start_date: '2023-01-02',
        end_date: last,
        stage: false,
      },
      ctx,
    );

    expect(result.spilled).toBe(true);
    expect(result.canvas_id).toBe('abc1234567');
    expect(result.table_name).toBe('fx_usd_eur');
    expect(result.rate_count).toBe(600);
    expect(Object.keys(result.rates)).toHaveLength(5);
    expect(result.truncated).toBe(true);
    expect(result.next_start_date).toBeUndefined();
    expect(mockCanvasAcquire).toHaveBeenCalled();
    expect(canvasCore.spillover).toHaveBeenCalledOnce();
    // The pair prefix and fresh suffix reach spillover rather than its default table name.
    expect(vi.mocked(canvasCore.spillover)).toHaveBeenCalledWith(
      expect.objectContaining({ tableName: expect.stringMatching(/^fx_usd_eur_[a-z0-9]+$/) }),
    );

    /** The pointer travels with the token: both dataframe tools, in call order, plus the handle. */
    const notice = getEnrichment(ctx).notice as string;
    expect(notice).toContain('abc1234567');
    expect(notice).toContain('fx_usd_eur');
    expect(notice).toContain('600 rows');
    expect(notice.indexOf('fx_dataframe_describe')).toBeGreaterThan(-1);
    expect(notice.indexOf('fx_dataframe_describe')).toBeLessThan(
      notice.indexOf('fx_dataframe_query'),
    );
  });

  it('names both dataframe tools, describe first, in the canvas_id and table_name descriptions', () => {
    const shape = fxGetTimeseries.output.shape;
    for (const field of [shape.canvas_id, shape.table_name]) {
      const text = field.description ?? '';
      expect(text.indexOf('fx_dataframe_describe')).toBeGreaterThan(-1);
      expect(text).toContain('fx_dataframe_query');
    }
    expect(shape.canvas_id.description!.indexOf('fx_dataframe_describe')).toBeLessThan(
      shape.canvas_id.description!.indexOf('fx_dataframe_query'),
    );
  });

  it('format renders canvas info when spilled=true', () => {
    const result = {
      base_currency: 'USD',
      quote_currency: 'EUR',
      start_date: '2023-01-01',
      end_date: '2024-06-04',
      rates: { '2023-01-02': 0.93 },
      rate_count: 400,
      truncated: true,
      rate_type: 'Daily rate (Frankfurter v1)',
      source: 'Frankfurter v1',
      spilled: true,
      canvas_id: 'abc1234567',
      table_name: 'fx_usd_eur',
    };
    const content = fxGetTimeseries.format!(result);
    const text = (content[0] as { text: string }).text;
    expect(text).toContain('abc1234567');
    expect(text).toContain('fx_usd_eur');
    expect(text).toContain('spilled: true');
    expect(text).toContain('DataCanvas');
    expect(text.indexOf('fx_dataframe_describe')).toBeGreaterThan(-1);
    expect(text.indexOf('fx_dataframe_describe')).toBeLessThan(text.indexOf('fx_dataframe_query'));
  });
});

/**
 * A 1,250-weekday ECB calendar, Monday 2018-12-31 through Friday 2023-10-13 — long
 * enough to span three inline pages. The mock service honours the requested window
 * the way the real one does, so re-calling with a later start_date narrows the
 * series exactly as a live continuation would.
 */
const WEEKDAY_CALENDAR = (() => {
  const dates: string[] = [];
  for (let day = Date.UTC(2018, 11, 31); dates.length < 1250; day += 86_400_000) {
    const weekday = new Date(day).getUTCDay();
    if (weekday !== 0 && weekday !== 6) dates.push(new Date(day).toISOString().slice(0, 10));
  }
  return dates.map((date, i) => ({ date, rate: Number((1.1 + i / 100_000).toFixed(5)) }));
})();
const CALENDAR_END = '2023-10-15'; // Sunday after the last publication day

describe('fx_get_timeseries inline pagination', () => {
  const PAGE = 500;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCanvas.mockReturnValue(undefined);
    mockGetTimeSeries.mockImplementation(
      async (_b: string, _q: string, start: string, end: string) =>
        buildSeriesResponse(
          start,
          end,
          WEEKDAY_CALENDAR.filter((row) => row.date >= start && row.date <= end),
        ),
    );
  });

  const call = async (start_date: string, end_date = CALENDAR_END) => {
    const ctx = createMockContext({ errors: fxGetTimeseries.errors });
    const result = await fxGetTimeseries.handler(
      { base_currency: 'USD', quote_currency: 'EUR', start_date, end_date, stage: false },
      ctx,
    );
    const text = (fxGetTimeseries.format!(result)[0] as { text: string }).text;
    return { result, text, notice: getEnrichment(ctx).notice as string | undefined };
  };

  /** The `YYYY-MM-DD: rate` lines content[] renders, in order. */
  const renderedDates = (text: string) =>
    text
      .split('\n')
      .filter((line) => /^\d{4}-\d{2}-\d{2}: /.test(line))
      .map((line) => line.slice(0, 10));

  it('bounds the first page on both surfaces and reports the full-range total', async () => {
    const { result, text, notice } = await call(WEEKDAY_CALENDAR[0]!.date);
    const pageDates = WEEKDAY_CALENDAR.slice(0, PAGE).map((row) => row.date);

    expect(result.spilled).toBe(false);
    expect(result.rate_count).toBe(1250);
    expect(result.summary?.mean).toBeCloseTo(1.106245, 12);
    expect(result.summary).toMatchObject({
      min: { rate: 1.1, date: '2018-12-31' },
      max: { rate: 1.11249, date: '2023-10-13' },
      first: { rate: 1.1, date: '2018-12-31' },
      last: { rate: 1.11249, date: '2023-10-13' },
    });
    expect(text).toContain('1.11249 on 2023-10-13');
    expect(text).toContain('accounting-policy');
    expect(result.truncated).toBe(true);
    expect(result.next_start_date).toBe(WEEKDAY_CALENDAR[PAGE]!.date);
    expect(Object.keys(result.rates)).toEqual(pageDates);
    expect(renderedDates(text)).toEqual(pageDates);
    expect(text).toContain(`next_start_date: ${WEEKDAY_CALENDAR[PAGE]!.date}`);

    // The continuation guidance is on the notice too, and never names an env var or a hidden tool.
    expect(notice).toContain(`start_date=${WEEKDAY_CALENDAR[PAGE]!.date}`);
    expect(notice).toContain('SQL staging is off on this server');
    expect(notice).toContain('next_start_date');
    expect(notice).not.toContain('CANVAS_PROVIDER_TYPE');
    expect(notice).not.toContain('fx_dataframe');
  });

  it('walks every page to exhaustion via next_start_date, then returns an empty page past the end', async () => {
    const seen: string[] = [];
    const totals: number[] = [];
    let start: string | undefined = WEEKDAY_CALENDAR[0]!.date;
    let pages = 0;

    while (start) {
      const { result, text, notice } = await call(start);
      pages += 1;
      totals.push(result.rate_count);
      const keys = Object.keys(result.rates);

      expect(keys.length).toBeLessThanOrEqual(PAGE);
      expect(renderedDates(text)).toEqual(keys);
      expect(result.start_date).toBe(keys[0]);
      expect(result.end_date).toBe(WEEKDAY_CALENDAR.at(-1)!.date);
      expect(notice ?? '').not.toContain('fx_dataframe');
      expect(result.truncated).toBe(result.next_start_date !== undefined);
      expect(result.summary?.first.date).toBe(keys[0]);
      expect(result.summary?.last.date).toBe('2023-10-13');
      expect(result.summary?.mean).toBeCloseTo([1.106245, 1.108745, 1.111245][pages - 1]!, 12);

      seen.push(...keys);
      start = result.next_start_date;
    }

    expect(pages).toBe(3);
    expect(totals).toEqual([1250, 750, 250]);
    expect(seen).toEqual(WEEKDAY_CALENDAR.map((row) => row.date));

    // One call past the last publication day: empty, untruncated, not an error.
    const pastEnd = await call('2023-10-14');
    expect(pastEnd.result.rates).toEqual({});
    expect(pastEnd.result).not.toHaveProperty('summary');
    expect(pastEnd.result.rate_count).toBe(0);
    expect(pastEnd.result.truncated).toBe(false);
    expect(pastEnd.result.next_start_date).toBeUndefined();
    expect(pastEnd.text).toContain('truncated: false');
    expect(pastEnd.notice).toContain('Weekends');
  });

  it('returns a final page of exactly the page size with no continuation', async () => {
    const start = WEEKDAY_CALENDAR[750]!.date;
    const { result } = await call(start);

    expect(result.rate_count).toBe(PAGE);
    expect(Object.keys(result.rates)).toHaveLength(PAGE);
    expect(result.truncated).toBe(false);
    expect(result.next_start_date).toBeUndefined();
  });

  it('pages an over-threshold range that fit the canvas preview instead of spilling', async () => {
    mockGetCanvas.mockReturnValue({
      acquire: vi.fn().mockResolvedValue({ canvasId: 'abc1234567', query: vi.fn() }),
    } as unknown as ReturnType<typeof canvasModule.getCanvas>);
    vi.mocked(canvasCore.spillover).mockImplementation(
      async ({ source }) =>
        ({ spilled: false, previewRows: [...(source as unknown[])] }) as unknown as Awaited<
          ReturnType<typeof canvasCore.spillover>
        >,
    );

    const start = WEEKDAY_CALENDAR[600]!.date;
    const { result, text, notice } = await call(start);

    expect(result.spilled).toBe(false);
    expect(result.rate_count).toBe(650);
    expect(Object.keys(result.rates)).toHaveLength(PAGE);
    expect(renderedDates(text)).toHaveLength(PAGE);
    expect(result.next_start_date).toBe(WEEKDAY_CALENDAR[1100]!.date);
    expect(notice).toContain(`start_date=${WEEKDAY_CALENDAR[1100]!.date}`);
    expect(notice).not.toContain('not configured');
    expect(notice).not.toContain('SQL staging is off');
  });
});

describe('fx_get_timeseries summarize_by / period_summaries', () => {
  const baseInput = {
    base_currency: 'USD',
    quote_currency: 'EUR',
    start_date: '2024-01-01',
    end_date: '2026-03-31',
  };

  /**
   * Multi-year series spanning ties, flat/singleton periods, and 0-observation gaps:
   * - 2024-01: 3 observations with a min tie (0.91 on 01-02 & 01-15) and a max tie (0.95 on 01-10 & 01-20)
   * - 2024-02: absent (0-observation month gap)
   * - 2024-03: 1 observation (singleton: first=last=min=max, change_pct=0)
   * - 2024-Q2/Q3: absent (0-observation quarter gaps)
   * - 2024-10: 2 flat observations (rate=0.92 both days, change_pct=0)
   * - 2025: absent (0-observation year gap)
   * - 2026-01: 2 observations with unrounded fractional mean/change_pct
   */
  const multiPeriodRows = [
    { date: '2024-01-02', rate: 0.91 },
    { date: '2024-01-10', rate: 0.95 },
    { date: '2024-01-15', rate: 0.91 },
    { date: '2024-01-20', rate: 0.95 },
    { date: '2024-03-11', rate: 0.93 },
    { date: '2024-10-01', rate: 0.92 },
    { date: '2024-10-15', rate: 0.92 },
    { date: '2026-01-05', rate: 0.87123456789 },
    { date: '2026-01-19', rate: 0.89234567891 },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCanvas.mockReturnValue(undefined);
    mockGetTimeSeries.mockResolvedValue(
      buildSeriesResponse(baseInput.start_date, baseInput.end_date, multiPeriodRows),
    );
  });

  it.each(['', ' ', 'week', 'Month', 'QUARTER', 'daily', 123])(
    'rejects invalid summarize_by value %j before calling upstream',
    async (bad) => {
      const result = await runToolContract(fxGetTimeseries, {
        ...baseInput,
        summarize_by: bad,
      } as never);
      expect(result.isError).toBe(true);
      expect(mockGetTimeSeries).not.toHaveBeenCalled();
    },
  );

  it('omits period_summaries when summarize_by is omitted and when the range is empty', async () => {
    const omitted = await runToolContract(fxGetTimeseries, baseInput);
    expect(omitted.isError).toBeFalsy();
    expect(omitted.structuredContent).not.toHaveProperty('period_summaries');
    const omittedText = omitted.content.map((b) => (b as { text: string }).text).join('\n');
    expect(omittedText).not.toContain('| Period |');

    mockGetTimeSeries.mockResolvedValueOnce(buildSeriesResponse('2024-06-01', '2024-06-02', []));
    const empty = await runToolContract(fxGetTimeseries, {
      ...baseInput,
      start_date: '2024-06-01',
      end_date: '2024-06-02',
      summarize_by: 'month',
    });
    expect(empty.isError).toBeFalsy();
    expect(empty.structuredContent).toMatchObject({ rate_count: 0, rates: {} });
    expect(empty.structuredContent).not.toHaveProperty('summary');
    expect(empty.structuredContent).not.toHaveProperty('period_summaries');
    const emptyText = empty.content.map((b) => (b as { text: string }).text).join('\n');
    expect(emptyText).not.toContain('| Period |');
  });

  it('computes monthly period_summaries with ties, singletons, flat periods, omitted gaps, unrounded precision, and exact GFM parity', async () => {
    const result = await runToolContract(fxGetTimeseries, {
      ...baseInput,
      summarize_by: 'month',
      limit: 0,
    });
    expect(result.isError).toBeFalsy();
    const data = result.structuredContent as {
      rates: Record<string, number>;
      rate_count: number;
      truncated: boolean;
      next_start_date: string;
      period_summaries: Array<{
        period: string;
        rate_count: number;
        mean: number;
        min: { rate: number; date: string };
        max: { rate: number; date: string };
        first: { rate: number; date: string };
        last: { rate: number; date: string };
        change_pct: number;
      }>;
    };
    const jan2026Mean = (0.87123456789 + 0.89234567891) / 2;
    const jan2026Change = ((0.89234567891 - 0.87123456789) / 0.87123456789) * 100;
    const expected = [
      {
        period: '2024-01',
        rate_count: 4,
        mean: (0.91 + 0.95 + 0.91 + 0.95) / 4,
        min: { rate: 0.91, date: '2024-01-02' },
        max: { rate: 0.95, date: '2024-01-10' },
        first: { rate: 0.91, date: '2024-01-02' },
        last: { rate: 0.95, date: '2024-01-20' },
        change_pct: ((0.95 - 0.91) / 0.91) * 100,
      },
      {
        period: '2024-03',
        rate_count: 1,
        mean: 0.93,
        min: { rate: 0.93, date: '2024-03-11' },
        max: { rate: 0.93, date: '2024-03-11' },
        first: { rate: 0.93, date: '2024-03-11' },
        last: { rate: 0.93, date: '2024-03-11' },
        change_pct: 0,
      },
      {
        period: '2024-10',
        rate_count: 2,
        mean: 0.92,
        min: { rate: 0.92, date: '2024-10-01' },
        max: { rate: 0.92, date: '2024-10-01' },
        first: { rate: 0.92, date: '2024-10-01' },
        last: { rate: 0.92, date: '2024-10-15' },
        change_pct: 0,
      },
      {
        period: '2026-01',
        rate_count: 2,
        mean: jan2026Mean,
        min: { rate: 0.87123456789, date: '2026-01-05' },
        max: { rate: 0.89234567891, date: '2026-01-19' },
        first: { rate: 0.87123456789, date: '2026-01-05' },
        last: { rate: 0.89234567891, date: '2026-01-19' },
        change_pct: jan2026Change,
      },
    ];

    expect(data.rates).toEqual({});
    expect(data.rate_count).toBe(9);
    expect(data.truncated).toBe(true);
    expect(data.next_start_date).toBe('2024-01-02');
    expect(data.period_summaries).toEqual(expected);

    const text = result.content.map((b) => (b as { text: string }).text).join('\n');
    expect(text).toContain('| Period | Count | Mean | Min | Max | First | Last | Change % |');
    for (const p of expected) {
      expect(text).toContain(
        `| ${p.period} | ${p.rate_count} | ${p.mean} | ${p.min.rate} (${p.min.date}) | ${p.max.rate} (${p.max.date}) | ${p.first.rate} (${p.first.date}) | ${p.last.rate} (${p.last.date}) | ${p.change_pct} |`,
      );
    }
  });

  it('groups quarterly (YYYY-Q1..YYYY-Q4) and yearly (YYYY) periods accurately', async () => {
    const quarterly = await runToolContract(fxGetTimeseries, {
      ...baseInput,
      summarize_by: 'quarter',
    });
    expect(quarterly.isError).toBeFalsy();
    const qData = quarterly.structuredContent as {
      period_summaries: Array<{ period: string; rate_count: number; last: { date: string } }>;
    };
    expect(qData.period_summaries.map((p) => [p.period, p.rate_count, p.last.date])).toEqual([
      ['2024-Q1', 5, '2024-03-11'],
      ['2024-Q4', 2, '2024-10-15'],
      ['2026-Q1', 2, '2026-01-19'],
    ]);

    const yearly = await runToolContract(fxGetTimeseries, {
      ...baseInput,
      summarize_by: 'year',
    });
    expect(yearly.isError).toBeFalsy();
    const yData = yearly.structuredContent as {
      period_summaries: Array<{
        period: string;
        rate_count: number;
        first: { date: string };
        last: { date: string };
      }>;
    };
    expect(
      yData.period_summaries.map((p) => [p.period, p.rate_count, p.first.date, p.last.date]),
    ).toEqual([
      ['2024', 7, '2024-01-02', '2024-10-15'],
      ['2026', 2, '2026-01-05', '2026-01-19'],
    ]);

    // Verify Q2 and Q3 boundary months (04/06 -> Q2, 07/09 -> Q3).
    mockGetTimeSeries.mockResolvedValueOnce(
      buildSeriesResponse('2024-04-01', '2024-09-30', [
        { date: '2024-04-02', rate: 0.91 },
        { date: '2024-06-28', rate: 0.92 },
        { date: '2024-07-01', rate: 0.93 },
        { date: '2024-09-30', rate: 0.94 },
      ]),
    );
    const midYear = await runToolContract(fxGetTimeseries, {
      ...baseInput,
      start_date: '2024-04-01',
      end_date: '2024-09-30',
      summarize_by: 'quarter',
    });
    const mData = midYear.structuredContent as {
      period_summaries: Array<{ period: string; rate_count: number }>;
    };
    expect(mData.period_summaries.map((p) => [p.period, p.rate_count])).toEqual([
      ['2024-Q2', 2],
      ['2024-Q3', 2],
    ]);
  });

  it('computes period_summaries over the full interval before limit, and narrows on continuation', async () => {
    mockGetTimeSeries.mockImplementation(
      async (_b: string, _q: string, start: string, end: string) =>
        buildSeriesResponse(
          start,
          end,
          multiPeriodRows.filter((row) => row.date >= start && row.date <= end),
        ),
    );
    const first = await runToolContract(fxGetTimeseries, {
      ...baseInput,
      limit: 2,
      summarize_by: 'year',
    });
    const fData = first.structuredContent as {
      rates: Record<string, number>;
      next_start_date: string;
      period_summaries: Array<{ period: string; rate_count: number }>;
    };
    expect(Object.keys(fData.rates)).toHaveLength(2);
    expect(fData.next_start_date).toBe('2024-01-15');
    expect(fData.period_summaries.map((p) => [p.period, p.rate_count])).toEqual([
      ['2024', 7],
      ['2026', 2],
    ]);

    const next = await runToolContract(fxGetTimeseries, {
      ...baseInput,
      start_date: '2024-10-01',
      limit: 2,
      summarize_by: 'year',
    });
    const nData = next.structuredContent as {
      period_summaries: Array<{ period: string; rate_count: number }>;
    };
    expect(nData.period_summaries.map((p) => [p.period, p.rate_count])).toEqual([
      ['2024', 2],
      ['2026', 2],
    ]);
  });

  it('preserves statutory metadata, coverage notices, and redenomination notices with summarize_by', async () => {
    mockGetTimeSeries.mockResolvedValueOnce({
      rows: [
        { date: '2005-06-29', rate: 3.63, base_currency: 'EUR', quote_currency: 'RON' },
        { date: '2005-07-01', rate: 3.603, base_currency: 'EUR', quote_currency: 'RON' },
      ],
      startDate: '2005-06-29',
      endDate: '2005-07-01',
      missingCoverage: {
        count: 1,
        firstDate: '2005-06-30',
        lastDate: '2005-06-30',
        codes: [{ code: 'RON', start: '2005-06-30', end: '2005-06-30' }],
      },
      statutory: {
        market: true,
        fixedRates: [
          {
            code: 'BGN',
            adoption_date: '2026-01-01',
            units_per_eur: 1.95583,
          },
        ],
      },
    });
    const result = await runToolContract(fxGetTimeseries, {
      base_currency: 'EUR',
      quote_currency: 'RON',
      start_date: '2005-06-29',
      end_date: '2005-07-01',
      summarize_by: 'month',
      limit: 0,
    });
    expect(result.isError).toBeFalsy();
    const data = result.structuredContent as {
      period_summaries: Array<{ period: string; rate_count: number }>;
      notice: string;
      fixed_rates: unknown[];
    };
    expect(data.period_summaries.map((p) => [p.period, p.rate_count])).toEqual([
      ['2005-06', 1],
      ['2005-07', 1],
    ]);
    expect(data.fixed_rates).toHaveLength(1);
    const text = result.content.map((b) => (b as { text: string }).text).join('\n');
    for (const surface of [data.notice, text]) {
      expect(surface).toContain('1 RON = 10,000 ROL');
      expect(surface).toContain('1 served publication day on 2005-06-30');
    }
    expect(text).toContain('| 2005-06 | 1 |');
    expect(text).toContain('| 2005-07 | 1 |');
  });
});
