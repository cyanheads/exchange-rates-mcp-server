/**
 * @fileoverview Tests for fx_get_rates tool.
 * @module tests/tools/fx-get-rates.tool.test
 */

import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fxGetRates } from '@/mcp-server/tools/definitions/fx-get-rates.tool.js';
import { unsupportedCurrency, upstreamNoData } from '@/services/frankfurter/errors.js';
import * as serviceModule from '@/services/frankfurter/frankfurter-service.js';
import type { ResolvedSnapshot } from '@/services/frankfurter/types.js';

const mockGetRates = vi.fn<(...args: unknown[]) => Promise<ResolvedSnapshot>>();
vi.spyOn(serviceModule, 'getFrankfurterService').mockReturnValue({
  getRates: mockGetRates,
} as unknown as ReturnType<typeof serviceModule.getFrankfurterService>);

/** A trimmed live ECB set — enough to show the accepted list rides along with a rejection. */
const ACCEPTED = ['EUR', 'GBP', 'JPY', 'USD'];

const baseResponse: ResolvedSnapshot = {
  amount: 1,
  base: 'USD',
  date: '2024-06-04',
  rates: { EUR: 0.92, GBP: 0.79, JPY: 157.2 },
};

const formatText = (result: Parameters<NonNullable<typeof fxGetRates.format>>[0]) =>
  (fxGetRates.format!(result)[0] as { text: string }).text;

