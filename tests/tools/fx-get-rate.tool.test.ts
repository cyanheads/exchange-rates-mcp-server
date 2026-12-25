/**
 * @fileoverview Tests for fx_get_rate tool.
 * @module tests/tools/fx-get-rate.tool.test
 */

import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fxGetRate } from '@/mcp-server/tools/definitions/fx-get-rate.tool.js';
import { unsupportedCurrency, upstreamNoData } from '@/services/frankfurter/errors.js';
import * as serviceModule from '@/services/frankfurter/frankfurter-service.js';
import type { ResolvedRate } from '@/services/frankfurter/types.js';

const mockGetRate = vi.fn<(...args: unknown[]) => Promise<ResolvedRate>>();
vi.spyOn(serviceModule, 'getFrankfurterService').mockReturnValue({
  getRate: mockGetRate,
} as unknown as ReturnType<typeof serviceModule.getFrankfurterService>);

/** A trimmed live ECB set — enough to show the accepted list rides along with a rejection. */
const ACCEPTED = ['EUR', 'GBP', 'USD'];

const baseResolvedRate: ResolvedRate = {
  baseCurrency: 'USD',
  quoteCurrency: 'EUR',
  rate: 0.92,
  rateDate: '2024-06-04',
  dateSnapped: false,
  rateType: 'Daily rate (Frankfurter v1)',
  source: 'Frankfurter v1',
};

