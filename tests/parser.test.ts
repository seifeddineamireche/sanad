import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseMarkdownClaims } from '../src/parser.js';

describe('parseMarkdownClaims: quotes', () => {
  it('turns every quoted span into its own claim sharing the segment URL', () => {
    const text =
      'The report says "revenue grew strongly in the third quarter" and also "costs fell sharply in the same period" ([source](https://example.com/report)).';
    const claims = parseMarkdownClaims(text);
    assert.equal(claims.length, 2);
    assert.deepEqual(
      claims.map((c) => c.quote),
      ['revenue grew strongly in the third quarter', 'costs fell sharply in the same period']
    );
    for (const c of claims) assert.equal(c.sourceUrl, 'https://example.com/report');
  });

  it('accepts curly and guillemet quotes', () => {
    const claims = parseMarkdownClaims(
      '\u201Cfirst long quote here\u201D and \u00AB second long quote here \u00BB see https://example.com/q'
    );
    assert.equal(claims.length, 2);
    assert.equal(claims[0]?.quote, 'first long quote here');
    assert.equal(claims[1]?.quote?.trim(), 'second long quote here');
  });

  it('ignores quoted spans shorter than 10 characters', () => {
    const claims = parseMarkdownClaims('He said "no way" at https://example.com/x today.');
    assert.equal(claims.length, 1);
    assert.notEqual(claims[0]?.quote, 'no way');
    assert.equal(claims[0]?.sourceUrl, 'https://example.com/x');
  });

  it('accepts a quote of exactly 10 characters', () => {
    const claims = parseMarkdownClaims('He said "abcdefghij" at https://example.com/x today.');
    assert.equal(claims.length, 1);
    assert.equal(claims[0]?.quote, 'abcdefghij');
  });
});

describe('parseMarkdownClaims: source URLs', () => {
  it('prefers an inline link over a bare URL', () => {
    const claims = parseMarkdownClaims('Growth was 5% per [the report](https://a.example/report), see also https://b.example/other');
    assert.equal(claims.length, 1);
    assert.equal(claims[0]?.sourceUrl, 'https://a.example/report');
  });

  it('resolves a numbered reference call against its definition', () => {
    const claims = parseMarkdownClaims('Revenue was 5 percent higher [1].\n\n[1]: https://example.com/ref1 "Title"\n');
    assert.equal(claims.length, 1);
    assert.equal(claims[0]?.sourceUrl, 'https://example.com/ref1');
  });

  it('resolves a GFM footnote whose definition has text before the URL', () => {
    const text = 'Founded in 1999 by two engineers.[^1]\n\n[^1]: Smith, J. Annual Report. https://example.com/fn.\n';
    const claims = parseMarkdownClaims(text);
    assert.equal(claims.length, 1);
    assert.equal(claims[0]?.sourceUrl, 'https://example.com/fn');
  });

  it('does not treat definition lines as claims', () => {
    const claims = parseMarkdownClaims('[1]: https://example.com/a\n[^2]: https://example.com/b\n');
    assert.equal(claims.length, 0);
  });

  it('strips trailing punctuation from a bare URL', () => {
    assert.equal(parseMarkdownClaims('See the data at https://example.com/data.')[0]?.sourceUrl, 'https://example.com/data');
    assert.equal(parseMarkdownClaims('Figures (https://example.com/a), 42 percent.')[0]?.sourceUrl, 'https://example.com/a');
    assert.equal(parseMarkdownClaims('Is it 42 percent? https://example.com/b?')[0]?.sourceUrl, 'https://example.com/b');
  });
});

describe('parseMarkdownClaims: structure', () => {
  it('skips fenced code blocks with backticks and tildes', () => {
    const text = [
      '```',
      '"a quoted line inside a code fence" https://example.com/code',
      '```',
      '~~~',
      'Count is 99 https://example.com/tilde',
      '~~~',
      'The sky is always blue according to https://example.com/sky'
    ].join('\n');
    const claims = parseMarkdownClaims(text);
    assert.equal(claims.length, 1);
    assert.equal(claims[0]?.sourceUrl, 'https://example.com/sky');
  });

  it('skips headings', () => {
    assert.equal(parseMarkdownClaims('# Revenue grew 50% https://example.com/h').length, 0);
  });

  it('strips list markers but keeps a leading year', () => {
    const bullet = parseMarkdownClaims('- Paris has 2 million residents https://example.com/p');
    assert.ok(bullet[0]?.claim.startsWith('Paris'));
    const numbered = parseMarkdownClaims('1. Paris has 2 million residents https://example.com/p');
    assert.ok(numbered[0]?.claim.startsWith('Paris'));
    const year = parseMarkdownClaims('- 2024 was the warmest year on record, https://example.com/w');
    assert.ok(year[0]?.claim.startsWith('2024 was'));
    const bareYear = parseMarkdownClaims('2024 was the warmest year on record, https://example.com/w');
    assert.ok(bareYear[0]?.claim.startsWith('2024 was'));
  });

  it('keeps a claim with a number but no URL', () => {
    const claims = parseMarkdownClaims('The population is 5000 people.');
    assert.equal(claims.length, 1);
    assert.ok(!claims[0]?.sourceUrl);
  });

  it('produces no claim for a plain sentence with no URL, number or risky word', () => {
    assert.equal(parseMarkdownClaims('This is a calm sentence.').length, 0);
  });

  it('returns an empty list for empty input', () => {
    assert.deepEqual(parseMarkdownClaims(''), []);
  });
});

