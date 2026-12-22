import { DEFAULT_RISKY_WORDS, extractNumbers, extractRiskyWords, normalizeSpaces } from './normalize.js';
import type { ClaimInput } from './types.js';

const MIN_SEGMENT_LENGTH = 12;
const MIN_QUOTE_LENGTH = 10;

const FENCE_RX = /^\s*(`{3,}|~{3,})/;
const HEADING_RX = /^\s*#{1,6}(?:\s|$)/;
const BLOCKQUOTE_RX = /^\s*(?:>\s?)+/;
const LIST_MARKER_RX = /^\s*(?:[-*+•]|\d+[.)])\s+/;
// [1]: https://...   [^1]: Some text, https://...   (optionally inside a list item)
const DEFINITION_RX = /^\s*(?:(?:[-*+•]|\d+[.)])\s+)?\[(\^?[^\]]+)\]:(.*)$/;
// "[1] https://..." with no colon, as many generated source lists write it.
const LOOSE_DEFINITION_RX = /^\s*(?:(?:[-*+•]|\d+[.)])\s+)?\[(\^?\d+)\]\s+(<?https?:\/\/.*)$/i;
const URL_RX = /https?:\/\/[^\s<>"`{}|\\^[\]“”‘’«»]+/i;
const URL_RX_G = new RegExp(URL_RX.source, 'gi');
const INLINE_LINK_URL_RX =
  /(?<!!)\[[^\]]*\]\(\s*<?(https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/i;
const IMAGE_RX = /!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g;
const INLINE_LINK_RX = /\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g;
const REF_LINK_RX = /\[([^\]]+)\]\[([^\]]+)\]/g;
const REF_CALL_RX = /\[(\^?[^\][]+)\](?![([:])/g;
const QUOTE_RX = /"([^"]*)"|“([^”]*)”|«([^»]*)»/g;
const CITATION_LABEL_RX = /^\^?\d+$/;
const HAS_WORD_RX = /[\p{L}\p{N}]/u;
const TRAILING_URL_PUNCTUATION = '.,;:!?\'';

interface Fence {
  char: string;
  length: number;
}

function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Strips trailing punctuation, and a trailing ")" only when the URL has no "(" to match it. */
function cleanUrl(url: string): string {
  let out = url;
  for (;;) {
    const last = out.charAt(out.length - 1);
    if (last && TRAILING_URL_PUNCTUATION.includes(last)) {
      out = out.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const opens = out.split('(').length - 1;
      const closes = out.split(')').length - 1;
      if (closes > opens) {
        out = out.slice(0, -1);
        continue;
      }
    }
    return out;
  }
}

function resolveRef(refs: Map<string, string>, rawLabel: string): string | undefined {
  const label = normalizeLabel(rawLabel);
  if (!label) return undefined;
  return refs.get(label) ?? refs.get(label.startsWith('^') ? label.slice(1) : `^${label}`);
}

function isClosingFence(line: string, fence: Fence): boolean {
  const t = line.trim();
  return t.length >= fence.length && t === fence.char.repeat(t.length);
}

function findSourceUrl(segment: string, refs: Map<string, string>): string {
  const inline = INLINE_LINK_URL_RX.exec(segment)?.[1];
  if (inline) return cleanUrl(inline);

  for (const call of segment.matchAll(REF_CALL_RX)) {
    const url = resolveRef(refs, call[1] ?? '');
    if (url) return url;
  }

  const bare = URL_RX.exec(segment)?.[0];
  return bare ? cleanUrl(bare) : '';
}

function linkLabelText(label: string): string {
  return CITATION_LABEL_RX.test(label.trim()) ? '' : label;
}

