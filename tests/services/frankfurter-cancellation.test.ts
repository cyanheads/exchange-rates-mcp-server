/**
 * @fileoverview Cancellation and retry controls at the real Frankfurter HTTP boundary.
 * @module tests/services/frankfurter-cancellation.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getFrankfurterService,
  resetFrankfurterService,
} from '@/services/frankfurter/frankfurter-service.js';

const currencies = { EUR: 'Euro', USD: 'US Dollar' };
const requests: Request[] = [];

beforeEach(() => {
  resetFrankfurterService();
  requests.length = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Retain Request objects so native signal propagation cannot be lost to GC. */
function install(respond: (request: Request, attempt: number) => Response | Promise<Response>) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit) => {
      const request = new Request(url, init);
      requests.push(request);
      return respond(request, requests.length);
    }),
  );
}

describe('Frankfurter cancellation', () => {
  it('characterizes sorted cached currencies and three attempts on transient failure', async () => {
    install((_request, attempt) =>
      attempt < 3 ? new Response('busy', { status: 503 }) : Response.json(currencies),
    );
    const service = getFrankfurterService();
    expect(await service.listCurrencies()).toEqual([
      { code: 'EUR', name: 'Euro' },
      { code: 'USD', name: 'US Dollar' },
    ]);
    expect(await service.listCurrencies()).toHaveLength(2);
    expect(requests).toHaveLength(3);
  });

  it('rejects a pre-aborted caller before constructing a request', async () => {
    install(() => Response.json(currencies));
    const reason = new Error('caller left');
    await expect(getFrankfurterService().listCurrencies(AbortSignal.abort(reason))).rejects.toBe(
      reason,
    );
    expect(requests).toHaveLength(0);
  });

  it.each(['fetch', 'body'] as const)(
    'aborts %s without retry and never caches the aborted load',
    async (phase) => {
      const caller = new AbortController();
      const reason = new Error('caller left');
      install((request, attempt) => {
        if (attempt > 1) return Response.json(currencies);
        if (phase === 'fetch') {
          caller.abort(reason);
          request.signal.throwIfAborted();
          return Response.json(currencies);
        }
        return new Response(
          new ReadableStream({
            start(stream) {
              request.signal.addEventListener('abort', () => stream.error(request.signal.reason), {
                once: true,
              });
              stream.enqueue(new TextEncoder().encode('{'));
            },
            pull(stream) {
              caller.abort(reason);
              if (!request.signal.aborted) {
                stream.enqueue(new TextEncoder().encode('}'));
                stream.close();
              }
            },
          }),
        );
      });
      const service = getFrankfurterService();
      await expect(service.listCurrencies(caller.signal)).rejects.toBe(reason);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.signal.aborted).toBe(true);
      expect(await service.listCurrencies()).toHaveLength(2);
      expect(requests).toHaveLength(2);
    },
  );

  it('cancels an armed backoff timer before a second attempt', async () => {
    vi.useFakeTimers();
    install(() => new Response('busy', { status: 503 }));
    const caller = new AbortController();
    const reason = new Error('stop retrying');
    const settled = getFrankfurterService()
      .listCurrencies(caller.signal)
      .then(
        () => 'success',
        (error: unknown) => error,
      );
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(1);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    caller.abort(reason);
    await vi.runAllTimersAsync();
    expect(await settled).toBe(reason);
    expect(requests).toHaveLength(1);
  });

  it('does not share an in-flight load between callers or poison the completed cache', async () => {
    const caller = new AbortController();
    const reason = new Error('first caller left');
    install((request, attempt) =>
      attempt === 1
        ? new Promise((_resolve, reject) => {
            request.signal.addEventListener('abort', () => reject(request.signal.reason), {
              once: true,
            });
          })
        : Response.json(currencies),
    );
    const service = getFrankfurterService();
    const cancelled = service.listCurrencies(caller.signal).catch((error: unknown) => error);
    expect(await service.listCurrencies()).toHaveLength(2);
    caller.abort(reason);
    expect(await cancelled).toBe(reason);
    expect(await service.listCurrencies()).toHaveLength(2);
    expect(requests).toHaveLength(2);
  });

  it.each(['rate', 'rates', 'series'] as const)(
    'cancels a retried %s request after the currency lookup completes',
    async (method) => {
      const caller = new AbortController();
      const reason = new Error('cancel later attempt');
      install((request, attempt) => {
        if (request.url.endsWith('/currencies')) return Response.json(currencies);
        if (method === 'series' && attempt === 1) return new Response('busy', { status: 503 });
        if (attempt === 2) return new Response('busy', { status: 503 });
        caller.abort(reason);
        request.signal.throwIfAborted();
        throw new Error('unreachable');
      });
      const service = getFrankfurterService();
      const call =
        method === 'rate'
          ? service.getRate('USD', 'EUR', 'latest', caller.signal)
          : method === 'rates'
            ? service.getRates('USD', 'latest', ['EUR'], caller.signal)
            : service.getTimeSeries('USD', 'EUR', '2024-06-03', '2024-06-04', caller.signal);
      await expect(call).rejects.toBe(reason);
      expect(requests).toHaveLength(3);
      expect(requests[2]!.signal.aborted).toBe(true);
      expect(await service.listCurrencies()).toHaveLength(2);
      expect(requests).toHaveLength(method === 'series' ? 4 : 3);
      await expect(service.listCurrencies(caller.signal)).rejects.toBe(reason);
    },
  );
});

