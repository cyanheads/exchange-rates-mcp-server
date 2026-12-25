/**
 * @fileoverview Tests for fx_dataframe_describe tool.
 * @module tests/tools/fx-dataframe-describe.tool.test
 */

import { notFound } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fxDataframeDescribe } from '@/mcp-server/tools/definitions/fx-dataframe-describe.tool.js';
import * as canvasModule from '@/services/canvas/canvas-accessor.js';

const mockDescribe = vi.fn();
const mockAcquire = vi.fn();
const mockGetCanvas = vi.spyOn(canvasModule, 'getCanvas');

describe('fx_dataframe_describe', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('throws when canvas not enabled', async () => {
    mockGetCanvas.mockReturnValue(undefined);
    const ctx = createMockContext({ errors: fxDataframeDescribe.errors });
    await expect(fxDataframeDescribe.handler({ canvas_id: 'abc1234567' }, ctx)).rejects.toThrow(
      'DataCanvas is not enabled',
    );
  });

  it('returns table schema from canvas', async () => {
    mockDescribe.mockResolvedValue([
      {
        name: 'fx_usd_eur',
        kind: 'table',
        rowCount: 100,
        columns: [
          { name: 'date', type: 'VARCHAR', nullable: false },
          { name: 'rate', type: 'DOUBLE', nullable: false },
        ],
      },
    ]);
    mockAcquire.mockResolvedValue({
      canvasId: 'abc1234567',
      isNew: false,
      expiresAt: '2026-06-05T00:00:00.000Z',
      describe: mockDescribe,
    });
    mockGetCanvas.mockReturnValue({
      acquire: mockAcquire,
    } as unknown as ReturnType<typeof canvasModule.getCanvas>);

    const ctx = createMockContext({ errors: fxDataframeDescribe.errors });
    const result = await fxDataframeDescribe.handler({ canvas_id: 'abc1234567' }, ctx);

    expect(result.canvas_id).toBe('abc1234567');
    expect(result.tables).toHaveLength(1);
    expect(result.tables[0]!.name).toBe('fx_usd_eur');
    expect(result.tables[0]!.row_count).toBe(100);
    expect(result.tables[0]!.columns[0]!.name).toBe('date');
  });

  /** Mirrors the registry's own throw — the handler classifies on `data.reason`, not the message. */
  it('throws canvas_not_found for missing canvas', async () => {
    mockAcquire.mockRejectedValue(
      notFound('Canvas not found or expired.', {
        canvasId: 'expired123',
        reason: 'canvas_not_found',
      }),
    );
    mockGetCanvas.mockReturnValue({
      acquire: mockAcquire,
    } as unknown as ReturnType<typeof canvasModule.getCanvas>);

    const ctx = createMockContext({ errors: fxDataframeDescribe.errors });
    await expect(
      fxDataframeDescribe.handler({ canvas_id: 'expired123' }, ctx),
    ).rejects.toMatchObject({ data: { reason: 'canvas_not_found' } });
  });

  it('rethrows an unclassified acquire failure instead of blaming the canvas_id', async () => {
    mockAcquire.mockRejectedValue(new Error('duckdb worker crashed'));
    mockGetCanvas.mockReturnValue({
      acquire: mockAcquire,
    } as unknown as ReturnType<typeof canvasModule.getCanvas>);

    const ctx = createMockContext({ errors: fxDataframeDescribe.errors });
    await expect(fxDataframeDescribe.handler({ canvas_id: 'abc1234567' }, ctx)).rejects.toThrow(
      'duckdb worker crashed',
    );
  });

  it('format renders table schema including expires_at', () => {
    const result = {
      canvas_id: 'abc1234567',
      tables: [
        {
          name: 'fx_usd_eur',
          kind: 'table',
          row_count: 100,
          columns: [
            { name: 'date', type: 'VARCHAR', nullable: false },
            { name: 'rate', type: 'DOUBLE', nullable: false },
          ],
        },
      ],
      expires_at: '2026-06-05T00:00:00.000Z',
    };
    const content = fxDataframeDescribe.format!(result);
    const text = (content[0] as { text: string }).text;
    expect(text).toContain('abc1234567');
    expect(text).toContain('2026-06-05T00:00:00.000Z');
    expect(text).toContain('fx_usd_eur');
    expect(text).toContain('date');
    expect(text).toContain('DOUBLE');
    expect(text).toContain('100');
  });

  it('format renders canvas_id and expires_at when the canvas has no staged tables', async () => {
    const expiresAt = '2026-12-26T08:22:13.003Z';
    mockDescribe.mockResolvedValue([]);
    mockAcquire.mockResolvedValue({
      canvasId: 'empty12345',
      isNew: false,
      expiresAt,
      describe: mockDescribe,
    });
    mockGetCanvas.mockReturnValue({
      acquire: mockAcquire,
    } as unknown as ReturnType<typeof canvasModule.getCanvas>);

    const ctx = createMockContext({ errors: fxDataframeDescribe.errors });
    const result = await fxDataframeDescribe.handler({ canvas_id: 'empty12345' }, ctx);
    expect(result).toEqual({
      canvas_id: 'empty12345',
      tables: [],
      expires_at: expiresAt,
    });

    const content = fxDataframeDescribe.format!(result);
    const text = (content[0] as { text: string }).text;
    expect(text).toContain('empty12345');
    expect(text).toContain('no staged tables');
    expect(text).toContain(expiresAt);
  });
});
