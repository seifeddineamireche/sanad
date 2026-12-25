import { DEFAULT_RISKY_WORDS, extractNumbers, extractRiskyWords, normalizeSpaces } from './normalize.js';
import type { ClaimInput } from './types.js';

const MIN_SEGMENT_LENGTH = 12;
const MIN_QUOTE_LENGTH = 10;

// A fence can stand on the line of a list marker: "1. ```bash".
const FENCE_RX = /^\s*((?:(?:[-*+•]|\d+[.)])\s+)*)(`{3,}|~{3,})/;
const HEADING_RX = /^\s*#{1,6}(?:\s|$)/;
const BLOCKQUOTE_RX = /^\s*(?:>\s?)+/;
const LIST_MARKER_RX = /^\s*(?:[-*+•]|\d+[.)])\s+/;
// [1]: https://...   [^1]: Some text, https://...   (optionally inside a list item)
const DEFINITION_RX = /^\s*(?:(?:[-*+•]|\d+[.)])\s+)?\[(\^?[^\]]+)\]:(.*)$/;
// "[1] https://..." with no colon, as many generated source lists write it.
const LOOSE_DEFINITION_RX = /^\s*(?:(?:[-*+•]|\d+[.)])\s+)?\[(\^?\d+)\]\s+(<?https?:\/\/.*)$/i;
// What follows the URL of a definition when a quote from that page comes next: `https://... — "..."`.
// A title is directly behind the URL, or its words start with capitals.
const QUOTE_IN_DEFINITION_RX = /^>?[.,;]?\s*(?:[—–:|-]|\(|\p{L})/u;
const URL_RX = /https?:\/\/[^\s<>"`{}|\\^[\]“”‘’«»]+/i;
const URL_RX_G = new RegExp(URL_RX.source, 'gi');
const INLINE_LINK_URL_RX =
  /(?<!!)\[(?:[^\][]|\[[^\][]*\])*\]\(\s*<?(https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/i;
// Link text may hold one level of brackets, as in [[1]](url), and otherwise stops at the next "[",
// so that a long run of "[" is read once and not once per bracket.
const IMAGE_RX = /!\[[^\][]*\]\((?:[^()]|\([^()]*\))*\)/g;
const INLINE_LINK_RX = /\[((?:[^\][]|\[[^\][]*\])*)\]\((?:[^()]|\([^()]*\))*\)/g;
const REF_LINK_RX = /\[([^\][]+)\]\[([^\][]+)\]/g;
const REF_CALL_RX = /\[(\^?[^\][]+)\](?![([:])/g;
// The label of a numbered link: 1, [1] or \[1\].
const BRACKETED_LABEL_RX = /^\s*\\?\[([^\][\\]*)\\?\]\s*$/;
// An HTML tag with attributes. Not <Quote text="..."> or <my-quote text="...">, which can show their attributes.
const TAG = '(?:\\s+[\\w:@.-]+(?:\\s*=\\s*(?:"[^"]*"|\'[^\']*\'|[^\\s"\'=<>`]+))?)+\\s*/?>';
const TAG_RX = new RegExp(`<([a-z][a-z0-9]*)${TAG}`, 'g');
const TAG_LINK_RX = new RegExp(`(<a${TAG})([^<>[\\]]*)</a>`, 'g');
const TAG_URL_RX = /\s(href|cite)\s*=\s*(?:"\s*(https?:\/\/[^\s"<>]+)|'?\s*(https?:\/\/[^\s"'<>]+))/i;
// Attributes that HTML does not have: <citation url="..." quote="...">, <source url="...">. They are read like text.
const CITATION_ATTRIBUTE_RX = /\s(?:url|source|quote|text|excerpt|snippet)\s*=/i;
const CITATION_LABEL_RX = /^\^?\d+$/;
const HAS_WORD_RX = /[\p{L}\p{N}]/u;
const TRAILING_URL_PUNCTUATION = '.,;:!?\'،؛؟…。、';
const THEMATIC_BREAK_RX = /^\s*(?:=+|(?:[-*_]\s*){3,})$/;
const TABLE_ROW_RX = /^\s*\|/;
const HARD_BREAK_RX = /(?: {2}|\\)$/;
// Longest wrapped quote or sentence, in lines. It also bounds the work on hostile input.
const MAX_WRAPPED_LINES = 40;
// Opening quotation marks and the marks that can close them. „ is closed by “ in German and by ” in Polish.
const CLOSING_QUOTES: Readonly<Record<string, string>> = { '"': '"', '“': '”', '«': '»', '„': '“”' };

// While a line is analysed, each source in it is replaced by \uE000 <index> \uE001 <link text> \uE002,
// so that its position is known and its URL cannot be mistaken for text. The three characters are
// private-use code points; any that the input contains are turned into spaces first.
const MARK_CHARS_RX = /[\uE000-\uE002]/g;
const MARK_RX = /\uE000(\d+)\uE001([^\uE000-\uE002]*)\uE002/g;
const MARK_START_RX = /\uE000\d+\uE001/g;
// A quote and the citation that belongs to it: "..." [1]   "..." ([source](url))   "...", https://...
const CITED_NEXT_RX = /["“”»’'\s.,;:!?،؛؟)*_—–-]*(?:\(\s*)?\uE000\d+\uE001/y;
// The end of a sentence, together with the closing quotes and the citations that follow the full
// stop: `text." [1] Next`, `text." — **[1]** Next`. Link text right after the full stop counts as a
// citation only when no word and no quote of its own follows it, because "[The page](url) says" and
// `[The page](url): "..."` start the next sentence.
// The next sentence does not start with a lowercase letter.
const SENTENCE_END_RX =
  /(?<![.!?؟。…])[.!?؟。…]+["“”»’')\]*_]*(?:(?:[\s—–-][\s*_—–-]*)?(?:\uE000\d+\uE001\uE002|\([^()\uE000]*(?:\uE000\d+\uE001[^()\uE000-\uE002]*\uE002[^()\uE000]*)+\)|\uE000\d+\uE001[^\uE000-\uE002]+\uE002(?![*_]*(?:\s*\([^()\uE000]*\))?\s*:[*_]*\s*["“«„])(?=[.,;:)*_]*(?:$|\s+[^\p{L}\s])))[.,;:*_]*)*\s+(?=[^\p{Ll}\s])/gu;
