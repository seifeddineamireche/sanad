import { NAMED_ENTITIES } from './entities.js';

export const DEFAULT_RISKY_WORDS = [
  'only',
  'never',
  'forever',
  'first',
  'last',
  'zero',
  'impossible',
  'banned',
  'outlawed',
  'record',
  'fastest',
  'guaranteed',
  'proven',
  'always',
  '100%',
  'الوحيد',
  'الوحيدة',
  'أول',
  'أولى',
  'أسرع',
  'أبداً',
  'مستحيل',
  'مضمون'
];

// Soft hyphen, Arabic letter mark, zero-width characters, bidi marks and BOM. They are
// invisible on the page, so a quote copied from it usually does not carry them.
const INVISIBLE_RX = /[\u00AD\u061C\u200B-\u200F\u2060\uFEFF]/g;

// Citation markers such as [12], [12, 13], [a], [note 3], [citation needed]. The digit class
// also takes Arabic-Indic digits, because Arabic pages often number markers that way.
const CITATION_MARKER_RX =
  /\[(?:[0-9\u0660-\u0669\u06F0-\u06F9]+(?:\s*[,\u2013-]\s*[0-9\u0660-\u0669\u06F0-\u06F9]+)*|[a-z]|(?:note|nb)\s*\d+|[a-z][a-z ]{0,30} needed|بحاجة لمصدر)\]/gu;

const ARABIC_MARKS_RX = /[\u0640\u064B-\u065F\u0670]/g;
const ARABIC_ALEF_RX = /[\u0622\u0623\u0625\u0671]/g;
const ARABIC_NUMERAL_RX = /[\u0660-\u0669\u06F0-\u06F9\u066A-\u066C]/g;
const TOKEN_SPLIT_RX = /[^\p{L}\p{N}]+/u;

/** Maps Arabic-Indic and Extended Arabic-Indic digits to 0-9, and the Arabic percent, decimal and thousands signs to % . , */
function mapArabicNumerals(text: string): string {
  return text.replace(ARABIC_NUMERAL_RX, (ch) => {
    const code = ch.charCodeAt(0);
    if (code >= 0x06f0) return String(code - 0x06f0);
    if (code <= 0x0669) return String(code - 0x0660);
    if (code === 0x066a) return '%';
    return code === 0x066b ? '.' : ',';
  });
}

export interface MatchOptions {
  /** Keep ى apart from ي, and ة apart from ه. Default false: each pair counts as one letter. */
  exactArabic?: boolean;
}

function foldArabic(text: string, exact: boolean): string {
  const folded = text.replace(ARABIC_MARKS_RX, '').replace(ARABIC_ALEF_RX, '\u0627');
  return mapArabicNumerals(
    exact ? folded : folded.replace(/\u0649/g, '\u064A').replace(/\u0629/g, '\u0647')
  );
}

/**
 * The form used for matching a quote against a page: NFKC, lowercase, citation markers
 * removed, Arabic folded, then the letter and number tokens joined by single spaces.
 */
export function normalizeForMatch(text: string, options: MatchOptions = {}): string {
  const prepared = String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(INVISIBLE_RX, '')
    .replace(CITATION_MARKER_RX, ' ');
  return foldArabic(prepared, options.exactArabic ?? false)
    .split(TOKEN_SPLIT_RX)
    .filter((token) => token.length > 0)
    .join(' ');
}

/**
 * True when the normalized quote appears in the normalized page as whole tokens.
 * Both arguments must already be outputs of normalizeForMatch.
 */
export function containsQuote(normalizedPage: string, normalizedQuote: string): boolean {
  if (!normalizedQuote) return false;
  return ` ${normalizedPage} `.includes(` ${normalizedQuote} `);
}

// "...", "…", ". . .", and the same in square or round brackets.
const OMISSION_RX = /\[\s*(?:\.{3,}|…|\. \. \.)\s*\]|\(\s*(?:\.{3,}|…|\. \. \.)\s*\)|\.{3,}|…|\. \. \./g;

