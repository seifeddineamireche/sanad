/** Host name of a URL as it is compared with the domain lists, or null. "example.com." is example.com. */
export function hostOf(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, '') || null;
  } catch {
    return null;
  }
}

/**
 * The host name that an entry of a domain list stands for, or null when it is not one. People write
 * the same domain in many ways: "Example.com", "*.example.com", ".example.com",
 * "https://example.com/" and, for names outside ASCII, with or without punycode.
 */
export function parseDomainEntry(entry: string): string | null {
  const name = entry.trim().replace(/^\*?\./, '');
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(name) ? name : `http://${name}`);
  } catch {
    return null;
  }
  // "example.com/team" is not a domain: read as one, it would allow or block all of example.com.
  if (!/^https?:$/.test(url.protocol) || url.pathname !== '/' || url.search || url.hash || url.username) return null;
  const host = hostOf(url.href);
  return host && !host.includes('*') ? host : null;
}

/** True when the host is the domain or one of its subdomains. */
export function isInDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}