// Between a sentence and the named link that is its citation: `text. [Guide](url) Next`, `text." — **[Guide](url)** Next`.
const BEFORE_CITATION_RX = /^[\s*_—–-]{0,8}$/;
const SENTENCE_THEN_CITATION_RX = /[.!?؟。…]["“”»’')\]*_]*[\s*_—–-]{1,8}$/;
const AFTER_CITATION_RX = /[)*_]*\s+(?=[^\p{Ll}\s])/uy;
// A full stop that does not end the sentence. It stands behind an initial or a title ("J. Smith",
// "Sen. Warren", "Sr. López", "د. أحمد"), between a month or a word such as "No" and its number ("Jan. 5"),
// or behind a German ordinal ("3. Mai"). The full stop and the spaces after it are written as "\n" here.
const ABBREVIATION_RX = new RegExp(
  '(?:^|[^\\p{L}\\p{N}])(?:' +
    '(?:\\p{L}|Mr|Mrs|Ms|Mme|Mlle|Dr|Prof|St|Mt|vs|al|Sra?|Srta|Sen|Rep|Gov|Gen|Sgt|Lt|Capt|Col|Rev|Hon)\\n' +
    '|(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec|Nos?|Nr|Art|Abs|Vol|Fig|[Pp]p|approx|ca)\\n\\d' +
    '|\\d{1,2}\\n(?:Januar|Jänner|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember|Jahrhundert|Jh)(?!\\p{L}{3}))',
  'u'
);
const ABBREVIATION_LENGTH = 7;
const AFTER_ABBREVIATION_LENGTH = 15;
// A line that ends a sentence, or ends with "[1]", a bare URL or "([source](url))".
const LINE_IS_COMPLETE_RX = /(?:[.!?؟。…:]["“”»’')\]*_]*|\uE001\uE002[)\].,;*_]*|\uE002\)[.,;*_]*)$/;
// A line that introduces what follows: "According to [the guide](url):".
const INTRODUCES_RX = /[:：][*_]*$/;
// What is left of a line that only names the source, once the source itself is taken out.
const SOURCE_LABEL_RX = /^[^\p{L}\p{N}]*(?:(?:sources?|via|المصدر|مصدر)[^\p{L}\p{N}]*)?$/iu;

// The end of a text that says that the source after it is another one: "Unlike [the Post](url)",
// "على عكس [الموقع](url)". Only words such as "the page at" can stand in between, because in "compared
// with 2019 [1]" the citation is for the number.
const NOT_FROM_RX = new RegExp(
  '(?<![\\p{L}\\p{N}])(?:unlike|contrary to|in contrast (?:to|with)|as opposed to|compared (?:to|with)|rather than|instead of|not (?:at|in|on|from)' +
    '|[وف]?(?:بخلاف|بعكس|على عكس|عكس|خلاف(?:ا|ًا|اً) ل(?:ـ|ما)?|(?:بال)?مقارن(?:ة|ةً) (?:بـ?|مع)))' +
    '(?: ?(?:the|its|their|this|that|an?|at|on|in|of|from|by|page|site|website|article|report|story|version|text|post' +
    '|ما|في|على|من|الموقع|موقع|الصفحة|صفحة|المقال|مقال|التقرير|تقرير|جاء|ورد)(?![\\p{L}\\p{N}])){0,5}[\\s("“«*_]*$',
  'iu'
);
const NOT_FROM_LENGTH = 100;
// A quote and the place where it is said to be: "..." appears at https://...   «...» ورد في [الموقع](url)
const FOUND_AT_RX =
  /["“”»’'\s]*(?:(?:is|was|are|were|can|be|also|still|only|first)\s+){0,4}(?:(?:appears?|appeared|found|printed|published|quoted|stands?|stood)\s+(?:at|on|in|by)|(?:يظهر|تظهر|ظهر|ظهرت|ورد|وردت|جاء|جاءت|موجود|موجودة|منشور|منشورة|نُ?شر|نُ?شرت)\s+(?:في|على))\s+(?:(?:the|its|their|an?|page|site|website|article|report|story|post|of|موقع|الموقع|صفحة|الصفحة|مقال|تقرير)\s+){0,4}[(*_]*\uE000\d+\uE001/iuy;
// A line that starts with a named link and goes on with words, as in "[Another story](url) covers ...".
const LINK_AND_WORDS_RX = /^[\s*_—–-]*\uE000\d+\uE001[^\uE000-\uE002]+\uE002[*_]*\s+(?=\p{L})/u;
// Words after a link that say that a quote is from there: "[The Herald](url) reported on Monday".
const REPORTS_RX =
  /^(?:(?:has|had|have|also|first|then|later|a|hat)\s+){0,2}(?:on|in|at|from|by|via|page|p|said|says|say|told|tells|report(?:s|ed)?|wrote|writes?|written|not(?:es|ed)|quot(?:es|ed)|publish(?:es|ed)|announced|stat(?:es|ed)|claim(?:s|ed)|add(?:s|ed)|explain(?:s|ed)|confirm(?:s|ed)|reveal(?:s|ed)|dit|écrit|rapporte|rapporté|affirme|affirmé|publié|schreibt|schrieb|berichtet|berichtete|meldet|meldete|dice|dijo|informa|informó|publicó|escribió|قال|قالت|ذكر|ذكرت|كتب|كتبت|نقل|نقلت|أفاد|أفادت|أعلن|أعلنت|نشر|نشرت|أورد|أوردت|أكد|أكدت|في|يوم)(?![\p{L}\p{N}])/iu;
// A line that ends with a quote, so that nothing is left open for the next line.
const ENDS_WITH_QUOTE_RX = /["“”»][)\]*_]*$/;
// "The bridge is", "It has": the start of a sentence, also when the line before has no full stop.
const NEW_SENTENCE_RX = /^[*_]*(?:The|An?|This|These|Those|Its?|He|She|They|We|There)\s+\p{Ll}/u;
// The start of a line that names a person or a work: "Winston Churchill, speech to the ...". Not "In 1887, ...".
const NAME_FIRST_RX = /^[*_]*[^\p{N}.,،;:!?؟"“”«»„\uE000]{2,80}[,،]\s/u;
// The title of a work after it: `Jane Doe, "Economy set to grow", Reuters, 2020`.
const NAME_AND_TITLE_RX = /^[*_]*[^\p{N}.,،;:!?؟"“”«»„\uE000]{2,80}[,،]\s+(?:"[^"\uE000]+"|[“„«][^"“”«»„\uE000]+["“”»])[,،]?\s+[\p{Lu}\p{N}]/u;
// The full stop of a sentence, at the end of the line or before its citation: "text [1].", "text. ([link](url))".
const FULL_STOP_RX = /[.!?؟。…]["“”»’')\]*_\s(—–-]*(?:\uE000|$)/u;
// A line about the quote before it: "— Churchill, 1940 ([source](url))", "(Smith 2019, [link](url))",
// "Source: Annual report 2020, https://...", "[The Herald](url), 2020".
const ATTRIBUTION_RX =
  /^[*_]*(?:[^\p{L}\p{N}\s*_"“«„\uE000]|(?:sources?|via|المصدر|مصدر)(?![\p{L}\p{N}])|\uE000\d+\uE001[^\uE000-\uE002]*\uE002[*_]*,)/iu;
// A word that a name with a date does not have: "The bridge is 900 metres long" and not "John Smith, 4 June 1940".
const SENTENCE_WORD_RX = /(?<![\p{L}\p{M}\p{N}'’])(?!(?:from|with|page|pages)(?!\p{L}))[\p{Ll}\p{Lo}]\p{L}{3,}/u;

interface Fence {
  char: string;
  length: number;
}

function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Strips trailing punctuation, and a trailing ")" only when the URL has no "(" to match it. */
function cleanUrl(url: string): string {
  let unmatched = url.split(')').length - url.split('(').length;
  let end = url.length;
  for (; end > 0; end -= 1) {
    const last = url.charAt(end - 1);
    if (last === ')' && unmatched > 0) unmatched -= 1;
    else if (!TRAILING_URL_PUNCTUATION.includes(last)) break;
  }
  return url.slice(0, end);
}

/** A URL written as plain text, without the * or _ that close bold or italic text around it. */
function cleanBareUrl(raw: string, before: string): string {
  const url = cleanUrl(raw);
  const emphasis = /(?:\*{2,}|_{2,})$/.exec(url)?.[0] ?? (/[*_]/.test(before) && url.endsWith(before) ? before : '');
  return emphasis ? cleanUrl(url.slice(0, -emphasis.length)) : url;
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

/** The code fence that a line opens. `column` is where it starts when it stands behind a list marker. */
function openingFence(line: string): (Fence & { column: number }) | null {
  const open = FENCE_RX.exec(line);
  if (!open) return null;
  const marker = open[2] ?? '';
  const info = line.slice(open[0].length);
  if (marker.startsWith('`') && info.includes('`')) return null;
  return { char: marker.charAt(0), length: marker.length, column: open[1] ? open[0].length - marker.length : 0 };
}

/**
 * True when a fence behind a list marker is closed. Without a closing fence the block ends with its
 * list item, and must not hide the text after it. The item is over when another fence opens, or when
 * a line after an empty line is no longer indented like the code.
 */
function isClosedInItem(lines: string[], from: number, fence: Fence, column: number): boolean {
  let codeIsIndented: boolean | undefined;
  let afterEmptyLine = false;
  for (let i = from; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (isClosingFence(line, fence)) return true;
    const next = openingFence(line);
    if (next && next.char === fence.char && next.length >= fence.length) return false;
    if (line.trim()) {
      const isIndented = line.replace(/\t/g, '    ').search(/\S/) >= column;
      codeIsIndented ??= isIndented;
      if (codeIsIndented && afterEmptyLine && !isIndented) return false;
    }
    afterEmptyLine = !line.trim();
  }
  return false;
}

/**
 * The text without the attributes of HTML tags, because `alt="..."` and `rel="noopener noreferrer"`
 * are not quotes. A link becomes a Markdown link. The URL of any other `href` or `cite` is kept.
 */
function withoutAttributes(text: string): string {
  // A tag does not go on after an empty line, and one without quotation marks does no harm.
  const isTag = (tag: string) => tag.includes('"') && !CITATION_ATTRIBUTE_RX.test(tag) && !/\n\s*\n/.test(tag);
  const urlOf = (tag: string) => TAG_URL_RX.exec(tag)?.slice(2).find(Boolean);
  return text
    .replace(TAG_RX, (tag) => (isTag(tag) && !urlOf(tag) ? '' : tag))
    .replace(TAG_LINK_RX, (link: string, tag: string, label: string) => {
      const url = urlOf(tag);
      return url && !/[()]/.test(url) && isTag(link) ? `[${label.replace(/\s+/g, ' ')}](${url})` : link;
    })
    .replace(TAG_RX, (tag: string, name: string) => (isTag(tag) ? `<${name} ${TAG_URL_RX.exec(tag)?.[1] ?? 'href'}=${urlOf(tag) ?? ''}>` : tag));
}

/** Link text as part of the sentence: nothing for a citation number. */
function linkLabelText(label: string): string {
  const number = label.replace(BRACKETED_LABEL_RX, '$1').trim();
  return CITATION_LABEL_RX.test(number) ? '' : label;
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
    // A URL in the text of a link is what the page shows, often cut short. It is not another source.
    return `\uE000${sources.length - 1}\uE001${text && text.replace(URL_RX_G, '')}\uE002`;
  };
  return segment
    .replace(IMAGE_RX, '')
    .replace(INLINE_LINK_RX, (link: string, text: string) => {
      const url = INLINE_LINK_URL_RX.exec(link)?.[1];
      return mark('inline', url && cleanUrl(url), linkLabelText(text));
    })
    .replace(REF_LINK_RX, (_m: string, text: string, label: string) => {
      // "[text][https://...]" is a common slip for "[text](https://...)".
      const target = resolveRef(refs, label) ?? (/^\s*https?:\/\/\S+\s*$/i.test(label) ? cleanUrl(label.trim()) : undefined);
      // "[1][2]" is two citations when both numbers are defined.
      const own = CITATION_LABEL_RX.test(text.trim()) ? resolveRef(refs, text) : undefined;
      return own ? mark('reference', own) + mark('reference', target) : mark('reference', target, linkLabelText(text));
    })
    .replace(REF_CALL_RX, (m: string, label: string) => {
      const url = resolveRef(refs, label);
      if (url === undefined) return label.startsWith('^') ? '' : m;
      return mark('reference', url, label.startsWith('^') ? '' : linkLabelText(label));
    })
    .replace(URL_RX_G, (raw: string, at: number, line: string) => {
      const url = cleanBareUrl(raw, line.charAt(at - 1));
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

function indexOfAny(text: string, characters: string, from: number): number {
  for (let i = from; i < text.length; i += 1) {
    if (characters.includes(text.charAt(i))) return i;
  }
  return -1;
}

/** Every "...", “...”, „...“ and «...» span, from left to right. Spans do not nest. */
function findQuoteSpans(text: string): QuoteSpan[] {
  const spans: QuoteSpan[] = [];
  const neverCloses = new Set<string>();
  for (let i = 0; i < text.length; i += 1) {
    const opening = text.charAt(i);
    const closing = CLOSING_QUOTES[opening];
    if (closing === undefined || neverCloses.has(opening)) continue;
    if (opening === '"' && isInchMark(text, i)) continue;
    const end = indexOfAny(text, closing, i + 1);
    if (end === -1) {
      neverCloses.add(opening);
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

/** The marks that lie inside a quote, each with its quote. Both lists are in text order. */
function marksInQuotes(marks: SourceMark[], quotes: QuoteSpan[]): Map<SourceMark, QuoteSpan> {
  const inside = new Map<SourceMark, QuoteSpan>();
  let q = 0;
  for (const mark of marks) {
    while (q < quotes.length && (quotes[q]?.end ?? 0) <= mark.start) q += 1;
    const quote = quotes[q];
    if (quote && quote.start < mark.start && mark.end < quote.end) inside.set(mark, quote);
  }
  return inside;
}

/**
 * The marks that can be the source of something. A named link on some words of a quote was copied
 * with the quote and says nothing about where the quote is from, so it only counts when there is
 * no other source. The same goes for a source that the text sets apart, as in "Unlike [the Post](url)".
 * A link on the whole quote, or a [1] inside the quotation marks, does count.
 */
function citingMarks(marked: string, sources: Source[]): SourceMark[] {
  const marks = findMarks(marked, sources);
  if (marks.length < 2) return marks;
  const inside = marksInQuotes(marks, findQuoteSpans(marked));
  const citing = marks.filter((mark) => {
    const quote = inside.get(mark);
    if (!quote) return !NOT_FROM_RX.test(marked.slice(Math.max(0, mark.start - NOT_FROM_LENGTH), mark.start));
    if (!cleanMarkedText(marked.slice(mark.start, mark.end))) return true;
    return !HAS_WORD_RX.test(marked.slice(quote.start + 1, mark.start) + marked.slice(mark.end, quote.end - 1));
  });
  return citing.length > 0 ? citing : marks;
}

function countUrls(marks: SourceMark[]): number {
  return new Set(marks.map((m) => m.url)).size;
}

/** The source of a text as a whole: an inline link, then a reference call, then a bare URL. */
function mainSourceUrl(marks: SourceMark[]): string {
  const first = (kind: Source['kind']) => marks.find((m) => m.kind === kind);
  return (first('inline') ?? first('reference') ?? first('bare'))?.url ?? '';
}

/**
 * True when the source after a quote introduces the next quote instead: `[A](url) says "...",
 * [B](url) says "..."`. Such a list starts with a source and ends with a quote, and the source is a
 * named link after a comma or a dash, with words after it.
 */
function opensNextClause(
  marked: string,
  quote: QuoteSpan,
  next: SourceMark,
  quotes: QuoteSpan[],
  marks: SourceMark[]
): boolean {
  const endOfLastQuote = quotes.at(-1)?.end ?? 0;
  return (
    quotes.length > 1 &&
    (marks[0]?.start ?? 0) < quote.start &&
    (marks.at(-1)?.start ?? 0) < endOfLastQuote &&
    cleanMarkedText(marked.slice(next.start, next.end)) !== '' &&
    /[,;:،؛–—-]\s*$/.test(marked.slice(quote.end, next.start)) &&
    /^\s*[:\p{L}«“"„]/u.test(marked.slice(next.end, next.end + 10))
  );
}

/** The index of the first mark that starts at `position` or behind it. The marks are in text order. */
function markIndexFrom(marks: SourceMark[], position: number): number {
  let low = 0;
  let high = marks.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((marks[middle]?.start ?? Infinity) < position) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The source of one quote in a text that cites several. */
function quoteSourceUrl(marked: string, quote: QuoteSpan, quotes: QuoteSpan[], marks: SourceMark[]): string {
  // Marks do not overlap, so only the ones next to the quotation marks need a look.
  const k = markIndexFrom(marks, quote.start);
  const before = marks[k - 1];
  if (before && before.end >= quote.end) return before.url;
  const inside = marks[k];
  if (inside && inside.end < quote.end) return inside.url;
  const after = marks[markIndexFrom(marks, quote.end)];

  CITED_NEXT_RX.lastIndex = quote.end;
  if (CITED_NEXT_RX.test(marked) && after && !opensNextClause(marked, quote, after, quotes, marks)) return after.url;
  FOUND_AT_RX.lastIndex = quote.end;
  if (FOUND_AT_RX.test(marked) && after) return after.url;
  if (quotes.length === 1) return mainSourceUrl(marks);

  const sourcesComeFirst = (marks[0]?.start ?? 0) < (quotes[0]?.start ?? 0);
  return (sourcesComeFirst ? (before ?? after) : (after ?? before))?.url ?? '';
}

function splitSentences(marked: string): string[] {
  const quotes = findQuoteSpans(marked);
  const marks = [...marked.matchAll(MARK_RX)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
  // Text that ends with a sentence and a named link has its links behind the sentences:
  // "One. [Guide](a) Two. [City](b)". Elsewhere a link after a full stop starts the next sentence.
  const last = marks.at(-1);
  const linksFollow =
    last !== undefined &&
    /^[.,;:)*_\s]*$/.test(marked.slice(last.end)) &&
    SENTENCE_THEN_CITATION_RX.test(marked.slice(Math.max(0, last.start - 20), last.start));
  // The first of them has a quote before it, if there are quotes. In `Intro. [Guide](a) says "..."` it has not.
  let isBehind = longQuotes(marked).length === 0;
  const sentences: string[] = [];
  let from = 0;
  let q = 0;
  let k = 0;
  for (const m of marked.matchAll(SENTENCE_END_RX)) {
    // Nor does a full stop inside link text, or after an abbreviation that no citation follows.
    while (k < marks.length && (marks[k]?.end ?? 0) <= m.index) k += 1;
    if ((marks[k]?.start ?? Infinity) < m.index) continue;
    let end = m.index + m[0].length;
    const around = () =>
      `${marked.slice(Math.max(from, m.index - ABBREVIATION_LENGTH), m.index)}\n${marked.slice(end, end + AFTER_ABBREVIATION_LENGTH)}`;
    if (/^\.\s*$/.test(m[0]) && ABBREVIATION_RX.test(around())) continue;
    const link = marks[k];
    const hasSource = (marks[k - 1]?.start ?? -1) >= from;
    if (linksFollow && link && link.start >= end && !hasSource && BEFORE_CITATION_RX.test(marked.slice(end, Math.min(link.start, end + 9)))) {
      isBehind ||= longQuotes(marked.slice(from, end)).length > 0;
      AFTER_CITATION_RX.lastIndex = link.end;
      if (isBehind && AFTER_CITATION_RX.test(marked)) end = AFTER_CITATION_RX.lastIndex;
    }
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
  if (countUrls(citingMarks(marked, sources)) < 2) return [marked];

  const parts: string[] = [];
  let pending = '';
  let previousIsOpen = false;
  for (const sentence of splitSentences(marked)) {
    const lastMark = citingMarks(sentence, sources).at(-1);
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

/** True when a definition goes on with a quote from the page it names: `[2] https://... — "..."`. */
function definitionHasQuote(definition: string, url: string): boolean {
  const rest = definition.slice(definition.indexOf(url) + url.length);
  return QUOTE_IN_DEFINITION_RX.test(rest) && longQuotes(rest).some((quote) => SENTENCE_WORD_RX.test(quote.text));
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

  const marks = citingMarks(part, sources);
  const quotes = longQuotes(part);
  if (quotes.length > 0) {
    const onlySource = countUrls(marks) > 1 ? undefined : mainSourceUrl(marks);
    const claims = new Map<string, ClaimInput>();
    for (const quote of quotes) {
      const url = onlySource ?? quoteSourceUrl(part, quote, quotes, marks);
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

/** The opening mark of a quote that starts in the text and does not end in it. */
function openQuote(text: string): string | undefined {
  const spans = findQuoteSpans(text);
  let s = 0;
  for (let i = 0; i < text.length; i += 1) {
    const span = spans[s];
    if (span && span.start === i) {
      i = span.end - 1;
      s += 1;
      continue;
    }
    const mark = text.charAt(i);
    if (CLOSING_QUOTES[mark] === undefined) continue;
    if (mark !== '"' || (!isInchMark(text, i) && /\S/.test(text.charAt(i + 1)))) return mark;
  }
  return undefined;
}

/** True when the line ends a quote that an earlier line opened, rather than opening one itself. */
function endsQuote(line: string, opening: string): boolean {
  const at = indexOfAny(line, CLOSING_QUOTES[opening] ?? '', 0);
  if (at <= 0) return false;
  if (opening === '"') {
    return /\S/.test(line.charAt(at - 1)) && !/[\p{L}\p{N}]/u.test(line.charAt(at + 1));
  }
  const next = line.indexOf(opening);
  return next === -1 || next > at;
}

/** True when a line that has a source also has a quote, a number or a risky word that the source is for. */
function makesOwnClaim(marked: string, riskyWords: string[]): boolean {
  if (ATTRIBUTION_RX.test(marked)) return false;
  if (longQuotes(marked).length > 0) return true;
  // The first word does not count: "First published in [The Herald](url)".
  const claim = marked.slice(0, Math.max(0, marked.indexOf('\uE000'))).replace(/^[*_]*\p{L}+/u, '');
  return SENTENCE_WORD_RX.test(claim) && claimsOfPart(claim, [], riskyWords).length > 0;
}

/** True when a line has a quote and no words around it. */
function isOnlyQuote(marked: string): boolean {
  const quotes = findQuoteSpans(marked);
  return quotes.length > 0 && !HAS_WORD_RX.test(marked.slice(0, quotes[0]?.start) + marked.slice(quotes.at(-1)?.end));
}

/**
 * True when the cited line `next` tells who said the quote on the line above it, although it has a number:
 * "Emmanuel Macron, 12 janvier 2020 ([Le Monde](url))". Below a line that is only a quote, any line
 * that is no full sentence does.
 */
function tellsWhoSaid(quoteLine: string, next: string): boolean {
  if (NEW_SENTENCE_RX.test(next)) return false;
  const onlyQuote = isOnlyQuote(quoteLine);
  if (longQuotes(next).length > 0) return onlyQuote && NAME_AND_TITLE_RX.test(next);
  const isNamed = NAME_FIRST_RX.test(next);
  const isSentence = FULL_STOP_RX.test(next);
  return onlyQuote ? isNamed || !isSentence : isNamed && !isSentence;
}

/** True when a line only names a source: "[1]", "**[Guide](url)**", "Source: https://...". */
function onlyNamesSource(marked: string, sources: Source[]): boolean {
  return sources.length > 0 && SOURCE_LABEL_RX.test(marked.replace(MARK_RX, ''));
}

/**
 * True when a segment that starts with a source ("[Guide](url)", then its quote) ends before `next`,
 * because the same begins again there: `next` names a source in the same way, and a quote follows it.
 */
function nextPairStarts(first: string, next: string, afterNext: string, refs: Map<string, string>): boolean {
  const nextSources: Source[] = [];
  const nextMarked = markSources(next, refs, nextSources);
  if (!onlyNamesSource(nextMarked, nextSources)) return false;
  const firstSources: Source[] = [];
  const firstMarked = markSources(first, refs, firstSources);
  if (!onlyNamesSource(firstMarked, firstSources)) return false;
  if (firstMarked.slice(0, firstMarked.indexOf('\uE000')) !== nextMarked.slice(0, nextMarked.indexOf('\uE000'))) return false;
  const quoteSources: Source[] = [];
  return longQuotes(markSources(afterNext, refs, quoteSources)).length > 0 && quoteSources.length === 0;
}

/**
 * True when `next` goes on with the sentence of `current`, or names the source of its claim, or has
 * the quote of the source that `current` names. `isFree` tells whether that source can belong to
 * what follows.
 */
function continuesLine(
  current: string,
  next: string,
  hardBreak: boolean,
  isFree: () => boolean,
  refs: Map<string, string>,
  riskyWords: string[]
): boolean {
  const sources: Source[] = [];
  const marked = markSources(current, refs, sources);
  const cited = sources.length > 0;
  const nextSources: Source[] = [];
  const nextMarked = markSources(next, refs, nextSources);

  if (onlyNamesSource(nextMarked, nextSources)) {
    // The line names a source. It belongs here when a claim is still waiting for one.
    const marks = findMarks(marked, sources);
    const inside = marksInQuotes(marks, findQuoteSpans(marked));
    const lastSource = marks.filter((mark) => !inside.has(mark)).at(-1);
    return claimsOfPart(marked.slice(lastSource?.end ?? 0), sources, riskyWords).length > 0;
  }
  const quoted = longQuotes(marked).length > 0;
  const nextQuoted = longQuotes(nextMarked).length > 0;
  const nextCited = nextSources.length > 0;
  // The source stands above its quote: "According to [the guide](url):", or a line with only the source.
  if (cited && !quoted && nextQuoted && !nextCited) {
    if (INTRODUCES_RX.test(marked.trimEnd()) || (onlyNamesSource(marked, sources) && isFree())) return true;
  }
  if (hardBreak || LINE_IS_COMPLETE_RX.test(marked.trimEnd())) return false;
  // Two lines that each have a source are one sentence only when just the first one has a quote:
  // "iPhone ..." is a line of its own.
  if (/^\p{Ll}/u.test(next) && !(cited && nextCited && (!quoted || nextQuoted))) return true;
  // Nothing else says that these two lines are one sentence, except a quote without a source next
  // to a source without a quote. A next line that makes a claim without a source stays apart, so
  // that the claim is reported.
  if (cited) return nextQuoted && !nextCited;
  if (!quoted) return false;
  if (!nextCited) return claimsOfPart(nextMarked, nextSources, riskyWords).length === 0;
  const endsWithQuote = ENDS_WITH_QUOTE_RX.test(marked.trimEnd());
  if (
    (endsWithQuote || NEW_SENTENCE_RX.test(nextMarked)) &&
    makesOwnClaim(nextMarked, riskyWords) &&
    !tellsWhoSaid(marked, nextMarked)
  ) {
    return false;
  }
  // "[Another story](url) covers the weather" is about its link, and says nothing about the quote.
  const link = endsWithQuote ? LINK_AND_WORDS_RX.exec(nextMarked) : null;
  return !link || REPORTS_RX.test(nextMarked.slice(link[0].length));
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
    // A source under a line that has none was left over from that line.
    const isFree = (): boolean => {
      const before = lines[i - 1];
      if (!before || before.kind === 'break') return true;
      const sources: Source[] = [];
      // The second of two sources in a row belongs to what the first one belongs to.
      if (onlyNamesSource(markSources(before.text, refs, sources), sources)) return false;
      if (first.kind === 'item' || INTRODUCES_RX.test(before.text)) return true;
      markSources(segments.at(-1) ?? '', refs, sources);
      return sources.length > 0;
    };

    while ((first.kind === 'text' || first.kind === 'item') && isContinuation(last + 1)) {
      let upTo = last;
      const opening = openQuote(segment);
      if (opening !== undefined) {
        const closing = CLOSING_QUOTES[opening] ?? '';
        let end = last + 1;
        while (isContinuation(end) && indexOfAny(lines[end]?.text ?? '', closing, 0) === -1) end += 1;
        if (isContinuation(end) && endsQuote(lines[end]?.text ?? '', opening)) upTo = end;
      }
      if (
        upTo === last &&
        !(last > i && isContinuation(last + 2) && nextPairStarts(first.text, lines[last + 1]?.text ?? '', lines[last + 2]?.text ?? '', refs)) &&
        continuesLine(segment, lines[last + 1]?.text ?? '', lines[last]?.hardBreak ?? false, isFree, refs, riskyWords)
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
 * more characters in "...", “...”, „...“ or «...» becomes its own claim; a segment without one becomes
 * a single claim when it has a URL, a number or a risky word.
 */
export function parseMarkdownClaims(text: string, riskyWords: string[] = DEFAULT_RISKY_WORDS): ClaimInput[] {
  const raw = String(text ?? '').replace(MARK_CHARS_RX, ' ');
  if (!raw.trim()) return [];

  const refs = new Map<string, string>();
  const body: string[] = [];
  let fence: Fence | null = null;
  let calls: Set<string> | undefined;

  const lines = raw.split(/\r\n?|\n/);
  for (const [index, line] of lines.entries()) {
    if (fence) {
      if (isClosingFence(line, fence)) fence = null;
      continue;
    }

    const open = openingFence(line);
    if (open && (open.column === 0 || isClosedInItem(lines, index + 1, open, open.column))) {
      fence = open;
      body.push('');
      continue;
    }

    const def = DEFINITION_RX.exec(line) ?? LOOSE_DEFINITION_RX.exec(line);
    if (def) {
      const label = normalizeLabel(def[1] ?? '');
      const definition = def[2] ?? '';
      const match = URL_RX.exec(definition);
      if (match) {
        const url = cleanUrl(match[0]);
        const urlIsFirst = /^\s*<?$/.test(definition.slice(0, match.index));
        // "[Update]: The city says "..." ([source](url))" is a sentence, unless the text cites [Update].
        if (!urlIsFirst && !/^\^|^\d+$/.test(label) && longQuotes(definition).length > 0) {
          calls ??= new Set([...raw.matchAll(REF_CALL_RX)].map((call) => normalizeLabel(call[1] ?? '')));
          if (!calls.has(label)) {
            body.push(line);
            continue;
          }
        }
        if (label && !refs.has(label)) refs.set(label, url);
        body.push('');
        if (urlIsFirst && definitionHasQuote(definition, url)) body.push(definition, '');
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

  const visible = withoutAttributes(body.join('\n')).split('\n');
  for (const segment of joinWrappedLines(visible, refs, riskyWords)) {
    if (segment.length < MIN_SEGMENT_LENGTH) continue;

    const sources: Source[] = [];
    const marked = markSources(segment, refs, sources);
    for (const part of splitBySource(marked, sources)) {
      claims.push(...claimsOfPart(part, sources, riskyWords));
    }
  }

  return claims;
}
