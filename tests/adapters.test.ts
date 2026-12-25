import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_SOURCE_ADAPTERS,
  SourceAdapterRegistry,
  htmlWebpageSourceAdapter,
  parseWikipediaUrl,
  wikipediaSourceAdapter
} from '../src/adapters.js';
import { UnsafeUrlError } from '../src/net.js';
import { defineSourceAdapter } from '../src/types.js';
import { fixture, html, makeCtx, mockFetch, privateLookup } from './helpers.js';

const WIKI_URL = 'https://en.wikipedia.org/wiki/Aurora_Bridge';
const API_KEY = 'en.wikipedia.org/w/api.php';

function extractJson(extract: string): string {
  return JSON.stringify({ query: { pages: { '123': { pageid: 123, title: 'Aurora Bridge', extract } } } });
}

describe('parseWikipediaUrl', () => {
  it('parses a normal article URL', () => {
    assert.deepEqual(parseWikipediaUrl(WIKI_URL), { host: 'en.wikipedia.org', title: 'Aurora Bridge' });
  });

  it('decodes percent-escapes and underscores in the title', () => {
    assert.deepEqual(parseWikipediaUrl('https://ar.wikipedia.org/wiki/%D9%85%D8%B5%D8%B1'), {
      host: 'ar.wikipedia.org',
      title: '\u0645\u0635\u0631'
    });
  });

  it('accepts mobile hosts and maps them to the desktop host', () => {
    assert.deepEqual(parseWikipediaUrl('https://en.m.wikipedia.org/wiki/Aurora_Bridge'), {
      host: 'en.wikipedia.org',
      title: 'Aurora Bridge'
    });
  });

  it('accepts /w/index.php?title= URLs', () => {
    assert.deepEqual(parseWikipediaUrl('https://en.wikipedia.org/w/index.php?title=Aurora_Bridge&action=view'), {
      host: 'en.wikipedia.org',
      title: 'Aurora Bridge'
    });
  });

  it('returns null for a link to one revision, which the API does not have', () => {
    for (const url of [
      'https://en.wikipedia.org/w/index.php?title=Aurora_Bridge&oldid=1',
      'https://en.wikipedia.org/w/index.php?title=Aurora_Bridge&diff=5&oldid=4',
      'https://en.wikipedia.org/wiki/Aurora_Bridge?oldid=1'
    ]) {
      assert.equal(parseWikipediaUrl(url), null, url);
    }
  });

  it('returns null for other hosts, other paths and garbage', () => {
    assert.equal(parseWikipediaUrl('https://example.com/wiki/Aurora_Bridge'), null);
    assert.equal(parseWikipediaUrl('https://en.wikipedia.org/'), null);
    assert.equal(parseWikipediaUrl('https://en.wikipedia.org.evil.example/wiki/X'), null);
    assert.equal(parseWikipediaUrl('not a url'), null);
  });
});

describe('wikipediaSourceAdapter', () => {
  it('handles Wikipedia URLs only', () => {
    assert.equal(wikipediaSourceAdapter.canHandle(WIKI_URL), true);
    assert.equal(wikipediaSourceAdapter.canHandle('https://example.com/wiki/X'), false);
  });

  it('reads the extract from the MediaWiki API as JSON', async () => {
    const mock = mockFetch({
      [API_KEY]: { body: extractJson('The Aurora Bridge is a steel bridge.'), headers: { 'content-type': 'application/json' } }
    });
    const result = await wikipediaSourceAdapter.fetchText(WIKI_URL, makeCtx(mock.fetchImpl));
    assert.equal(result.text, 'The Aurora Bridge is a steel bridge.');
    assert.equal(result.method, 'wikipedia_api');
    assert.equal(mock.calls.length, 1);
    const requested = mock.calls[0]!.url;
    for (const part of ['action=query', 'prop=extracts', 'explaintext=1', 'format=json', 'redirects=1', 'titles=Aurora%20Bridge']) {
      assert.ok(requested.includes(part), `API URL should include ${part}: ${requested}`);
    }
    assert.equal(new Headers(mock.calls[0]!.init!.headers).get('accept'), 'application/json');
  });

  it('throws a clear error when the page is missing', async () => {
    const mock = mockFetch({
      [API_KEY]: { body: JSON.stringify({ query: { pages: { '-1': { title: 'No Such Page', missing: '' } } } }) }
    });
    await assert.rejects(
      wikipediaSourceAdapter.fetchText('https://en.wikipedia.org/wiki/No_Such_Page', makeCtx(mock.fetchImpl)),
      /does not exist|missing|not found/i
    );
  });

  it('fetches the original URL as HTML in fallbackText and strips reference markers', async () => {
    const mock = mockFetch({
      [API_KEY]: { body: extractJson('Short extract.') },
      '/wiki/Aurora_Bridge': html(fixture('wikipedia-en.html'))
    });
    const result = await wikipediaSourceAdapter.fetchText(WIKI_URL, makeCtx(mock.fetchImpl));
    assert.ok(result.fallbackText, 'fallbackText should be provided');
    const text = await result.fallbackText!();
    assert.ok(text.includes('Total length'));
    assert.ok(text.includes('1,149 metres'));
    assert.ok(!text.includes('[1]'));
    assert.equal(mock.calls.length, 2);
    assert.equal(mock.calls[1]!.url, WIKI_URL);
  });

  it('reports a failing API request', async () => {
    const mock = mockFetch({ [API_KEY]: { status: 404 } });
    await assert.rejects(wikipediaSourceAdapter.fetchText(WIKI_URL, makeCtx(mock.fetchImpl)), /HTTP 404/);
  });
});

