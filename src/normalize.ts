import { decodeEntities } from './entities.js';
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
const MARKER_NUMBERS =
  '(?!(?:1[5-9]|20)\\d\\d\\])[0-9\\u0660-\\u0669\\u06F0-\\u06F9]+(?:\\s*[,\\u2013-]\\s*[0-9\\u0660-\\u0669\\u06F0-\\u06F9]+)*';
const CITATION_MARKER_RX = new RegExp(
  `\\[(?:${MARKER_NUMBERS}|[a-z]|(?:note|nb)\\s*\\d+|[a-z][a-z ]{0,30} needed|بحاجة لمصدر)\\]`,
  'gu'
);
// A number in brackets that stands apart, as in "killed [20] people". It can be a citation marker or
// a figure that an editor put in. A marker right after a word or a sentence, as in "1889[12]", is not.
const BRACKETED_FIGURE = `(?<![\\p{L}\\p{N}\\p{M}.,;:!?\\u061F\\u060C\\u061B\\u3002\\u2026)\\]}\\u2019\\u201D\\u00BB%*_])\\[${MARKER_NUMBERS}\\]`;
const BRACKETED_FIGURE_RX = new RegExp(BRACKETED_FIGURE, 'u');
// Every citation marker but those.
const SURE_MARKER_RX = new RegExp(`(?!${BRACKETED_FIGURE})${CITATION_MARKER_RX.source}`, 'gu');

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

// \u2122 and \u2120, which NFKC would join to the word as letters, and the same typed after a small letter,
// as in LegoTM. TM also counts after three capitals: BOTOXTM, but not LSTM or 5ATM.
const TRADEMARK_RX = /[\u2120\u2122]|(?:(?<=\p{Ll})[TS]M|(?<=\p{Lu}{3})TM)(?![\p{L}\p{N}])/gu;
// The letters that Ukrainian, Uzbek and Hawaiian use as an apostrophe.
const APOSTROPHE_LETTER_RX = /[\u02BB\u02BC]/g;
// A stress mark on a Cyrillic vowel, as in the first sentence of a Wikipedia article. The letters
// \u0453, \u045C, \u0450 and \u045D are one character after NFKC and stay.
const STRESS_MARK_RX = /(?<=\p{Script=Cyrillic})[\u0300\u0301]/gu;
// The zeros of other scripts with digits of their own: Devanagari, Bengali, Gurmukhi, Gujarati, Odia,
// Tamil, Telugu, Kannada, Malayalam, Thai, Lao, Tibetan, Burmese and Khmer. 1 to 9 follow the zero.
const OTHER_DIGITS = new Map(
  [...'\u0966\u09E6\u0A66\u0AE6\u0B66\u0BE6\u0C66\u0CE6\u0D66\u0E50\u0ED0\u0F20\u1040\u17E0'].flatMap((zero) =>
    Array.from({ length: 10 }, (_, i): [string, string] => [String.fromCharCode(zero.charCodeAt(0) + i), String(i)])
  )
);
const OTHER_DIGIT_RX = /(?![0-9])\p{Nd}/gu;
// A raised point between two numbers is a decimal point, as medical journals print it: 1\u00B75. It is
// not one in 1\u00B72\u00B73 and in 5\u00B710^6.
const RAISED_POINT_RX = /(?<=(?<![\d.\u00B7])\d{1,3})\u00B7(?!10\^)(?=\d+(?!\d|[.\u00B7]\d))/g;
// An Arabic comma inside one number: 1\u060C200 or 1\u060C5, and not 1\u060C2\u060C3.
const ARABIC_COMMA_NUMBER_RX = /(?<!\d|\d\u060C)\d{1,3}(?:(?:\u060C\d{3})+|\u060C\d{1,2})(?!\d|\u060C\d)/g;

// Scripts that are written without spaces: a word there has no visible boundary.
const UNSPACED_LETTER =
  '(?=\\p{L})[\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Thai}\\p{scx=Lao}\\p{scx=Khmer}\\p{scx=Myanmar}]';
const UNSPACED_SCRIPT_RX = new RegExp(UNSPACED_LETTER, 'u');

