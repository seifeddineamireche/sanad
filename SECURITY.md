# Security Policy

## Supported versions

Only the latest version on npm is supported.

## Reporting a vulnerability

Please do not report vulnerabilities in public issues. Report them privately at
https://github.com/seifeddineamireche/sanad/security/advisories/new.

## What sanad protects against

sanad downloads the pages that the checked text cites, so the cited URLs are untrusted input. These protections are on by default:

- Only `http` and `https` URLs. URLs with a username or password are refused.
- `localhost`, `*.localhost` and IP-literal hosts in private ranges are refused before any request. Private ranges include loopback, link-local (169.254/16, which holds cloud metadata addresses), RFC 1918, carrier-grade NAT (100.64/10), multicast, reserved and documentation ranges, and the IPv6 equivalents. IPv4 addresses embedded in `::ffff:0:0/96`, `::ffff:0:0:0/96`, `64:ff9b::/96`, `64:ff9b:1::/48` (its last 32 bits) and `2002::/16` are checked as IPv4.
- For host names, sanad resolves the name and refuses the request if the name resolves to no address or to any private address.
- Redirects are followed by hand, at most 5 by default. Every hop goes through the same checks as the first URL, so a public page cannot redirect the check to a private address.
- The response body is capped at 5,000,000 bytes by default. A larger `Content-Length` is refused at once, and a streamed body is cut off at the cap.
- Each request has a timeout (15,000 ms by default) and a limited number of attempts (3 by default). Only network errors, timeouts, 429 and 5xx responses are retried, and so is a name server that does not answer. The address is checked again on every attempt.
- The domain lists of a policy are applied to the cited URL and to the host that it redirects to.
- Text from a page is printed without control characters, so it cannot act on your terminal.
- Pages are only turned into text, in time that grows with their size and not with their markup. Scripts are never executed and no browser is started.
- There are no runtime dependencies, so there is no dependency supply chain in the installed package.

`--allow-private-hosts` (CLI) and `allowPrivateHosts: true` (library) turn the private-address checks off. Use them only for local testing with trusted input.

## Known limit: DNS rebinding

The private-address check resolves the host name, and the actual connection resolves it again. A hostile DNS server could answer the first lookup with a public address and the second with a private one. sanad does not pin the connection to the address it checked, so this window exists.

If you check input from untrusted authors, run sanad behind an egress firewall or in a network namespace that cannot reach private addresses. Do not rely on the address check alone.

## Other limits

- sanad does not sandbox the pages it reads beyond turning them into text.
- A custom source adapter or policy rule runs with the full privileges of your process. Review adapters before using them.
- The `sanad` User-Agent is sent to every site it fetches. Change it with the `userAgent` option.
