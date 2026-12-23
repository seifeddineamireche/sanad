import { NAMED_ENTITIES } from './entities.js';
import { stripMarkup } from './markup.js';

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
// also takes Arabic-Indic digits, because Arabic pages often number markers that way. A year on
// its own, as in "[2019] UKSC 41", is text.
const CITATION_MARKER_RX =
  /\[(?!(?:1[5-9]|20)\d\d\])(?:[0-9\u0660-\u0669\u06F0-\u06F9]+(?:\s*[,\u2013-]\s*[0-9\u0660-\u0669\u06F0-\u06F9]+)*|[a-z]|(?:note|nb)\s*\d+|[a-z][a-z ]{0,30} needed|بحاجة لمصدر)\]/gu;

// The capital that an editor changed at the start of a quote: "[T]he court held".
const EDITED_LETTER_RX = /(?<![\p{L}\p{N}])\[(\p{L}{1,2})\](?=\p{L})/gu;

// Tatweel, vowel signs and Quranic marks.
const ARABIC_MARKS_RX =
  /[\u0640\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E8\u06EA-\u06ED\u08D3-\u08E1\u08E3-\u08FF]/g;
// Hebrew points and accents, variation selectors and the keycap mark. Like Arabic vowel signs they
// can be left out of the same word. Marks of other scripts, such as Hindi vowels, make other words.
const OPTIONAL_MARKS_RX = /[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7\uFE00-\uFE0F\u20E3]/g;
const ARABIC_ALEF_RX = /[\u0622\u0623\u0625\u0671]/g;
const ARABIC_NUMERAL_RX = /[\u0660-\u0669\u06F0-\u06F9\u066A-\u066C]/g;

// Scripts that are written without spaces: a word there has no visible boundary.
const UNSPACED_LETTER =
  '(?=\\p{L})[\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Thai}\\p{scx=Lao}\\p{scx=Khmer}\\p{scx=Myanmar}]';
const UNSPACED_SCRIPT_RX = new RegExp(UNSPACED_LETTER, 'u');