// Groups of three digits with a sign that is only used for that, as in 1,200,000 or 1'200'000.
const DIGIT_GROUPS_RX = /(?<![\d.,]|\d['\u2019])\d{1,3}(?:([,'\u2019])\d{3}(?:\1\d{3})*)(?!\d)/g;
// The same with a no-break, figure or thin space, which is how a number is typeset.
const DIGIT = '[0-9\\u0660-\\u0669\\u06F0-\\u06F9]';
const NUMBER_SPACE = '[\\u00A0\\u2007\\u2009\\u202F]';
const TYPESET_GROUPS_RX = new RegExp(
  `(?<!${DIGIT}|[.,\\u066B\\u066C]|${DIGIT}\\s)${DIGIT}{1,3}(?:${NUMBER_SPACE}${DIGIT}{3})+(?!${DIGIT})`,
  'gu'
);
// The same with an ordinary space. "3 200 people" can be one number, but in "On May 3 200 people
// came" it is two, so this one is kept apart from 3200.
const SPACED_GROUPS_RX = /(?<![\d.,]|(?<!\d)\d{1,3} )\d{1,3}(?: \d{3})+(?!\d)/g;
/** Stands between the groups of a number that was written with ordinary spaces: 3_200. */
const SPACED_GROUP_MARK = '_';

