import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  containsQuote,
  extractDomain,
  extractNumbers,
  extractRiskyWords,
  findClosestSnippet,
  hasBracketedFigure,
  htmlToPlainText,
  normalizeForMatch,
  normalizeSpaces
} from '../src/normalize.js';

describe('normalizeForMatch', () => {
  it('lowercases and collapses punctuation and whitespace into single spaces', () => {
    assert.equal(normalizeForMatch('  Hello,   WORLD!!\n\tAgain.  '), 'hello world again');
  });

  it('returns an empty string for empty or punctuation-only input', () => {
    assert.equal(normalizeForMatch(''), '');
    assert.equal(normalizeForMatch(' ... --- !!! '), '');
  });

  it('applies NFKC before lowercasing', () => {
    assert.equal(normalizeForMatch('\uFB01nal \uFF21\uFF22\uFF23'), 'final abc');
  });

  it('removes citation markers of every supported form', () => {
    const text = 'Paris[12] is big[a] and old[note 3] indeed[citation needed].';
    assert.equal(normalizeForMatch(text), 'paris is big and old indeed');
  });

  it('keeps ordinary bracketed words', () => {
    assert.equal(normalizeForMatch('[hello world]'), 'hello world');
  });

  it('removes tatweel and Arabic diacritics', () => {
    assert.equal(normalizeForMatch('\u0645\u064F\u062D\u064E\u0645\u0651\u064E\u062F'), '\u0645\u062D\u0645\u062F');
    assert.equal(normalizeForMatch('\u0643\u0640\u062A\u0640\u0627\u0628'), '\u0643\u062A\u0627\u0628');
    assert.equal(normalizeForMatch('\u0647\u0670\u0630\u0627'), '\u0647\u0630\u0627');
  });

  it('folds alef variants, alef maqsura and teh marbuta', () => {
    assert.equal(normalizeForMatch('\u0623\u0625\u0622\u0671'), '\u0627\u0627\u0627\u0627');
    assert.equal(normalizeForMatch('\u0645\u0635\u0637\u0641\u0649'), '\u0645\u0635\u0637\u0641\u064A');
    assert.equal(normalizeForMatch('\u0645\u062F\u064A\u0646\u0629'), '\u0645\u062F\u064A\u0646\u0647');
  });

  it('maps Arabic-Indic and Eastern Arabic-Indic digits to ASCII digits', () => {
    assert.equal(
      normalizeForMatch('\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669 \u06F0\u06F1\u06F2\u06F3\u06F4\u06F5\u06F6\u06F7\u06F8\u06F9'),
      '0123456789 0123456789'
    );
  });

  it('makes a diacritized, tatweel-stretched, Indic-digit phrase equal its plain form', () => {
    const decorated = '\u0633\u064E\u0646\u064E\u0629\u064F \u0661\u0669\u0665\u0662';
    const plain = '\u0633\u0646\u0647 1952';
    assert.equal(normalizeForMatch(decorated), normalizeForMatch(plain));
  });
});