/** The parts of a quote around its omission marks, without empty ones. */
export function splitAtOmissions(quote: string): string[] {
  return String(quote ?? '')
    .split(OMISSION_RX)
    .filter((part) => /[\p{L}\p{N}]/u.test(part));
}

/**
 * True when every part appears in the page as whole tokens, in the given order, with at most
 * `maxGap` characters between the end of one part and the start of the next.
 * All arguments must already be outputs of normalizeForMatch.
 */
export function containsQuoteParts(normalizedPage: string, normalizedParts: string[], maxGap: number): boolean {
  if (normalizedParts.length === 0 || normalizedParts.some((part) => !part)) return false;
  const page = ` ${normalizedPage} `;

  // Ends of the places where the parts so far were found in order, in ascending order.
  let ends: number[] | undefined;
  for (const part of normalizedParts) {
    const found: number[] = [];
    let e = 0;
    for (let at = page.indexOf(` ${part} `); at !== -1; at = page.indexOf(` ${part} `, at + 1)) {
      if (ends) {
        // The nearest earlier end leaves the smallest gap.
        while (e + 1 < ends.length && (ends[e + 1] as number) <= at) e += 1;
        const gap = at - (ends[e] ?? Infinity);
        if (!(gap >= 0 && gap <= maxGap)) continue;
      }
      found.push(at + part.length + 1);
    }
    if (found.length === 0) return false;
    ends = found;
  }
  return true;
}

export function normalizeSpaces(input: string): string {
  return String(input || '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim();
}

const COMMENT_RX = /<!--[\s\S]*?-->/g;
const DROPPED_ELEMENT_RX = /<(script|style|noscript|template|svg)\b[^>]*?(?:\/>|>[\s\S]*?<\/\1\s*>)/gi;
const HEAD_RX = /<head\b[^>]*>[\s\S]*?<\/head\s*>/gi;
const REFERENCE_SUP_RX =
  /<sup\b[^>]*\bclass\s*=\s*["']?(?:[^"'>]*\s)?reference(?=[\s"'>])[^>]*>[\s\S]*?<\/sup\s*>/gi;
const BLOCK_TAG_RX =
  /<\/?(?:address|article|aside|blockquote|br|caption|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tbody|td|tfoot|th|thead|tr|ul)\b[^>]*>/gi;
const TAG_RX = /<[a-zA-Z!?/][^>]*>/g;
const ENTITY_RX = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,31}));/g;

// What &#128; to &#159; mean: browsers read these numbers as windows-1252, so &#156; is "œ".
const C1_AS_WINDOWS_1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F\u0090‘’“”•–—˜™š›œ\u009DžŸ';

function decodeEntity(
  match: string,
  decimal: string | undefined,
  hex: string | undefined,
  name: string | undefined
): string {
  if (name !== undefined) {
    return NAMED_ENTITIES.get(name) ?? NAMED_ENTITIES.get(name.toLowerCase()) ?? match;
  }
  const code = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex ?? '', 16);
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
    return '\uFFFD';
  }
  if (code >= 0x80 && code <= 0x9f) return C1_AS_WINDOWS_1252.charAt(code - 0x80);
  return String.fromCodePoint(code);
}

/**
 * Readable text of an HTML page. Drops the head, comments, scripts, styles, templates, SVG
 * and Wikipedia citation markers, turns block elements into line breaks and decodes entities.
 */
export function htmlToPlainText(html: string): string {
  return (
    String(html || '')
      .replace(COMMENT_RX, ' ')
      .replace(DROPPED_ELEMENT_RX, ' ')
      .replace(HEAD_RX, ' ')
      .replace(REFERENCE_SUP_RX, '')
      .replace(BLOCK_TAG_RX, '\n')
      .replace(TAG_RX, '')
      // Entities are decoded in one pass after the tags are gone, so "&amp;lt;" stays "&lt;"
      // and a decoded "<" is never read as markup.
      .replace(ENTITY_RX, decodeEntity)
      .replace(/\r\n?/g, '\n')
      .replace(/[^\S\n]+/g, ' ')
      .replace(/ ?\n\s*/g, '\n')
      .trim()
  );
}