describe('parseMarkdownClaims: several sources on one line', () => {
  const DEFS = '\n\n[1]: https://a.example/\n[2]: https://b.example/\n[^3]: https://c.example/\n';
  const pairs = (line: string) =>
    parseMarkdownClaims(line + DEFS).map((c) => [c.quote ?? c.claim, c.sourceUrl]);

  it('gives each quote the source of its own sentence', () => {
    assert.deepEqual(pairs('It was "designed and built by 1889" [1]. The bridge "opened to all traffic" [2].'), [
      ['designed and built by 1889', 'https://a.example/'],
      ['opened to all traffic', 'https://b.example/']
    ]);
  });

  it('uses the sentence, not the whole line, as the claim text', () => {
    const claims = parseMarkdownClaims('It was "designed and built by 1889" [1]. The bridge "opened to all traffic" [2].' + DEFS);
    assert.deepEqual(claims.map((c) => c.claim), [
      'It was "designed and built by 1889".',
      'The bridge "opened to all traffic".'
    ]);
  });

  it('accepts the citation after the full stop, and full stops inside a quote', () => {
    assert.deepEqual(pairs('"It opened. Then it closed." [1] "The bridge has 3.5 lanes. It is old."[^3] "A third long quote." [2]'), [
      ['It opened. Then it closed.', 'https://a.example/'],
      ['The bridge has 3.5 lanes. It is old.', 'https://c.example/'],
      ['A third long quote.', 'https://b.example/']
    ]);
  });

  it('separates two quotes with two citations inside one sentence', () => {
    assert.deepEqual(pairs('It was "designed and built by 1889" [1] and "opened to all traffic" [2].'), [
      ['designed and built by 1889', 'https://a.example/'],
      ['opened to all traffic', 'https://b.example/']
    ]);
  });

  it('follows the source when it comes before the quote', () => {
    const line = '[Page A](https://a.example/x) says "the first long quote" and [page B](https://b.example/y) says "the second long quote".';
    assert.deepEqual(pairs(line), [
      ['the first long quote', 'https://a.example/x'],
      ['the second long quote', 'https://b.example/y']
    ]);
    const sentences = '[Page A](https://a.example/x) is clear. It says "the first long quote". [Page B](https://b.example/y) says "the second long quote".';
    assert.deepEqual(pairs(sentences), [
      ['the first long quote', 'https://a.example/x'],
      ['the second long quote', 'https://b.example/y']
    ]);
  });

  it('lets a citation right after the quote win over an unrelated link', () => {
    assert.deepEqual(pairs('[Gustave Eiffel](https://people.example/eiffel) called it "the tallest of them all" [1].'), [
      ['the tallest of them all', 'https://a.example/']
    ]);
  });

  it('keeps an abbreviation from cutting a quote off from its source', () => {
    assert.deepEqual(pairs('"The first long quote", says Dr. Smith [1]. "The second long quote", says J. K. Doe et al. [2]'), [
      ['The first long quote', 'https://a.example/'],
      ['The second long quote', 'https://b.example/']
    ]);
  });

  it('shares a source at the end of the line with the sentences before it', () => {
    assert.deepEqual(pairs('It says "the first long quote". It adds "the second long quote" [1].'), [
      ['the first long quote', 'https://a.example/'],
      ['the second long quote', 'https://a.example/']
    ]);
    assert.deepEqual(pairs('"Quote number one" [2]. It says "the first long quote". It adds "the second long quote" [1].'), [
      ['Quote number one', 'https://b.example/'],
      ['the first long quote', 'https://a.example/'],
      ['the second long quote', 'https://a.example/']
    ]);
  });

  it('gives a trailing uncited quote the last source of the line', () => {
    assert.deepEqual(pairs('"Quote number one" [1]. "Quote number two" [2]. It adds "quote number three".'), [
      ['Quote number one', 'https://a.example/'],
      ['Quote number two', 'https://b.example/'],
      ['quote number three', 'https://b.example/']
    ]);
  });

  it('splits claims without quotes too', () => {
    assert.deepEqual(pairs('The tower was completed in 1889 [1]. The bridge opened in 1932 [2]. Both are popular.'), [
      ['The tower was completed in 1889.', 'https://a.example/'],
      ['The bridge opened in 1932.', 'https://b.example/']
    ]);
  });

  it('understands Arabic sentence ends', () => {
    assert.deepEqual(pairs('\u0647\u0644 \u0642\u0627\u0644 \u00AB\u0627\u0644\u0627\u0642\u062A\u0628\u0627\u0633 \u0627\u0644\u0627\u0648\u0644\u00BB [1]\u061F \u0646\u0639\u0645\u060C \u0648\u0642\u0627\u0644 \u00AB\u0627\u0644\u0627\u0642\u062A\u0628\u0627\u0633 \u0627\u0644\u062B\u0627\u0646\u064A\u00BB [2].'), [
      ['\u0627\u0644\u0627\u0642\u062A\u0628\u0627\u0633 \u0627\u0644\u0627\u0648\u0644', 'https://a.example/'],
      ['\u0627\u0644\u0627\u0642\u062A\u0628\u0627\u0633 \u0627\u0644\u062B\u0627\u0646\u064A', 'https://b.example/']
    ]);
  });

  it('leaves a line that cites one source in one piece', () => {
    assert.deepEqual(pairs('Built in 1889. It is 330 metres tall [1].'), [
      ['Built in 1889. It is 330 metres tall.', 'https://a.example/']
    ]);
  });

  it('does not take an image for a source', () => {
    const claims = parseMarkdownClaims('![chart](https://img.example/c.png) The tower is 330 metres tall.');
    assert.equal(claims.length, 1);
    assert.equal(claims[0]?.sourceUrl, undefined);
  });

  it('does not read an inch mark as the start of a quote', () => {
    assert.deepEqual(pairs('The 27" model has "a very bright screen" [1].'), [['a very bright screen', 'https://a.example/']]);
  });
});

