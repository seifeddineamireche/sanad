import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  UnsafeUrlError,
  assertPublicUrl,
  fetchWithRetry,
  isPrivateAddress,
  isSafeHttpUrl,
  safeFetch
} from '../src/net.js';
import { hangingFetch, makeCtx, mockFetch, privateLookup, publicLookup } from './helpers.js';

describe('isPrivateAddress', () => {
  const privateV4 = [
    '0.0.0.0', '0.1.2.3', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.127.255.255', '127.0.0.1',
    '127.255.255.254', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.8', '192.0.2.1',
    '192.168.1.1', '198.18.0.1', '198.19.255.255', '198.51.100.7', '203.0.113.9', '224.0.0.1',
    '239.255.255.255', '240.0.0.1', '255.255.255.255'
  ];
  const publicV4 = [
    '1.1.1.1', '8.8.8.8', '93.184.216.34', '100.63.255.255', '100.128.0.1', '172.15.255.255',
    '172.32.0.1', '192.0.1.1', '192.169.0.1', '198.17.255.255', '198.20.0.1', '203.0.114.1', '223.255.255.255'
  ];

  for (const ip of privateV4) {
    it(`flags IPv4 ${ip} as private`, () => assert.equal(isPrivateAddress(ip), true));
  }
  for (const ip of publicV4) {
    it(`accepts IPv4 ${ip} as public`, () => assert.equal(isPrivateAddress(ip), false));
  }

  it('flags the private IPv6 ranges', () => {
    for (const ip of ['::', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'febf::1', 'ff02::1', '2001:db8::1']) {
      assert.equal(isPrivateAddress(ip), true, ip);
    }
  });

  it('accepts public IPv6 addresses', () => {
    for (const ip of ['2606:4700:4700::1111', '2001:4860:4860::8888', '2a00:1450:4001::200e']) {
      assert.equal(isPrivateAddress(ip), false, ip);
    }
  });

  it('checks the embedded IPv4 of IPv4-mapped addresses', () => {
    assert.equal(isPrivateAddress('::ffff:127.0.0.1'), true);
    assert.equal(isPrivateAddress('::ffff:10.1.2.3'), true);
    assert.equal(isPrivateAddress('::ffff:7f00:1'), true);
    assert.equal(isPrivateAddress('::ffff:8.8.8.8'), false);
    assert.equal(isPrivateAddress('::ffff:808:808'), false);
  });

  it('checks the embedded IPv4 of NAT64 addresses', () => {
    assert.equal(isPrivateAddress('64:ff9b::10.0.0.1'), true);
    assert.equal(isPrivateAddress('64:ff9b::7f00:1'), true);
    assert.equal(isPrivateAddress('64:ff9b::808:808'), false);
  });

  it('checks the other forms that embed an IPv4 address', () => {
    for (const prefix of ['64:ff9b:1::', '::ffff:0:']) {
      assert.equal(isPrivateAddress(`${prefix}169.254.169.254`), true, prefix);
      assert.equal(isPrivateAddress(`${prefix}7f00:1`), true, prefix);
      assert.equal(isPrivateAddress(`${prefix}93.184.216.34`), false, prefix);
    }
  });

  it('flags the discard and the newer documentation range', () => {
    for (const ip of ['100::1', '3fff::1', '3fff:fff::1']) assert.equal(isPrivateAddress(ip), true, ip);
    for (const ip of ['100:0:0:1::1', '3ffe::1', '3fff:1000::1']) assert.equal(isPrivateAddress(ip), false, ip);
  });

  it('accepts bracketed forms and zone ids', () => {
    assert.equal(isPrivateAddress('[::1]'), true);
    assert.equal(isPrivateAddress('[2606:4700:4700::1111]'), false);
    assert.equal(isPrivateAddress('fe80::1%eth0'), true);
  });

  it('returns false for input that is not an IP address', () => {
    for (const value of ['', 'example.com', 'localhost', '999.1.1.1', 'not an ip']) {
      assert.equal(isPrivateAddress(value), false, value);
    }
  });
});

