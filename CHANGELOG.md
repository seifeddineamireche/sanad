# Changelog

## Unreleased

- A single line with thousands of quotes and links is read in a time that grows with its length. 100,000 characters could take 6 seconds on Node.js 20.

## 0.1.1 (2026-12-25)

Wrong quotes that were verified:

- `>=` and `<=` count, and so does a `>` at the start of a line that is a comparison ("> 65 years"). "Python >= 3.8" was verified on a page that says "<= 3.8".
- The `+` after a word or a number counts: `BB+` was verified on `BB-`, and `HER2+` on `HER2-`.
- Fractions are one number: "2 million" was verified on "½ million", and `2½` was read as `21/2`.
- `%50`, `1·5`, `1،200` and the digits of Hindi, Bengali, Thai and other scripts are read as numbers and no longer cut in two.
- The comments that React writes inside a sentence (`-<!-- -->5<!-- -->%`) leave no gap. "5%" was verified on a page that shows "-5%".
- An exponent is found inside other tags and in MathML, so 10<sup>6</sup> never reads as 106.
- A code block that starts on the line of a list marker no longer hides the text after it, and a quote on the line of a source list (`[2] https://... — "..."`) is checked.
- A quote without a source no longer takes the one of the claim on the next line.
- An entry of a domain list that holds two domains (`a.example,b.example`) or quotation marks is an error. It matched nothing, so a blocklist blocked nothing. A no-break space before a source URL no longer gets it past the lists.

True quotes that were rejected:

- Pages with ranges of footnote links (1–3), formulas from LaTeX, readings above Japanese words (`<ruby>`), entities without a semicolon (`&nbsp`), and old block elements such as `<center>`.
- Quotes that write `™`, the Ukrainian apostrophe, the Turkish `İ` or a Cyrillic stress mark in another way than the page.
- `One. [Guide](a) Two. [City](b)` gives each sentence the link behind it, a source on the line above its quote is found, and a line is not cut after "Jan. 5", "Sen. Warren" or "3. Mai".
- The attributes of HTML tags (`alt="..."`) are not read as quotes.
- With `allowOmissions`, a quote whose dots are on the page is found as it stands.
- A redirect to an address with Arabic or other letters is followed like in a browser, and a name server that does not answer is asked again.

Other changes:

- `verifyOutput` throws a `TypeError` when it gets neither `text` nor `claims`, for example the text itself instead of `{ text }`. It answered PASS and checked nothing.
- A page of 3 MB with many `<sup>` could keep the process busy for 39 seconds, and a repetitive quote on a repetitive page for longer. Both take less than a second.
- Links to several sections of one page read it once.
- The GitHub Action builds itself when the workflow sets `NODE_ENV=production`.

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