describe('parseMarkdownClaims: hostile input', () => {
  // Each of these took from 30 seconds to several minutes when a regular expression was quadratic.
  for (const unit of ['[', '![', '.', '"a" ', '" ', '.[1] ', '.(', '([1]', '\u201C', '[a](', 'https://a ', '"a\n', 'a\n', '\u201Ca b\n', '"long quoted text"\n', 'unlike the page ', '"a long quote" is also https://a ', '- ```\n', '<a ', '<a b="', '<a b="c" ', '<a href="https://a/">x', '[1] https://a "', '[a]: "long quoted text" https://a\n', 'https://a\n"long quoted text"\n', 'a. [b](https://a) ', 'Jan. 5 ']) {
    it(`reads 100,000 characters of ${JSON.stringify(unit)} quickly`, () => {
      const started = performance.now();
      parseMarkdownClaims(`https://a.example/ https://b.example/ ${unit.repeat(100_000 / unit.length)}`);
      assert.ok(performance.now() - started < 5000);
    });
  }

  for (const [name, tail] of [['asterisks', '.' + '*'.repeat(100_000)], ['closing brackets', `https://c.example/${')'.repeat(100_000)}`], ['nested brackets', '[' + '[y]'.repeat(30_000)]] as const) {
    it(`reads one long run of ${name} quickly`, () => {
      const started = performance.now();
      parseMarkdownClaims(`https://a.example/ https://b.example/ ${tail}`);
      assert.ok(performance.now() - started < 5000);
    });
  }
});

