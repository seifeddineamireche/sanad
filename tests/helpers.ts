import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { HostLookup, SourceFetchContext, VerifyOptions } from '../src/types.js';

export interface MockRoute {
  status?: number;
  body?: string | Uint8Array;
  headers?: Record<string, string>;
  /** Makes the response a redirect: status defaults to 302. */
  location?: string;
  /** Makes the request fail like a network error. */
  error?: Error;
}

/** Keys are URL substrings. A route may be a list: call n uses entry n, the last one repeats. */
export type MockRoutes = Record<string, MockRoute | MockRoute[]>;

export interface MockCall {
  url: string;
  init: RequestInit | undefined;
}

export interface MockFetch {
  fetchImpl: typeof fetch;
  calls: MockCall[];
  urls(): string[];
}

export function mockFetch(routes: MockRoutes): MockFetch {
  const calls: MockCall[] = [];
  const hits = new Map<string, number>();

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });

    const key = Object.keys(routes).find((k) => url.includes(k));
    if (key === undefined) {
      return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    }
    const entry = routes[key]!;
    const n = hits.get(key) ?? 0;
    hits.set(key, n + 1);
    const route = Array.isArray(entry) ? entry[Math.min(n, entry.length - 1)]! : entry;

    if (route.error) throw route.error;
    if (route.location !== undefined) {
      return new Response(null, {
        status: route.status ?? 302,
        headers: { Location: route.location, ...route.headers }
      });
    }
    const body = (route.body ?? '') as ConstructorParameters<typeof Response>[0];
    return new Response(body, { status: route.status ?? 200, headers: route.headers });
  }) as typeof fetch;

  return { fetchImpl, calls, urls: () => calls.map((c) => c.url) };
}

/** A fetch that never answers and only ends when its abort signal fires. */
export function hangingFetch(): MockFetch {
  const calls: MockCall[] = [];
  const fetchImpl = ((input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) return;
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      // A real request holds a socket open, which keeps Node running until the abort. This mock has
      // no socket, and the timer behind AbortSignal.timeout() does not keep Node running, so the
      // test runner could end the test before the timeout fires. Hold Node open the same way.
      const keepAlive = setInterval(() => {}, 1000);
      signal.addEventListener(
        'abort',
        () => {
          clearInterval(keepAlive);
          reject(signal.reason);
        },
        { once: true }
      );
    });
  }) as typeof fetch;
  return { fetchImpl, calls, urls: () => calls.map((c) => c.url) };
}

export const publicLookup: HostLookup = async () => ['93.184.216.34'];
export const privateLookup: HostLookup = async () => ['10.0.0.5'];

export function html(body: string, contentType = 'text/html; charset=utf-8'): MockRoute {
  return { body, headers: { 'content-type': contentType } };
}

export function testOptions(fetchImpl: typeof fetch, extra: VerifyOptions = {}): VerifyOptions {
  return {
    fetchImpl,
    lookup: publicLookup,
    retryBaseDelayMs: 1,
    timeoutMs: 500,
    maxRetries: 2,
    ...extra
  };
}

export function makeCtx(fetchImpl: typeof fetch, overrides: Partial<SourceFetchContext> = {}): SourceFetchContext {
  return {
    fetchImpl,
    timeoutMs: 500,
    maxRetries: 3,
    retryBaseDelayMs: 1,
    maxResponseBytes: 5_000_000,
    maxRedirects: 5,
    userAgent: 'sanad-test/1.0',
    allowPrivateHosts: false,
    lookup: publicLookup,
    ...overrides
  };
}

export function fixture(name: string): string {
  return readFileSync(resolve(process.cwd(), 'tests/fixtures', name), 'utf8');
}
