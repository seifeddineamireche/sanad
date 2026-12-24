# Changelog

## 0.1.0 (2026-12-24)

First release, on npm as `@seifeddineamireche/sanad`.

- `verifyOutput`: checks each claim's quote against the page it cites and returns a verdict per claim, a decision (PASS, WARN or BLOCK) and a score.
- `sanad` command line tool: `sanad check [files...]`, with `--format`, `--fail-on`, `--policy`, `--allow-domain`, `--block-domain`, `--lenient`, `--timeout`, `--allow-private-hosts` and `--quiet`. Exit codes 0, 1 and 2.
- Arabic-aware matching: diacritics, tatweel, alef, yeh and teh marbuta variants and Arabic-Indic digits are folded before comparing.
- `allowOmissions` policy option and `--allow-omissions` flag, off by default: a quote with `...`, `…` or `[...]` is verified when each part is on the page word for word, in order and close together.
- `exactArabic` policy option and `--exact-arabic` flag, off by default: ى and ي, and ة and ه, are compared as different letters.
- HTML is read in one direction, so a hostile page cannot make the check hang. Attribute values and script text never count as page text, also when a script, a comment or a tag is never closed, and footnote links inside a sentence do not break a quote.
- Whole-word quote matching. Numbers keep their sign, decimals, thousands and exponent, and `%`, currency, `±` and comparison signs count, so a changed figure is not verified. Two numbers next to each other ("On May 3 200 people came") are not read as 3200, and a number in brackets that stands apart ("killed [20] people") is compared.
- Vowel signs of Hindi, Thai and other scripts count, and quotes in Chinese, Japanese and Thai can start and end inside a sentence.
- German and Polish quotation marks (`„...“` and `„...”`), numbered links (`[[1]](url)`) and pairs of citations (`[1][2]`, the first one is used) are understood.
- A quote that is wrapped over several lines of a paragraph is read as one quote, and a source on the line after it is found.
- HTML entities for the letters of European languages (`&eacute;`, `&szlig;`, `&lstrok;`, `&alpha;` and so on) are decoded, and `&#128;` to `&#159;` are read as windows-1252, like a browser does.
- Markdown parser: skips code blocks and headings, understands reference links and GFM footnotes, and makes one claim per quoted span of 10 characters or more.
- A line that cites several sources is split at its sentence ends, so each quote is checked against its own source and not against the first URL of the line. A source that the text sets apart, as in "Unlike https://...", is not used when there is another one.
- Network safety: private-address checks on every redirect hop and on DNS results, response size cap, redirect limit, timeouts and retries.
- Wikipedia adapter reads the MediaWiki API, accepts mobile and `/w/index.php?title=` URLs, and falls back to the HTML page. Links to one revision (`oldid=`) are read as that revision and not as the current article.
- Generic web page adapter accepts HTML, plain text, Markdown and JSON, and rejects other content types. It finds the encoding in a byte order mark, the header or a `<meta>` tag.
- When a source redirects to another host, the report names it and the domain lists are applied to it. A blocked `www.` host is also blocked when it is reached from the name without `www.`.
- Policy rules: banned phrases, domain allow and block lists, and uncited numbers or absolute wording. Domains can be written as `example.com`, `*.example.com` or `https://example.com`, also with letters outside ASCII, and an entry that is not a domain is reported. Banned phrases are found across line breaks, emphasis, curly quotes and Arabic letter forms.
- An uncited number with a unit attached, such as `$50bn` or `5kg`, is flagged like any other number.
- Risky words in Arabic and other non-Latin alphabets are matched as whole words, so "أول" is found in "الأول" but not in "الأولاد". Arabic diacritics are ignored.
- The command line tool refuses a policy with an unknown option or a wrong value, and a JSON input without `text` or `claims`, instead of passing without a check. Text output shows the quote of each claim.
- Text from pages and documents is printed without control characters, so a page cannot write to the terminal, and in a Markdown report the closest text is a code span.
- GitHub Action (`action.yml`) that builds sanad from source and checks files in a workflow.
- Zero runtime dependencies. Node.js 20 or later.