describe('parseMarkdownClaims: which source a quote belongs to', () => {
  const A = 'https://a.example/x';
  const B = 'https://b.example/y';
  const Q1 = 'the tower was built in 1889';
  const Q2 = 'the bridge opened in 1932';
  const DEFS = `\n\n[1]: ${A}\n[2]: ${B}\n`;
  const pairs = (text: string) => parseMarkdownClaims(text + DEFS).map((c) => [c.quote ?? c.claim, c.sourceUrl]);
  const BOTH = [
    [Q1, A],
    [Q2, B]
  ];

  const inOrder: Record<string, string> = {
    'source first, comma': `[Page A](${A}) says "${Q1}", [Page B](${B}) says "${Q2}".`,
    'source first, semicolon and colon': `[Page A](${A}): "${Q1}"; [Page B](${B}): "${Q2}".`,
    'source first, Arabic': `\u0648\u0641\u0642 [\u0623](${A}) \u00AB${Q1}\u00BB\u060C \u0648[\u0628](${B}) \u00AB${Q2}\u00BB.`,
    'dash before the source': `"${Q1}" \u2014 [Page A](${A}) "${Q2}" \u2014 [Page B](${B})`,
    'bold citations': `"${Q1}" **[1]** "${Q2}" **[2]**`,
    'quote and source on alternating lines': `Quote: "${Q1}"\nSource: [Page A](${A})\nQuote: "${Q2}"\nSource: [Page B](${B})`,
    'the same in a blockquote': `> "${Q1}"\n> \u2014 [Page A](${A})\n> "${Q2}"\n> \u2014 [Page B](${B})`,
    'second source at the start of a wrapped line': `According to [the site](${A}), "${Q1}" by Eiffel. "${Q2}" and is still in use\n([Trust](${B})).`,
    'numbered inline links': `"${Q1}" [[1]](${A}) "${Q2}" [[2]](${B})`,
    'citation inside the quotation marks': `"${Q1} [1]" and "${Q2} [2]"`
  };
  for (const [name, text] of Object.entries(inOrder)) {
    it(name, () => assert.deepEqual(pairs(text), BOTH));
  }

  it('reads full stops between quote and citation the same way', () => {
    for (const text of [
      `"The tower is open." \u2014 [Page A](${A}) "The bridge is shut." \u2014 [Page B](${B})`,
      `"The tower is open." **[1]** "The bridge is shut." **[2]**`,
      `"The tower is open." [[1]](${A}) "The bridge is shut." [[2]](${B})`
    ]) {
      assert.deepEqual(pairs(text), [
        ['The tower is open.', A],
        ['The bridge is shut.', B]
      ], text);
    }
  });

  it('keeps a named citation after the last quote', () => {
    assert.deepEqual(pairs(`[Gustave Eiffel](${A}) said it was "a very long quote" \u2014 [The Guardian](${B}).`), [['a very long quote', B]]);
    assert.deepEqual(pairs(`As [Le Monde](${A}) is told, "a very long quote", [The Guardian](${B}) writes.`), [['a very long quote', B]]);
  });

  it('does not cut a sentence after an abbreviation or inside link text', () => {
    for (const lead of ['Mr. Smith said', 'M. Dupont a dit', '\u062F. \u0623\u062D\u0645\u062F \u0642\u0627\u0644']) {
      assert.deepEqual(pairs(`According to [Reuters](${A}), ${lead} "a very long quote", while [AP](${B}) disagrees.`), [['a very long quote', A]], lead);
    }
    assert.deepEqual(pairs(`[Jones et al. 2020](${A}) found "a very long quote", but [U.S. News](${B}) disagrees.`), [['a very long quote', A]]);
  });

  it('still cuts after a sentence that ends in a number', () => {
    assert.deepEqual(pairs(`[Le Monde](${A}) says attendance went up from 12. The mayor "opened the gates to all" at noon, reports [The Guardian](${B}).`), [
      ['Le Monde says attendance went up from 12.', A],
      ['opened the gates to all', B]
    ]);
  });

  it('reads [1][2] as two citations when both are defined, and [text][1] as a link', () => {
    assert.deepEqual(pairs(`It says "${Q1}" [1][2].`), [[Q1, A]]);
    assert.deepEqual(pairs(`It says "${Q2}" in [the page][2].`), [[Q2, B]]);
    assert.deepEqual(pairs(`It says "${Q2}" in [2024][2].`), [[Q2, B]]);
    assert.deepEqual(pairs(`It says "${Q2}" in [the page][${B}].`), [[Q2, B]]);
  });

  it('takes the target of a link and not a URL in its text', () => {
    for (const link of [`[https://short.example/a...](${A})`, `[<https://short.example/a>](${A})`, `[see https://short.example/a here](${A})`, '[https://short.example/a][1]']) {
      assert.deepEqual(pairs(`It says "${Q1}" ${link}.`), [[Q1, A]], link);
      assert.deepEqual(pairs(`It says "${Q1}" ${link}. It says "${Q2}" [https://short.example/b](${B}).`), [[Q1, A], [Q2, B]], link);
    }
    assert.deepEqual(pairs(`It has 40 seats [https://short.example/a...](${A}).`), [['It has 40 seats.', A]]);
    assert.deepEqual(pairs(`It says "${Q1}" [${B}](mailto:me).`), [[Q1, B]]);
  });

  it('does not take a link on some words of a quote for its source', () => {
    assert.deepEqual(pairs(`[Page A](${A}) is about the tower. It says "it was built by [Eiffel](https://wiki.example/e) in 1889".`), [['it was built by Eiffel in 1889', A]]);
    assert.deepEqual(pairs(`> "It was painted by [Berthe Morisot](https://wiki.example/m)."\n> \u2014 [The museum](${A})`), [['It was painted by Berthe Morisot.', A]]);
  });

  it('does not take a source that the text sets apart', () => {
    const quote = '"a very long quote"';
    for (const text of [
      `Unlike ${A}, which is silent, ${quote} appears at ${B}.`,
      `Contrary to the report at [Page A](${A}), the Herald has ${quote} on [its page](${B}).`,
      `Compared with [1], the text ${quote} is found in [2].`,
      `\u0628\u062E\u0644\u0627\u0641 ${A}\u060C \u064A\u0638\u0647\u0631 \u0627\u0644\u0627\u0642\u062A\u0628\u0627\u0633 ${quote} \u0641\u064A ${B}.`,
      `\u0639\u0644\u0649 \u0639\u0643\u0633 [\u0627\u0644\u0645\u0648\u0642\u0639 \u0627\u0644\u0623\u0648\u0644](${A})\u060C \u0648\u0631\u062F ${quote} \u0641\u064A [\u0627\u0644\u0645\u0648\u0642\u0639 \u0627\u0644\u062B\u0627\u0646\u064A](${B}).`
    ]) {
      assert.deepEqual(pairs(text), [['a very long quote', B]], text);
    }
    assert.deepEqual(pairs(`According to ${A}, ${quote}, unlike ${B}.`), [['a very long quote', A]]);
    // It is still the source when there is no other one, and a citation after a figure is a citation.
    assert.deepEqual(pairs(`Unlike ${A}, we say ${quote}.`), [['a very long quote', A]]);
    assert.deepEqual(pairs('Sales rose by 5% compared with 2019 [1], and costs fell [2].').map(([, url]) => url), [A]);
  });

  it('takes the place where a quote is said to be', () => {
    assert.deepEqual(pairs(`The story at ${A} is older, and "a very long quote" appears at ${B}.`), [['a very long quote', B]]);
    assert.deepEqual(pairs(`[Page A](${A}) wrote "a very long quote" in a reply to [Page B](${B}).`), [['a very long quote', A]]);
  });

  it('takes a link on the whole quote for its source', () => {
    assert.deepEqual(pairs(`The museum says "[nine paintings on show](${A})". It then closed; "The gallery shut in March" [2].`), [
      ['nine paintings on show', A],
      ['The gallery shut in March', B]
    ]);
  });
});