describe('isSafeHttpUrl', () => {
  it('accepts plain public http and https URLs', () => {
    assert.equal(isSafeHttpUrl('https://example.com/a?b=1'), true);
    assert.equal(isSafeHttpUrl('http://example.com'), true);
    assert.equal(isSafeHttpUrl('https://93.184.216.34/x'), true);
    assert.equal(isSafeHttpUrl('https://[2606:4700:4700::1111]/'), true);
  });

  it('rejects other schemes and garbage', () => {
    for (const url of ['ftp://example.com/x', 'file:///etc/passwd', 'javascript:alert(1)', 'not a url', '']) {
      assert.equal(isSafeHttpUrl(url), false, url);
    }
  });

  it('rejects URLs that carry credentials', () => {
    assert.equal(isSafeHttpUrl('https://user:pw@example.com/'), false);
    assert.equal(isSafeHttpUrl('https://user@example.com/'), false);
  });

  it('rejects localhost names and private IP literals', () => {
    const urls = [
      'http://localhost/', 'http://LOCALHOST:8080/', 'http://app.localhost/', 'http://127.0.0.1/',
      'http://10.0.0.1/', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/',
      'http://[::ffff:127.0.0.1]/', 'http://2130706433/', 'http://0x7f.1/', 'http://0/'
    ];
    for (const url of urls) assert.equal(isSafeHttpUrl(url), false, url);
  });

  it('allows private hosts only when asked to', () => {
    assert.equal(isSafeHttpUrl('http://localhost:3000/x', true), true);
    assert.equal(isSafeHttpUrl('http://10.0.0.1/', true), true);
    assert.equal(isSafeHttpUrl('ftp://localhost/', true), false);
  });
});

describe('assertPublicUrl', () => {
  it('resolves for a host whose addresses are all public', async () => {
    await assertPublicUrl('https://example.com/', makeCtx(mockFetch({}).fetchImpl));
  });

  it('rejects with UnsafeUrlError when the host resolves to a private address', async () => {
    const ctx = makeCtx(mockFetch({}).fetchImpl, { lookup: privateLookup });
    await assert.rejects(assertPublicUrl('https://example.com/', ctx), (err: unknown) => {
      assert.ok(err instanceof UnsafeUrlError);
      assert.equal((err as Error).name, 'UnsafeUrlError');
      return true;
    });
  });

  it('rejects when any one of several addresses is private', async () => {
    const ctx = makeCtx(mockFetch({}).fetchImpl, { lookup: async () => ['93.184.216.34', '::ffff:10.0.0.1'] });
    await assert.rejects(assertPublicUrl('https://example.com/', ctx), UnsafeUrlError);
  });

  it('rejects when the host resolves to no address', async () => {
    const ctx = makeCtx(mockFetch({}).fetchImpl, { lookup: async () => [] });
    await assert.rejects(assertPublicUrl('https://example.com/', ctx), UnsafeUrlError);
  });

  it('turns a resolver failure into UnsafeUrlError', async () => {
    const ctx = makeCtx(mockFetch({}).fetchImpl, {
      lookup: async () => {
        throw new Error('ENOTFOUND');
      }
    });
    await assert.rejects(assertPublicUrl('https://nowhere.example/', ctx), (err: unknown) => {
      assert.ok(err instanceof UnsafeUrlError);
      assert.match((err as Error).message, /could not resolve host nowhere\.example/);
      return true;
    });
  });

  it('rejects an unsafe URL before resolving anything', async () => {
    let lookups = 0;
    const ctx = makeCtx(mockFetch({}).fetchImpl, {
      lookup: async () => {
        lookups += 1;
        return ['93.184.216.34'];
      }
    });
    await assert.rejects(assertPublicUrl('http://127.0.0.1/', ctx), UnsafeUrlError);
    await assert.rejects(assertPublicUrl('ftp://example.com/', ctx), UnsafeUrlError);
    assert.equal(lookups, 0);
  });

  it('skips the address check when private hosts are allowed', async () => {
    const ctx = makeCtx(mockFetch({}).fetchImpl, { allowPrivateHosts: true, lookup: privateLookup });
    await assertPublicUrl('http://intranet.example/', ctx);
  });
});

