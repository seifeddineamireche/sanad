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
// Link text stops at the next "[", so that a long run of "[" is read once and not once per bracket.
const IMAGE_RX = /!\[[^\][]*\]\((?:[^()]|\([^()]*\))*\)/g;
const INLINE_LINK_RX = /\[([^\][]*)\]\((?:[^()]|\([^()]*\))*\)/g;
const REF_LINK_RX = /\[([^\][]+)\]\[([^\][]+)\]/g;
const REF_CALL_RX = /\[(\^?[^\][]+)\](?![([:])/g;
const CITATION_LABEL_RX = /^\^?\d+$/;
const HAS_WORD_RX = /[\p{L}\p{N}]/u;
const TRAILING_URL_PUNCTUATION = '.,;:!?\'';
const THEMATIC_BREAK_RX = /^\s*(?:=+|(?:[-*_]\s*){3,})$/;
const TABLE_ROW_RX = /^\s*\|/;
const HARD_BREAK_RX = /(?: {2}|\\)$/;
// Longest wrapped quote or sentence, in lines. It also bounds the work on hostile input.
const MAX_WRAPPED_LINES = 40;
const CLOSING_QUOTE: Readonly<Record<string, string>> = { '"': '"', '“': '”', '«': '»' };

// While a line is analysed, each source in it is replaced by \uE000 <index> \uE001 <link text> \uE002,
// so that its position is known and its URL cannot be mistaken for text. The three characters are
// private-use code points; any that the input contains are turned into spaces first.
const MARK_CHARS_RX = /[\uE000-\uE002]/g;
const MARK_RX = /\uE000(\d+)\uE001([^\uE000-\uE002]*)\uE002/g;
const MARK_START_RX = /\uE000\d+\uE001/g;
// A quote and the citation that belongs to it: "..." [1]   "..." ([source](url))   "...", https://...
const CITED_NEXT_RX = /["”»’'\s.,;:!?،؛؟)*_—–-]*(?:\(\s*)?\uE000\d+\uE001/y;
// The end of a sentence, together with the closing quotes and the citations that follow the full
// stop: `text." [1] Next`. Link text right after the full stop counts as a citation only when no
// word follows it, because "[The page](url) says" starts the next sentence. The next sentence does
// not start with a lowercase letter.
const SENTENCE_END_RX =
  /(?<![.!?؟。…])[.!?؟。…]+["”»’')\]*_]*(?:\s*(?:\uE000\d+\uE001\uE002|\([^()\uE000]*(?:\uE000\d+\uE001[^()\uE000-\uE002]*\uE002[^()\uE000]*)+\)|\uE000\d+\uE001[^\uE000-\uE002]+\uE002(?=[.,;:)]*(?:$|\s+[^\p{L}\s])))[.,;:]*)*\s+(?=[^\p{Ll}\s])/gu;

// A line that ends a sentence, or ends with "[1]", a bare URL or "([source](url))".
const LINE_IS_COMPLETE_RX = /(?:[.!?؟。…:]["”»’')\]*_]*|\uE001\uE002[)\].,;*_]*|\uE002\)[.,;*_]*)$/;
// What is left of a line that only names the source, once the source itself is taken out.
const SOURCE_LABEL_RX = /^[^\p{L}\p{N}]*(?:(?:sources?|via|المصدر|مصدر)[^\p{L}\p{N}]*)?$/iu;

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

function linkLabelText(label: string): string {
  return CITATION_LABEL_RX.test(label.trim()) ? '' : label;
}

interface Source {
  url: string;
  kind: 'inline' | 'reference' | 'bare';
}

interface SourceMark extends Source {
  start: number;
  end: number;
}

interface QuoteSpan {
  /** Index of the opening quotation mark. */
  start: number;
  /** Index just after the closing quotation mark. */
  end: number;
}

/**
 * The line as a reader sees it, with link text kept and URLs and citation calls removed. Where a
 * source was removed, a mark that holds its index in `sources` stays behind.
 */
function markSources(segment: string, refs: Map<string, string>, sources: Source[]): string {
  const mark = (kind: Source['kind'], url: string | undefined, text = ''): string => {
    if (!url) return text;
    sources.push({ kind, url });
    return `\uE000${sources.length - 1}\uE001${text}\uE002`;
  };
  return segment
    .replace(IMAGE_RX, '')
    .replace(INLINE_LINK_RX, (link: string, text: string) => {
      const url = INLINE_LINK_URL_RX.exec(link)?.[1];
      return mark('inline', url && cleanUrl(url), linkLabelText(text));
    })
    .replace(REF_LINK_RX, (_m: string, text: string, label: string) =>
      mark('reference', resolveRef(refs, label), linkLabelText(text))
    )
    .replace(REF_CALL_RX, (m: string, label: string) => {
      const url = resolveRef(refs, label);
      if (url === undefined) return label.startsWith('^') ? '' : m;
      return mark('reference', url, label.startsWith('^') ? '' : linkLabelText(label));
    })
    .replace(URL_RX_G, (raw: string) => {
      const url = cleanUrl(raw);
      return mark('bare', url) + raw.slice(url.length);
    });
}

function cleanMarkedText(marked: string): string {
  const cleaned = marked
    .replace(MARK_START_RX, '')
    .replace(MARK_CHARS_RX, '')
    .replace(/<\s*>|\(\s*\)|\[\s*\]/g, '');
  return normalizeSpaces(cleaned).replace(/\s+([.,;:!?،؛؟])/g, '$1');
}

function findMarks(marked: string, sources: Source[]): SourceMark[] {
  const marks: SourceMark[] = [];
  for (const m of marked.matchAll(MARK_RX)) {
    const source = sources[Number(m[1])];
    if (source) marks.push({ ...source, start: m.index, end: m.index + m[0].length });
  }
  return marks;
}

/** True for the mark after a size in inches, as in `a 27" screen`. */
function isInchMark(text: string, index: number): boolean {
  return /\d/.test(text.charAt(index - 1)) && !/[\p{L}\p{N}]/u.test(text.charAt(index + 1));
}

/** Every "...", “...” and «...» span, from left to right. Spans do not nest. */
function findQuoteSpans(text: string): QuoteSpan[] {
  const spans: QuoteSpan[] = [];
  const neverCloses = new Set<string>();
  for (let i = 0; i < text.length; i += 1) {
    const closing = CLOSING_QUOTE[text.charAt(i)];
    if (closing === undefined || neverCloses.has(closing)) continue;
    if (closing === '"' && isInchMark(text, i)) continue;
    const end = text.indexOf(closing, i + 1);
    if (end === -1) {
      neverCloses.add(closing);
      continue;
    }
    spans.push({ start: i, end: end + 1 });
    i = end;
  }
  return spans;
}

/** Quoted spans long enough to be checked. */
function longQuotes(marked: string): Array<QuoteSpan & { text: string }> {
  return findQuoteSpans(marked)
    .map((span) => ({ ...span, text: cleanMarkedText(marked.slice(span.start + 1, span.end - 1)) }))
    .filter((quote) => quote.text.length >= MIN_QUOTE_LENGTH);
}

function countUrls(marks: SourceMark[]): number {
  return new Set(marks.map((m) => m.url)).size;
}

/** The source of a text as a whole: an inline link, then a reference call, then a bare URL. */
function mainSourceUrl(marks: SourceMark[]): string {
  const first = (kind: Source['kind']) => marks.find((m) => m.kind === kind);
  return (first('inline') ?? first('reference') ?? first('bare'))?.url ?? '';
}

/** The source of one quote in a text that cites several. */
function quoteSourceUrl(marked: string, quote: QuoteSpan, quotes: QuoteSpan[], marks: SourceMark[]): string {
  const around = marks.find((m) => m.start < quote.start && m.end >= quote.end);
  if (around) return around.url;

  CITED_NEXT_RX.lastIndex = quote.end;
  if (CITED_NEXT_RX.test(marked)) {
    const next = marks.find((m) => m.start >= quote.end);
    if (next) return next.url;
  }
  if (quotes.length === 1) return mainSourceUrl(marks);

  const before = marks.filter((m) => m.start < quote.start).at(-1);
  const after = marks.find((m) => m.start >= quote.end);
  const sourcesComeFirst = (marks[0]?.start ?? 0) < (quotes[0]?.start ?? 0);
  return (sourcesComeFirst ? (before ?? after) : (after ?? before))?.url ?? '';
}

function splitSentences(marked: string): string[] {
  const quotes = findQuoteSpans(marked);
  const sentences: string[] = [];
  let from = 0;
  let q = 0;
  for (const m of marked.matchAll(SENTENCE_END_RX)) {
    const end = m.index + m[0].length;
    // A full stop inside a quote ends a sentence of the quote, not of the text around it.
    while (q < quotes.length && (quotes[q]?.end ?? 0) <= m.index) q += 1;
    const quote = quotes[q];
    if (quote && quote.start < m.index && end < quote.end) continue;
    sentences.push(marked.slice(from, end));
    from = end;
  }
  sentences.push(marked.slice(from));
  return sentences.filter((s) => s.trim().length > 0);
}

/**
 * Splits a line that cites several sources into parts that can be checked on their own. A sentence
 * without a source belongs to the next one that has a source, or to the previous one when that
 * one names its source first ("[The page](url) is clear. It says ...").
 */
function splitBySource(marked: string, sources: Source[]): string[] {
  if (countUrls(findMarks(marked, sources)) < 2) return [marked];

  const parts: string[] = [];
  let pending = '';
  let previousIsOpen = false;
  for (const sentence of splitSentences(marked)) {
    const lastMark = findMarks(sentence, sources).at(-1);
    if (lastMark) {
      parts.push(pending + sentence);
      pending = '';
      previousIsOpen = HAS_WORD_RX.test(sentence.slice(lastMark.end));
    } else if (previousIsOpen) {
      parts.push((parts.pop() ?? '') + sentence);
    } else {
      pending += sentence;
    }
  }
  if (pending) {
    // Nothing after these sentences cites a source. A quote falls back to the last source.
    if (longQuotes(pending).length > 0) parts.push((parts.pop() ?? '') + pending);
    else parts.push(pending);
  }
  return parts;
}

function buildClaim(claim: string, sourceUrl: string, quote?: string): ClaimInput {
  const out: ClaimInput = { claim };
  if (sourceUrl) out.sourceUrl = sourceUrl;
  if (quote) out.quote = quote;
  return out;
}

function claimsOfPart(part: string, sources: Source[], riskyWords: string[]): ClaimInput[] {
  const claimText = cleanMarkedText(part);
  if (!HAS_WORD_RX.test(claimText)) return [];

  const marks = findMarks(part, sources);
  const quotes = longQuotes(part);
  if (quotes.length > 0) {
    const severalSources = countUrls(marks) > 1;
    const claims = new Map<string, ClaimInput>();
    for (const quote of quotes) {
      const url = severalSources ? quoteSourceUrl(part, quote, quotes, marks) : mainSourceUrl(marks);
      const key = `${url}\n${quote.text}`;
      if (!claims.has(key)) claims.set(key, buildClaim(claimText, url, quote.text));
    }
    return [...claims.values()];
  }

  const sourceUrl = mainSourceUrl(marks);
  const hasNumberOrRiskyWord =
    extractNumbers(claimText).length > 0 || extractRiskyWords(claimText, riskyWords).length > 0;
  return sourceUrl || hasNumberOrRiskyWord ? [buildClaim(claimText, sourceUrl)] : [];
}

interface BodyLine {
  kind: 'text' | 'item' | 'row' | 'break';
  text: string;
  /** Blockquote depth. */
  depth: number;
  hardBreak: boolean;
}

function readBodyLine(line: string): BodyLine {
  const prefix = BLOCKQUOTE_RX.exec(line)?.[0] ?? '';
  const content = line.slice(prefix.length);
  let kind: BodyLine['kind'] = 'text';
  if (!content.trim() || HEADING_RX.test(content) || THEMATIC_BREAK_RX.test(content)) kind = 'break';
  else if (TABLE_ROW_RX.test(content)) kind = 'row';
  else if (LIST_MARKER_RX.test(content)) kind = 'item';
  return {
    kind,
    text: content.replace(LIST_MARKER_RX, '').trim(),
    depth: prefix.split('>').length - 1,
    hardBreak: HARD_BREAK_RX.test(content)
  };
}

/** The closing mark of a quote that starts in the text and does not end in it. */
function openQuoteEnd(text: string): string | undefined {
  const spans = findQuoteSpans(text);
  let s = 0;
  for (let i = 0; i < text.length; i += 1) {
    const span = spans[s];
    if (span && span.start === i) {
      i = span.end - 1;
      s += 1;
      continue;
    }
    const closing = CLOSING_QUOTE[text.charAt(i)];
    if (closing === undefined) continue;
    if (closing !== '"') return closing;
    if (!isInchMark(text, i) && /\S/.test(text.charAt(i + 1))) return closing;
  }
  return undefined;
}

/** True when the line ends a quote that an earlier line opened, rather than opening one itself. */
function endsQuote(line: string, closing: string): boolean {
  const at = line.indexOf(closing);
  if (at <= 0) return false;
  if (closing === '"') {
    return /\S/.test(line.charAt(at - 1)) && !/[\p{L}\p{N}]/u.test(line.charAt(at + 1));
  }
  const opening = line.indexOf(closing === '”' ? '“' : '«');
  return opening === -1 || opening > at;
}

/** True when `next` goes on with the sentence of `current`, or names the source of its claim. */
function continuesLine(
  current: string,
  next: string,
  hardBreak: boolean,
  refs: Map<string, string>,
  riskyWords: string[]
): boolean {
  const sources: Source[] = [];
  const marked = markSources(current, refs, sources);
  const cited = sources.length > 0;
  const nextSources: Source[] = [];
  const nextMarked = markSources(next, refs, nextSources);

  if (!cited && nextSources.length > 0 && SOURCE_LABEL_RX.test(nextMarked.replace(MARK_RX, ''))) {
    return claimsOfPart(marked, sources, riskyWords).length > 0;
  }
  if (hardBreak || LINE_IS_COMPLETE_RX.test(marked.trimEnd())) return false;
  if (/^\p{Ll}/u.test(next)) return true;
  // Nothing says that these two lines are one sentence, except a quote without a source next to a
  // source without a quote.
  return cited
    ? nextSources.length === 0 && longQuotes(nextMarked).length > 0
    : longQuotes(marked).length > 0;
}

/**
 * The lines to read claims from. A line break inside a paragraph, a list item or a blockquote is
 * only a wrap when a quote is still open there or when the next line goes on with the sentence;
 * otherwise each line stays on its own.
 */
function joinWrappedLines(body: string[], refs: Map<string, string>, riskyWords: string[]): string[] {
  const lines = body.map(readBodyLine);
  const segments: string[] = [];

  for (let i = 0; i < lines.length; ) {
    const first = lines[i] as BodyLine;
    let last = i;
    let segment = first.text;
    const limit = i + MAX_WRAPPED_LINES;
    const isContinuation = (index: number): boolean =>
      index < limit && lines[index]?.kind === 'text' && lines[index]?.depth === first.depth;

    while ((first.kind === 'text' || first.kind === 'item') && isContinuation(last + 1)) {
      let upTo = last;
      const closing = openQuoteEnd(segment);
      if (closing !== undefined) {
        let end = last + 1;
        while (isContinuation(end) && !lines[end]?.text.includes(closing)) end += 1;
        if (isContinuation(end) && endsQuote(lines[end]?.text ?? '', closing)) upTo = end;
      }
      if (
        upTo === last &&
        continuesLine(segment, lines[last + 1]?.text ?? '', lines[last]?.hardBreak ?? false, refs, riskyWords)
      ) {
        upTo = last + 1;
      }
      if (upTo === last) break;
      segment = [segment, ...lines.slice(last + 1, upTo + 1).map((l) => l.text)].join(' ');
      last = upTo;
    }

    if (first.kind !== 'break') segments.push(segment);
    i = last + 1;
  }
  return segments;
}

/**
 * Extracts claims, quotes and source URLs from Markdown or plain prose.
 *
 * Each line is a segment, together with the lines it wraps onto. Fenced code, headings and reference or footnote definitions are
 * not claims. A segment's URL comes from an inline link, then a reference or footnote call
 * such as [1] or [^1], then a bare URL. A segment that cites several sources is split at its
 * sentence ends, and each part is read like a segment of its own. Every quoted span of 10 or
 * more characters in "...", “...” or «...» becomes its own claim; a segment without one becomes
 * a single claim when it has a URL, a number or a risky word.
 */
export function parseMarkdownClaims(text: string, riskyWords: string[] = DEFAULT_RISKY_WORDS): ClaimInput[] {
  const raw = String(text ?? '').replace(MARK_CHARS_RX, ' ');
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
        body.push('');
        continue;
      }
    }

    const def = DEFINITION_RX.exec(line) ?? LOOSE_DEFINITION_RX.exec(line);
    if (def) {
      const label = normalizeLabel(def[1] ?? '');
      const url = URL_RX.exec(def[2] ?? '')?.[0];
      if (url) {
        if (label && !refs.has(label)) refs.set(label, cleanUrl(url));
        body.push('');
        continue;
      }
      if (label.startsWith('^')) {
        body.push('');
        continue;
      }
    }

    body.push(line);
  }

  const claims: ClaimInput[] = [];

  for (const segment of joinWrappedLines(body, refs, riskyWords)) {
    if (segment.length < MIN_SEGMENT_LENGTH) continue;

    const sources: Source[] = [];
    const marked = markSources(segment, refs, sources);
    for (const part of splitBySource(marked, sources)) {
      claims.push(...claimsOfPart(part, sources, riskyWords));
    }
  }

  return claims;
}
