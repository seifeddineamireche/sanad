import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { TextDecoder, TextEncoder } from 'node:util';
import type { HostLookup, SourceFetchContext } from './types.js';

export const DEFAULT_USER_AGENT = 'sanad/0.1.0 (+https://github.com/seifeddineamireche/sanad)';

/** Default resolver for the private-address check: every A and AAAA record of the host. */
export const defaultLookup: HostLookup = async (hostname) => {
  const records = await dnsLookup(hostname, { all: true, verbatim: true });
  return records.map((r) => r.address);
};

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 500;
const DEFAULT_MAX_RESPONSE_BYTES = 5_000_000;
const DEFAULT_MAX_REDIRECTS = 5;
const MAX_RETRY_AFTER_MS = 20_000;
// AbortSignal.timeout uses a timer, and Node fires timers above this delay after 1 ms.
const MAX_TIMER_MS = 2_147_483_647;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** A URL that sanad refuses to fetch: bad scheme, credentials, or a private or unresolvable host. */
export class UnsafeUrlError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'UnsafeUrlError';
  }
}

// Failures that another attempt cannot fix; fetchWithRetry rethrows them at once.
class PermanentFetchError extends Error {}

/**
 * The context fields the network helpers read. Only fetchImpl and lookup are required, so that
 * tests and callers never reach the real network by accident; the other fields fall back to the
 * same defaults as verifyOutput.
 */
type NetContext = Pick<SourceFetchContext, 'fetchImpl' | 'lookup'> & Partial<SourceFetchContext>;

// ---------------------------------------------------------------------------------------------
// IP addresses

const PRIVATE_IPV4_RANGES: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
];

const PRIVATE_IPV4_BLOCKS = PRIVATE_IPV4_RANGES.map(([base, prefix]) => ({
  start: parseIPv4(base) ?? 0,
  size: 2 ** (32 - prefix)
}));

/** Dotted-decimal IPv4 to its unsigned 32-bit value. */
function parseIPv4(text: string): number | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