describe('what counts as the same text', () => {
  const on = (page: string, quote: string) => containsQuote(normalizeForMatch(page), normalizeForMatch(quote));
  const same: Array<[string, string]> = [
    ['about 1,200,000 people live here', '1,200,000 people live'],
    ['about 1\u202F200\u202F000 people live here', '1 200 000 people live'],
    ["about 1'200'000 people live here", '1,200,000 people live'],
    ['\u0646\u062D\u0648 \u0661\u066C\u0662\u0660\u0660 \u0634\u062E\u0635', '1,200 \u0634\u062E\u0635'],
    ['It opened in 1932, 200 people came', 'opened in 1932, 200 people'],
    ['reached \u22125% in May', 'reached -5% in May'],
    ['reached \u20135% in May', 'reached -5% in May'],
    ['open 1887\u20131889 only', 'open 1887-1889 only'],
    ['covid-19 cases rose', 'COVID 19 cases rose'],
    ['> The bridge was built\n> by the city in 1932', 'The bridge was built by the city in 1932'],
    ['where $p < 0.05$ holds', 'p < 0.05'],
    ['a price of \u20AC 50 million', '\u20AC50 million'],
    ['a price of $50 million', '50 million'],
    ['held 10^6 cells', 'held 10\u2076 cells'],
    ['held 10^-6 grams', 'held 10\u207B\u2076 grams'],
    ['short-term memory [13] and gated [7] networks', 'short-term memory and gated networks'],
    ['founded in 1820 [citation needed] by settlers', 'founded in 1820 by settlers'],
    ['The court held that it was void', '[T]he court held'],
    ['\u05D1\u05B0\u05BC\u05E8\u05B5\u05D0\u05E9\u05B4\u05C1\u05D9\u05EA \u05D1\u05E8\u05D0', '\u05D1\u05E8\u05D0\u05E9\u05D9\u05EA \u05D1\u05E8\u05D0'],
    ['1\uFE0F\u20E3 more thing', '1 more thing'],
    ['\u6771\u4EAC\u30BF\u30EF\u30FC\u306F1958\u5E74\u306B\u5B8C\u6210\u3057\u305F\u96FB\u6CE2\u5854\u3067\u3042\u308B', '1958\u5E74\u306B\u5B8C\u6210\u3057\u305F\u96FB\u6CE2\u5854'],
    ['\u8FD9\u662F\u4E16\u754C\u4E0A\n\u6700\u957F\u7684\u6865', '\u4E16\u754C\u4E0A\u6700\u957F\u7684\u6865'],
    ['\u0E2B\u0E2D\u0E19\u0E35\u0E49\u0E2A\u0E39\u0E07\u0E21\u0E32\u0E01', '\u0E19\u0E35\u0E49\u0E2A\u0E39\u0E07']
  ];
  const different: Array<[string, string]> = [
    ['about 1,200,000 people live here', '200,000 people live'],
    ['about 1 200 000 people live here', '200 000 people live'],
    ["about 1'200'000 people live here", "200'000 people live"],
    ['between 3-5% of them', '3.5% of them'],
    ['fell to 3.25 percent', 'fell to 3'],
    ['was 0.5 percent', '5 percent'],
    ['reached -12 degrees', 'reached 12 degrees'],
    ['now -12 degrees', '12 degrees'],
    ['p < 0.05 here', 'p > 0.05 here'],
    ['costs \u00A3900 now', 'costs \u20AC900 now'],
    ['rose 12% in May', 'rose 12 in May'],
    ['held 10^6 cells', '6 cells'],
    ['held 10^6 cells', 'held 106 cells'],
    ['held 10^-6 grams', 'held 10^6 grams'],
    ['[2019] UKSC 41 was decided', '[2018] UKSC 41 was decided'],
    ['\u092F\u0939 \u0926\u093E\u0928 \u092C\u0921\u093C\u093E \u0939\u0948', '\u092F\u0939 \u0926\u093F\u0928 \u092C\u0921\u093C\u093E \u0939\u0948'],
    ['\u0E40\u0E2A\u0E37\u0E2D\u0E2A\u0E2D\u0E07\u0E15\u0E31\u0E27', '\u0E40\u0E2A\u0E37\u0E49\u0E2D\u0E2A\u0E2D\u0E07\u0E15\u0E31\u0E27'],
    ['\u6771\u4EAC\u306F1958\u5E74\u306B\u5B8C\u6210', '958\u5E74\u306B\u5B8C\u6210']
  ];
  for (const [page, quote] of same) it(`finds ${JSON.stringify(quote)} on ${JSON.stringify(page)}`, () => assert.equal(on(page, quote), true));
  for (const [page, quote] of different) it(`does not find ${JSON.stringify(quote)} on ${JSON.stringify(page)}`, () => assert.equal(on(page, quote), false));

  it('gives the same result when it is applied twice', () => {
    for (const [page, quote] of [...same, ...different]) {
      for (const text of [page, quote]) assert.equal(normalizeForMatch(normalizeForMatch(text)), normalizeForMatch(text), text);
    }
  });
});