describe('safeFetch', () => {
  it('returns status, content type, text and the final URL', async () => {
    const mock = mockFetch({
      'https://example.com/a': { body: 'hello', headers: { 'content-type': 'text/plain; charset=utf-8' } }
    });
    const res = await safeFetch('https://example.com/a', makeCtx(mock.fetchImpl), 'text/plain');
    assert.equal(res.status, 200);
    assert.equal(res.text, 'hello');
    assert.match(res.contentType, /^text\/plain/);
    assert.equal(res.url, 'https://example.com/a');
  });

  it('sends manual redirect mode, the user agent, the Accept header and an abort signal', async () => {
    const mock = mockFetch({ 'https://example.com/a': { body: 'x' } });
    await safeFetch('https://example.com/a', makeCtx(mock.fetchImpl), 'application/json');
    const init = mock.calls[0]!.init!;
    assert.equal(init.redirect, 'manual');
    assert.ok(init.signal);
    const headers = new Headers(init.headers);
    assert.equal(headers.get('user-agent'), 'sanad-test/1.0');
    assert.equal(headers.get('accept'), 'application/json');
  });

  it('returns a non-2xx status as is', async () => {
    const mock = mockFetch({ 'https://example.com/a': { status: 404, body: 'gone' } });
    const res = await safeFetch('https://example.com/a', makeCtx(mock.fetchImpl), '*/*');
    assert.equal(res.status, 404);
    assert.equal(res.text, 'gone');
  });

  it('follows relative and absolute redirects and reports the final URL', async () => {
    const mock = mockFetch({
      'https://example.com/start': { location: '/middle' },
      'https://example.com/middle': { location: 'https://cdn.example.net/final' },
      'https://cdn.example.net/final': { body: 'arrived' }
    });
    const res = await safeFetch('https://example.com/start', makeCtx(mock.fetchImpl), '*/*');
    assert.equal(res.text, 'arrived');
    assert.equal(res.url, 'https://cdn.example.net/final');
    assert.equal(mock.calls.length, 3);
  });

  it('refuses a redirect to a private IP literal without requesting it', async () => {
    const mock = mockFetch({
      'https://example.com/start': { location: 'http://169.254.169.254/latest/meta-data' },
      '169.254.169.254': { body: 'secret' }
    });
    await assert.rejects(safeFetch('https://example.com/start', makeCtx(mock.fetchImpl), '*/*'), UnsafeUrlError);
    assert.deepEqual(mock.urls(), ['https://example.com/start']);
  });

  it('refuses a redirect to a host whose DNS answer is private', async () => {
    const mock = mockFetch({
      'https://example.com/start': { location: 'https://internal.example.net/admin' },
      'internal.example.net': { body: 'secret' }
    });
    const lookup = async (host: string) => (host === 'internal.example.net' ? ['192.168.0.10'] : ['93.184.216.34']);
    await assert.rejects(
      safeFetch('https://example.com/start', makeCtx(mock.fetchImpl, { lookup }), '*/*'),
      UnsafeUrlError
    );
    assert.deepEqual(mock.urls(), ['https://example.com/start']);
  });

  it('refuses a first URL whose DNS answer is private', async () => {
    const mock = mockFetch({ 'https://example.com/a': { body: 'x' } });
    await assert.rejects(
      safeFetch('https://example.com/a', makeCtx(mock.fetchImpl, { lookup: privateLookup }), '*/*'),
      UnsafeUrlError
    );
    assert.equal(mock.calls.length, 0);
  });

  it('throws "too many redirects" on a redirect loop', async () => {
    const mock = mockFetch({ 'https://example.com/loop': { location: 'https://example.com/loop' } });
    await assert.rejects(
      safeFetch('https://example.com/loop', makeCtx(mock.fetchImpl, { maxRedirects: 3 }), '*/*'),
      /too many redirects/
    );
    assert.ok(mock.calls.length <= 4);
  });

  it('rejects at once when Content-Length is above the cap', async () => {
    const mock = mockFetch({
      'https://example.com/big': { body: 'tiny', headers: { 'content-length': '9999999' } }
    });
    await assert.rejects(
      safeFetch('https://example.com/big', makeCtx(mock.fetchImpl, { maxResponseBytes: 1000 }), '*/*'),
      /larger than|exceeds|too large/i
    );
  });

  it('stops reading past the cap when there is no Content-Length', async () => {
    const mock = mockFetch({ 'https://example.com/big': { body: 'x'.repeat(5000) } });
    await assert.rejects(
      safeFetch('https://example.com/big', makeCtx(mock.fetchImpl, { maxResponseBytes: 1000 }), '*/*'),
      /response larger than 1000 bytes/
    );
  });

  it('accepts a body exactly at the cap', async () => {
    const mock = mockFetch({ 'https://example.com/ok': { body: 'x'.repeat(1000) } });
    const res = await safeFetch('https://example.com/ok', makeCtx(mock.fetchImpl, { maxResponseBytes: 1000 }), '*/*');
    assert.equal(res.text.length, 1000);
  });

  it('decodes the body with the charset from Content-Type', async () => {
    const mock = mockFetch({
      'https://example.com/latin': {
        body: new Uint8Array([0x63, 0x61, 0x66, 0xe9]),
        headers: { 'content-type': 'text/html; charset=iso-8859-1' }
      }
    });
    const res = await safeFetch('https://example.com/latin', makeCtx(mock.fetchImpl), '*/*');
    assert.equal(res.text, 'caf\u00E9');
  });

  describe('charset', () => {
    // Bytes of "سد" (dam) and "é" in the encodings that pages without a charset header use.
    const bytes = (...parts: Array<string | number[]>) =>
      Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)));
    const DAM_1256 = [0xd3, 0xcf];
    const UTF8_E = [0xc3, 0xa9];
    const read = async (body: Uint8Array, contentType: string) => {
      const mock = mockFetch({ 'https://example.com/c': { body, headers: contentType ? { 'content-type': contentType } : {} } });
      return (await safeFetch('https://example.com/c', makeCtx(mock.fetchImpl))).text;
    };

    it('reads it from <meta> when the header has none', async () => {
      for (const meta of [
        '<meta charset=windows-1256>',
        '<META name="x" content="y"><Meta CharSet = "windows-1256" />',
        '<meta http-equiv="Content-Type" content="text/html; charset=windows-1256">',
        "<meta content='text/html;charset=windows-1256' http-equiv=content-type>",
        '<!-- <meta charset="utf-8"> --><meta charset="windows-1256">',
        '<meta name="description" content="about charset=utf-8"><meta charset="windows-1256">'
      ]) {
        for (const type of ['text/html', 'application/xhtml+xml', '']) {
          assert.match(await read(bytes(meta, DAM_1256), type), /\u0633\u062F$/, `${meta} ${type}`);
        }
      }
    });

    it('prefers a byte order mark to the header, and the header to <meta>', async () => {
      assert.equal(await read(bytes([0xef, 0xbb, 0xbf], UTF8_E), 'text/html; charset=iso-8859-1'), '\u00E9');
      assert.equal(await read(bytes([0xff, 0xfe, 0xe9, 0x00]), 'text/plain'), '\u00E9');
      assert.equal(await read(bytes([0xfe, 0xff, 0x00, 0xe9]), 'text/html'), '\u00E9');
      assert.match(await read(bytes('<meta charset="windows-1256">', UTF8_E), 'text/html; charset=utf-8'), /\u00E9$/);
      assert.match(await read(bytes('<meta charset="windows-1256">', DAM_1256), 'text/html; charset=nonsense'), /\u0633\u062F$/);
    });

    it('does not look for <meta> in plain text or late in the page', async () => {
      assert.match(await read(bytes('<meta charset="windows-1256">', UTF8_E), 'text/plain'), /\u00E9$/);
      assert.match(await read(bytes(' '.repeat(1100), '<meta charset="windows-1256">', UTF8_E), 'text/html'), /\u00E9$/);
    });

    it('reads a page that wrongly says it is UTF-16 as utf-8', async () => {
      assert.match(await read(bytes('<meta charset="utf-16">', UTF8_E), 'text/html'), /\u00E9$/);
    });
  });

  it('falls back to utf-8 for an unknown charset', async () => {
    const mock = mockFetch({
      'https://example.com/odd': { body: 'caf\u00E9', headers: { 'content-type': 'text/html; charset=no-such-charset' } }
    });
    const res = await safeFetch('https://example.com/odd', makeCtx(mock.fetchImpl), '*/*');
    assert.equal(res.text, 'caf\u00E9');
  });
});