describe('Frankfurter retry deadline (#58)', () => {
  const rateLimit = (retryAfter: string) =>
    new Response('rate limited', { status: 429, headers: { 'Retry-After': retryAfter } });

  const rejectionOf = async (promise: Promise<unknown>) =>
    promise.then(
      () => expect.unreachable('expected request to reject'),
      (error: unknown) =>
        error as { code: number; message: string; data?: Record<string, unknown> },
    );

  it('fails fast with 429 and retryAfter preserved when Retry-After: 7 outlasts remaining deadline', async () => {
    vi.useFakeTimers();
    install((request) =>
      request.url.endsWith('/currencies') ? Response.json(currencies) : rateLimit('7'),
    );
    const service = getFrankfurterService();
    const pending = rejectionOf(service.getRate('USD', 'EUR', 'latest'));
    await vi.advanceTimersByTimeAsync(7_000);
    const error = await pending;

    expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
    expect(error.data).toMatchObject({ status: 429, retryAfter: '7' });
    // 1 /currencies + 2 /latest attempts (attempt 2 sees 7s > ~5s remaining and fails fast)
    expect(requests.filter((r) => r.url.includes('/latest'))).toHaveLength(2);
  });

  it('runs all 3 attempts for Retry-After: 2 and exhausts with 429 and retryAfter', async () => {
    vi.useFakeTimers();
    install((request) =>
      request.url.endsWith('/currencies') ? Response.json(currencies) : rateLimit('2'),
    );
    const service = getFrankfurterService();
    const pending = rejectionOf(service.getRate('USD', 'EUR', 'latest'));
    await vi.advanceTimersByTimeAsync(4_000);
    const error = await pending;

    expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
    expect(error.data).toMatchObject({ status: 429, retryAfter: '2', retryAttempts: 3 });
    expect(requests.filter((r) => r.url.includes('/latest'))).toHaveLength(3);
  });

  it('fails immediately on attempt 1 for Retry-After: 60 with retryAfter intact', async () => {
    vi.useFakeTimers();
    install((request) =>
      request.url.endsWith('/currencies') ? Response.json(currencies) : rateLimit('60'),
    );
    const service = getFrankfurterService();
    const pending = rejectionOf(service.getRate('USD', 'EUR', 'latest'));
    await vi.advanceTimersByTimeAsync(0);
    const error = await pending;

    expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
    expect(error.data).toMatchObject({ status: 429, retryAfter: '60' });
    expect(requests.filter((r) => r.url.includes('/latest'))).toHaveLength(1);
  });

  it('rejects with Timeout and retry_deadline_exceeded when slow 503s exceed the 12 s deadline', async () => {
    vi.useFakeTimers();
    install((request) => {
      if (request.url.endsWith('/currencies')) return Response.json(currencies);
      return new Promise<Response>((resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(request.signal.reason), {
          once: true,
        });
        setTimeout(() => resolve(new Response('busy', { status: 503 })), 6_500);
      });
    });
    const service = getFrankfurterService();
    const pending = rejectionOf(service.getRate('USD', 'EUR', 'latest'));
    await vi.advanceTimersByTimeAsync(12_000);
    const error = await pending;

    expect(error.code).toBe(JsonRpcErrorCode.Timeout);
    expect(error.data).toMatchObject({ reason: 'retry_deadline_exceeded', deadlineMs: 12_000 });
  });

  it('preserves caller abort reason during a Retry-After wait instead of relabelling as deadline expiry', async () => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const reason = new Error('caller aborted during retry-after');
    install((request) =>
      request.url.endsWith('/currencies') ? Response.json(currencies) : rateLimit('7'),
    );
    const service = getFrankfurterService();
    const settled = service.getRate('USD', 'EUR', 'latest', caller.signal).then(
      () => 'success',
      (err: unknown) => err,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(requests.filter((r) => r.url.includes('/latest'))).toHaveLength(1);
    caller.abort(reason);
    await vi.runAllTimersAsync();

    expect(await settled).toBe(reason);
    expect(requests.filter((r) => r.url.includes('/latest'))).toHaveLength(1);
  });
});