describe('figures that must not change', () => {
  const on = (page: string, quote: string) => {
    const options = { bracketedFigures: hasBracketedFigure(quote) };
    return containsQuote(normalizeForMatch(page, options), normalizeForMatch(quote, options));
  };
  const groups: Record<string, { found: Array<[string, string]>; notFound: Array<[string, string]> }> = {
    'two numbers next to each other are not one number': {
      found: [
        ['On May 3 200 protesters marched', '3 200 protesters marched'],
        ['May 3, 200 protesters marched', '200 protesters marched'],
        ['about 1,200,000 people', '1 200 000 people'],
        ['about 1200000 people', '1 200 000 people'],
        ['about 1\u00A0200\u00A0000 people', '1,200,000 people'],
        ['about 1\u00A0200 people', '1 200 people'],
        ['In 1932 200,000 people came', '200,000 people came'],
        ['In 1932 200 000 people came', '200 000 people came'],
        ['On May 3 200,000 people came', '200,000 people came']
      ],
      notFound: [
        ['On May 3 200 protesters marched', '3200 protesters marched'],
        ['On May 3 200 protesters marched', '3,200 protesters marched'],
        ['Chapter 5 200 people attended', '5200 people attended'],
        ['On May 3 200 000 marched', '3,200,000 marched'],
        ['May 3, 200 protesters marched', '3 200 protesters marched'],
        ['see pages 3-200 of it', '3200 of it'],
        ['see pages 3-200 of it', '3 200 of it'],
        ['about 1 200 people', '200 people'],
        ['about 1 200\u00A0000 people', '200,000 people']
      ]
    },
    'a sign is not lost': {
      found: [
        ['was -$5 million', 'was \u2212$5 million'],
        ['was -$5 million', 'was $-5 million'],
        ['was \u2212US$5 million', 'was -US$5 million'],
        ['reached \u2212 40 degrees', 'reached -40 degrees'],
        ['it was *\u22125* there', 'it was -5 there'],
        ['error of \u00B1 5 percent', 'error of +/-5 percent'],
        ['was 5 \u00B1 2 kg', 'was 5\u00B12 kg']
      ],
      notFound: [
        ['was -$5 million', 'was $5 million'],
        ['was \u2212\u20AC5 million', 'was \u20AC5 million'],
        ['was -$5 million', '5 million'],
        ['was $\u22125 million', 'was $5 million'],
        ['was \u2212US$5 million', 'was US$5 million'],
        ['reached \u2212 40 degrees', 'reached 40 degrees'],
        ['reached \u201140 degrees', 'reached 40 degrees'],
        ['it was *\u22125* there', 'it was 5 there'],
        ['error of \u00B15 percent', 'error of 5 percent'],
        ['error of \u00B1 5 percent', '5 percent'],
        ['\u0628\u0644\u063A\u062A \u2212\u0665 \u062F\u0631\u062C\u0627\u062A', '\u0628\u0644\u063A\u062A 5 \u062F\u0631\u062C\u0627\u062A'],
        ['costs < $5 now', 'costs > $5 now']
      ]
    },
    'a dash that is no sign makes no difference': {
      found: [
        ['n \u2212 1 degrees of freedom', 'n - 1 degrees of freedom'],
        ['so 10 \u2212 4 is 6', 'so 10 - 4 is 6'],
        ['from 5%\u201310% now', 'from 5%-10% now'],
        ['from 5 \u20AC\u201310 \u20AC now', 'from 5 \u20AC-10 \u20AC now'],
        ['made **5**-10 cakes', 'made 5-10 cakes'],
        ['it was cold \u2013 40 people came', '40 people came']
      ],
      notFound: []
    },
    'a point in front of a number counts': {
      found: [['p < .05 here', 'p < 0.05 here']],
      notFound: [
        ['rose .5 percent', 'rose 5 percent'],
        ['rose .5 percent', '5 percent'],
        ['fell -.5 percent', 'fell 0.5 percent']
      ]
    },
    'a number in brackets that stands apart is compared': {
      found: [
        ['killed [20] people', 'killed [20] people'],
        ['killed 20 people', 'killed [20] people'],
        ['short-term memory [13] and gated [7] networks', 'short-term memory [13] and gated [7] networks'],
        ['built in 1889 by them', 'built in 1889[12] by them']
      ],
      notFound: [
        ['killed [20] people', 'killed [500] people'],
        ['killed people', 'killed [500] people'],
        ['the number was [20]', 'the number was [500]'],
        ['holds on [2, 45] only', 'holds on [3, 99] only'],
        ['\u0642\u062A\u0644 [\u0662\u0660] \u0634\u062E\u0635\u0627', '\u0642\u062A\u0644 [\u0665\u0660\u0660] \u0634\u062E\u0635\u0627'],
        ['in 1889 [12] people came', '12 people came']
      ]
    }
  };
  for (const [name, { found, notFound }] of Object.entries(groups)) {
    it(name, () => {
      for (const [page, quote] of found) assert.equal(on(page, quote), true, `${quote} | on: ${page}`);
      for (const [page, quote] of notFound) assert.equal(on(page, quote), false, `${quote} | not on: ${page}`);
    });
  }
});