/** The segment as a reader sees it: link text kept, URLs and citation calls removed. */
function cleanClaimText(segment: string, refs: Map<string, string>): string {
  const cleaned = segment
    .replace(IMAGE_RX, '')
    .replace(INLINE_LINK_RX, (_m: string, text: string) => linkLabelText(text))
    .replace(REF_LINK_RX, (_m: string, text: string) => linkLabelText(text))
    .replace(REF_CALL_RX, (m: string, label: string) => {
      if (label.startsWith('^')) return '';
      if (resolveRef(refs, label) === undefined) return m;
      return linkLabelText(label);
    })
    .replace(URL_RX_G, (url: string) => url.slice(cleanUrl(url).length))
    .replace(/<\s*>|\(\s*\)|\[\s*\]/g, '');
  return normalizeSpaces(cleaned).replace(/\s+([.,;:!?،؛؟])/g, '$1');
}

function extractQuotes(text: string): string[] {
  const quotes: string[] = [];
  for (const m of text.matchAll(QUOTE_RX)) {
    const inner = normalizeSpaces(m[1] ?? m[2] ?? m[3] ?? '');
    if (inner.length >= MIN_QUOTE_LENGTH && !quotes.includes(inner)) {
      quotes.push(inner);
    }
  }
  return quotes;
}

function buildClaim(claim: string, sourceUrl: string, quote?: string): ClaimInput {
  const out: ClaimInput = { claim };
  if (sourceUrl) out.sourceUrl = sourceUrl;
  if (quote) out.quote = quote;
  return out;
}

/**
 * Extracts claims, quotes and source URLs from Markdown or plain prose.
 *
 * Each line is a segment. Fenced code, headings and reference or footnote definitions are
 * not claims. A segment's URL comes from an inline link, then a reference or footnote call
 * such as [1] or [^1], then a bare URL. Every quoted span of 10 or more characters in "...",
 * “...” or «...» becomes its own claim; a segment without one becomes a single claim when it
 * has a URL, a number or a risky word.
 */
export function parseMarkdownClaims(text: string, riskyWords: string[] = DEFAULT_RISKY_WORDS): ClaimInput[] {
  const raw = String(text ?? '');
  if (!raw.trim()) return [];

  const refs = new Map<string, string>();
  const body: string[] = [];
  let fence: Fence | null = null;

  for (const line of raw.split(/\r\n?|\n/)) {
    if (fence) {
      if (isClosingFence(line, fence)) fence = null;
      continue;
    }

    const open = FENCE_RX.exec(line);
    if (open) {
      const marker = open[1] ?? '';
      const info = line.slice((open[0] ?? '').length);
      if (!(marker.startsWith('`') && info.includes('`'))) {
        fence = { char: marker.charAt(0), length: marker.length };
        continue;
      }
    }

    const def = DEFINITION_RX.exec(line) ?? LOOSE_DEFINITION_RX.exec(line);
    if (def) {
      const label = normalizeLabel(def[1] ?? '');
      const url = URL_RX.exec(def[2] ?? '')?.[0];
      if (url) {
        if (label && !refs.has(label)) refs.set(label, cleanUrl(url));
        continue;
      }
      if (label.startsWith('^')) continue;
    }

    body.push(line);
  }

  const claims: ClaimInput[] = [];

  for (const line of body) {
    const unquoted = line.replace(BLOCKQUOTE_RX, '');
    if (HEADING_RX.test(unquoted)) continue;

    const segment = unquoted.replace(LIST_MARKER_RX, '').trim();
    if (segment.length < MIN_SEGMENT_LENGTH) continue;

    const sourceUrl = findSourceUrl(segment, refs);
    const claimText = cleanClaimText(segment, refs);
    if (!HAS_WORD_RX.test(claimText)) continue;

    const quotes = extractQuotes(claimText);
    if (quotes.length > 0) {
      for (const quote of quotes) {
        claims.push(buildClaim(claimText, sourceUrl, quote));
      }
      continue;
    }

    const hasNumberOrRiskyWord =
      extractNumbers(claimText).length > 0 || extractRiskyWords(claimText, riskyWords).length > 0;
    if (sourceUrl || hasNumberOrRiskyWord) {
      claims.push(buildClaim(claimText, sourceUrl));
    }
  }

  return claims;
}
