// Terminals act on control characters, and bidi overrides can make a line read differently from what
// it says. The text of a report comes from the checked document and from the cited pages, so neither
// may reach the screen. U+200E, U+200F and U+061C are normal in Arabic text and stay.
const CONTROL_RX = /[\u0000-\u001F\u007F-\u009F]/g;
const BIDI_CONTROL_RX = /[\u202A-\u202E\u2066-\u2069]/g;

/** Untrusted text as one line that is safe to print. */
export function oneLine(text: string): string {
  return String(text ?? '')
    .replace(BIDI_CONTROL_RX, '')
    .replace(CONTROL_RX, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Untrusted text as a Markdown code span, so that links, images and HTML in it stay text. */
export function codeSpan(text: string): string {
  const line = oneLine(text);
  const longest = Math.max(0, ...[...line.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence} ${line} ${fence}`;
}

/** JSON with the characters above written as escapes. The parsed value is the same. */
export function printableJson(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(
    /[\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}