describe('fetchWithRetry', () => {
  it('returns the response of a 200 on the first attempt', async () => {
    const mock = mockFetch({ 'https://example.com/a': { body: 'fine' } });
    const res = await fetchWithRetry('https://example.com/a', makeCtx(mock.fetchImpl), '*/*');
    assert.equal(res.text, 'fine');
    assert.equal(mock.calls.length, 1);
  });

  it('retries a 503 and then succeeds', async () => {
    const mock = mockFetch({ 'https://example.com/a': [{ status: 503, body: 'busy' }, { body: 'ok now' }] });
    const res = await fetchWithRetry('https://example.com/a', makeCtx(mock.fetchImpl), '*/*');
    assert.equal(res.text, 'ok now');
    assert.equal(mock.calls.length, 2);
  });

  it('retries a network error and then succeeds', async () => {
    const mock = mockFetch({ 'https://example.com/a': [{ error: new TypeError('fetch failed') }, { body: 'ok' }] });
    const res = await fetchWithRetry('https://example.com/a', makeCtx(mock.fetchImpl), '*/*');
    assert.equal(res.text, 'ok');
    assert.equal(mock.calls.length, 2);
  });

  it('gives up after maxRetries attempts and reports the last status', async () => {
    const mock = mockFetch({ 'https://example.com/a': { status: 503 } });
    await assert.rejects(fetchWithRetry('https://example.com/a', makeCtx(mock.fetchImpl, { maxRetries: 3 }), '*/*'), /HTTP 503/);
    assert.equal(mock.calls.length, 3);
  });

  it('does not retry a 404', async () => {
    const mock = mockFetch({ 'https://example.com/a': { status: 404 } });
    await assert.rejects(fetchWithRetry('https://example.com/a', makeCtx(mock.fetchImpl), '*/*'), /HTTP 404/);
    assert.equal(mock.calls.length, 1);
  });

  it('does not retry any other 4xx', async () => {
    const mock = mockFetch({ 'https://example.com/a': { status: 403 } });
    await assert.rejects(fetchWithRetry('https://example.com/a', makeCtx(mock.fetchImpl), '*/*'), /HTTP 403/);
    assert.equal(mock.calls.length, 1);
  });

  it('retries a 429 and honors Retry-After in seconds', async () => {
    const mock = mockFetch({
      'https://example.com/a': [{ status: 429, headers: { 'retry-after': '1' } }, { body: 'ok' }]
    });
    const started = Date.now();
    const res = await fetchWithRetry('https://example.com/a', makeCtx(mock.fetchImpl), '*/*');
    assert.equal(res.text, 'ok');
    assert.equal(mock.calls.length, 2);
    assert.ok(Date.now() - started >= 900, 'should wait about one second');
  });

  it('turns a timeout into "request timed out after N ms"', async () => {
    const hang = hangingFetch();
    await assert.rejects(
      fetchWithRetry('https://example.com/a', makeCtx(hang.fetchImpl, { timeoutMs: 25, maxRetries: 2 }), '*/*'),
      /request timed out after 25 ms/
    );
    assert.equal(hang.calls.length, 2);
  });

  it('never retries an UnsafeUrlError', async () => {
    const mock = mockFetch({ 'https://example.com/a': { body: 'x' } });
    await assert.rejects(
      fetchWithRetry('https://example.com/a', makeCtx(mock.fetchImpl, { lookup: privateLookup, maxRetries: 3 }), '*/*'),
      UnsafeUrlError
    );
    assert.equal(mock.calls.length, 0);
  });

  it('never retries too many redirects', async () => {
    const mock = mockFetch({ 'https://example.com/loop': { location: 'https://example.com/loop' } });
    await assert.rejects(
      fetchWithRetry('https://example.com/loop', makeCtx(mock.fetchImpl, { maxRedirects: 2, maxRetries: 3 }), '*/*'),
      /too many redirects/
    );
    assert.ok(mock.calls.length <= 3, `made ${mock.calls.length} requests`);
  });

  it('never retries an oversize response', async () => {
    const mock = mockFetch({ 'https://example.com/big': { body: 'x'.repeat(5000) } });
    await assert.rejects(
      fetchWithRetry('https://example.com/big', makeCtx(mock.fetchImpl, { maxResponseBytes: 100, maxRetries: 3 }), '*/*'),
      /larger than/
    );
    assert.equal(mock.calls.length, 1);
  });

  it('keeps using the public lookup stub by default', async () => {
    const calls: string[] = [];
    const mock = mockFetch({ 'https://example.com/a': { body: 'x' } });
    const ctx = makeCtx(mock.fetchImpl, {
      lookup: async (host) => {
        calls.push(host);
        return publicLookup(host);
      }
    });
    await fetchWithRetry('https://example.com/a', ctx, '*/*');
    assert.deepEqual(calls, ['example.com']);
  });
});

