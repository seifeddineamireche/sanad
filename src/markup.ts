// Turns HTML markup into text with its entities still encoded. A cited page is untrusted and can be
// several megabytes long, so every step here reads forward: nothing is searched for again from each
// tag, and the time grows with the size of the page and not with its shape.

import { decodeEntities } from './entities.js';

const BLOCK_NAME_RX =
  /^(?:address|article|aside|blockquote|body|br|caption|center|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hgroup|hr|legend|li|listing|main|menu|nav|ol|optgroup|option|p|pre|search|section|select|summary|table|tbody|td|tfoot|th|thead|title|tr|ul|xmp)$/i;
const CLASS_RX = /\sclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const FRAGMENT_LINK = '<a\\s(?:[^<>]*\\s)?href\\s*=\\s*["\']?[^"\'\\s<>#]*#[^<>]*>';
const FRAGMENT_LINK_RX = new RegExp(`${FRAGMENT_LINK}[^<>]*(?:<(?!/?a\\b)[^<>]*>[^<>]*)*</a\\s*>`, 'gi');
const ENDS_IN_FRAGMENT_LINK_RX = new RegExp(`${FRAGMENT_LINK}\\s*$`, 'i');
// Longest content of a <sup> that is looked at. A footnote number or an exponent is far shorter.
const MAX_SUP_LENGTH = 1000;
// Real pages do not nest <sup> deeper. Without a limit the same text is searched once per <sup>.
const NESTED_SUPS_RX = /(?:<sup[\s>][^]*?){3}/i;
// The text of an exponent: a number, with the white space after it.
const RAISED_NUMBER_RX = /^\s*(?:([-\u2212\u2013]|&minus;|&ndash;|&#0*8722;|&#x0*2212;)\s*)?(\p{Nd}+\s*)$/iu;
// MathML elements whose parts stand above, below or beside each other, so that 1/2 is not 12.
const MATH_APART_NAMES = new Set(['mfrac', 'mroot', 'munder', 'mover', 'munderover', 'mtable', 'mtr']);
// Elements that a browser reads as text up to their end tag, and does not show.
const HIDDEN_TEXT_NAMES = new Set(['script', 'style', 'noscript', 'iframe', 'noframes', 'noembed']);
// Elements whose content is shown as it is written, so that "<!--" in a title is no comment. A longer
// one than this is not closed where it should be, and is read like any other element.
const PLAIN_TEXT_NAMES = new Set(['title', 'textarea']);
const MAX_PLAIN_TEXT_LENGTH = 5000;
// The one kind of template that is shown: the content of a web component.
const SHOWN_TEMPLATE_RX = /^<template\s(?:.*\s)?shadowrootmode\s*=/is;

interface Tag {
  /** Lowercase name, or "!--" for the start of a comment. */
  name: string;
  isEndTag: boolean;
  start: number;
  /** Index just after the ">". */
  end: number;
}

/** Finds tags and their ends. A ">" inside a quoted attribute value does not end a tag. */
class TagReader {
  private quotesMatter = true;

  constructor(private readonly html: string) {}

  /** The first tag or comment from an index on. What looks like one in an attribute value is not. */
  next(from: number): Tag | undefined {
    const opener = /<(?:!--|(\/?)([a-zA-Z][^\s/>]*))/g;
    opener.lastIndex = from;
    const m = opener.exec(this.html);
    if (!m) return undefined;
    const isComment = m[2] === undefined;
    const end = isComment ? opener.lastIndex : this.end(opener.lastIndex);
    if (end === -1) return undefined;
    return { name: isComment ? '!--' : (m[2] ?? '').toLowerCase(), isEndTag: m[1] === '/', start: m.index, end };
  }

  /** The first end tag with this name from an index on. "</script foo>" is one too. */
  endTag(name: string, from: number): Tag | undefined {
    const closer = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
    closer.lastIndex = from;
    const m = closer.exec(this.html);
    if (!m) return undefined;
    const end = this.end(closer.lastIndex);
    return { name, isEndTag: true, start: m.index, end: end === -1 ? this.html.length : end };
  }

  /** Index just after the ">" of the tag that is open at `from`, or -1. */
  end(from: number): number {
    if (this.quotesMatter) {
      const stop = /[>"']/g;
      stop.lastIndex = from;
      for (let m = stop.exec(this.html); m; m = stop.exec(this.html)) {
        if (m[0] === '>') return stop.lastIndex;
        // Only a quote right after "=" starts a value; in alt="5" screen"> the third one is a stray.
        if (!/=\s{0,20}$/.test(this.html.slice(Math.max(0, m.index - 21), m.index))) continue;
        const close = this.html.indexOf(m[0], stop.lastIndex);
        if (close === -1) break;
        stop.lastIndex = close + 1;
      }
      // The quotes from here on do not pair up, so they cannot be trusted for any later tag either.
      this.quotesMatter = false;
    }
    const next = this.html.indexOf('>', from);
    return next === -1 ? -1 : next + 1;
  }
}

/** Index just after the comment whose content starts at `from`. One that never ends hides the rest. */
function endOfComment(html: string, from: number): number {
  const empty = /-?>/y;
  empty.lastIndex = from;
  if (empty.test(html)) return empty.lastIndex;
  const closer = /--!?>/g;
  closer.lastIndex = from;
  return closer.test(html) ? closer.lastIndex : html.length;
}

/**
 * Index just after the script whose content starts at `from`. After "<!--" in a script, a "<script"
 * needs its own "</script>" first, as in <!-- document.write("<script>...</script>") -->.
 */
function endOfScript(html: string, from: number, tags: TagReader): number {
  const step = /<!--|-->|<(\/?)script(?=[\s/>])/gi;
  step.lastIndex = from;
  let inComment = false;
  let inInnerScript = false;
  for (let m = step.exec(html); m; m = step.exec(html)) {
    if (m[0] === '<!--') {
      inComment = true;
      // "<!-->" starts a comment and ends it.
      step.lastIndex = m.index + 2;
    } else if (m[0] === '-->') {
      inComment = false;
      inInnerScript = false;
    } else if (m[1] === '') {
      inInnerScript = inComment;
    } else if (inInnerScript) {
      inInnerScript = false;
    } else {
      return tags.endTag('script', m.index)?.end ?? html.length;
    }
  }
  return html.length;
}

/** Index just after the template whose content starts at `from`. Templates can hold templates. */
function endOfTemplate(html: string, from: number, tags: TagReader): number {
  let depth = 1;
  for (let tag = tags.next(from); tag; tag = tags.next(tag.end)) {
    if (tag.name !== 'template') continue;
    depth += tag.isEndTag ? -1 : 1;
    if (depth === 0) return tag.end;
  }
  return html.length;
}

/**
 * Drops comments and the elements whose content a browser reads as text and does not show. This goes
 * in the order in which they start, because each can hold what looks like another one. Like in a
 * browser, one that is never closed hides the rest of the page.
 */
function dropHiddenText(html: string): string {
  const tags = new TagReader(html);
  const nextEndTag = new Map<string, Tag | undefined>();
  const out: string[] = [];
  let from = 0;
  for (let tag = tags.next(0), at = 0; tag; tag = tags.next(at)) {
    at = tag.end;
    if (tag.isEndTag) continue;
    const isSelfClosed = html.startsWith('/>', tag.end - 2);

    let gap = ' ';
    if (tag.name === '!--') {
      at = endOfComment(html, tag.end);
      while (html.startsWith('<!--', at)) at = endOfComment(html, at + 4);
      // React writes <!-- --> between two pieces of text, also inside a word or a number: -<!-- -->5%.
      // Next to a tag the space stays. There a comment often stands between two elements that the page
      // sets apart with CSS. After "<" or "&" it stays too, so that no tag or entity is put together.
      if (!/(?:^|>|[<&][/#!?]?)$/.test(html.slice(Math.max(0, tag.start - 2), tag.start)) && html[at] !== '<') gap = '';
    } else if (isSelfClosed && (HIDDEN_TEXT_NAMES.has(tag.name) || PLAIN_TEXT_NAMES.has(tag.name))) at = tag.end;
    else if (tag.name === 'script') at = endOfScript(html, tag.end, tags);
    else if (HIDDEN_TEXT_NAMES.has(tag.name)) at = tags.endTag(tag.name, tag.end)?.end ?? html.length;
    else {
      if (!PLAIN_TEXT_NAMES.has(tag.name)) continue;
      // The end tag that was found for an earlier element is the next one for this one too.
      let close = nextEndTag.get(tag.name);
      if (!nextEndTag.has(tag.name) || (close && close.start < tag.end)) {
        close = tags.endTag(tag.name, tag.end);
        nextEndTag.set(tag.name, close);
      }
      if (!close || close.start - tag.end > MAX_PLAIN_TEXT_LENGTH) continue;
      const content = html.slice(tag.end, close.start);
      // The title of an SVG picture is an ordinary element, so "</svg>" can end it.
      if (tag.name === 'title' && content.includes('</')) continue;
      out.push(html.slice(from, tag.end), content.replace(/</g, '&lt;'));
      from = at = close.start;
      continue;
    }
    out.push(html.slice(from, tag.start), gap);
    from = at;
  }
  out.push(html.slice(from));
  return out.join('');
}

/**
 * Drops elements with their content. A template that is never closed hides the rest of the page. Any
 * other element that is never closed stays, as its content may be the rest of the page.
 */
function dropElements(html: string, names: string[], isDropped: (tag: string) => boolean, replacement: string): string {
  const tags = new TagReader(html);
  const wanted = new Set(names);
  const out: string[] = [];
  let from = 0;
  for (let tag = tags.next(0), at = 0; tag; tag = tags.next(at)) {
    at = tag.end;
    if (tag.isEndTag || !wanted.has(tag.name)) continue;
    const source = html.slice(tag.start, tag.end);
    if (!isDropped(source)) continue;
    if (tag.name === 'template') at = endOfTemplate(html, tag.end, tags);
    else if (!source.endsWith('/>')) {
      const close = tags.endTag(tag.name, tag.end);
      if (!close) {
        wanted.delete(tag.name);
        continue;
      }
      at = close.end;
    }
    out.push(html.slice(from, tag.start), replacement);
    from = at;
  }
  out.push(html.slice(from));
  return out.join('');
}

function isReference(tag: string): boolean {
  const m = CLASS_RX.exec(tag);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').split(/\s+/).includes('reference');
}

/**
 * Footnote numbers, which link to a place in a page, are dropped. One without a link that comes after
 * a full stop or a comma is set apart, so that "in 1932.<sup>5</sup>" does not read as 1932.5. A raised
 * TM is the trademark sign.
 */
function dropNotes(html: string): string {
  const opener = /<sup(?:\s[^<>]*)?>/gi;
  const out: string[] = [];
  let from = 0;
  for (let m = opener.exec(html); m; m = opener.exec(html)) {
    const start = opener.lastIndex;
    const rest = html.slice(start, start + MAX_SUP_LENGTH);
    const close = /<\/sup\s*>/i.exec(rest);
    if (!close) continue;
    const content = rest.slice(0, close.index);
    if (NESTED_SUPS_RX.test(content)) continue;
    const end = start + close.index + close[0].length;

    const withoutLinks = content.replace(FRAGMENT_LINK_RX, '');
    // What stands between the links, as in 1,3 and 1\u20133. A minus sign (U+2212) is no range.
    const between = decodeEntities(withoutLinks.replace(/<[^<>]*>/g, ''));
    const onlyLinks = withoutLinks !== content && !/[^\s,;[\]()\u2010-\u2015-]/.test(between);
    const insideLink =
      /^\s*<\/a\s*>/i.test(html.slice(end, end + 20)) &&
      ENDS_IN_FRAGMENT_LINK_RX.test(html.slice(Math.max(from, m.index - 500), m.index));
    if (onlyLinks || insideLink) {
      out.push(html.slice(from, m.index));
      from = opener.lastIndex = end;
      continue;
    }

    if (/^\s*[TS]M\s*$/i.test(content)) {
      out.push(html.slice(from, m.index), '\u2122');
      from = opener.lastIndex = end;
      continue;
    }

    // 2<sup>1</sup>/<sub>2</sub> is two and a half, and no power of 2.
    const isNumerator =
      /^\s*\d/.test(content) &&
      /^\s*(?:[/\u2044]|&frasl;)\s*<sub(?:\s[^<>]*)?>\s*\d/i.test(html.slice(end, end + 100)) &&
      /\d(?:<[^<>]*>)*$/.test(html.slice(Math.max(from, m.index - 100), m.index));
    const isApart = isNumerator || /[.,]/.test(html.charAt(m.index - 1));
    if (isApart && /^\s*(?:[-\u2212\u2013]|&minus;|&ndash;)?\d+\s*$/.test(content)) {
      out.push(html.slice(from, m.index), ' ', content.trim());
      from = opener.lastIndex = end;
    }
  }
  out.push(html.slice(from));
  return out.join('');
}

/** The pieces of text of a page. Marks what a reader sees from the place of a number and not from its text. */
class TextWriter {
  readonly out: string[] = [];
  private supStart: number | undefined;
  /** Where the last index ended. In x<sub>1</sub><sup>2</sup> the 2 is not an exponent of the 1. */
  private indexEnd = 0;
  /** The open elements of a MathML formula. */
  private math: { name: string; start: number; children: number; exponentStart?: number }[] | undefined;

  write(text: string): void {
    if (text) this.out.push(text);
  }

  tag(name: string, isEndTag: boolean, isSelfClosed: boolean): void {
    if (name === 'math' || BLOCK_NAME_RX.test(name)) {
      // A block element ends a formula that was never closed.
      this.math = name === 'math' && !isEndTag ? [] : undefined;
    } else if (name === 'sup') {
      if (isEndTag && this.supStart !== undefined) this.markExponent(this.supStart);
      this.supStart = isEndTag ? undefined : this.out.length;
    } else if (name === 'sub') {
      if (isEndTag) this.indexEnd = this.out.length;
    } else if (this.math) {
      if (isEndTag) this.endMath(name, this.math);
      else this.startMath(name, isSelfClosed, this.math);
    }
  }

  private startMath(name: string, isSelfClosed: boolean, open: NonNullable<TextWriter['math']>): void {
    const parent = open[open.length - 1];
    if (parent) {
      parent.children += 1;
      // The <mo> over a letter is an accent, often a combining character: p\u0302.
      const isAccent = parent.name === 'mover' && name === 'mo';
      if (parent.children > 1 && MATH_APART_NAMES.has(parent.name) && !isAccent) {
        this.write(parent.name === 'mfrac' ? '/' : ' ');
      }
      if (parent.children === 2 && parent.name === 'msup') {
        // White space between the elements of a formula is not shown.
        while (this.out.length > parent.start && !this.out[this.out.length - 1]?.trim()) this.out.pop();
        parent.exponentStart = this.out.length;
      }
    }
    if (name === 'msqrt' || name === 'mroot') this.write('√');
    // Two and a half is no 21/2.
    if (name === 'mfrac' && this.endsInDigit(this.out.length)) this.write(' ');
    if (!isSelfClosed) open.push({ name, start: this.out.length, children: 0 });
  }

  private endMath(name: string, open: NonNullable<TextWriter['math']>): void {
    const element = open[open.length - 1];
    if (element?.name !== name) return;
    open.pop();
    if (name === 'msub') this.indexEnd = this.out.length;
    if (element.exponentStart !== undefined) this.markExponent(element.exponentStart);
  }

  private endsInDigit(length: number): boolean {
    return /\p{Nd}$/u.test(this.out[length - 1]?.slice(-1) ?? '');
  }

  /** An exponent is marked with "^", so that 10<sup>6</sup> does not read as 106. */
  private markExponent(start: number): void {
    const pieces = this.out.length - start;
    if (pieces === 0 || pieces > 8 || start <= this.indexEnd || !this.endsInDigit(start)) return;
    const raised = this.out.slice(start);
    if (raised.some((piece) => piece.length > 100)) return;
    const m = RAISED_NUMBER_RX.exec(raised.join(''));
    if (m) this.out.splice(start, pieces, `^${m[1] ?? ''}${m[2] ?? ''}`);
  }
}

function stripTags(html: string): string {
  const opener = /<(?:(\/?)([a-zA-Z][^\s/>]*)|[!?/])/g;
  const tags = new TagReader(html);
  const text = new TextWriter();
  let from = 0;
  for (let m = opener.exec(html); m; m = opener.exec(html)) {
    const end = tags.end(m.index + 1);
    text.write(html.slice(from, m.index));
    if (end === -1) {
      // A tag that the end of the page cuts off is not text.
      from = html.length;
      break;
    }
    const name = (m[2] ?? '').toLowerCase();
    if (BLOCK_NAME_RX.test(name)) text.write('\n');
    text.tag(name, m[1] === '/', html.startsWith('/>', end - 2));
    from = opener.lastIndex = end;
  }
  text.write(html.slice(from));
  return text.out.join('');
}

// The reading above a word in a <ruby>, and the brackets around it, which browsers hide. The end tags
// may be left out, so each part also ends where the next one starts.
const RUBY_READING_RX =
  /<(r[tp])(?:\s[^<>]*)?>[^<>]*(?:<(?!\/?(?:r[tpb]|rtc|ruby|p|div|li|td)[\s>])[^<>]*>[^<>]*){0,20}(?:<\/\1\s*>|(?=<\/?(?:r[tpb]|rtc|ruby)[\s>]))/gi;

/** True when the page prints readings above words, as Japanese pages do with <ruby>. */
export function hasRubyReadings(html: string): boolean {
  return /<rt[\s>]/i.test(html);
}

/**
 * The text of an HTML page: comments, scripts, styles, templates, frames, SVG, the head and footnote
 * markers are dropped, block elements become line breaks. Entities are left as they are. The readings
 * above words are left out as well, unless `rubyReadings` is set.
 */
export function stripMarkup(html: string, rubyReadings = false): string {
  // Comments and scripts first: they can hold what looks like the end of any other element.
  let text = dropHiddenText(html);
  text = dropElements(text, ['template', 'svg', 'head'], (tag) => !SHOWN_TEMPLATE_RX.test(tag), ' ');
  // The source of a MathML formula, as in <annotation encoding="application/x-tex">, is never shown.
  text = dropElements(text, ['annotation', 'annotation-xml'], () => true, '');
  text = dropElements(text, ['sup'], isReference, '');
  if (!rubyReadings) text = text.replace(RUBY_READING_RX, '');
  return stripTags(dropNotes(text));
}