describe('containsQuote', () => {
  const page = normalizeForMatch('The category list includes a cat, a concat helper and 1932.');

  it('matches a whole-token phrase', () => {
    assert.equal(containsQuote(page, normalizeForMatch('a cat')), true);
    assert.equal(containsQuote(page, normalizeForMatch('The category list')), true);
    assert.equal(containsQuote(page, normalizeForMatch('and 1932')), true);
  });

  it('does not match a quote that sits inside a longer word', () => {
    assert.equal(containsQuote(normalizeForMatch('the category'), normalizeForMatch('cat')), false);
    assert.equal(containsQuote(normalizeForMatch('a concat helper'), normalizeForMatch('cat helper')), false);
    assert.equal(containsQuote(normalizeForMatch('the category list'), normalizeForMatch('the cat')), false);
  });

  it('does not match a number inside a longer number', () => {
    assert.equal(containsQuote(normalizeForMatch('opened in 19321'), normalizeForMatch('opened in 1932')), false);
  });

  it('returns false for an empty quote', () => {
    assert.equal(containsQuote(page, ''), false);
  });
});

describe('extractNumbers', () => {
  it('finds ASCII numbers, percentages and thousands separators', () => {
    assert.deepEqual(extractNumbers('Grew 12.5% to 1,200 units'), ['12.5%', '1200']);
  });

  it('sees Arabic-Indic digits as ASCII digits', () => {
    assert.ok(extractNumbers('\u0633\u0646\u0629 \u0661\u0669\u0665\u0662').includes('1952'));
  });
});

describe('htmlToPlainText', () => {
  const source = [
    '<html><head><title>Hidden title</title></head><body>',
    '<!-- secret comment -->',
    '<p>First&nbsp;para &amp; &quot;quoted&quot; &#39;x&#39; &apos;y&apos; &lt;b&gt; &#65; &#x42;</p>',
    '<script>evil()</script><style>.a{}</style><noscript>noscript text</noscript>',
    '<template>template text</template><svg><text>svg text</text></svg>',
    '<p>Cited fact<sup class="reference"><a href="#n">[1]</a></sup> stays.</p>',
    '<div>Second</div>',
    '</body></html>'
  ].join('');
  const text = htmlToPlainText(source);

  it('drops head, comments, script, style, noscript, template and svg', () => {
    for (const hidden of ['Hidden title', 'secret comment', 'evil()', '.a{}', 'noscript text', 'template text', 'svg text']) {
      assert.ok(!text.includes(hidden), `should not contain "${hidden}"`);
    }
  });

  it('drops Wikipedia reference markers but keeps the sentence', () => {
    assert.ok(!text.includes('[1]'));
    assert.ok(text.includes('Cited fact'));
    assert.ok(text.includes('stays.'));
  });

  it('keeps other sup elements', () => {
    assert.ok(htmlToPlainText('<p>x<sup>2</sup> value</p>').includes('2'));
  });

  it('decodes named and numeric entities', () => {
    assert.ok(text.includes('First para & "quoted" \'x\' \'y\' <b> A B'));
  });

  it('decodes the letters of other languages', () => {
    const decode = (entities: string) => htmlToPlainText(`<p>${entities}</p>`);
    assert.equal(decode('Le caf&eacute; a &eacute;t&eacute; invent&eacute;, &Agrave; No&euml;l, &oelig;uvre'), 'Le caf\u00E9 a \u00E9t\u00E9 invent\u00E9, \u00C0 No\u00EBl, \u0153uvre');
    assert.equal(decode('Stra&szlig;e, ma&ntilde;ana, &Oslash;re'), 'Stra\u00DFe, ma\u00F1ana, \u00D8re');
    assert.equal(decode('&Lstrok;&oacute;d&zacute;, &ccaron;esk&yacute;, I&gbreve;d&inodot;r'), '\u0141\u00F3d\u017A, \u010Desk\u00FD, I\u011Fd\u0131r');
    assert.equal(decode('&alpha;&Omega; &Zcy;&dcy;'), '\u03B1\u03A9 \u0417\u0434');
  });

  it('keeps the case of a letter and leaves unknown names alone', () => {
    assert.equal(htmlToPlainText('&Eacute;&eacute; &Dagger;&dagger; AT&T; &nosuchname;'), '\u00C9\u00E9 \u2021\u2020 AT&T; &nosuchname;');
  });

  it('decodes &#128; to &#159; as windows-1252, like a browser', () => {
    assert.equal(htmlToPlainText('c&#156;ur l&#146;&#x8A;'), 'c\u0153ur l\u2019\u0160');
  });

  it('turns block elements into line breaks', () => {
    const lines = text.split('\n').map((l) => l.trim());
    assert.ok(lines.includes('Second'));
    assert.ok(lines.length >= 3);
  });

  it('reads the English fixture without markers, scripts or comments', async () => {
    const { fixture } = await import('./helpers.js');
    const plain = htmlToPlainText(fixture('wikipedia-en.html'));
    assert.ok(plain.includes('Total length'));
    assert.ok(plain.includes('1,149 metres'));
    assert.ok(!plain.includes('[1]'));
    assert.ok(!plain.includes('Hidden script sentence'));
    assert.ok(!plain.includes('navigation comment'));
    assert.ok(!plain.includes('Enable scripts'));
  });
});