export function extractDomain(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function extractNumbers(text: string): string[] {
  const cleaned = mapArabicNumerals(String(text || '')).replace(/(\d),(?=\d{3}\b)/g, '$1');
  const matches = cleaned.match(/(?<![a-zA-Z0-9.])\d+(?:\.\d+)?%?(?![a-zA-Z0-9])/g) ?? [];
  return [...new Set(matches)];
}

// Scripts that are written without spaces: a word there has no visible boundary.
const UNSPACED_SCRIPT_RX =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
// Arabic writes "and", "the", "for" and the possessive endings as part of the word, so "أول" also
// has to be found in "الأول", "وأول" and "أولها", but not in "الأولاد" (the children).
const ARABIC_PREFIX = '[\u0648\u0641]?(?:[\u0628\u0643\u0644]?\u0627\u0644|\u0644\u0644|[\u0628\u0643\u0644])?';
const ARABIC_SUFFIX = '(?:\u0629|\u0647|\u0647\u0627|\u0647\u0645|\u0647\u0646|\u0647\u0645\u0627|\u064A\u0646|\u0648\u0646|\u0627\u062A|\u0627\u0646)?';

function riskyWordPattern(word: string): RegExp {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (/^[a-z0-9%\s]+$/.test(word)) {
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`);
  }
  if (UNSPACED_SCRIPT_RX.test(word)) return new RegExp(escaped, 'u');
  const inner = /\p{Script=Arabic}/u.test(word) ? `${ARABIC_PREFIX}${escaped}${ARABIC_SUFFIX}` : escaped;
  return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${inner}(?![\\p{L}\\p{M}\\p{N}])`, 'u');
}

/**
 * The risky words that occur in the text as whole words. Arabic diacritics and tatweel are ignored,
 * and an Arabic word is also found with attached prefixes such as "ال" and "و" and with endings.
 */
export function extractRiskyWords(text: string, riskyWords: string[] = DEFAULT_RISKY_WORDS): string[] {
  const plain = (value: string) => value.toLowerCase().replace(ARABIC_MARKS_RX, '');
  const haystack = plain(String(text || ''));
  return riskyWords.filter((word) => {
    const needle = plain(word).trim();
    return needle.length > 0 && riskyWordPattern(needle).test(haystack);
  });
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'was', 'were', 'are', 'has', 'have',
  'had', 'not', 'but', 'into', 'over', 'after', 'before', 'about', 'their', 'they', 'its'
]);

function snippetTokens(text: string): string[] {
  return normalizeForMatch(text)
    .split(' ')
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
}

/**
 * When a quote is not on a page word for word, returns the page sentence that shares the
 * most words with it, so a reviewer can see what the page says instead.
 */
export function findClosestSnippet(pagePlainText: string, quote: string): string | undefined {
  const quoteTokens = new Set(snippetTokens(quote));
  if (quoteTokens.size === 0) return undefined;

  const sentences = String(pagePlainText || '')
    .split(/(?<=[.!?؟\n])\s+/)
    .map((s) => normalizeSpaces(s))
    .filter((s) => s.length >= 20 && s.length <= 500);

  let bestScore = 0;
  let bestOverlap = 0;
  let bestSentence: string | undefined;

  for (const sentence of sentences) {
    const words = snippetTokens(sentence);
    if (words.length === 0) continue;

    let overlap = 0;
    const seen = new Set<string>();
    for (const w of words) {
      if (quoteTokens.has(w) && !seen.has(w)) {
        overlap += 1;
        seen.add(w);
      }
    }
    const score = overlap / Math.max(quoteTokens.size, 1);
    if (score > bestScore || (score === bestScore && overlap > bestOverlap)) {
      bestScore = score;
      bestOverlap = overlap;
      bestSentence = sentence;
    }
  }

  return bestOverlap >= 1 && bestScore >= 0.12 ? bestSentence?.slice(0, 260) : undefined;
}
