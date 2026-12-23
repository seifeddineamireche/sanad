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

/** Finds the end of tags. A ">" inside a quoted attribute value does not end a tag. */
class TagReader {
  private quotesMatter = true;

  constructor(private readonly html: string) {}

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

/**
 * Drops elements with their content, and comments when `names` has "!--", in the order in which
 * they start. An element that is never closed stays, as its content may be the rest of the page.
 */
function dropElements(html: string, names: string, isDropped: (tag: string) => boolean, replacement: string): string {
  const opener = new RegExp(`<(?:${names})(?:(?<=!--)|(?=[\\s/>]))`, 'gi');
  const tags = new TagReader(html);
  const unclosed = new Set<string>();
  const out: string[] = [];
  let from = 0;
  for (let m = opener.exec(html); m; m = opener.exec(html)) {
    const name = m[0].slice(1).toLowerCase();
    if (unclosed.has(name)) continue;
    const isComment = name === '!--';
    let end = isComment ? opener.lastIndex : tags.end(opener.lastIndex);
    if (end === -1) break;
    const tag = html.slice(m.index, end);
    if (!isComment && !isDropped(tag)) {
      opener.lastIndex = end;
      continue;
    }
    if (isComment || !tag.endsWith('/>')) {
      const closer = isComment ? /-->/g : new RegExp(`</${name}\\s*>`, 'gi');
      closer.lastIndex = end;
      if (!closer.exec(html)) {
        unclosed.add(name);
        continue;
      }
      end = closer.lastIndex;
    }
    out.push(html.slice(from, m.index), replacement);
    from = opener.lastIndex = end;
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
    if (end === -1) break;
    out.push(html.slice(from, m.index));
    if (BLOCK_NAME_RX.test(m[1] ?? '')) out.push('\n');
    from = opener.lastIndex = end;
  }
  out.push(html.slice(from));
  return out.join('');
}

/**
 * The text of an HTML page: comments, scripts, styles, templates, SVG, the head and footnote
 * markers are dropped, block elements become line breaks. Entities are left as they are.
 */
export function stripMarkup(html: string): string {
  const all = () => true;
  // Comments and scripts first and together: either one can hold what looks like the other, or like
  // the end of any other element.
  let text = dropElements(html, '!--|script|style', all, ' ');
  text = dropElements(text, 'noscript|template|svg|head', all, ' ');
  text = dropElements(text, 'sup', isReference, '');
  return stripTags(readSuperscripts(text));
}