describe('htmlToPlainText: markup that can mislead', () => {
  it('does not take attribute values for text', () => {
    assert.equal(htmlToPlainText('<p>The dam <img alt="cost > plan, they paid bribes"> is old.</p>'), 'The dam is old.');
    assert.equal(htmlToPlainText(`<p>The <a x-on:click="() => go('x > y')" title='a > b'>old</a> dam.</p>`), 'The old dam.');
    assert.equal(htmlToPlainText('<p title = "a > b">Text</p>'), 'Text');
  });

  it('is not confused by a stray quotation mark in a tag', () => {
    assert.equal(htmlToPlainText('<p>A <img alt="5" screen"> wide <b title=it\'s>thing</b> here.</p><p>Next.</p>'), 'A wide thing here.\nNext.');
    assert.equal(htmlToPlainText('<p>One <b title="open>two</b> three</p>'), 'One two three');
  });

  it('keeps text around "<" that is not a tag', () => {
    assert.equal(htmlToPlainText('<p>a < b and 3 <4, <3</p>'), 'a < b and 3 <4, <3');
  });

  it('keeps text after a custom element whose name starts like a dropped one', () => {
    assert.equal(htmlToPlainText('<p><svg-icon name="x"></svg-icon>Visible one</p><svg><text>no</text></svg><p>two</p>').replace(/\s+/g, ' '), 'Visible one two');
  });

  it('reads comments and scripts in the order in which they start', () => {
    assert.equal(htmlToPlainText('<p>One</p><script>document.write("<!--")</script><p>Two</p><!-- x --><p>Three</p>').replace(/\s+/g, ' '), 'One Two Three');
    assert.equal(htmlToPlainText('<p>One</p><!-- <script> --><p>Two</p><script>a()</script><p>Three</p>').replace(/\s+/g, ' '), 'One Two Three');
  });

  it('never shows script text, even in broken markup', () => {
    for (const page of [
      '<p>Before.</p><!-- oops <p>The dam holds <a href="/w">nine hundred</a> litres.</p><script>var a="secret words";</script>',
      '<head><script>document.write("</head>");var t="secret words"</script></head><p>Text</p>',
      '<svg><!-- </svg> --><text>secret words</text></svg><p>Text</p>',
      '<SCRIPT type="a>b">secret words</SCRIPT ><p>Text</p>'
    ]) {
      assert.ok(!htmlToPlainText(page).includes('secret words'), page);
    }
  });

  it('reads what a browser shows and nothing else', () => {
    // Each page was also read by Chromium, which shows "Seen text" and hides "secret words" in all of them.
    const pages = [
      '<p>Seen text</p><script>var a = "secret words";<p>secret words</p>',
      '<p>Seen text</p><style>.a{content:"secret words"}',
      '<p>Seen text</p><!-- <p>secret words</p>',
      '<p>Seen text</p><noscript><p>secret words</p>',
      '<p>Seen text</p><template><p>secret words</p>',
      '<p>Seen text</p><p title="secret words',
      '<script>a()</script foo><p>Seen text</p><script>"secret words"</script foo>',
      '<script>"secret words"</script/><p>Seen text</p>',
      '<!-- secret words --!><p>Seen text</p>',
      '<!--><p>Seen text</p>',
      '<!---><p>Seen text</p>',
      '<script><!-- document.write("<script>a()</script>"); "secret words" --></script><p>Seen text</p>',
      '<script>document.write("<!--")</script><p>Seen text</p>',
      '<template><template></template>secret words</template><p>Seen text</p>',
      '<my-menu><template shadowrootmode="open"><p>Seen text</p><template>secret words</template></template></my-menu>',
      '<iframe>secret words</iframe><p>Seen text</p>',
      '<!--[if IE]>secret words<![endif]--><!--[if !IE]><!--><p>Seen text</p><!--<![endif]-->',
      '<noscript><!-- secret words</noscript><p>Seen text</p>',
      '<title>How <!-- works</title><p>Seen text</p>',
      '<textarea><!-- code</textarea><p>Seen text</p>',
      '<a title="<!-- x"></a><p>Seen text</p>',
      '<div data-code="<script>"></div><p>Seen text</p>',
      '<head><title>t</title><body><p>Seen text</p>',
      '<svg><path d="M0"><p>Seen text</p>',
      '<svg><title>Icon</svg><p>Seen text</p><svg><title>B</title></svg>',
      '<svg><style/></svg><p>Seen text</p>'
    ];
    for (const page of pages) {
      const text = htmlToPlainText(page);
      assert.ok(text.includes('Seen text'), page);
      assert.ok(!text.includes('secret words'), page);
    }
  });

  it('drops footnote links, also around or beside each other', () => {
    for (const note of [
      '<sup><a href="#fn1">1</a></sup>',
      '<sup id="r1"><a class="fn" href="https://a.example/p#fn1">[1]</a></sup>',
      '<sup><a href="#fn1">1</a>, <a href="#fn2">2</a></sup>',
      '<a href="#fn3"><sup>3</sup></a>',
      '<sup class="note reference">4</sup>'
    ]) {
      assert.equal(htmlToPlainText(`<p>It grew quickly${note} after that.</p>`), 'It grew quickly after that.', note);
    }
  });

  it('marks an exponent, and keeps other superscripts as they are', () => {
    assert.equal(htmlToPlainText('10<sup>6</sup> and 10<sup>\u22126</sup>'), '10^6 and 10^\u22126');
    assert.equal(htmlToPlainText('in 1932.<sup>5</sup> Then'), 'in 1932. 5 Then');
    assert.equal(htmlToPlainText('5 m<sup>2</sup>, the 1<sup>st</sup>, CO<sub>2</sub>'), '5 m2, the 1st, CO2');
  });
});