describe('parseMarkdownClaims: bare URLs and quotation marks', () => {
  const urlOf = (text: string) => parseMarkdownClaims(text)[0]?.sourceUrl;

  it('strips Arabic punctuation and emphasis after a bare URL', () => {
    for (const end of ['\u060C \u0648\u0647\u0648', '\u061B', '\u061F', '\u2026', '\u3002']) {
      assert.equal(urlOf(`There are 40 of them (https://a.example/x)${end}`), 'https://a.example/x', end);
      assert.equal(urlOf(`There are 40 of them https://a.example/x${end}`), 'https://a.example/x', end);
    }
    assert.equal(urlOf('There are 40 of them **https://a.example/x**'), 'https://a.example/x');
    assert.equal(urlOf('There are 40 of them **https://a.example/x.**'), 'https://a.example/x');
    assert.equal(urlOf('There are 40 of them _https://a.example/x_'), 'https://a.example/x');
  });

  it('keeps a * or a balanced ) that belongs to the URL', () => {
    assert.equal(urlOf('It has 40 stars, [Sagittarius A*](https://wiki.example/Sagittarius_A*)'), 'https://wiki.example/Sagittarius_A*');
    assert.equal(urlOf('It has 40 stars https://wiki.example/Sagittarius_A*'), 'https://wiki.example/Sagittarius_A*');
    assert.equal(urlOf('It has 40 seats (https://wiki.example/Hall_(Paris)).'), 'https://wiki.example/Hall_(Paris)');
  });

  it('reads \u201E\u2026\u201C and \u201E\u2026\u201D quotes', () => {
    const quotes = (text: string) => parseMarkdownClaims(text).map((c) => c.quote);
    assert.deepEqual(quotes('Er sagte: \u201EDer Turm ist offen\u201C (https://a.example/x)'), ['Der Turm ist offen']);
    assert.deepEqual(quotes('Gazeta pisze: \u201Erzeka wyla\u0142a\u201D https://a.example/x'), ['rzeka wyla\u0142a']);
    assert.deepEqual(quotes('Er sagte: \u201EDer Turm\nist offen\u201C (https://a.example/x)'), ['Der Turm ist offen']);
    assert.deepEqual(quotes('Gazeta: \u201Erzeka wyla\u0142a\u201D i Guardian \u201Cthe barrier was closed\u201D https://a.example/x'), [
      'rzeka wyla\u0142a',
      'the barrier was closed'
    ]);
  });
});