describe('fx_get_rates', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetRates.mockResolvedValue(baseResponse);
  });

  it('returns rates snapshot for USD', async () => {
    const ctx = createMockContext({ errors: fxGetRates.errors });
    const result = await fxGetRates.handler({ base_currency: 'USD' }, ctx);

    expect(result.base_currency).toBe('USD');
    expect(result.rate_date).toBe('2024-06-04');
    expect(result.rates).toMatchObject({ EUR: 0.92, GBP: 0.79 });
    expect(result.rate_type).toBe('Daily rate (Frankfurter v1)');
    expect(result.source).toBe('Frankfurter v1');
  });

  /**
   * The base is stripped from the upstream `symbols` and answered locally, so the
   * handler must forward the caller's list verbatim and pass the injected rate through.
   */
  it('passes symbols containing the base straight through to the service', async () => {
    mockGetRates.mockResolvedValue({
      amount: 1,
      base: 'USD',
      date: '2024-06-04',
      rates: { EUR: 0.92, USD: 1 },
    });
    const ctx = createMockContext({ errors: fxGetRates.errors });
    const result = await fxGetRates.handler({ base_currency: 'USD', symbols: ['USD', 'EUR'] }, ctx);

    expect(mockGetRates).toHaveBeenCalledWith('USD', 'latest', ['USD', 'EUR'], ctx.signal);
    expect(result.rates).toEqual({ EUR: 0.92, USD: 1 });
  });

  it('returns only the identity rate when the base is the sole symbol', async () => {
    mockGetRates.mockResolvedValue({
      amount: 1,
      base: 'USD',
      date: '2024-06-04',
      rates: { USD: 1 },
    });
    const ctx = createMockContext({ errors: fxGetRates.errors });
    const result = await fxGetRates.handler({ base_currency: 'USD', symbols: ['USD'] }, ctx);

    expect(result.rates).toEqual({ USD: 1 });
    expect(result.rate_date).toBe('2024-06-04');
  });

  describe('symbols schema', () => {
    it('rejects an empty symbols array at the symbols field', () => {
      const parsed = fxGetRates.input.safeParse({ base_currency: 'USD', symbols: [] });

      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues).toHaveLength(1);
      expect(parsed.error?.issues[0]).toMatchObject({ code: 'too_small', path: ['symbols'] });
    });

    it.each([
      ['omitted', { base_currency: 'USD' }],
      ['a single quote', { base_currency: 'USD', symbols: ['EUR'] }],
      ['only the base', { base_currency: 'USD', symbols: ['USD'] }],
    ])('still accepts symbols %s', (_label, input) => {
      expect(fxGetRates.input.safeParse(input).success).toBe(true);
    });

    it('tells the caller to omit the field rather than send an empty array', () => {
      const description = fxGetRates.input.shape.symbols.description ?? '';

      expect(description).toMatch(/at least one/i);
      expect(description).toMatch(/omit/i);
    });
  });

  describe('date_snapped', () => {
    it('is false for a business-day request that came back on the requested date', async () => {
      mockGetRates.mockResolvedValue({ ...baseResponse, date: '2024-06-03' });
      const ctx = createMockContext({ errors: fxGetRates.errors });
      const result = await fxGetRates.handler({ base_currency: 'USD', date: '2024-06-03' }, ctx);

      expect(mockGetRates).toHaveBeenCalledWith('USD', '2024-06-03', undefined, ctx.signal);
      expect(result).toMatchObject({ rate_date: '2024-06-03', date_snapped: false });
    });

    it.each([
      ['a weekend', '2024-06-01', '2024-05-31'],
      ['a TARGET holiday', '2024-12-25', '2024-12-24'],
    ])(
      'is true when %s request snaps to the prior publication day',
      async (_label, requested, actual) => {
        mockGetRates.mockResolvedValue({ ...baseResponse, date: actual });
        const ctx = createMockContext({ errors: fxGetRates.errors });
        const result = await fxGetRates.handler({ base_currency: 'USD', date: requested }, ctx);

        expect(result).toMatchObject({ rate_date: actual, date_snapped: true });
      },
    );

    it('is true for a snapped self-quote, whose date comes from the unfiltered snapshot', async () => {
      mockGetRates.mockResolvedValue({ ...baseResponse, date: '2024-05-31', rates: { USD: 1 } });
      const ctx = createMockContext({ errors: fxGetRates.errors });
      const result = await fxGetRates.handler(
        { base_currency: 'USD', date: '2024-06-01', symbols: ['USD'] },
        ctx,
      );

      expect(result).toMatchObject({ rates: { USD: 1 }, date_snapped: true });
    });

    it('is always false when date is omitted, however old the latest fix is', async () => {
      mockGetRates.mockResolvedValue({ ...baseResponse, date: '2001-01-02' });
      const ctx = createMockContext({ errors: fxGetRates.errors });
      const result = await fxGetRates.handler({ base_currency: 'USD' }, ctx);

      expect(result).toMatchObject({ rate_date: '2001-01-02', date_snapped: false });
    });
  });

  it('throws date_out_of_range for historical date before ECB start', async () => {
    const ctx = createMockContext({ errors: fxGetRates.errors });
    await expect(
      fxGetRates.handler({ base_currency: 'USD', date: '1990-01-01' }, ctx),
    ).rejects.toMatchObject({ data: { reason: 'date_out_of_range' } });
  });

  it('throws unsupported_currency for an unknown base_currency, forwarding both code lists', async () => {
    mockGetRates.mockRejectedValue(unsupportedCurrency('base_currency', ['XYZ'], ACCEPTED));
    const ctx = createMockContext({ errors: fxGetRates.errors });
    await expect(fxGetRates.handler({ base_currency: 'XYZ' }, ctx)).rejects.toMatchObject({
      message:
        'base_currency "XYZ" is not available in this Frankfurter v1 currency set. Accepted: EUR, GBP, JPY, USD.',
      data: {
        accepted_codes: ACCEPTED,
        field: 'base_currency',
        reason: 'unsupported_currency',
        rejected_codes: ['XYZ'],
      },
    });
  });

  /**
   * Attribution is pinned by the leading field name and `data.field`. The valid base
   * cannot be proven absent from the text, since the accepted list inlined after the
   * rejected codes contains it.
   */
  it('blames symbols, not the valid base_currency, for an unsupported symbol', async () => {
    mockGetRates.mockRejectedValue(unsupportedCurrency('symbols', ['XYZ'], ACCEPTED));
    const ctx = createMockContext({ errors: fxGetRates.errors });

    await expect(
      fxGetRates.handler({ base_currency: 'USD', symbols: ['XYZ'] }, ctx),
    ).rejects.toMatchObject({
      data: { field: 'symbols', reason: 'unsupported_currency', rejected_codes: ['XYZ'] },
      message: expect.stringMatching(
        /^symbols "XYZ" is not available in this Frankfurter v1 currency set\. Accepted: /,
      ),
    });
  });

  it('names every unsupported symbol when several are bad, listing the accepted set once', async () => {
    mockGetRates.mockRejectedValue(unsupportedCurrency('symbols', ['XYZ', 'ABC'], ACCEPTED));
    const ctx = createMockContext({ errors: fxGetRates.errors });
    const error = await Promise.resolve(
      fxGetRates.handler({ base_currency: 'USD', symbols: ['XYZ', 'EUR', 'ABC'] }, ctx),
    ).then(
      () => expect.unreachable('expected the handler to reject'),
      (e: unknown) => e as Error & { data: Record<string, unknown> },
    );

    expect(error.message).toMatch(
      /^symbols contains codes outside this Frankfurter v1 currency set: XYZ, ABC\. /,
    );
    expect(error.message.split('Accepted:')).toHaveLength(2);
    expect(error.data).toMatchObject({
      accepted_codes: ACCEPTED,
      field: 'symbols',
      rejected_codes: ['XYZ', 'ABC'],
    });
  });

  it('throws invalid_date_format for a malformed date, never unsupported_currency', async () => {
    const ctx = createMockContext({ errors: fxGetRates.errors });
    await expect(
      fxGetRates.handler({ base_currency: 'USD', date: '2024-6-1' }, ctx),
    ).rejects.toMatchObject({
      data: {
        field: 'date',
        reason: 'invalid_date_format',
      },
    });
    expect(mockGetRates).not.toHaveBeenCalled();
  });

  it('resolves explicit date "latest" with date_snapped: false on both surfaces', async () => {
    mockGetRates.mockResolvedValue({ ...baseResponse, date: '2001-01-02' });
    const wire = await runToolContract(fxGetRates, { base_currency: 'USD', date: 'latest' });
    expect(wire.isError).toBeFalsy();
    expect(mockGetRates).toHaveBeenCalledWith('USD', 'latest', undefined, expect.any(AbortSignal));
    expect(wire.structuredContent).toMatchObject({
      base_currency: 'USD',
      rate_date: '2001-01-02',
      date_snapped: false,
    });
    const text = wire.content.map((block) => (block as { text: string }).text).join('\n');
    expect(text).toContain('**USD exchange rates** — 2001-01-02');
    expect(text).not.toContain('snapped');
  });

  it.each(['LATEST', ' LATEST ', '12/24/2026', '2026-2-1', '2026-02-31'])(
    'rejects %j with invalid_date_format, field "date", and recovery hint on both surfaces',
    async (badDate) => {
      const wire = await runToolContract(fxGetRates, { base_currency: 'USD', date: badDate });
      expect(wire.isError).toBe(true);
      expect(mockGetRates).not.toHaveBeenCalled();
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
      'treats date %j as latest with date_snapped: false even when raw date is older',
      async (date) => {
        mockGetRates.mockResolvedValue({ ...baseResponse, date: '2001-01-02' });
        const wire = await runToolContract(fxGetRates, {
          base_currency: ' usd ',
          date,
          symbols: [' eur ', ' gbp '],
        });
        expect(wire.isError).toBeFalsy();
        expect(mockGetRates).toHaveBeenCalledWith(
          ' usd ',
          'latest',
          [' eur ', ' gbp '],
          expect.any(AbortSignal),
        );
        expect(wire.structuredContent).toMatchObject({
          base_currency: 'USD',
          rate_date: '2001-01-02',
          date_snapped: false,
        });
        const text = wire.content.map((block) => (block as { text: string }).text).join('\n');
        expect(text).toContain('**USD exchange rates** — 2001-01-02');
        expect(text).not.toContain('snapped');
      },
    );

    it('trims padded ISO date for exact business day (date_snapped: false) and weekend snap (date_snapped: true)', async () => {
      mockGetRates.mockResolvedValue({ ...baseResponse, date: '2024-06-03' });
      const exact = await runToolContract(fxGetRates, {
        base_currency: ' usd ',
        date: ' 2024-06-03 ',
        symbols: [' eur '],
      });
      expect(exact.isError).toBeFalsy();
      expect(mockGetRates).toHaveBeenCalledWith(
        ' usd ',
        '2024-06-03',
        [' eur '],
        expect.any(AbortSignal),
      );
      expect(exact.structuredContent).toMatchObject({
        rate_date: '2024-06-03',
        date_snapped: false,
      });
      expect(
        exact.content.map((block) => (block as { text: string }).text).join('\n'),
      ).not.toContain('snapped');

      mockGetRates.mockResolvedValue({ ...baseResponse, date: '2024-05-31' });
      const snapped = await runToolContract(fxGetRates, {
        base_currency: ' usd ',
        date: '\t2024-06-01\n',
        symbols: [' eur '],
      });
      expect(snapped.isError).toBeFalsy();
      expect(snapped.structuredContent).toMatchObject({
        rate_date: '2024-05-31',
        date_snapped: true,
      });
      expect(snapped.content.map((block) => (block as { text: string }).text).join('\n')).toContain(
        'Requested date snapped to 2024-05-31',
      );
    });

    it('uses trimmed date in missing_symbols coverage notices on both surfaces', async () => {
      mockGetRates.mockResolvedValue({
        amount: 1,
        base: 'USD',
        date: '2003-06-02',
        rates: { EUR: 0.85 },
        missingSymbols: [
          {
            code: 'ISK',
            window: {
              code: 'ISK',
              name: 'Icelandic Króna',
              start_date: '1999-01-04',
              end_date: '2026-12-24',
            },
          },
        ],
      });
      const wire = await runToolContract(fxGetRates, {
        base_currency: 'USD',
        date: ' 2003-06-02 ',
        symbols: ['EUR', 'ISK'],
      });
      expect(wire.isError).toBeFalsy();
      const expectedLead = 'No observation on 2003-06-02 for requested symbols: ISK.';
      expect((wire.structuredContent as { notice: string }).notice).toContain(expectedLead);
      expect((wire.structuredContent as { notice: string }).notice).toContain(
        'no published rate on 2003-06-02',
      );
      const text = wire.content.map((block) => (block as { text: string }).text).join('\n');
      expect(text).toContain(expectedLead);
    });

    it.each([
      [' 1990-01-01 ', 'Date 1990-01-01 is before Frankfurter v1 data start 1999-01-04.'],
      [' 2099-01-01 ', 'Date 2099-01-01 is in the future.'],
    ])(
      'trims out-of-range date %j before failing date_out_of_range with trimmed date in message',
      async (date, expectedMessage) => {
        const wire = await runToolContract(fxGetRates, { base_currency: 'USD', date });
        expect(wire.isError).toBe(true);
        expect(mockGetRates).not.toHaveBeenCalled();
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
        message: 'Frankfurter v1 returned no ILS rates for 2000-01-04.',
      },
      {
        label: 'blank date',
        date: '',
        message: 'Frankfurter v1 returned no ILS rates for the latest published date.',
      },
      {
        label: 'padded latest date',
        date: ' latest ',
        message: 'Frankfurter v1 returned no ILS rates for the latest published date.',
      },
    ])(
      'echoes normalized date in upstream_no_data for $label on both surfaces',
      async ({ date, message }) => {
        mockGetRates.mockRejectedValue(upstreamNoData());
        const wire = await runToolContract(fxGetRates, { base_currency: ' ils ', date });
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

  /** A bodiless 404 names no code, so the tool's message names the base and date it asked for. */
  it.each([
    {
      when: 'a dated request',
      input: { base_currency: 'ILS', date: '2000-01-04' },
      message: 'Frankfurter v1 returned no ILS rates for 2000-01-04.',
    },
    {
      when: 'a latest request with a padded lowercase base',
      input: { base_currency: ' ils ' },
      message: 'Frankfurter v1 returned no ILS rates for the latest published date.',
    },
  ])(
    'throws upstream_no_data when the ECB published no rates for $when, naming the base on both surfaces',
    async ({ input, message }) => {
      mockGetRates.mockRejectedValue(upstreamNoData());
      const result = await runToolContract(fxGetRates, input);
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

  describe('format', () => {
    const output = {
      base_currency: 'USD',
      rate_date: '2024-06-04',
      rates: { EUR: 0.92, JPY: 157.2 },
      date_snapped: false,
      rate_type: 'Daily rate (Frankfurter v1)',
      source: 'Frankfurter v1',
    };

    it('renders all rate fields', () => {
      const text = formatText(output);
      expect(text).toContain('USD');
      expect(text).toContain('**EUR**: 0.92');
      expect(text).toContain('**JPY**: 157.2');
      expect(text).toContain('2024-06-04');
      expect(text).toContain('Daily rate (Frankfurter v1)');
      expect(text).toContain('Frankfurter v1');
    });

    it('omits the snap notice when the date was not snapped', () => {
      expect(formatText(output)).not.toContain('snapped');
    });

    it('renders the snap notice naming the actual publication date when snapped', () => {
      const text = formatText({ ...output, rate_date: '2024-05-31', date_snapped: true });

      expect(text).toContain(
        "⚠️ *Requested date snapped to 2024-05-31: no rate was published for the requested date (weekend, holiday, or the day's fix not yet released)*",
      );
    });

    it('renders missing_symbols when present and omits the line when absent (#54)', () => {
      expect(formatText(output)).not.toContain('Missing symbols');
      const text = formatText({ ...output, missing_symbols: ['ISK', 'JPY'] });
      expect(text).toContain('Missing symbols: ISK, JPY');
    });
  });

  describe('partial success with missing_symbols (#54)', () => {
    it('returns missing_symbols and emits a coverage notice composed with redenomination only for observed codes', async () => {
      mockGetRates.mockResolvedValue({
        amount: 1,
        base: 'USD',
        date: '2003-06-02',
        rates: { TRY: 1.42 },
        missingSymbols: [
          {
            code: 'ISK',
            window: {
              code: 'ISK',
              name: 'Icelandic Króna',
              start_date: '1999-01-04',
              end_date: '2026-12-24',
            },
          },
          { code: 'RON' },
        ],
      });

      const wire = await runToolContract(fxGetRates, {
        base_currency: 'USD',
        date: '2003-06-02',
        symbols: ['TRY', 'ISK', 'RON'],
      });

      expect(wire.isError).toBeFalsy();
      expect(wire.structuredContent).toMatchObject({
        rates: { TRY: 1.42 },
        missing_symbols: ['ISK', 'RON'],
        notice: expect.stringContaining('ISK (Icelandic Króna)'),
      });
      const structuredNotice = (wire.structuredContent as { notice: string }).notice;
      expect(structuredNotice).toContain('1 TRY = 1,000,000 TRL');
      expect(structuredNotice).not.toContain('1 RON = 10,000 ROL');
      const text = wire.content.map((b) => (b as { text: string }).text).join('\n');
      expect(text).toContain('Missing symbols: ISK, RON');
      expect(text).toContain('ISK (Icelandic Króna)');
      expect(text).toContain('1 TRY = 1,000,000 TRL');
      expect(text).not.toContain('1 RON = 10,000 ROL');
    });
  });
});
