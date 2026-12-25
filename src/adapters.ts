import { fetchWithRetry } from './net.js';
import { hasRubyReadings } from './markup.js';
import { htmlToPlainText } from './normalize.js';
import { defineSourceAdapter, type SourceAdapter, type SourceFetchContext } from './types.js';

const HTML_ACCEPT = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8';
const PAGE_ACCEPT =
  'text/html,application/xhtml+xml,text/plain;q=0.9,text/markdown;q=0.9,application/json;q=0.9,*/*;q=0.5';
const TEXT_TYPES = new Set(['text/plain', 'text/markdown', 'text/x-markdown', 'application/json']);
const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);

/**
 * Article host and title of a Wikipedia URL: `https://en.wikipedia.org/wiki/Page`,
 * `https://en.m.wikipedia.org/wiki/Page` or `https://en.wikipedia.org/w/index.php?title=Page`.
 * The host is always the desktop host. Returns null for any other URL, and for a link to one revision
 * (`oldid`) or to a comparison (`diff`): the API only gives the current text, which can differ.
 */
export function parseWikipediaUrl(rawUrl: string): { host: string; title: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

  if (parsed.searchParams.has('oldid') || parsed.searchParams.has('diff')) return null;

  const lang = /^([a-z][a-z0-9-]*)\.(?:m\.)?wikipedia\.org$/i.exec(parsed.hostname)?.[1]?.toLowerCase();
  if (!lang || lang === 'www' || lang === 'm') return null;

  let title: string | null = null;
  if (parsed.pathname.startsWith('/wiki/')) {
    try {
      title = decodeURIComponent(parsed.pathname.slice('/wiki/'.length));
    } catch {
      return null;
    }
  } else if (parsed.pathname === '/w/index.php') {
    title = parsed.searchParams.get('title');
  }

  const cleanTitle = (title ?? '').replace(/_/g, ' ').trim();
  if (!cleanTitle) return null;
  return { host: `${lang}.wikipedia.org`, title: cleanTitle };
}

interface MediaWikiPage {
  missing?: unknown;
  invalid?: unknown;
  extract?: unknown;
}

function isFlagSet(value: unknown): boolean {
  return value !== undefined && value !== false;
}

function firstMediaWikiPage(data: unknown): MediaWikiPage | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const pages = (data as { query?: { pages?: unknown } }).query?.pages;
  if (typeof pages !== 'object' || pages === null) return undefined;
  const [first] = Object.values(pages) as unknown[];
  return typeof first === 'object' && first !== null ? (first as MediaWikiPage) : undefined;
}

function mediaWikiError(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const error = (data as { error?: { info?: unknown; code?: unknown } }).error;
  if (typeof error !== 'object' || error === null) return undefined;
  if (typeof error.info === 'string') return error.info;
  return typeof error.code === 'string' ? error.code : 'unknown error';
}

export const wikipediaSourceAdapter = defineSourceAdapter({
  id: 'wikipedia',
  name: 'Wikipedia',
  description:
    'Reads the article text from the MediaWiki API, then the HTML page as a fallback for infoboxes and tables.',
  priority: 100,
  canHandle(url: string) {
    return parseWikipediaUrl(url) !== null;
  },
  async fetchText(url: string, ctx: SourceFetchContext) {
    const wiki = parseWikipediaUrl(url);
    if (!wiki) throw new Error(`not a Wikipedia article URL: ${url}`);

    const apiUrl =
      `https://${wiki.host}/w/api.php?action=query&prop=extracts&explaintext=1&format=json&redirects=1&titles=` +
      encodeURIComponent(wiki.title);
    const response = await fetchWithRetry(apiUrl, ctx, 'application/json');

    let data: unknown;
    try {
      data = JSON.parse(response.text);
    } catch {
      throw new Error(`Wikipedia API returned invalid JSON for "${wiki.title}"`);
    }
    const apiError = mediaWikiError(data);
    if (apiError !== undefined) throw new Error(`Wikipedia API error for "${wiki.title}": ${apiError}`);

    const page = firstMediaWikiPage(data);
    if (!page) throw new Error(`Wikipedia API returned no page for "${wiki.title}"`);
    if (isFlagSet(page.missing) || isFlagSet(page.invalid)) {
      throw new Error(`Wikipedia page "${wiki.title}" does not exist`);
    }

    return {
      text: typeof page.extract === 'string' ? page.extract : '',
      method: 'wikipedia_api',
      fallbackText: async () => {
        const html = await fetchWithRetry(url, ctx, HTML_ACCEPT);
        return htmlToPlainText(html.text, { rubyReadings: true });
      }
    };
  }
});

function mediaTypeOf(contentType: string): string {
  return (contentType.split(';')[0] ?? '').trim().toLowerCase();
}

export const htmlWebpageSourceAdapter = defineSourceAdapter({
  id: 'html-webpage',
  name: 'Web page',
  description:
    'Fetches an http(s) page. HTML is reduced to its text; plain text, Markdown and JSON are read as they are.',
  priority: 10,
  canHandle(url: string) {
    return /^https?:\/\//i.test(url);
  },
  async fetchText(url: string, ctx: SourceFetchContext) {
    const response = await fetchWithRetry(url, ctx, PAGE_ACCEPT);
    const mediaType = mediaTypeOf(response.contentType);
    if (TEXT_TYPES.has(mediaType)) {
      return { text: response.text, method: 'http_text', finalUrl: response.url };
    }
    // A server that sends no Content-Type is most often serving HTML.
    if (mediaType === '' || HTML_TYPES.has(mediaType)) {
      const html = response.text;
      const page = { text: htmlToPlainText(html), method: 'html_page', finalUrl: response.url };
      if (!hasRubyReadings(html)) return page;
      // A quote that was copied from the page can have the readings in it.
      return { ...page, fallbackText: () => Promise.resolve(htmlToPlainText(html, { rubyReadings: true })) };
    }
    // The header is written by the server, so it is only repeated when it looks like a media type.
    throw new Error(`unsupported content type${/^[\w.+-]{1,60}\/[\w.+-]{1,60}$/.test(mediaType) ? ` ${mediaType}` : ''}`);
  }
});

export const DEFAULT_SOURCE_ADAPTERS: SourceAdapter[] = [
  wikipediaSourceAdapter,
  htmlWebpageSourceAdapter
];

export class SourceAdapterRegistry {
  private readonly adapters: SourceAdapter[] = [];

  constructor(initial: SourceAdapter[] = DEFAULT_SOURCE_ADAPTERS) {
    for (const adapter of initial) {
      this.register(adapter);
    }
  }

  register(adapter: SourceAdapter): this {
    this.adapters.push(adapter);
    this.adapters.sort((a, b) => b.priority - a.priority);
    return this;
  }

  resolve(url: string): SourceAdapter | undefined {
    return this.adapters.find((a) => a.canHandle(url));
  }

  list(): SourceAdapter[] {
    return [...this.adapters];
  }
}