describe('raw bytes in a Location header', () => {
  const raw = (text: string) => Buffer.from(text, 'utf8').toString('latin1');
  const finalUrl = async (location: string): Promise<string> => {
    const asked: string[] = [];
    const fetchImpl = (async (url: string) => {
      asked.push(url);
      return asked.length === 1 ? new Response(null, { status: 301, headers: { location } }) : new Response('ok');
    }) as unknown as typeof fetch;
    return (await safeFetch('https://example.com/old', makeCtx(fetchImpl))).url;
  };

  it('requests an address in raw UTF-8 like a browser does', async () => {
    const path = '/\u0645\u0642\u0627\u0644?q=\u0451';
    assert.equal(await finalUrl(raw(path)), new URL(path, 'https://example.com').href);
    const host = 'https://\u0645\u0648\u0642\u0639.\u0645\u0635\u0631/\u0623';
    assert.equal(await finalUrl(raw(host)), new URL(host).href);
    assert.equal(await finalUrl(raw('/%D9%85/\u0645')), 'https://example.com/%D9%85/%D9%85');
  });

  it('keeps bytes of another encoding, and does not change ASCII', async () => {
    assert.equal(await finalUrl('/caf\u00E9'), 'https://example.com/caf%E9');
    assert.equal(await finalUrl('/a%20b?c=%C3%A9#d'), 'https://example.com/a%20b?c=%C3%A9#d');
  });

  it('checks the address that the bytes stand for', async () => {
    await assert.rejects(finalUrl(raw('http://\uFF11\uFF12\uFF17.0.0.1/')), UnsafeUrlError);
  });
});