describe('hostile pages', () => {
  // A cited page can be 5 MB long. With the earlier regular expressions some of these took minutes.
  const SIZE = 200_000;
  const units = [
    '<!--', '<a', '<a ', '<p ', '<a href="', '<a x=">" ', "<a x='", '<a x="', '<head ', '<script ', '<script>', '<style>', '<svg', '<svg>', '<template>', '<title>', '<textarea>a', '<script><!--<script>', '<!-->', '</script ', '<a title="<!--">',
    '<iframe>', '<noscript>', '<sup ', '<sup>', '<sup>1', '<sup class=a ', '<sup class= ', '<sup><a href="#', '<a href="#">', '<', '</', '&', '&#', ' ', '= "', '\n '
  ];
  for (const unit of units) {
    it(`reads ${SIZE} characters of ${JSON.stringify(unit)} quickly`, () => {
      const page = unit.repeat(SIZE / unit.length);
      const started = performance.now();
      htmlToPlainText(page);
      htmlToPlainText(`${page}>"'</sup></script>--></a>`);
      assert.ok(performance.now() - started < 3000);
    });
  }

  it('normalizes long repetitions and runs of combining marks quickly', () => {
    for (const unit of ['1 ', '1,', '123 ', '123,', '-', '- 1', '> ', '1 %', '$', '\u4E00', '1.', '1^', '[a]',
      '\u0301\u0316', '\u064E\u0651\u064B', '\uFF9E\u0301']) {
      const text = `a${unit.repeat(SIZE / unit.length)}`;
      const started = performance.now();
      normalizeForMatch(text);
      normalizeSpaces(text);
      assert.ok(performance.now() - started < 3000);
    }
  });
});

