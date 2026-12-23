// Turns HTML markup into text with its entities still encoded. A cited page is untrusted and can be
// several megabytes long, so every step here reads forward: nothing is searched for again from each
// tag, and the time grows with the size of the page and not with its shape.

const BLOCK_NAME_RX =
  /^(?:address|article|aside|blockquote|br|caption|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tbody|td|tfoot|th|thead|tr|ul)$/i;
const CLASS_RX = /\sclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const FRAGMENT_LINK = '<a\\s(?:[^<>]*\\s)?href\\s*=\\s*["\']?[^"\'\\s<>]*#[^<>]*>';
const FRAGMENT_LINK_RX = new RegExp(`${FRAGMENT_LINK}[^<>]*(?:<(?!/?a\\b)[^<>]*>[^<>]*)*</a\\s*>`, 'gi');
const ENDS_IN_FRAGMENT_LINK_RX = new RegExp(`${FRAGMENT_LINK}\\s*$`, 'i');
// Longest content of a <sup> that is looked at. A footnote number or an exponent is far shorter.
const MAX_SUP_LENGTH = 1000;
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

    if (tag.name === '!--') at = endOfComment(html, tag.end);
    else if (isSelfClosed && (HIDDEN_TEXT_NAMES.has(tag.name) || PLAIN_TEXT_NAMES.has(tag.name))) at = tag.end;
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
    out.push(html.slice(from, tag.start), ' ');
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
 * Footnote numbers, which link to a place in a page, are dropped. An exponent is marked with "^",
 * so that 10<sup>6</sup> does not read as 106.
 */
function readSuperscripts(html: string): string {
  const opener = /<sup(?:\s[^<>]*)?>/gi;
  const out: string[] = [];
  let from = 0;
  for (let m = opener.exec(html); m; m = opener.exec(html)) {
    const start = opener.lastIndex;
    const rest = html.slice(start, start + MAX_SUP_LENGTH);
    const close = /<\/sup\s*>/i.exec(rest);
    if (!close) continue;
    const content = rest.slice(0, close.index);
    const end = start + close.index + close[0].length;

    const withoutLinks = content.replace(FRAGMENT_LINK_RX, '');
    const onlyLinks = withoutLinks !== content && !/[^\s,;[\]()]/.test(withoutLinks.replace(/<[^<>]*>/g, ''));
    const insideLink =
      /^\s*<\/a\s*>/i.test(html.slice(end, end + 20)) &&
      ENDS_IN_FRAGMENT_LINK_RX.test(html.slice(Math.max(from, m.index - 500), m.index));
    if (onlyLinks || insideLink) {
      out.push(html.slice(from, m.index));
      from = opener.lastIndex = end;
      continue;
    }

    const before = html.charAt(m.index - 1);
    if (/[\d.,]/.test(before) && /^\s*(?:[-\u2212\u2013]|&minus;|&ndash;)?\d+\s*$/.test(content)) {
      out.push(html.slice(from, m.index), /\d/.test(before) ? '^' : ' ', content.trim());
      from = opener.lastIndex = end;
    }
  }
  out.push(html.slice(from));
  return out.join('');
}

function stripTags(html: string): string {
  const opener = /<(?:\/?([a-zA-Z][^\s/>]*)|[!?/])/g;
  const tags = new TagReader(html);
  const out: string[] = [];
  let from = 0;
  for (let m = opener.exec(html); m; m = opener.exec(html)) {
    const end = tags.end(m.index + 1);
    out.push(html.slice(from, m.index));
    if (end === -1) {
      // A tag that the end of the page cuts off is not text.
      from = html.length;
      break;
    }
    if (BLOCK_NAME_RX.test(m[1] ?? '')) out.push('\n');
    from = opener.lastIndex = end;
  }
  out.push(html.slice(from));
  return out.join('');
}

/**
 * The text of an HTML page: comments, scripts, styles, templates, frames, SVG, the head and footnote
 * markers are dropped, block elements become line breaks. Entities are left as they are.
 */
export function stripMarkup(html: string): string {
  // Comments and scripts first: they can hold what looks like the end of any other element.
  let text = dropHiddenText(html);
  text = dropElements(text, ['template', 'svg', 'head'], (tag) => !SHOWN_TEMPLATE_RX.test(tag), ' ');
  text = dropElements(text, ['sup'], isReference, '');
  return stripTags(readSuperscripts(text));
}