describe('htmlWebpageSourceAdapter', () => {
  const url = 'https://example.com/page';

  it('handles http and https URLs', () => {
    assert.equal(htmlWebpageSourceAdapter.canHandle(url), true);
    assert.equal(htmlWebpageSourceAdapter.canHandle('http://example.com'), true);
    assert.equal(htmlWebpageSourceAdapter.canHandle('ftp://example.com'), false);
  });

  it('converts HTML to plain text with method html_page', async () => {
    const mock = mockFetch({ [url]: html('<html><body><p>Hello <b>there</b></p><script>x()</script></body></html>') });
    const result = await htmlWebpageSourceAdapter.fetchText(url, makeCtx(mock.fetchImpl));
    assert.equal(result.method, 'html_page');
    assert.ok(result.text.includes('Hello there'));
    assert.ok(!result.text.includes('x()'));
  });

  it('offers the text with the readings above words as a second way to read a page', async () => {
    const mock = mockFetch({ [url]: html('<p><ruby>\u4ECA\u65E5<rt>\u304D\u3087\u3046</rt></ruby>\u306F</p>') });
    const result = await htmlWebpageSourceAdapter.fetchText(url, makeCtx(mock.fetchImpl));
    assert.equal(result.text, '\u4ECA\u65E5\u306F');
    assert.equal(await result.fallbackText?.(), '\u4ECA\u65E5\u304D\u3087\u3046\u306F');
  });

  for (const type of ['text/plain; charset=utf-8', 'text/markdown', 'application/json']) {
    it(`keeps ${type} bodies as text with method http_text`, async () => {
      const body = type === 'application/json' ? '{"a": "<b>kept</b>"}' : '# Title\n\n<b>kept</b> as is';
      const mock = mockFetch({ [url]: { body, headers: { 'content-type': type } } });
      const result = await htmlWebpageSourceAdapter.fetchText(url, makeCtx(mock.fetchImpl));
      assert.equal(result.method, 'http_text');
      assert.equal(result.text, body);
    });
  }

  for (const type of ['image/png', 'application/pdf']) {
    it(`rejects ${type} as an unsupported content type`, async () => {
      const mock = mockFetch({ [url]: { body: new Uint8Array([1, 2, 3]), headers: { 'content-type': type } } });
      await assert.rejects(
        htmlWebpageSourceAdapter.fetchText(url, makeCtx(mock.fetchImpl)),
        new RegExp(`unsupported content type ${type.replace('/', '\\/')}`)
      );
    });
  }

  it('does not fetch a URL whose DNS answer is private', async () => {
    const mock = mockFetch({ [url]: html('<p>x</p>') });
    await assert.rejects(
      htmlWebpageSourceAdapter.fetchText(url, makeCtx(mock.fetchImpl, { lookup: privateLookup })),
      UnsafeUrlError
    );
    assert.equal(mock.calls.length, 0);
  });

  it('does not follow a redirect to a private address', async () => {
    const mock = mockFetch({ [url]: { location: 'http://192.168.1.1/admin' } });
    await assert.rejects(htmlWebpageSourceAdapter.fetchText(url, makeCtx(mock.fetchImpl)), UnsafeUrlError);
    assert.equal(mock.calls.length, 1);
  });

  it('reads the Arabic fixture as UTF-8 text', async () => {
    const mock = mockFetch({ [url]: html(fixture('article-ar.html')) });
    const result = await htmlWebpageSourceAdapter.fetchText(url, makeCtx(mock.fetchImpl));
    assert.ok(result.text.includes('\u0627\u0644\u0645\u0643\u062A\u0628\u0629'));
  });
});

describe('SourceAdapterRegistry', () => {
  it('lists the default adapters, Wikipedia first', () => {
    const registry = new SourceAdapterRegistry();
    assert.deepEqual(
      registry.list().map((a) => a.id),
      DEFAULT_SOURCE_ADAPTERS.map((a) => a.id)
    );
    assert.equal(registry.list()[0]?.id, 'wikipedia');
  });

  it('resolves Wikipedia URLs to the Wikipedia adapter and other URLs to the web adapter', () => {
    const registry = new SourceAdapterRegistry();
    assert.equal(registry.resolve(WIKI_URL)?.id, 'wikipedia');
    assert.equal(registry.resolve('https://example.com/a')?.id, 'html-webpage');
    assert.equal(registry.resolve('ftp://example.com/a'), undefined);
  });

  it('lets a registered adapter with a higher priority win', () => {
    const custom = defineSourceAdapter({
      id: 'custom',
      name: 'Custom',
      description: 'test adapter',
      priority: 1000,
      canHandle: (u) => u.startsWith('https://example.com/'),
      fetchText: async () => ({ text: 'custom text', method: 'custom' })
    });
    const registry = new SourceAdapterRegistry().register(custom);
    assert.equal(registry.resolve('https://example.com/a')?.id, 'custom');
    assert.equal(registry.resolve('https://other.example/a')?.id, 'html-webpage');
    assert.equal(registry.list()[0]?.id, 'custom');
  });
});