describe('fx_get_rate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetRate.mockResolvedValue(baseResolvedRate);
  });

  it('returns rate for a valid pair (latest)', async () => {
    const ctx = createMockContext({ errors: fxGetRate.errors });
    const result = await fxGetRate.handler({ base_currency: 'USD', quote_currency: 'EUR' }, ctx);

    expect(result.base_currency).toBe('USD');
    expect(result.quote_currency).toBe('EUR');
    expect(result.rate).toBe(0.92);
    expect(result.rate_date).toBe('2024-06-04');
    expect(result.date_snapped).toBe(false);
    expect(result.rate_type).toBe('Daily rate (Frankfurter v1)');
    expect(result.source).toBe('Frankfurter v1');
  });

  it('surfaces date_snapped when API returns a different date', async () => {
    mockGetRate.mockResolvedValue({
      ...baseResolvedRate,
      rateDate: '2024-05-31',
      dateSnapped: true,
    });
    const ctx = createMockContext({ errors: fxGetRate.errors });
    const result = await fxGetRate.handler(
      { base_currency: 'USD', quote_currency: 'EUR', date: '2024-06-01' },
      ctx,
    );
    expect(result.date_snapped).toBe(true);
    expect(result.rate_date).toBe('2024-05-31');
  });

  it('throws date_out_of_range for date before ECB start', async () => {
    const ctx = createMockContext({ errors: fxGetRate.errors });
    await expect(
      fxGetRate.handler({ base_currency: 'USD', quote_currency: 'EUR', date: '1990-01-01' }, ctx),
    ).rejects.toMatchObject({ data: { reason: 'date_out_of_range' } });
  });

  it('throws date_out_of_range for future date', async () => {
    const ctx = createMockContext({ errors: fxGetRate.errors });
    await expect(
      fxGetRate.handler({ base_currency: 'USD', quote_currency: 'EUR', date: '2099-01-01' }, ctx),
    ).rejects.toMatchObject({ data: { reason: 'date_out_of_range' } });
  });

  it.each([
    ['base_currency', { base_currency: 'XYZ', quote_currency: 'EUR' }],
    ['quote_currency', { base_currency: 'USD', quote_currency: 'XYZ' }],
  ] as const)(
    'throws unsupported_currency naming %s and forwarding both code lists',
    async (field, input) => {
      mockGetRate.mockRejectedValue(unsupportedCurrency(field, ['XYZ'], ACCEPTED));
      const ctx = createMockContext({ errors: fxGetRate.errors });
      await expect(fxGetRate.handler(input, ctx)).rejects.toMatchObject({
        data: {
          accepted_codes: ACCEPTED,
          field,
          reason: 'unsupported_currency',
          rejected_codes: ['XYZ'],
        },
        message: `${field} "XYZ" is not available in this Frankfurter v1 currency set. Accepted: EUR, GBP, USD.`,
      });
    },
  );

  it.each(['base_currency', 'quote_currency'] as const)(
    '%s points at fx_list_currencies for valid codes',
    (field) => {
      expect(fxGetRate.input.shape[field].description).toContain('fx_list_currencies');
    },
  );

  it('throws invalid_date_format for a malformed date, never unsupported_currency', async () => {
    const ctx = createMockContext({ errors: fxGetRate.errors });
    await expect(
      fxGetRate.handler({ base_currency: 'USD', quote_currency: 'EUR', date: '2024-6-1' }, ctx),
    ).rejects.toMatchObject({
      data: {
        field: 'date',
        reason: 'invalid_date_format',
      },
    });
    expect(mockGetRate).not.toHaveBeenCalled();
  });

  it('throws invalid_date_format for a well-shaped but impossible date', async () => {
    const ctx = createMockContext({ errors: fxGetRate.errors });
    await expect(
      fxGetRate.handler({ base_currency: 'USD', quote_currency: 'EUR', date: '2024-02-31' }, ctx),
    ).rejects.toMatchObject({ data: { reason: 'invalid_date_format' } });
  });

  it('resolves explicit date "latest" with date_snapped: false on both surfaces', async () => {
    const wire = await runToolContract(fxGetRate, {
      base_currency: 'USD',
      quote_currency: 'EUR',
      date: 'latest',
    });
    expect(wire.isError).toBeFalsy();
    expect(mockGetRate).toHaveBeenCalledWith('USD', 'EUR', 'latest', expect.any(AbortSignal));
    expect(wire.structuredContent).toMatchObject({
      base_currency: 'USD',
      quote_currency: 'EUR',
      rate: 0.92,
      rate_date: '2024-06-04',
      date_snapped: false,
    });
    const text = wire.content.map((block) => (block as { text: string }).text).join('\n');
    expect(text).toContain('**USD/EUR** — 2024-06-04');
    expect(text).not.toContain('snapped');
  });

  it.each(['LATEST', ' LATEST ', '12/24/2026', '2026-2-1', '2026-02-31'])(
    'rejects %j with invalid_date_format, field "date", and recovery hint on both surfaces',
    async (badDate) => {
      const wire = await runToolContract(fxGetRate, {
        base_currency: 'USD',
        quote_currency: 'EUR',
        date: badDate,
      });
      expect(wire.isError).toBe(true);
      expect(mockGetRate).not.toHaveBeenCalled();
      const error = (
        wire.structuredContent as { error: { message: string; data: Record<string, unknown> } }
      ).error;
      expect(error.data).toMatchObject({
        field: 'date',
        reason: 'invalid_date_format',
        recovery: {
          hint: 'Pass an ISO 8601 calendar date in YYYY-MM-DD form, for example 2024-06-01.',
        },
      });
      expect(error.message).toBe(
        `date "${badDate.trim()}" is not a valid YYYY-MM-DD calendar date.`,
      );
      const text = wire.content.map((block) => (block as { text: string }).text).join('\n');
      expect(text).toContain('invalid_date_format');
      expect(text).toContain('2024-06-01');
    },
  );

  describe('date trimming and blank normalization (#59)', () => {
    it.each(['', '   ', '\t \n', ' latest '])(
      'treats date %j as latest with date_snapped: false on both surfaces',
      async (date) => {
        const wire = await runToolContract(fxGetRate, {
          base_currency: ' usd ',
          quote_currency: ' eur ',
          date,
        });
        expect(wire.isError).toBeFalsy();
        expect(mockGetRate).toHaveBeenCalledWith(
          ' usd ',
          ' eur ',
          'latest',
          expect.any(AbortSignal),
        );
        expect(wire.structuredContent).toMatchObject({
          base_currency: 'USD',
          quote_currency: 'EUR',
          rate: 0.92,
          rate_date: '2024-06-04',
          date_snapped: false,
        });
        const text = wire.content.map((block) => (block as { text: string }).text).join('\n');
        expect(text).toContain('**USD/EUR** — 2024-06-04');
        expect(text).not.toContain('snapped');
      },
    );

    it('trims padded ISO dates with padded currencies and preserves date_snapped on both surfaces', async () => {
      mockGetRate.mockResolvedValue({
        ...baseResolvedRate,
        rateDate: '2024-05-31',
        dateSnapped: true,
      });
      const wire = await runToolContract(fxGetRate, {
        base_currency: ' usd ',
        quote_currency: ' eur ',
        date: '\t 2024-06-01 \n',
      });
      expect(wire.isError).toBeFalsy();
      expect(mockGetRate).toHaveBeenCalledWith(
        ' usd ',
        ' eur ',
        '2024-06-01',
        expect.any(AbortSignal),
      );
      expect(wire.structuredContent).toMatchObject({
        rate_date: '2024-05-31',
        date_snapped: true,
      });
      const text = wire.content.map((block) => (block as { text: string }).text).join('\n');
      expect(text).toContain('Requested date snapped to 2024-05-31');
    });

    it.each([
      [' 1990-01-01 ', 'Date 1990-01-01 is before Frankfurter v1 data start 1999-01-04.'],
      [' 2099-01-01 ', 'Date 2099-01-01 is in the future.'],
    ])(
      'trims out-of-range date %j before failing date_out_of_range with trimmed date in message',
      async (date, expectedMessage) => {
        const wire = await runToolContract(fxGetRate, {
          base_currency: 'USD',
          quote_currency: 'EUR',
          date,
        });
        expect(wire.isError).toBe(true);
        expect(mockGetRate).not.toHaveBeenCalled();
        const error = (
          wire.structuredContent as { error: { message: string; data: Record<string, unknown> } }
        ).error;
        expect(error.data).toMatchObject({ reason: 'date_out_of_range' });
        expect(error.message).toBe(expectedMessage);
      },
    );

    it.each([
      {
        label: 'padded historical date',
        date: ' 2000-01-04 ',
        message: 'Frankfurter v1 returned no ILS/EUR rate for 2000-01-04.',
      },
      {
        label: 'whitespace-only date',
        date: '   ',
        message: 'Frankfurter v1 returned no ILS/EUR rate for the latest published date.',
      },
      {
        label: 'padded latest date',
        date: ' latest ',
        message: 'Frankfurter v1 returned no ILS/EUR rate for the latest published date.',
      },
    ])(
      'echoes normalized date in upstream_no_data for $label on both surfaces',
      async ({ date, message }) => {
        mockGetRate.mockRejectedValue(upstreamNoData());
        const wire = await runToolContract(fxGetRate, {
          base_currency: ' ils ',
          quote_currency: ' eur ',
          date,
        });
        expect(wire.isError).toBe(true);
        const error = (
          wire.structuredContent as { error: { message: string; data: Record<string, unknown> } }
        ).error;
        expect(error.message).toBe(message);
        expect(error.data).toMatchObject({ reason: 'upstream_no_data' });
        expect(wire.content.map((block) => (block as { text: string }).text).join('\n')).toContain(
          message,
        );
      },
    );
  });

  /** A bodiless 404 names no code, so the tool's message names the pair and date it asked for. */
  it.each([
    {
      when: 'a dated request',
      input: { base_currency: 'ILS', quote_currency: 'EUR', date: '2000-01-04' },
      message: 'Frankfurter v1 returned no ILS/EUR rate for 2000-01-04.',
    },
    {
      when: 'a latest request with padded lowercase codes',
      input: { base_currency: ' ils ', quote_currency: 'eur' },
      message: 'Frankfurter v1 returned no ILS/EUR rate for the latest published date.',
    },
  ])(
    'throws upstream_no_data when the ECB published no rate for $when, naming the pair on both surfaces',
    async ({ input, message }) => {
      mockGetRate.mockRejectedValue(upstreamNoData());
      const result = await runToolContract(fxGetRate, input);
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
    },
  );

  it('format renders rate without snap note when not snapped', () => {
    const output = {
      base_currency: 'USD',
      quote_currency: 'EUR',
      rate: 0.92,
      rate_date: '2024-06-04',
      date_snapped: false,
      rate_type: 'Daily rate (Frankfurter v1)',
      source: 'Frankfurter v1',
    };
    const content = fxGetRate.format!(output);
    const text = (content[0] as { text: string }).text;
    expect(text).toContain('USD/EUR');
    expect(text).toContain('0.92');
    expect(text).not.toContain('snapped');
  });

  it('format renders snap note when date was snapped', () => {
    const output = {
      base_currency: 'USD',
      quote_currency: 'EUR',
      rate: 0.92,
      rate_date: '2024-05-31',
      date_snapped: true,
      rate_type: 'Daily rate (Frankfurter v1)',
      source: 'Frankfurter v1',
    };
    const content = fxGetRate.format!(output);
    const text = (content[0] as { text: string }).text;
    expect(text.split('\n')).toContain(
      "⚠️ *Requested date snapped to 2024-05-31: no rate was published for the requested date (weekend, holiday, or the day's fix not yet released)*",
    );
  });
});