describe('parseMarkdownClaims: wrapped lines', () => {
  const pairs = (text: string) => parseMarkdownClaims(text).map((c) => [c.quote ?? c.claim, c.sourceUrl]);

  it('reads a quote that continues on the next lines', () => {
    assert.deepEqual(pairs('It was "designed and built\nfrom 1887\nto 1889" according to [the page](https://a.example/).'), [
      ['designed and built from 1887 to 1889', 'https://a.example/']
    ]);
    assert.deepEqual(pairs('\u00AB\u0627\u0644\u0627\u0642\u062A\u0628\u0627\u0633\n\u0627\u0644\u0637\u0648\u064A\u0644\u00BB https://a.example/'), [
      ['\u0627\u0644\u0627\u0642\u062A\u0628\u0627\u0633 \u0627\u0644\u0637\u0648\u064A\u0644', 'https://a.example/']
    ]);
  });

  it('finds the source on the line after the quote, or before it', () => {
    assert.deepEqual(pairs('It was "designed and built in 1889"\naccording to [the page](https://a.example/).'), [
      ['designed and built in 1889', 'https://a.example/']
    ]);
    assert.deepEqual(pairs('According to [the page](https://a.example/) it was\n"designed and built in 1889".'), [
      ['designed and built in 1889', 'https://a.example/']
    ]);
  });

  it('does not take a story about something else on the next line for the source', () => {
    const quote = 'It was "designed and built in 1889"';
    const url = 'https://a.example/';
    for (const next of ['[Another story](https://a.example/) covers the weather', '[\u062E\u0628\u0631 \u0622\u062E\u0631](https://a.example/) \u064A\u062A\u062D\u062F\u062B \u0639\u0646 \u0627\u0644\u0637\u0642\u0633']) {
      assert.deepEqual(pairs(`${quote}\n${next}`)[0], ['designed and built in 1889', undefined], next);
    }
    for (const next of ['[The Herald](https://a.example/) reported on Monday', '[The Herald](https://a.example/) has written', '[The Herald](https://a.example/), 2020', 'As [The Herald](https://a.example/) reported']) {
      assert.deepEqual(pairs(`${quote}\n${next}`), [['designed and built in 1889', url]], next);
    }
  });

  it('attaches a line that holds only the citation', () => {
    for (const citation of ['[1]', '[1].', 'https://a.example/', '([source](https://a.example/))', 'Source: https://a.example/', '\u2014 [The page](https://a.example/)']) {
      assert.deepEqual(
        pairs(`"It was designed and built in 1889."\n${citation}\n\n[1]: https://a.example/`),
        [['It was designed and built in 1889.', 'https://a.example/']],
        citation
      );
    }
  });

  it('joins wrapped lines inside a list item and a blockquote', () => {
    assert.deepEqual(pairs('- It was "designed and\n  built in 1889" https://a.example/\n- It is "painted every\n  seven years" https://b.example/'), [
      ['designed and built in 1889', 'https://a.example/'],
      ['painted every seven years', 'https://b.example/']
    ]);
    assert.deepEqual(pairs('> "It was designed and\n> built in 1889"\n> https://a.example/'), [
      ['It was designed and built in 1889', 'https://a.example/']
    ]);
  });

  it('keeps lines with their own source apart', () => {
    assert.deepEqual(pairs('Population is 5000 people https://a.example/\nrevenue is 40 million https://b.example/'), [
      ['Population is 5000 people', 'https://a.example/'],
      ['revenue is 40 million', 'https://b.example/']
    ]);
  });

  it('keeps an introduction line out of the claim that follows it', () => {
    assert.deepEqual(pairs('Key facts:\nThe tower was completed in 1889 https://a.example/'), [
      ['The tower was completed in 1889', 'https://a.example/']
    ]);
    assert.deepEqual(pairs('Key facts\nThe tower was completed in 1889 https://a.example/'), [
      ['The tower was completed in 1889', 'https://a.example/']
    ]);
  });

  it('never joins across paragraphs, list items, headings, table rows or code', () => {
    const second = 'built in 1889" https://a.example/';
    for (const between of ['\n\n', '\n- ', '\n1. ', '\n# ', '\n| ', '\n```\ncode\n```\n', '\n---\n', '\n[9]: https://z.example/\n', '\n> ']) {
      const quotes = parseMarkdownClaims(`It was "designed and${between}${second}`).map((c) => c.quote);
      assert.ok(!quotes.includes('designed and built in 1889'), JSON.stringify(between));
    }
  });

  it('does not let a quote without a source hide the numbers on the next lines', () => {
    assert.deepEqual(pairs('It is "a wonderful place to visit"\nHeight: 500 metres\nVisitors: 90 million'), [
      ['a wonderful place to visit', undefined],
      ['Height: 500 metres', undefined],
      ['Visitors: 90 million', undefined]
    ]);
    assert.deepEqual(pairs('It has "the finest garden in the valley" in\nGermany which is described at\n[the site](https://a.example/).'), [
      ['the finest garden in the valley', 'https://a.example/']
    ]);
  });

  it('does not merge lines that start with a lowercase name and cite their own source', () => {
    assert.deepEqual(pairs('macOS has 40 apps, see [Mac](https://a.example/)\niPhone has 50 apps, see [phone](https://b.example/)'), [
      ['macOS has 40 apps, see Mac', 'https://a.example/'],
      ['iPhone has 50 apps, see phone', 'https://b.example/']
    ]);
  });

  it('does not join on an inch mark or on an opening quote that never closes', () => {
    assert.deepEqual(pairs('One screen is 27" wide https://a.example/\nAnother is 32" wide https://b.example/'), [
      ['One screen is 27" wide', 'https://a.example/'],
      ['Another is 32" wide', 'https://b.example/']
    ]);
    assert.deepEqual(pairs('He said "hello and left https://a.example/\nShe said "a second long quote" https://b.example/'), [
      ['He said "hello and left', 'https://a.example/'],
      ['a second long quote', 'https://b.example/']
    ]);
  });
});