// Groups of three digits, as in 1,200,000 or 1 200 000 or 1'200'000.
const DIGIT_GROUPS_RX = /(?<![\d.,]|\d[ '\u2019])\d{1,3}(?:([ ,'\u2019])\d{3}(?:\1\d{3})*)(?!\d)/g;
// The ">" marks of a quoted Markdown or plain text line, which are not "greater than".
const LINE_QUOTE_MARKS_RX = /^[ \t]*>[ \t>]*/gm;
const SUPERSCRIPT_RX = /(?<=\d)(?=[\u00B2\u00B3\u00B9\u2070\u2074-\u2079\u207B])/g;
const EXPONENT_MINUS_RX = /(?<=\d\^)[\u2212\u2013]/g;
// A minus sign belongs to the number after it when it does not join two words or numbers.
const MINUS_RX = /(?<=^|[\s([{<>=\u2264\u2265\u2260~:;,"'\u201C\u00AB/|])[\u2212\u2013-](?=[.,]?\d)/g;

const TOKEN_RX = new RegExp(
  [
    // One letter of a script without spaces.
    `${UNSPACED_LETTER}\\p{M}*`,
    // A word or a number. 3.5, 10^6 and -5 are one token.
    `(?:(?<![\\p{L}\\p{N}\\p{M}])-(?=[.,]?\\d))?(?:(?!${UNSPACED_LETTER})[\\p{L}\\p{N}]\\p{M}*|(?<=\\d)[.,^](?=\\d)|(?<=\\d\\^)-(?=\\d))+`,
    // Signs that change what a number says: 5%, $5, 5 €, < 5.
    '(?<=\\d ?)%',
    '\\p{Sc}(?= ?\\d)|(?<=\\d ?)(?!\\$)\\p{Sc}',
    '(?<![-=])[<>\\u2264\\u2265\\u2260](?= ?[-.]?\\d)'
  ].join('|'),
  'gu'
);

// Sorting one long run of combining marks takes quadratic time in normalize(), so a run is cut at 30
// marks, the limit of the Unicode stream-safe text format. The two halfwidth katakana voicing marks
// are letters that NFKC turns into combining marks.
const LONG_MARK_RUN_RX = /([\p{M}\uFF9E\uFF9F]{30})[\p{M}\uFF9E\uFF9F]+/gu;

function toNfkc(text: string): string {
  return text.replace(LONG_MARK_RUN_RX, '$1').normalize('NFKC');
}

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
 * removed, Arabic folded, then the words and numbers joined by single spaces. A number keeps its
 * sign, decimals and exponent, and the %, currency or comparison sign next to it is a token.
 */
export function normalizeForMatch(text: string, options: MatchOptions = {}): string {
  const prepared = toNfkc(String(text ?? '').replace(SUPERSCRIPT_RX, '^'))
    .toLowerCase()
    .replace(INVISIBLE_RX, '')
    .replace(OPTIONAL_MARKS_RX, '')
    .replace(EDITED_LETTER_RX, '$1')
    .replace(CITATION_MARKER_RX, ' ');
  const tokens = foldArabic(prepared, options.exactArabic ?? false)
    .replace(LINE_QUOTE_MARKS_RX, ' ')
    .replace(DIGIT_GROUPS_RX, (digits) => digits.replace(/\D/g, ''))
    .replace(EXPONENT_MINUS_RX, '-')
    .replace(MINUS_RX, '-')
    .match(TOKEN_RX);
  return (tokens ?? []).join(' ');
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

// A run of Markdown emphasis or code marks, with the characters around it.
const EMPHASIS_RUN_RX = /(?<=(.?))[*_`]+(?=(.?))/gsu;

/**
 * A text or a banned phrase with everything folded that does not change what a reader sees: letter
 * case, line breaks, curly quotes, invisible characters, Arabic marks and letter forms. Unlike
 * normalizeForMatch it keeps punctuation, so that "C++" is not "C". With `markdown` the emphasis
 * marks at the edges of words are removed too, which is for the text and not for the phrase.
 */
export function foldPhrase(text: string, markdown = false): string {
  let folded = toNfkc(String(text ?? '')).toLowerCase().replace(INVISIBLE_RX, '');
  if (markdown) {
    folded = folded
      .replace(LINE_QUOTE_MARKS_RX, ' ')
      .replace(EMPHASIS_RUN_RX, (run: string, before: string, after: string) =>
        /[\p{L}\p{N}]/u.test(before) && /[\p{L}\p{N}]/u.test(after) ? run : ''
      );
  }
  return foldArabic(folded, false)
    .replace(/[\u2018\u2019\u201B\u02BC]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u00AB\u00BB]/g, '"')
    .replace(/[\u2010\u2011]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeSpaces(input: string): string {
  return toNfkc(String(input || ''))
    .replace(/\s+/g, ' ')
    .trim();
}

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
 * and footnote markers, turns block elements into line breaks and decodes entities.
 */
export function htmlToPlainText(html: string): string {
  return (
    stripMarkup(String(html || ''))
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

// A number may have a unit attached, as in $50bn, 5kg or 40x. These are not figures: ordinals (1st,
// 20th, 12ème), names such as 3D, 5G, 4K and 2FA, and digits inside a word or a code (1Password, 3f2a9).
const NUMBER_RX =
  /(?<![a-zA-Z0-9.])(?!(?<!\p{Sc} ?)\d(?:D|G|K|FA)(?![\p{L}\p{N}]))\d+(?:\.\d+)?%?(?!\d|(?:st|nd|rd|th|e|er|re|ère|eme|ème)(?!\p{L})|[a-zA-Z]+\d|(?!(?:m|b|tr)illion)[a-zA-Z]{5})/gu;

export function extractNumbers(text: string): string[] {
  const cleaned = mapArabicNumerals(String(text || '')).replace(/(\d),(?=\d{3}\b)/g, '$1');
  const matches = cleaned.match(NUMBER_RX) ?? [];
  return [...new Set(matches)];
}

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
    .filter((t) => (t.length >= 3 || UNSPACED_SCRIPT_RX.test(t)) && !STOPWORDS.has(t));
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