describe('a failed name lookup', () => {
  const failing = (code: string, times: number, then: string[] = ['93.184.216.34']) => {
    const state = { lookups: 0 };
    const lookup = async () => {
      if (++state.lookups <= times) throw Object.assign(new Error(`getaddrinfo ${code}`), { code });
      return then;
    };
    return { state, lookup };
  };
  const url = 'https://example.com/a';

  it('is retried when the name server did not answer', async () => {
    for (const code of ['EAI_AGAIN', 'ETIMEOUT']) {
      const mock = mockFetch({ [url]: { body: 'ok' } });
      const { state, lookup } = failing(code, 2);
      assert.equal((await fetchWithRetry(url, makeCtx(mock.fetchImpl, { lookup }))).text, 'ok');
      assert.equal(state.lookups, 3);
      assert.equal(mock.calls.length, 1);
    }
  });

  it('is final when the host does not exist, and after the last attempt', async () => {
    for (const [code, lookups] of [['ENOTFOUND', 1], ['EAI_AGAIN', 3]] as const) {
      const mock = mockFetch({ [url]: { body: 'ok' } });
      const { state, lookup } = failing(code, 99);
      await assert.rejects(fetchWithRetry(url, makeCtx(mock.fetchImpl, { lookup })), (err: Error) => {
        assert.ok(err instanceof UnsafeUrlError);
        assert.equal(err.message, 'could not resolve host example.com');
        return true;
      });
      assert.equal(state.lookups, lookups);
      assert.equal(mock.calls.length, 0);
    }
  });

  it('does not weaken the check of the address', async () => {
    const mock = mockFetch({ [url]: { body: 'secret' } });
    const { state, lookup } = failing('EAI_AGAIN', 1, ['10.0.0.5']);
    await assert.rejects(fetchWithRetry(url, makeCtx(mock.fetchImpl, { lookup })), /private address 10\.0\.0\.5/);
    assert.equal(state.lookups, 2);
    assert.equal(mock.calls.length, 0);
  });
});