describe('parseMarkdownClaims: nothing is dropped or mixed up', () => {
  const A = 'https://a.example/x';
  const B = 'https://b.example/y';
  const C = 'https://c.example/z';
  const Q1 = 'the tower was built in 1889';
  const Q2 = 'the bridge opened in 1932';
  const Q3 = 'the harbour froze over twice';
  const pairs = (text: string) => parseMarkdownClaims(text).map((c) => [c.quote ?? c.claim, c.sourceUrl]);
  const ONE = [[Q1, A]];
  const TWO = [...ONE, [Q2, B]];
  const THREE = [...TWO, [Q3, C]];

  it('goes on after a code block that starts on the line of a list marker', () => {
    for (const [open, close] of [['1. ```bash', '   ```'], ['- ~~~', '  ~~~'], ['2) - ```', '     ```']]) {
      assert.deepEqual(pairs(`Page A says "${Q1}" (${A}).\n\n${open}\n   say "npm install now"\n${close}\n3. Page B says "${Q2}" (${B}).`), TWO, open);
    }
  });

  it('does not let a list item with a fence that never closes hide the text after it', () => {
    assert.deepEqual(pairs(`- \`\`\`\n  npm install\n\nPage A says "${Q1}" (${A}).`).at(-1), ONE[0]);
  });

  it('keeps a quote without a source apart from the claim on the next line', () => {
    assert.deepEqual(pairs(`The mayor said "${Q1}"\nThe bridge is 900 metres long ([B](${B})).`), [
      [Q1, undefined],
      ['The bridge is 900 metres long (B).', B]
    ]);
    assert.deepEqual(pairs(`The mayor said "${Q1}"\nThe minister said "${Q2}" ([B](${B}))`), [[Q1, undefined], [Q2, B]]);
  });

  it('still takes the next line for the source when it tells who said the quote', () => {
    for (const line of [
      `\u2014 Winston Churchill, 1940 ([source](${A}))`,
      `Source: Annual Report 2020 ([link](${A}))`,
      `(Smith et al., 2019, [link](${A}))`,
      `12 May 2020, [The Herald](${A})`,
      `Winston Churchill, speech to the House of Commons, 4 June 1940 [1]`,
      `Winston Churchill, speech to the House of Commons, 4 June 1940 [1].`,
      `Emmanuel Macron, 12 janvier 2020 ([Le Monde](${A}))`,
      `Barack Obama, inaugural address, January 20, 2009 ([source](${A})).`,
      `Mayor Smith told reporters in 2019 ([Herald](${A}))`,
      `Quoted from Hansard, volume 361, column 796: ${A}`,
      `Section 3 of the terms of service [1]`,
      `\u0648\u0646\u0633\u062A\u0648\u0646 \u062A\u0634\u0631\u0634\u0644\u060C \u062E\u0637\u0627\u0628 \u0623\u0645\u0627\u0645 \u0645\u062C\u0644\u0633 \u0627\u0644\u0639\u0645\u0648\u0645\u060C 1940 [1]`
    ]) {
      assert.deepEqual(pairs(`"${Q1}"\n${line}\n\n[1]: ${A}`), ONE, line);
    }
    assert.deepEqual(pairs(`"${Q1}"\nJane Doe, "${Q3}", Reuters, 2020 [1]\n\n[1]: ${A}`), [[Q1, A], [Q3, A]]);
    assert.deepEqual(pairs(`Macron said "${Q1}"\nLe Monde, 12 janvier 2020 ([lien](${A}))`), ONE);
  });

  it('keeps a sentence with its own claim apart from the quote above it', () => {
    for (const line of ['Construction began in 1887 [1].', 'In 1887, construction began in Paris [1].', 'The bridge is 900 metres long [1]', `Minister Smith said "${Q2}" [1].`, `According to Smith, "${Q2}" [1]`]) {
      for (const quote of [`"${Q1}"`, `The mayor said "${Q1}"`]) {
        assert.deepEqual(pairs(`${quote}\n${line}\n\n[1]: ${B}`).map((c) => c[1]), [undefined, B], `${quote} ${line}`);
      }
    }
  });

  it('checks a quote that stands on the line of a reference definition', () => {
    assert.deepEqual(pairs(`Page A says "${Q1}" [1].\n\nSources:\n[1] ${A}\n[2] ${B} \u2014 "${Q2}"`), TWO);
    assert.deepEqual(pairs(`Page A says "${Q1}" [1].\n\n[1]: ${A}\n[2]: ${B} - "${Q2}"`), TWO);
    assert.deepEqual(pairs(`[Update]: The city now says "${Q2}" ([B](${B})).`), [[Q2, B]]);
  });

  it('does not take the title of a definition for a quote', () => {
    assert.deepEqual(pairs(`Page A says "${Q1}" [1].\n\n[1]: ${A} "The history of the tower"`), ONE);
    assert.deepEqual(pairs(`Page A says "${Q1}" [Smith 2020].\n\n[Smith 2020]: Smith, J. "A history of the tower." ${A}`), ONE);
  });

  it('gives each sentence the named link behind it, also when the next sentence is on the same line', () => {
    assert.deepEqual(pairs(`The guide says "${Q1}" and more. [Guide](${A}) The city says "${Q2}" too. [City](${B}) The port says "${Q3}" since then. [Port](${C})`), THREE);
    assert.deepEqual(pairs(`The guide says "${Q1}." [Guide](${A}) The city says "${Q2}." [City](${B})`), [[`${Q1}.`, A], [`${Q2}.`, B]]);
    assert.deepEqual(pairs(`[Apple](${A}) CEO Tim Cook said "${Q1}". [Google](${B}) CEO Pichai said "${Q2}". [BBC](${C}) News said "${Q3}".`), THREE);
  });

  it('does not cut a sentence after a month, a title or a German date', () => {
    for (const text of [
      `[A](${A}) wrote on Jan. 5 that "${Q1}", while [B](${B}) wrote that "${Q2}".`,
      `According to [A](${A}), Sen. Warren said "${Q1}", but [B](${B}) writes "${Q2}".`,
      `Laut [A](${A}) hie\u00DF es am 3. Mai \u201E${Q1}\u201C, w\u00E4hrend [B](${B}) schreibt: \u201E${Q2}\u201C.`,
      `Seg\u00FAn [A](${A}), el Sr. L\u00F3pez dijo \u00AB${Q1}\u00BB, mientras que [B](${B}) escribe \u00AB${Q2}\u00BB.`
    ]) {
      assert.deepEqual(pairs(text), TWO, text);
    }
  });

  it('finds the source on the line above the quote', () => {
    assert.deepEqual(pairs(`According to [the guide](${A}):\n"${Q1}"`), ONE);
    assert.deepEqual(pairs(`${A}\n"${Q1}"\n\n${B}\n"${Q2}"`), TWO);
    assert.deepEqual(pairs(`**[Guide](${A})**\n"${Q1}"\n**[City](${B})**\n"${Q2}"`), TWO);
  });

  it('does not give a quote the source that belongs to the line above it', () => {
    assert.deepEqual(pairs(`The bridge is 300 metres long.\n${A}\nThe mayor said "${Q2}"`), [
      ['The bridge is 300 metres long.', A],
      [Q2, undefined]
    ]);
  });

  it('does not read the attributes of HTML tags as quotes', () => {
    assert.deepEqual(
      pairs(`<p align="center">\n  <img src="https://img.example/logo.png" alt="The project logo" width="200">\n</p>\n\nThe guide says "${Q1}" (<a href="${A}" target="_blank" rel="noopener noreferrer">guide</a>).`),
      ONE
    );
    assert.deepEqual(pairs(`<blockquote cite="${A}">\n"${Q1}"\n</blockquote>`), ONE);
    assert.deepEqual(pairs(`<Quote text="${Q1}" /> ${A}`), ONE);
  });

  it('reads HTML links like Markdown links', () => {
    assert.deepEqual(pairs(`<a href="${A}">The Guide</a>: "${Q1}". <a href="${B}">City Museum</a>: "${Q2}".`), TWO);
    assert.deepEqual(pairs(`[The Guide](${A}): "${Q1}". [City Museum](${B}): "${Q2}".`), TWO);
    assert.deepEqual(pairs(`The page says "${Q1}" (<a href="${A}" class="x">the\nguide</a>).`), ONE);
    assert.deepEqual(pairs(`The page says "${Q1}" (<a href="https://a.example/Moore's_law" class="x">law</a>).`), [[Q1, "https://a.example/Moore's_law"]]);
  });

  it('does not drop a quote in a tag that is made for citations', () => {
    assert.deepEqual(pairs(`<citation url="${A}" quote="${Q1}"/>`), ONE);
    assert.deepEqual(pairs(`<quote source="${A}">${Q1}</quote>`).map((c) => c[1]), [A]);
    assert.deepEqual(pairs(`"${Q1}" <source url="${A}"/>`), ONE);
  });

  it('gives the second of two sources in a row to what the first one belongs to', () => {
    assert.deepEqual(pairs(`The page says "${Q1}".\nSources:\n- ${A}\n- ${B}\nThe mayor said "${Q2}"`).at(-1), [Q2, undefined]);
  });

  it('keeps links that start their sentence with it, also after an introduction and before a last link', () => {
    assert.deepEqual(pairs(`Three groups spoke. [Apple](${A}) CEO said "${Q1}". [Google](${B}) CEO said "${Q2}". [Read more](${C})`).slice(0, 2), TWO);
    assert.deepEqual(pairs(`The guide says "${Q1}". [Guide](${A}) The city is old. [City](${B}) The port says "${Q3}". [Port](${C})`), [ONE[0], ['The city is old. City', B], [Q3, C]]);
  });
});
