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