// The ">" marks of a quoted Markdown or plain text line, which are not "greater than".
const LINE_QUOTE_MARKS_RX = /^[ \t]*>[ \t>]*/gm;
const SUPERSCRIPT_RX = /(?<=\p{Nd})(?=[\u00B2\u00B3\u00B9\u2070\u2074-\u2079\u207B])/gu;
// ".5" is 0.5 and not 5.
const LEADING_POINT_RX = /(?<=^|[\s\u2212\u00B1\p{Sc}([{<>=\u2264\u2265\u2260~"'\u201C\u00AB*])\.(?=\d)/gu;

// The fractions that also exist as one character, so that \u00BD and 1/2 are the same. Other numbers
// around a slash, as in 24/7, 9/11, 3/5/2019 or ERK1/2, are two words.
const FRACTION_RX = new RegExp(
  `(?<!(?!${UNSPACED_LETTER})[\\p{L}\\p{N}]|\\d[.,]|/\\s?)` +
    '(?:1\\s?/\\s?(?:[2-9]|10)|2\\s?/\\s?[35]|3\\s?/\\s?[458]|4\\s?/\\s?5|5\\s?/\\s?[68]|7\\s?/\\s?8)(?!\\d|[.,]\\d|\\s?/)',
  'gu'
);
/** Stands between the two numbers of a fraction: 1/2. */
const FRACTION_MARK = '\u2044';
// 2\u00BD is 2 and 1/2, and not 21/2.
const VULGAR_FRACTION_RX = /(?<=\p{Nd})(?=[\u00BC-\u00BE\u2150-\u215F\u2189])/gu;

// Characters that are typed for a minus sign: hyphens, figure dash, en dash and the real one.
const DASH = '[\\u002D\\u2010\\u2012\\u2013\\u2212]';
// A currency sign in front of a number, also with letters: $, US$, R$.
const CURRENCY = '(?:\\p{L}{0,3}\\p{Sc} ?)?';
const CLOSING = '[*`\'"\\u2019\\u201D\\u00BB]*';
// What a dash joins to the number after it, as in 3-5, covid-19, 5%-10%, (a)-5, --5 or 5€-10€.
const JOINED = `(?<![\\p{L}\\p{N}\\p{M}%\\u2030\\u00B0)\\]}.\\u002D\\u2010\\u2012\\u2013]${CLOSING}${DASH})(?<!\\d ?(?!\\$)\\p{Sc}${CLOSING}${DASH})`;
// "10 \u2212 4" and "n \u2212 1" subtract. After a word, as in "reached \u2212 4", it is a sign.
const SUBTRACTS = `(?<!(?:[\\p{N}%\\u2030\\u00B0)\\]}]|\\d ?(?!\\$)\\p{Sc}|(?<![\\p{L}\\p{N}\\p{M}])[b-z])${CLOSING}\\s*\\u2212)`;
const SIGN_RX = new RegExp(
  [
    `(\\u00B1|\\+\\/ ?${DASH}|(?<!\\p{L})\\+${DASH}) ?(${CURRENCY})(?=[.,]?\\d)`,
    `(${DASH}${JOINED}|\\u2212${JOINED}${SUBTRACTS} )(${CURRENCY})(?=[.,]?\\d)`,
    `${DASH}(?=${CURRENCY}[.,]?\\d)`
  ].join('|'),
  'gu'
);

// A line that starts with "> 65", which can also be "greater than", as in a table cell.
const COMPARED_LINE_RX = new RegExp(`^\\s*> ?${CURRENCY}[\\u002D\\u2212\\u00B1]?[.,]?\\d`, 'u');
// Turkish writes the percent sign first: %50, or % 50. It belongs to the number after it, unless there
// is a number before it, as in "5 % 50", or the number has a sign of its own, as in "ABV % 4.8%".
const PERCENT_FIRST_RX =
  /(?<![\p{L}\p{N}%])(?:%|(?<!\d )% )([\u2212\u00B1]?\d(?:[\d.,_]*\d)?)(?![.,_\u2044]*\d|(?:;\d[\d.,_]*)? ?%(?!\d))/gu;
// The end of a word or a number, also with Markdown or LaTeX marks after it.
const WORD_END = '[\\p{L}\\p{N}\\p{M}][*`$]*';
// The "+" of BB+, HER2+, C++ or 100+, also with a space before it, because pages write CD4<sup>+</sup>
// in both ways. Not the one before a number (+5, n+1, 2+1/2), at the start of a word (+foo) or in "+/-".
const PLUS =
  `(?=\\+)(?:(?<=${WORD_END})(?!\\+[\\p{Sc}.]?\\d)|(?<=${WORD_END}\\s+)(?!\\++(?:\\p{L}|\\s*(?:[\\p{Sc}.]\\s*)?\\d)))` +
  `\\++(?!\\+|\\/ ?${DASH})`;

const TOKEN_RX = new RegExp(
  [
    // One letter of a script without spaces.
    `${UNSPACED_LETTER}\\p{M}*`,
    // A word or a number. 3.5, 10^6, -5 and \u00B15 are one token.
    `(?:[\\u2212\\u00B1](?=\\d))?(?:(?!${UNSPACED_LETTER})[\\p{L}\\p{N}]\\p{M}*|(?<=\\d)[.,${SPACED_GROUP_MARK}${FRACTION_MARK}](?=\\d)|(?<=\\d)\\^(?=\\u2212?\\d)|(?<=\\d\\^)\\u2212(?=\\d))+`,
    // Signs that change what a number says: 5%, $5, 5 €, < 5.
    '(?<=\\d ?)%',
    '\\p{Sc}(?= ?[\\u2212\\u00B1]?\\d)|(?<=\\d ?)(?!\\$)\\p{Sc}',
    `(?<![-=])[<>\\u2264\\u2265\\u2260](?= ?${CURRENCY}[\\u2212\\u00B1]?\\d)`,
    PLUS
  ].join('|'),
  'gu'
);
// Abstracts on PubMed write CD4(+) for CD4 with a raised plus.
const BRACKETED_PLUS_RX = /(?<=[\p{L}\p{N}])\(\+\)/gu;

// Sorting one long run of combining marks takes quadratic time in normalize(), so a run is cut at 30
// marks, the limit of the Unicode stream-safe text format. The two halfwidth katakana voicing marks
// are letters that NFKC turns into combining marks.
const LONG_MARK_RUN_RX = /([\p{M}\uFF9E\uFF9F]{30})[\p{M}\uFF9E\uFF9F]+/gu;

function toNfkc(text: string): string {
  return text.replace(LONG_MARK_RUN_RX, '$1').replace(VULGAR_FRACTION_RX, ' ').normalize('NFKC');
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
  /**
   * Keep a number in brackets that stands apart, as in "killed [20] people". Default false: it is
   * removed like a citation marker. Use it on both texts when the quote has such a number.
   */
  bracketedFigures?: boolean;
}

/** True when the text has a number in brackets that stands apart, as in "killed [20] people". */
export function hasBracketedFigure(text: string): boolean {
  return BRACKETED_FIGURE_RX.test(String(text ?? ''));
}

/**
 * Marks the signs of numbers with one character each, U+2212 or U+00B1, and puts them behind the
 * currency sign, so that -$5 and $-5 are the same. A dash that joins two things becomes ";".
 */
function markSigns(text: string): string {
  return text.replace(
    SIGN_RX,
    (_match: string, plusMinus?: string, before?: string, minus?: string, currency?: string) => {
      if (plusMinus !== undefined) return `${before ?? ''}\u00B1`;
      return minus !== undefined ? `${currency ?? ''}\u2212` : ';';
    }
  );
}

/**
 * Removes the ">" marks of quoted lines. When all lines next to each other that start with ">" go on
 * with a number, as in "> 65 years", the mark is "greater than" and stays.
 */
function dropLineQuoteMarks(text: string): string {
  const lines = text.split('\n');
  for (let at = 0, end = 0; at < lines.length; at = end + 1) {
    end = at;
    while (/^\s*>/.test(lines[end] ?? '')) end += 1;
    if (lines.slice(at, end).every((line) => COMPARED_LINE_RX.test(line))) continue;
    for (let i = at; i < end; i += 1) lines[i] = (lines[i] ?? '').replace(LINE_QUOTE_MARKS_RX, ' ');
  }
  return lines.join('\n');
}

function foldArabic(text: string, exact: boolean): string {
  const folded = text.replace(ARABIC_MARKS_RX, '').replace(ARABIC_ALEF_RX, '\u0627');
  return mapArabicNumerals(
    exact ? folded : folded.replace(/\u0649/g, '\u064A').replace(/\u0629/g, '\u0647')
  );
}

/** Writes the digits of every script as 0-9 and the signs inside a number as "." and ",". */
function foldNumbers(text: string): string {
  return text
    .replace(OTHER_DIGIT_RX, (digit) => OTHER_DIGITS.get(digit) ?? digit)
    .replace(RAISED_POINT_RX, '.')
    .replace(ARABIC_COMMA_NUMBER_RX, (number) => number.replace(/\u060C/g, ','));
}

/**
 * The form used for matching a quote against a page: NFKC, lowercase, citation markers
 * removed, Arabic folded, then the words and numbers joined by single spaces. A number keeps its
 * sign, decimals and exponent, and the %, currency or comparison sign next to it is a token.
 * A number that is grouped with ordinary spaces is written with "_": "3 200" is 3_200, because it
 * can also be two numbers.
 */
export function normalizeForMatch(text: string, options: MatchOptions = {}): string {
  const typeset = String(text ?? '')
    .replace(TYPESET_GROUPS_RX, (digits) => digits.replace(/\s/g, ''))
    .replace(VULGAR_FRACTION_RX, SPACED_GROUP_MARK);
  const prepared = toNfkc(typeset.replace(SUPERSCRIPT_RX, '^').replace(TRADEMARK_RX, ' '))
    .toLowerCase()
    // The small form of the Turkish \u0130 is an i with a second dot.
    .replace(/i\u0307/g, 'i')
    .replace(STRESS_MARK_RX, '')
    .replace(APOSTROPHE_LETTER_RX, "'")
    .replace(INVISIBLE_RX, '')
    .replace(OPTIONAL_MARKS_RX, '')
    // LaTeX and Markdown write 5\% and \$5.
    .replace(/\\(?=[%$])/g, '')
    .replace(EDITED_LETTER_RX, '$1')
    .replace(options.bracketedFigures ? SURE_MARKER_RX : CITATION_MARKER_RX, ' ');
  const folded = foldNumbers(foldArabic(prepared, options.exactArabic ?? false));
  const lines = dropLineQuoteMarks(folded.replace(/>=/g, '\u2265').replace(/<=/g, '\u2264'));
  const tokens = markSigns(lines)
    .replace(BRACKETED_PLUS_RX, '+')
    .replace(LEADING_POINT_RX, '0.')
    .replace(DIGIT_GROUPS_RX, (digits) => digits.replace(/\D/g, ''))
    .replace(/(?<!\d)_|_(?!\d+\u2044)/g, ' ')
    .replace(SPACED_GROUPS_RX, (digits) => digits.replace(/ /g, SPACED_GROUP_MARK))
    .replace(/[\u2044\u2215]/g, '/')
    .replace(FRACTION_RX, (fraction) => fraction.replace(/\s?\/\s?/, FRACTION_MARK))
    .replace(PERCENT_FIRST_RX, '$1%')
    .match(TOKEN_RX);
  return (tokens ?? []).join(' ').replace(/\u2212/g, '-').replaceAll(FRACTION_MARK, '/');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Calls `visit` with each place of a text in a page, in ascending order, until it returns true. This is
 * the algorithm of Knuth, Morris and Pratt, because indexOf can take minutes when the text and the page
 * repeat themselves.
 */
function visitPlaces(page: string, text: string, visit: (at: number) => boolean): boolean {
  // How much of the start of the text is also at the end of its first i characters.
  const borders = new Int32Array(text.length + 1).fill(-1, 0, 1);
  const step = (matched: number, code: number): number => {
    let length = matched;
    while (length >= 0 && text.charCodeAt(length) !== code) length = borders[length] as number;
    return length + 1;
  };
  for (let i = 0; i < text.length; i += 1) borders[i + 1] = step(borders[i] as number, text.charCodeAt(i));

  // The first characters are found with indexOf, which is faster on ordinary pages.
  const opening = text.slice(0, 32);
  for (let i = 0, matched = 0; i < page.length; i += 1) {
    if (matched === 0) {
      i = page.indexOf(opening, i);
      if (i === -1) return false;
    }
    matched = step(matched, page.charCodeAt(i));
    if (matched < text.length) continue;
    if (visit(i + 1 - matched)) return true;
    matched = borders[matched] as number;
  }
  return false;
}

/**
 * The page with 3200 written as 3_200 when the quote has "3 200", so that this is also found where the
 * page has 3200. A quote with 3200 is not found where the page has "3 200", which can be two numbers.
 */
function spacedLike(page: string, quotes: string[]): string {
  const spaced = new Map<string, string>();
  for (const [number] of quotes.join(' ').matchAll(/(?<= |^)[^ ]*_[^ ]*/g)) {
    spaced.set(number.replaceAll(SPACED_GROUP_MARK, ''), number);
  }
  return spaced.size === 0 ? page : page.replace(/[^ ]+/g, (word) => spaced.get(word) ?? word);
}

/**
 * True when the normalized quote appears in the normalized page as whole tokens.
 * Both arguments must already be outputs of normalizeForMatch.
 */
export function containsQuote(normalizedPage: string, normalizedQuote: string): boolean {
  return containsQuoteParts(normalizedPage, [normalizedQuote], 0);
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
  // The page as it is comes first, because a quote can have both "3 200" and 3200.
  const spaced = spacedLike(normalizedPage, normalizedParts);
  return (
    hasParts(` ${normalizedPage} `, normalizedParts, maxGap) ||
    (spaced !== normalizedPage && hasParts(` ${spaced} `, normalizedParts, maxGap))
  );
}

function hasParts(marked: string, markedParts: string[], maxGap: number): boolean {
  // 2_1/2 is found as 2 1/2, but a quote does not start or end inside it.
  const [page = '', ...normalizedParts] = [marked, ...markedParts].map((text) => text.replace(/_(?=\d+\/)/g, ' '));
  // Ends of the places where the parts so far were found in order, in ascending order.
  let ends: number[] | undefined;
  for (const [index, part] of normalizedParts.entries()) {
    const isLast = index === normalizedParts.length - 1;
    const before = ends;
    const found: number[] = [];
    let e = 0;
    const done = visitPlaces(page, ` ${part} `, (at) => {
      if (marked[at] !== ' ' || marked[at + part.length + 1] !== ' ') return false;
      if (before) {
        // The nearest earlier end leaves the smallest gap.
        while (e + 1 < before.length && (before[e + 1] as number) <= at) e += 1;
        const gap = at - (before[e] ?? Infinity);
        if (!(gap >= 0 && gap <= maxGap)) return false;
      }
      if (!isLast) found.push(at + part.length + 1);
      return isLast;
    });
    if (done) return true;
    if (found.length === 0) return false;
    ends = found;
  }
  return false;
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
  // The "^" keeps 10⁶ apart from 106.
  return toNfkc(String(input || '').replace(SUPERSCRIPT_RX, '^'))
    .replace(/\s+/g, ' ')
    .trim();
}

const PLAIN_SPACES_RX = new RegExp(
  `(?!(?<=${DIGIT})${NUMBER_SPACE}${DIGIT}{3}(?!${DIGIT}))[^\\S\\n]+`,
  'gu'
);

/**
 * Readable text of an HTML page. Drops the head, comments, scripts, styles, templates, SVG
 * and footnote markers, turns block elements into line breaks and decodes entities. The readings that
 * Japanese pages print above words (<ruby>) are left out, unless `rubyReadings` is set.
 */
export function htmlToPlainText(html: string, options: { rubyReadings?: boolean } = {}): string {
  return (
    // Entities are decoded in one pass after the tags are gone, so "&amp;lt;" stays "&lt;"
    // and a decoded "<" is never read as markup.
    decodeEntities(stripMarkup(String(html || ''), options.rubyReadings))
      .replace(/\r\n?/g, '\n')
      // A no-break or thin space inside a number stays: it says that the groups belong together.
      .replace(PLAIN_SPACES_RX, ' ')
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
  const escaped = escapeRegExp(word);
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
    .replaceAll(SPACED_GROUP_MARK, '')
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