/** IPv6 text (compressed or not, with or without a trailing dotted IPv4) to its eight 16-bit groups. */
function parseIPv6(text: string): number[] | null {
  let source = text;
  const lastColon = source.lastIndexOf(':');
  if (lastColon === -1) return null;
  const lastPart = source.slice(lastColon + 1);
  if (lastPart.includes('.')) {
    const v4 = parseIPv4(lastPart);
    if (v4 === null) return null;
    const high = Math.floor(v4 / 65536).toString(16);
    const low = (v4 % 65536).toString(16);
    source = `${source.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = source.split('::');
  if (halves.length > 2) return null;
  const [left = '', right] = halves;
  const head = left === '' ? [] : left.split(':');
  let parts: string[];
  if (right === undefined) {
    parts = head;
    if (parts.length !== 8) return null;
  } else {
    const tail = right === '' ? [] : right.split(':');
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    parts = [...head, ...new Array<string>(missing).fill('0'), ...tail];
  }

  const groups: number[] = [];
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
    groups.push(parseInt(part, 16));
  }
  return groups;
}

function isPrivateIPv4(value: number): boolean {
  return PRIVATE_IPV4_BLOCKS.some(({ start, size }) => value >= start && value < start + size);
}

function isPrivateIPv6(groups: readonly number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  const lastIPv4 = g6 * 65536 + g7;

  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0) {
    // ::/96 holds ::, ::1 and the deprecated IPv4-compatible form, none of which is a public host.
    if (g5 === 0) return true;
    // ::ffff:0:0/96, IPv4-mapped.
    if (g5 === 0xffff) return isPrivateIPv4(lastIPv4);
    return false;
  }
  // ::ffff:0:0:0/96, IPv4-translated.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return isPrivateIPv4(lastIPv4);
  }
  // 64:ff9b::/96, NAT64, and 64:ff9b:1::/48, NAT64 inside one network. The second one is not refused
  // as a whole, because behind such a NAT64 every public IPv4 site also has an address in it.
  if (g0 === 0x64 && g1 === 0xff9b && (g2 === 1 || (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0))) {
    return isPrivateIPv4(lastIPv4);
  }
  if (g0 === 0x100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // 100::/64, discard-only
  if (g0 === 0x3fff && (g1 & 0xf000) === 0) return true; // 3fff::/20, documentation
  // 2002::/16, 6to4, carries an IPv4 address in its second and third groups.
  if (g0 === 0x2002) return isPrivateIPv4(g1 * 65536 + g2);
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7, unique local
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10, link-local
  if ((g0 & 0xffc0) === 0xfec0) return true; // fec0::/10, deprecated site-local
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8, multicast
  return g0 === 0x2001 && g1 === 0x0db8; // 2001:db8::/32, documentation
}

function stripBrackets(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

/** Address text as isIP expects it: no brackets and no IPv6 zone id. */
function bareAddress(value: string): string {
  const unbracketed = stripBrackets(value.trim());
  const zone = unbracketed.includes(':') ? unbracketed.indexOf('%') : -1;
  return zone === -1 ? unbracketed : unbracketed.slice(0, zone);
}

/**
 * True when `ip` is an IPv4 or IPv6 address in a loopback, private, link-local, shared,
 * multicast, reserved or documentation range. Accepts "[::1]" and zone ids ("fe80::1%eth0").
 * Returns false for anything that is not an IP address.
 */
export function isPrivateAddress(ip: string): boolean {
  if (typeof ip !== 'string') return false;
  const address = bareAddress(ip);
  const version = isIP(address);
  if (version === 4) {
    const value = parseIPv4(address);
    return value !== null && isPrivateIPv4(value);
  }
  if (version === 6) {
    const groups = parseIPv6(address);
    return groups !== null && isPrivateIPv6(groups);
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// URL checks

function unsafeUrlReason(rawUrl: string, allowPrivateHosts: boolean): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return 'invalid URL';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return `unsupported protocol ${parsed.protocol}`;
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return 'URLs with a username or password are not allowed';
  }
  if (allowPrivateHosts) return null;

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) {
    return `host ${parsed.hostname} is a local host`;
  }
  if (isPrivateAddress(host)) {
    return `host ${parsed.hostname} is a private address`;
  }
  return null;
}

/**
 * Synchronous pre-check: http(s) only, no credentials, and unless `allowPrivateHosts`, no
 * localhost names and no private IP literals. Host names are checked by assertPublicUrl.
 */
export function isSafeHttpUrl(rawUrl: string, allowPrivateHosts = false): boolean {
  return unsafeUrlReason(rawUrl, allowPrivateHosts) === null;
}

/**
 * Throws UnsafeUrlError unless `url` passes isSafeHttpUrl and, when its host is a name, every
 * address the host resolves to is public.
 *
 * Known limit: this check and the connection fetch() opens resolve the host separately, so a
 * host that changes its DNS answer between the two (DNS rebinding) can still reach a private
 * address. When the URLs come from untrusted input, also run behind an egress firewall that
 * blocks private ranges.
 */
export async function assertPublicUrl(
  url: string,
  ctx: Pick<SourceFetchContext, 'lookup'> & Partial<SourceFetchContext>
): Promise<void> {
  const allowPrivateHosts = ctx.allowPrivateHosts === true;
  const reason = unsafeUrlReason(url, allowPrivateHosts);
  if (reason !== null) throw new UnsafeUrlError(reason);
  if (allowPrivateHosts) return;

  const host = new URL(url).hostname;
  if (isIP(stripBrackets(host)) !== 0) return;

  let addresses: unknown;
  try {
    addresses = await ctx.lookup(host);
  } catch (err) {
    throw new UnsafeUrlError(`could not resolve host ${host}`, { cause: err });
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new UnsafeUrlError(`could not resolve host ${host}`);
  }
  for (const address of addresses as unknown[]) {
    if (typeof address !== 'string' || isIP(bareAddress(address)) === 0) {
      throw new UnsafeUrlError(`host ${host} resolved to an invalid address`);
    }
    if (isPrivateAddress(address)) {
      throw new UnsafeUrlError(`host ${host} resolves to private address ${address}`);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Fetching

export interface SafeResponse {
  /** Final URL, after redirects. */
  url: string;
  status: number;
  /** Raw Content-Type header, or '' when the response has none. */
  contentType: string;
  text: string;
}

interface FetchOutcome {
  response: SafeResponse;
  retryAfter: string | null;
}

const textEncoder = new TextEncoder();

function wholeNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

function timeoutOf(ctx: Partial<SourceFetchContext>): number {
  const value = ctx.timeoutMs;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.ceil(value), MAX_TIMER_MS);
}

function tooLarge(maxBytes: number): PermanentFetchError {
  return new PermanentFetchError(`response larger than ${maxBytes} bytes`);
}

function discardBody(response: Response): void {
  const body = response.body;
  if (body && !body.locked) {
    void body.cancel().catch(() => undefined);
  }
}

function toBytes(chunk: unknown): Uint8Array {
  if (chunk instanceof Uint8Array) return chunk;
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (typeof chunk === 'string') return textEncoder.encode(chunk);
  throw new PermanentFetchError('response body is not a byte stream');
}

/** The encoding that a byte order mark stands for. */
function charsetOfBom(bytes: Uint8Array): string | undefined {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return undefined;
}

/** The encoding that an HTML page gives in a <meta> tag, which has to be in its first 1024 bytes. */
function charsetOfMeta(bytes: Uint8Array): string | undefined {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  for (const [tag] of head.matchAll(/<meta[\s/][^>]*>/gi)) {
    const isContentType = /\shttp-equiv\s*=\s*["']?content-type/i.test(tag);
    const attributes = isContentType ? tag : tag.replace(/\scontent\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
    const charset = /[\s;"']charset\s*=\s*["']?\s*([^\s"'/>;]+)/i.exec(attributes)?.[1];
    // The tag could be read as ASCII, so the page is not in UTF-16, whatever it says.
    if (charset) return /^utf-?16/i.test(charset) ? 'utf-8' : charset;
  }
  return undefined;
}

/** Decodes a body like a browser does: a byte order mark wins, then the header, then <meta>. */
function decodeBytes(bytes: Uint8Array, contentType: string): string {
  const mediaType = contentType.split(';', 1)[0]?.trim() ?? '';
  const isHtml = mediaType === '' || /^(?:text\/html|application\/xhtml\+xml)$/i.test(mediaType);
  const candidates = [
    () => charsetOfBom(bytes),
    () => /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(contentType)?.[1],
    () => (isHtml ? charsetOfMeta(bytes) : undefined)
  ];
  for (const candidate of candidates) {
    const charset = candidate();
    if (!charset) continue;
    try {
      return new TextDecoder(charset).decode(bytes);
    } catch {
      // A label that TextDecoder does not know. Try the next one.
    }
  }
  return new TextDecoder('utf-8').decode(bytes);
}

async function readBody(response: Response, maxBytes: number, contentType: string): Promise<string> {
  const declared = response.headers.get('content-length')?.trim();
  if (declared !== undefined && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
    discardBody(response);
    throw tooLarge(maxBytes);
  }

  const body = response.body;
  if (!body) {
    // A null body reads as ''. Hand-written mocks without a stream still work through text().
    const text = typeof response.text === 'function' ? await response.text() : '';
    if (textEncoder.encode(text).byteLength > maxBytes) throw tooLarge(maxBytes);
    return text;
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = toBytes(value);
    total += chunk.byteLength;
    if (total > maxBytes) {
      void reader.cancel().catch(() => undefined);
      throw tooLarge(maxBytes);
    }
    chunks.push(chunk);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return decodeBytes(bytes, contentType);
}

function resolveRedirect(location: string, base: string): string {
  // Headers.get gives each raw byte as one character. Browsers request those bytes as they are, so
  // that an address in UTF-8 (nginx: "return 301 https://$host$uri") works; new URL() would encode
  // each of them again.
  const escaped = location.replace(/[\u0080-\u00ff]/g, (byte) => `%${byte.charCodeAt(0).toString(16).toUpperCase()}`);
  try {
    return new URL(escaped, base).href;
  } catch {
    throw new PermanentFetchError('invalid redirect location');
  }
}

async function followRedirects(
  url: string,
  ctx: NetContext,
  accept: string,
  timeoutMs: number,
  skipErrorBodies: boolean
): Promise<FetchOutcome> {
  const maxRedirects = wholeNumber(ctx.maxRedirects, DEFAULT_MAX_REDIRECTS);
  const maxBytes = wholeNumber(ctx.maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES);
  const fetchImpl = ctx.fetchImpl;
  let current = url;

  for (let hop = 0; ; hop++) {
    await assertPublicUrl(current, ctx);
    const response = await fetchImpl(current, {
      redirect: 'manual',
      headers: { 'User-Agent': ctx.userAgent || DEFAULT_USER_AGENT, Accept: accept },
      signal: AbortSignal.timeout(timeoutMs)
    });

    if (response.redirected) {
      discardBody(response);
      throw new UnsafeUrlError('fetchImpl followed a redirect itself, so the target was not checked');
    }

    const location = REDIRECT_STATUSES.has(response.status) ? response.headers.get('location') : null;
    if (location) {
      discardBody(response);
      if (hop >= maxRedirects) throw new PermanentFetchError('too many redirects');
      current = resolveRedirect(location, current);
      continue;
    }

    const contentType = response.headers.get('content-type') ?? '';
    const retryAfter = response.headers.get('retry-after');
    const success = response.status >= 200 && response.status < 300;
    let text = '';
    if (success || !skipErrorBodies) {
      text = await readBody(response, maxBytes, contentType);
    } else {
      discardBody(response);
    }
    return { response: { url: current, status: response.status, contentType, text }, retryAfter };
  }
}

function isTimeout(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < 3 && typeof current === 'object' && current !== null; depth++) {
    const { name, cause } = current as { name?: unknown; cause?: unknown };
    if (name === 'TimeoutError' || name === 'AbortError') return true;
    current = cause;
  }
  return false;
}

function describeFetchError(err: unknown, timeoutMs: number): Error {
  if (err instanceof UnsafeUrlError || err instanceof PermanentFetchError) return err;
  if (isTimeout(err)) return new Error(`request timed out after ${timeoutMs} ms`);
  if (!(err instanceof Error)) return new Error(String(err));
  // undici reports every network failure as "fetch failed" and keeps the useful part in cause.
  const cause = err.cause as { message?: unknown; code?: unknown } | undefined;
  const detail =
    typeof cause?.message === 'string' && cause.message !== ''
      ? cause.message
      : typeof cause?.code === 'string'
        ? cause.code
        : '';
  if (detail && !err.message.includes(detail)) {
    return new Error(`${err.message}: ${detail}`, { cause: err });
  }
  return err;
}

async function fetchOnce(
  url: string,
  ctx: NetContext,
  accept: string,
  skipErrorBodies: boolean
): Promise<FetchOutcome> {
  const timeoutMs = timeoutOf(ctx);
  try {
    return await followRedirects(url, ctx, accept, timeoutMs, skipErrorBodies);
  } catch (err) {
    throw describeFetchError(err, timeoutMs);
  }
}

/**
 * One GET request with SSRF checks on every redirect hop, a timeout per hop, and a cap on the
 * body size. The status is returned as is.
 */
export async function safeFetch(url: string, ctx: NetContext, accept = '*/*'): Promise<SafeResponse> {
  const { response } = await fetchOnce(url, ctx, accept, false);
  return response;
}

type Attempt =
  | { kind: 'done'; response: SafeResponse }
  | { kind: 'retry'; error: Error; delayMs?: number };

function retryAfterMs(header: string | null): number | undefined {
  const value = header?.trim();
  if (value === undefined || !/^\d+(?:\.\d+)?$/.test(value)) return undefined;
  return Math.min(MAX_RETRY_AFTER_MS, Number(value) * 1000);
}

/** A name server did not answer. "There is no such host" (ENOTFOUND) is an answer, and stays final. */
function isTemporaryLookupError(err: UnsafeUrlError): boolean {
  const code = (err.cause as { code?: unknown } | undefined)?.code;
  return code === 'EAI_AGAIN' || code === 'ETIMEOUT';
}

async function attemptOnce(url: string, ctx: NetContext, accept: string): Promise<Attempt> {
  let outcome: FetchOutcome;
  try {
    outcome = await fetchOnce(url, ctx, accept, true);
  } catch (err) {
    if (err instanceof PermanentFetchError) throw err;
    if (err instanceof UnsafeUrlError && !isTemporaryLookupError(err)) throw err;
    return { kind: 'retry', error: err instanceof Error ? err : new Error(String(err)) };
  }

  const { response, retryAfter } = outcome;
  if (response.status >= 200 && response.status < 300) return { kind: 'done', response };
  const error = new Error(`HTTP ${response.status}`);
  if (response.status === 429) return { kind: 'retry', error, delayMs: retryAfterMs(retryAfter) };
  if (response.status >= 500 && response.status <= 599) return { kind: 'retry', error };
  throw error;
}

/**
 * safeFetch with retries. Network errors (also of the name server), timeouts, 429 and 5xx are retried, up to
 * `ctx.maxRetries` attempts in all, waiting `attempt * ctx.retryBaseDelayMs` between them
 * (or Retry-After, at most 20 s, for 429). Unsafe URLs, too many redirects, oversize bodies and
 * other non-2xx statuses fail at once. A non-2xx response is thrown as Error "HTTP <status>".
 */
export async function fetchWithRetry(url: string, ctx: NetContext, accept = '*/*'): Promise<SafeResponse> {
  const attempts = Math.max(1, wholeNumber(ctx.maxRetries, DEFAULT_MAX_RETRIES));
  const baseDelayMs = wholeNumber(ctx.retryBaseDelayMs, DEFAULT_RETRY_BASE_DELAY_MS);

  for (let attempt = 1; ; attempt++) {
    const result = await attemptOnce(url, ctx, accept);
    if (result.kind === 'done') return result.response;
    if (attempt >= attempts) throw result.error;
    const delayMs = result.delayMs ?? attempt * baseDelayMs;
    await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
  }
}
