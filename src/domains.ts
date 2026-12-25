/**
 * Host name of a URL as it is compared with the domain lists, or null. "example.com." is example.com.
 * Trimmed like verifyOutput trims the URL that it fetches: new URL() keeps a no-break space or a byte
 * order mark at the start and fails, and a URL without a host is not checked against the lists.
 */
export function hostOf(rawUrl: string): string | null {
  try {
    return new URL(String(rawUrl).trim()).hostname.toLowerCase().replace(/\.$/, '') || null;
  } catch {
    return null;
  }
}

// A URL parser also takes "a.example,b.example", "'a.example'" and "a.example;" as one host name.
const HOST_RX = /^(?:[a-z0-9_-]+(?:\.[a-z0-9_-]+)*|\[[0-9a-f:.]+\])$/;
// It drops line breaks and tabs, and turns curly quotes and Arabic or CJK commas into punycode.
const LIST_MARKS_RX = /[\s\p{Pi}\p{Pf}\u201a\u201e\u060c\u061b\u3001]/u;

/**
 * The host name that an entry of a domain list stands for, or null when it is not one. People write
 * the same domain in many ways: "Example.com", "*.example.com", ".example.com",
 * "https://example.com/" and, for names outside ASCII, with or without punycode.
 */
export function parseDomainEntry(entry: string): string | null {
  const name = entry.trim().replace(/^\*?\./, '');
  if (LIST_MARKS_RX.test(name)) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(name) ? name : `http://${name}`);
  } catch {
    return null;
  }
  // "example.com/team" is not a domain: read as one, it would allow or block all of example.com.
  if (!/^https?:$/.test(url.protocol) || url.pathname !== '/' || url.search || url.hash || url.username) return null;
  const host = hostOf(url.href);
  return host && HOST_RX.test(host) ? host : null;
}

/** True when the host is the domain or one of its subdomains. */
export function isInDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}
