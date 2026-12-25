# sanad

[![CI](https://github.com/seifeddineamireche/sanad/actions/workflows/ci.yml/badge.svg)](https://github.com/seifeddineamireche/sanad/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

sanad checks that the quotes in a piece of text really appear on the pages the text cites. It is a TypeScript library and a command line tool with zero runtime dependencies. It is deterministic: it makes no LLM calls and compares strings after a fixed normalization.

It is meant for text written by an LLM or by a person, where every quote should be backed by a link.

سند: أداة مفتوحة المصدر تتحقق من أن الاقتباسات الواردة في نص (مكتوب بواسطة نموذج لغوي أو بشرياً) موجودة فعلاً في الصفحات التي يستشهد بها، مع دعم المطابقة العربية (التشكيل، التطويل، الهمزات، الأرقام الهندية).

## What a result proves, and what it does not

- **VERIFIED means the words are on the page.** It does not mean the claim is true. A page can be wrong, can be satirical, or can quote someone in order to disagree.
- **Paraphrases cannot be verified word for word.** sanad matches whole words in order. A claim that restates a source in other words will not match, and is reported as unsupported or rejected.
- **Pages change.** A result describes the page at the moment of the check. A cached result can be older.
- **Pages rendered by JavaScript are not supported.** sanad reads the HTML the server sends. It starts no browser, so text that a script adds afterwards is not seen. PDFs and images are not supported either.

## Install

You need Node.js 20 or later. Install the command, or add the library to a project:

```sh
npm install -g @seifeddineamireche/sanad
npm install @seifeddineamireche/sanad
```

The command is `sanad`. The library is an ES module: use `import`.

## Command line

```sh
# check a Markdown file
sanad check answer.md

# several files, or standard input
sanad check a.md b.md
cat answer.md | sanad check

# a JSON file is a VerificationInput: { "text"?, "claims"?, "policy"? }
sanad check input.json --format json

# only trust these domains, and fail on warnings too
sanad check answer.md --allow-domain wikipedia.org --fail-on warn
```

Output for a file with one real quote and one invented quote, both citing the English Wikipedia article on the Eiffel Tower (run on 22 December 2026; the closest text is shortened here):

```
[OK] Its builders "designed and built the tower from 1887 to 1889".
    quote: "designed and built the tower from 1887 to 1889"
    source: https://en.wikipedia.org/wiki/Eiffel_Tower
    VERIFIED: Quote found word for word on the page (wikipedia_api).
[FAIL] It is also said that "the tower is made entirely of solid gold".
    quote: "the tower is made entirely of solid gold"
    source: https://en.wikipedia.org/wiki/Eiffel_Tower
    REJECTED_QUOTE_NOT_FOUND: Quote is not on https://en.wikipedia.org/wiki/Eiffel_Tower word for word.
    closest text: "During its construction, the Eiffel Tower surpassed the Washington Monument to become ..."

sanad: BLOCK - 1 of 2 claims verified (score 50/100)
```

### Options

| Option | Meaning |
| --- | --- |
| `--format text\|markdown\|json` | Output format. Default `text`. |
| `--fail-on block\|warn\|never` | When to exit with 1. Default `block`. `warn` fails on WARN or BLOCK. |
| `--policy <file.json>` | A partial policy (see below). Flags override it. |
| `--allow-domain <d>` | Only allow these source domains. Repeatable. |
| `--block-domain <d>` | Block these source domains. Repeatable. |
| `--lenient` | Sets `strictMode` to false. |
| `--exact-arabic` | Sets `exactArabic` to true. |
| `--allow-omissions` | Sets `allowOmissions` to true. |
| `--timeout <ms>` | Timeout of each HTTP request, default 15000. Pages are read one after the other and each has 3 attempts, so a server that never answers costs about 46 seconds per page. |
| `--allow-private-hosts` | Allow sources on private addresses. Only for trusted local testing. |
| `-q`, `--quiet` | Print only the summary line (text format). |
| `-h`, `--help` / `-v`, `--version` | Usage / version. |

With no files, or with `-`, sanad reads standard input. If standard input is a terminal and no file is given, it prints the usage and exits with 2. Colour is used only when standard output is a terminal and `NO_COLOR` is not set. With `--format json` the output is the report for one input, or an array of `{ file, report }` for several files.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success: the result did not reach the `--fail-on` level. |
| 1 | The check failed according to `--fail-on`. |
| 2 | Usage or input error: unknown option, unreadable file, invalid JSON, JSON without `text` or `claims`, bad option value, unknown or invalid policy option. |

## GitHub Action

The repository is also an action that checks files in a workflow. It builds sanad from source, so the runner needs Node.js 20 or later, which GitHub-hosted runners have.

```yaml
name: Quotes
on: [pull_request]
permissions:
  contents: read
jobs:
  quotes:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: seifeddineamireche/sanad@main
        with:
          files: |
            README.md
            docs/**/*.md
```

`files` takes one path or glob per line. Optional inputs: `fail-on` (`block`, `warn` or `never`), `policy` (path of a JSON file) and `options` (more command line options, one per line). The step fails with the exit codes above. A site can be down or refuse automated requests, and then its quotes are rejected, so think about `fail-on: never` before you make this check required.

## Library

```ts
import { verifyOutput, formatReportMarkdown } from '@seifeddineamireche/sanad';

const report = await verifyOutput({
  text: 'The company [1] "designed and built the tower from 1887 to 1889".\n\n[1]: https://en.wikipedia.org/wiki/Eiffel_Tower'
});

console.log(report.decision, report.score); // PASS 100
console.log(formatReportMarkdown(report));
```

Input is either `text` (parsed as Markdown, see below) or explicit `claims`: `{ claim, sourceUrl?, quote?, id? }`. With neither, `verifyOutput` throws a `TypeError`. A `policy` is optional.

### Parsing Markdown

- Fenced code blocks and headings are skipped, and so are the attributes of HTML tags in lowercase (`alt="..."`), except in tags such as `<citation url="..." quote="...">`. A link written as `<a href="...">` is a link.
- List markers (`-`, `*`, `+`, a bullet, `1.` or `1)`) are removed. A line that starts with "2024 was ..." keeps its number.
- Reference definitions (`[1]: https://...`) and footnotes (`[^1]: https://...`) are collected and are not claims. When a definition starts with the URL and a quote follows behind a dash, a colon, a bracket or words (`[2] https://... — "..."`), the quote is checked against that URL. Quotation marks right after the URL, or around words that are all short or start with a capital, are read as a title and not checked.
- Text is read line by line. A wrapped line is joined to the one before it when a quote is still open, when it starts with a lowercase letter, when it only names the source or who said the quote, or when one of the two has a quote and the other its source, as in `According to [the guide](url):` with the quote below it. A line that makes a claim of its own stays apart, and so does one that is about its link, such as "[Another story](url) covers the weather" after a line that ends with a quote. Lines are never joined across paragraphs, list items, table rows or headings.
- The URL of a line is taken, in this order, from an inline link, from a reference or footnote call (`[1]`, `[^1]`), or from a bare URL. Trailing `.,;:!?)` is stripped. Images are not sources, and neither is a link on some of the words of a quote, or a source that the text sets apart ("Unlike https://...", "على عكس [الموقع](url)"), when the text names another source. `[1][2]` is two citations; the first one is used.
- Each quoted span of 10 characters or more, in `"..."`, `“...”`, `„...“` or `«...»`, becomes its own claim and gets the URL of its line. A line without a quote becomes one claim if it has a URL, a number or a risky word. A number can have a unit attached (`$50bn`, `5kg`); ordinals such as `20th` and names such as `5G` or `3D` are not numbers.
- A line that cites more than one URL is split at its sentence ends, and each part is read as if it were a line of its own. A sentence without a URL goes with the next sentence that has one. When one part has several quotes and several URLs, a citation right after a quote belongs to that quote, and so does a source in words such as "appears at https://...".
- Text next to a quote is not checked: in a line that has a quote, only the quote is.

### VerifyOptions

| Option | Default | Meaning |
| --- | --- | --- |
| `fetchImpl` | global `fetch` | HTTP implementation. |
| `allowPrivateHosts` | `false` | Allow private, loopback and link-local sources. |
| `timeoutMs` | `15000` | Timeout of each request. |
| `maxRetries` | `3` | Attempts per request, counting the first. |
| `retryBaseDelayMs` | `500` | Attempt n waits n times this before the next one. |
| `maxResponseBytes` | `5000000` | Largest accepted body. |
| `maxRedirects` | `5` | Redirects followed; each hop is checked. |
| `userAgent` | `DEFAULT_USER_AGENT` | User-Agent header. |
| `lookup` | `node:dns` lookup | Name resolver used for the private-address check. |
| `adapters` | built-in adapters | Source adapters. |
| `rules` | built-in rules | Policy rules. |
| `cache` | none | A `Map` that remembers verified quotes across runs. |
| `useCache` | `true` | Use `cache` when one is given. |

## Verdicts

Each claim gets one verdict. Steps run in this order and the first that applies wins.

| Verdict | When |
| --- | --- |
| `REJECTED_POLICY_VIOLATION` | A policy rule reported an error for the claim. |
| `REJECTED_NO_SOURCE` | No URL, in strict mode. |
| `UNSUPPORTED_CLAIM` | No URL in lenient mode; or no direct quote and its text is not on the page word for word, in lenient mode. |
| `REJECTED_UNREACHABLE_SOURCE` | The URL is unsafe (not http or https, has credentials, private address) or the page could not be fetched. |
| `REJECTED_QUOTE_NOT_FOUND` | The quote (or claim text) is shorter than `minQuoteLength`, or is not on the page. The report gives the closest text it found. |
| `VERIFIED` | The quote appears on the page as whole words in order. |

The text that is searched for is the quote; if there is no quote, it is the claim text. Search is done on the page text and then on the adapter's fallback text, if it has one. A result found in the cache has method `cache`.

## Decision and score

- **BLOCK**: any claim is `REJECTED_*`, or any policy finding is an error.
- **WARN**: no BLOCK, but there is a warning finding or an `UNSUPPORTED_CLAIM`, or text was given but no claims were found in it.
- **PASS**: otherwise.
- `passed` is `decision !== 'BLOCK'`.
- `score` is an integer from 0 to 100: `Math.round(100 * verifiedClaims / totalClaims)`, or 100 when there are no claims. There are no penalties. The score is a ratio, not a measure of truth.

## Policy options

Pass a `policy` in the input, or `--policy file.json` on the command line. Missing fields keep their defaults.

| Option | Default | Meaning |
| --- | --- | --- |
| `strictMode` | `true` | In strict mode a claim with no source, or with no direct quote and a text that is not on the page word for word, is rejected. When false it is reported as unsupported (WARN). Uncited numbers are an error in strict mode and a warning otherwise. |
| `requireCitationsForNumbers` | `true` | A claim with a number and no source URL is flagged with a finding of its own. When false only this finding is left out: the claim itself still has no source, so it is rejected in strict mode and unsupported otherwise. |
| `minQuoteLength` | `12` | Smallest needle, counted in normalized characters without spaces. |
| `allowedDomains` | `[]` | If not empty, only these domains (and their subdomains) may be cited. `*.example.com` and `https://example.com` mean the same as `example.com`. An entry that is not a domain is an error. |
| `blockedDomains` | `[]` | These domains (and their subdomains) may not be cited. Written like `allowedDomains`. |
| `bannedPhrases` | `[]` | `{ phrase, reason }` entries; a phrase found in the text or a claim is an error. Letter case, line breaks, Markdown emphasis, curly quotes and Arabic letter forms make no difference. A phrase is also found inside a longer word. |
| `riskyWords` | built-in list | Absolute words such as "never" or "only"; an uncited claim containing one gets a warning. |
| `exactArabic` | `false` | Tell ى from ي and ة from ه when a quote is compared with a page. |
| `allowOmissions` | `false` | Accept a quote that leaves out text (see below). |

When a source redirects to another host, the report names that host and the two domain lists are applied to it as well, because the text comes from there. With an allowlist, a link such as `https://doi.org/...` therefore needs the publisher's domain in the list too. When only `www.` is added or removed, the blocklist is applied and the allowlist is not. Hosts that are only passed on the way are not checked against the lists.

### Quotes that leave out text

By default a quote such as "designed the tower ... by 1889" is rejected, because those words are not next to each other on the page. With `allowOmissions` (`--allow-omissions`) the quote is looked for as it stands and then cut at `...`, `…`, `[...]` or `(...)`, and it is verified when:

- every part is on the page word for word, and has at least `minQuoteLength` characters;
- the parts are in the same order as in the quote;
- at most 500 normalized characters are left out between two parts.

The reason in the report then says that the quote was found in parts. sanad does not check whether the omitted text changes the meaning ("was not ... guilty"), so read such quotes yourself. That is why the option is off by default.

## Arabic and Unicode matching

Both the page and the quote are normalized before comparing, so cosmetic differences do not cause a miss:

1. Unicode NFKC, then lower case.
2. Citation markers such as `[12]`, `[a]`, `[note 3]` and `[citation needed]` are removed. A year on its own, as in `[2019] UKSC 41`, is kept, and `[T]he` is read as `The`. A number in brackets that stands apart, as in `killed [20] people`, can be a figure: when the quote has one, it has to be on the page too. One that follows a word directly, as in `1889[12]`, is always read as a marker.
3. Arabic is folded: tatweel, the diacritics and the Quranic marks are removed; the alef forms أ إ آ ٱ become ا; ى becomes ي; ة becomes ه; Arabic-Indic digits (U+0660 to U+0669, U+06F0 to U+06F9) become 0 to 9. Hebrew points and Cyrillic stress marks are removed as well, digits of other scripts such as Hindi, Bengali and Thai become 0 to 9, `ʼ` is an apostrophe, `İ` is `i`, and `™` is left out.
4. Numbers are kept whole: `1,200,000`, `1'200'000` and `1200000` are the same number, also with no-break or thin spaces, and `200,000`, `3.5`, `-5` and `10^6` are different from `1,200,000`, `3-5`, `5` and `106`. A `%` or currency sign next to a number, and `<`, `>`, `≤`, `≥` or `≠` before one, count as words. `>=` is `≥`, `<=` is `≤`, `%50` is `50%`, and a `$` after a number (`5$`) is not compared. `-$5`, `$-5` and `−$5` are the same, `±5` is not `5`, and `.5` is `0.5`.
   - A fraction is one number: `½` is `1/2`, and `2½` is `2 1/2`. That goes for the fractions that have a character of their own; `24/7` and `9/11` are two numbers. `1·5` is `1.5`, and `1،200` is `1,200`.
   - A `+` after a word or a number counts, so `BB+` and `HER2+` are not `BB` and `HER2-`. A `-` after a word cannot be told from a dash and does not count: a page with `BB-` matches a quote with `BB`.
   - Ordinary spaces are ambiguous: `3 200` is one number in "3 200 people" and two in "On May 3 200 people came". A page with `3 200` therefore only matches a quote that has `3 200`, and not `3200`, `3,200` or a quote that starts at `200`.
   - A hyphen or an en dash with a space after it is a dash. The minus sign `−` with a space after it is a sign after a word ("reached − 40") and a subtraction after a number or a single letter ("n − 1").
5. Every other character that is not a letter or a number is a separator. In scripts that are written without spaces, such as Chinese, Japanese and Thai, every letter is a word.
6. The words are joined with single spaces.

A quote matches only as whole words, so "cat" does not match inside "category". Folding means that words which differ only by those marks are treated as the same word; this is intended, and it is a looser match than an exact string comparison. For example "على" (on) and "علي" (Ali) are the same word by default, because many pages write one for the other. With `exactArabic` (`--exact-arabic`) ى and ي, and ة and ه, stay different letters; diacritics, tatweel and the alef forms are still folded.

HTML is converted to text first: `<head>`, comments, scripts, styles, `<noscript>`, `<template>`, `<iframe>`, `<svg>` and footnote markers (Wikipedia citations, and a `<sup>` that only links to a note) are dropped, block elements become line breaks, and entities are decoded. In broken HTML sanad goes by what a browser shows: a script or a comment that is never closed hides the rest of the page. Text that is hidden with CSS is still read. An exponent is written with `^`, so 10<sup>6</sup> is `10^6` and not `106`; the same goes for MathML, where a fraction is written with `/`. The small readings above Japanese words (`<ruby>`) are left out, and a quote that includes them is found as well.

## Built-in sources

- **Wikipedia** (including `m.` hosts and `/w/index.php?title=` URLs): read through the MediaWiki API, with the HTML page as fallback. A link to one revision (`oldid=`) or to a comparison (`diff=`) is read as the HTML page it points to, because the API only has the current text.
- **Any other web page**: HTML is converted to text; `text/plain`, `text/markdown` and `application/json` are used as they are. The encoding is taken from a byte order mark, the `Content-Type` header or the `<meta>` tag of the page, in that order. Other content types, such as PDF and images, are rejected.

## Security summary

Cited URLs are untrusted input. By default sanad accepts only http and https, refuses URLs with credentials, `localhost` and private addresses, resolves host names and refuses private results, checks every redirect hop, caps the body size, and uses timeouts. It never runs scripts.

Known limit: the DNS check and the real connection resolve the name separately, so DNS rebinding is possible. For hostile input, run sanad behind an egress firewall. Details are in [SECURITY.md](SECURITY.md).

## Extending

```ts
import { defineSourceAdapter, definePolicyRule, fetchWithRetry, htmlToPlainText, verifyOutput } from '@seifeddineamireche/sanad';

const arxiv = defineSourceAdapter({
  id: 'arxiv',
  name: 'arXiv abstract pages',
  description: 'Reads abstract pages from arxiv.org',
  priority: 50, // higher runs first
  canHandle: (url) => url.startsWith('https://arxiv.org/abs/'),
  async fetchText(url, ctx) {
    const res = await fetchWithRetry(url, ctx, 'text/html');
    return { text: htmlToPlainText(res.text), method: 'arxiv_html', finalUrl: res.url };
  }
});

const noDraft = definePolicyRule({
  id: 'no-draft',
  name: 'No draft marker',
  description: 'Blocks text that contains DRAFT',
  evaluate: (input) =>
    input.text?.includes('DRAFT')
      ? [{ ruleId: 'no-draft', severity: 'error', message: 'Text contains DRAFT.' }]
      : []
});

await verifyOutput({ text: '...' }, { adapters: [arxiv], rules: [noDraft] });
```

`text` has to be plain text: in raw HTML a quote that crosses a tag is not found, and words inside a script are. `finalUrl` is the address after redirects: without it the report does not name another host, and the domain lists are only applied to the cited URL. `adapters` and `rules` replace the built-in lists. Always fetch through `fetchWithRetry` or `safeFetch` with the context you receive, so the safety checks apply. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Limitations

- A quote on a page does not make a claim true.
- Paraphrases are not verified; only words that appear in order on the page are.
- Pages change, and a cached result may be out of date.
- Pages rendered by JavaScript, PDFs and images are not supported.
- Pages behind a login or a paywall are not readable.
- Matching folds Arabic letter variants, so it is not an exact byte comparison.
- DNS rebinding is not fully prevented (see Security summary).

## License

MIT. See [LICENSE](LICENSE).