describe('kept helpers', () => {
  it('normalizeSpaces keeps an exponent apart from the number', () => {
    assert.equal(normalizeSpaces('held 10\u2076  cells on 5 m\u00B2'), 'held 10^6 cells on 5 m2');
  });

  it('normalizeSpaces collapses whitespace', () => {
    assert.equal(normalizeSpaces('  a \n\t b  '), 'a b');
  });

  it('extractDomain returns a lowercase host or null', () => {
    assert.equal(extractDomain('https://Docs.Example.com/x?y=1'), 'docs.example.com');
    assert.equal(extractDomain('not a url'), null);
  });

  it('extractRiskyWords matches whole English words and Arabic words', () => {
    assert.deepEqual(extractRiskyWords('This is the only option', ['only', 'record']), ['only']);
    assert.deepEqual(extractRiskyWords('It is lonely', ['only']), []);
    assert.deepEqual(extractRiskyWords('\u0647\u0630\u0627 \u0645\u0633\u062A\u062D\u064A\u0644', ['\u0645\u0633\u062A\u062D\u064A\u0644']), ['\u0645\u0633\u062A\u062D\u064A\u0644']);
  });

  it('extractRiskyWords does not find an Arabic word inside another word', () => {
    for (const text of ['يلعب الأولاد في الحديقة', 'هذه أولويات العمل', 'المواد الأولية', 'أولاد الحي']) {
      assert.deepEqual(extractRiskyWords(text), [], text);
    }
  });

  it('extractRiskyWords finds an Arabic word with prefixes, endings and diacritics', () => {
    for (const text of ['هو الأول في العالم', 'وأول من وصل', 'كان أوّل رئيس', 'أولها في باريس', 'بأول رحلة', 'للأول مرة']) {
      assert.deepEqual(extractRiskyWords(text), ['أول'], text);
    }
    assert.deepEqual(extractRiskyWords('هي المرة الأولى'), ['أولى']);
    assert.deepEqual(extractRiskyWords('هذه مهمة مستحيلة'), ['مستحيل']);
    for (const text of ['لن يحدث أبداً', 'لن يحدث أبدًا', 'لن يحدث أبدا.']) {
      assert.deepEqual(extractRiskyWords(text), ['أبداً'], text);
    }
  });

  it('extractRiskyWords uses word boundaries for other alphabets, and none for scripts without spaces', () => {
    assert.deepEqual(extractRiskyWords('Это первый мост', ['первый']), ['первый']);
    assert.deepEqual(extractRiskyWords('Это первыйдом', ['первый']), []);
    assert.deepEqual(extractRiskyWords('La première tour', ['Première']), ['Première']);
    assert.deepEqual(extractRiskyWords('这是世界上唯一的桥', ['唯一']), ['唯一']);
  });

  it('extractRiskyWords ignores an empty entry', () => {
    assert.deepEqual(extractRiskyWords('Any text', ['', ' ']), []);
  });

  it('findClosestSnippet returns the sentence with the most overlap', () => {
    const page = 'Bananas are yellow fruit grown in warm regions. The bridge was designed by Harlan Voss in 1930. Cats sleep a lot.';
    const snippet = findClosestSnippet(page, 'The bridge was designed by Ada Quill');
    assert.ok(snippet?.includes('Harlan Voss'));
  });

  it('findClosestSnippet returns undefined when nothing overlaps', () => {
    assert.equal(findClosestSnippet('Completely unrelated sentence about gardening tools.', 'quantum entanglement experiment'), undefined);
  });
});
