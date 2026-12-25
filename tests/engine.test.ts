import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { DEFAULT_SOURCE_ADAPTERS } from '../src/adapters.js';
import { formatReportMarkdown, verifyOutput } from '../src/engine.js';
import { normalizeForMatch } from '../src/normalize.js';
import type { ClaimInput, VerificationInput, VerificationPolicy, VerifyOptions } from '../src/types.js';
import { fixture, html, mockFetch, privateLookup, testOptions, type MockRoutes } from './helpers.js';

const PAGE = 'https://news.example.org/bridge';
const ENGLISH = fixture('wikipedia-en.html');
const ARABIC = fixture('article-ar.html');

const GOOD_QUOTE = 'The Aurora Bridge is a steel cantilever bridge';

function claim(quote: string, extra: Partial<ClaimInput> = {}): ClaimInput {
  return { claim: `Source says: ${quote}`, sourceUrl: PAGE, quote, ...extra };
}

async function run(
  claims: ClaimInput[],
  routes: MockRoutes = { [PAGE]: html(ENGLISH) },
  options: VerifyOptions = {},
  policy?: Partial<VerificationPolicy>
) {
  const mock = mockFetch(routes);
  const report = await verifyOutput({ claims, policy }, testOptions(mock.fetchImpl, options));
  return { report, mock };
}

describe('verdicts', () => {
  it('VERIFIED when the quote is on the page', async () => {
    const { report } = await run([claim(GOOD_QUOTE)]);
    assert.equal(report.claims[0]?.verdict, 'VERIFIED');
    assert.equal(report.claims[0]?.method, 'html_page');
    assert.equal(report.decision, 'PASS');
    assert.equal(report.passed, true);
  });

  it('matches across a removed citation marker and ignores punctuation and case', async () => {
    const { report } = await run([claim('the aurora bridge is a STEEL cantilever bridge it carries traffic over the ship canal')]);
    assert.equal(report.claims[0]?.verdict, 'VERIFIED');
  });

  it('matches text from an infobox table', async () => {
    const { report } = await run([claim('Total length 1,149 metres')]);
    assert.equal(report.claims[0]?.verdict, 'VERIFIED');
  });

  it('verifies a French quote on a page that writes its accents as entities', async () => {
    const page = html('<p>Le caf&eacute; a &eacute;t&eacute; invent&eacute; ailleurs, au c&#156;ur de l&rsquo;Arabie.</p>');
    const { report } = await run([claim('Le caf\u00E9 a \u00E9t\u00E9 invent\u00E9 ailleurs, au c\u0153ur de l\u2019Arabie')], { [PAGE]: page });
    assert.equal(report.claims[0]?.verdict, 'VERIFIED');
  });

  it('does not match script text or comments', async () => {
    const { report } = await run([claim('Hidden script sentence for the test')]);
    assert.equal(report.claims[0]?.verdict, 'REJECTED_QUOTE_NOT_FOUND');
  });

  it('REJECTED_QUOTE_NOT_FOUND when the quote is only part of a longer word', async () => {
    const { report } = await run([claim('is listed as a concat')]);
    assert.equal(report.claims[0]?.verdict, 'REJECTED_QUOTE_NOT_FOUND');
    const inCategory = await run([claim('Its cat is listed as a concatenation')]);
    assert.equal(inCategory.report.claims[0]?.verdict, 'REJECTED_QUOTE_NOT_FOUND');
  });

  it('REJECTED_QUOTE_NOT_FOUND carries the closest snippet from the page', async () => {
    const { report } = await run([claim('The bridge was designed by Ada Quill and opened in 1932')]);
    const result = report.claims[0]!;
    assert.equal(result.verdict, 'REJECTED_QUOTE_NOT_FOUND');
    assert.ok(result.closestSnippet?.includes('Harlan Voss'));
    assert.equal(report.decision, 'BLOCK');
    assert.equal(report.passed, false);
  });

  it('REJECTED_NO_SOURCE in strict mode when there is no URL', async () => {
    const { report, mock } = await run([{ claim: 'Revenue doubled to 40 million last year' }]);
    assert.equal(report.claims[0]?.verdict, 'REJECTED_NO_SOURCE');
    assert.equal(report.decision, 'BLOCK');
    assert.equal(mock.calls.length, 0);
  });

  it('UNSUPPORTED_CLAIM with a warning when there is no URL in lenient mode', async () => {
    const { report } = await run([{ claim: 'Revenue doubled to 40 million last year' }], undefined, {}, { strictMode: false });
    assert.equal(report.claims[0]?.verdict, 'UNSUPPORTED_CLAIM');
    assert.equal(report.decision, 'WARN');
    assert.equal(report.passed, true);
    assert.ok(report.warningCount >= 1);
  });

  it('REJECTED_POLICY_VIOLATION for a blocked domain, without fetching', async () => {
    const { report, mock } = await run([claim(GOOD_QUOTE)], undefined, {}, { blockedDomains: ['example.org'] });
    assert.equal(report.claims[0]?.verdict, 'REJECTED_POLICY_VIOLATION');
    assert.equal(report.decision, 'BLOCK');
    assert.equal(mock.calls.length, 0);
  });

  it('REJECTED_POLICY_VIOLATION for a banned phrase', async () => {
    const { report } = await run(
      [claim(GOOD_QUOTE)],
      undefined,
      {},
      { bannedPhrases: [{ phrase: 'steel cantilever', reason: 'test ban' }] }
    );
    assert.equal(report.claims[0]?.verdict, 'REJECTED_POLICY_VIOLATION');
    assert.ok(report.policyFindings.some((f) => f.severity === 'error'));
  });

  for (const url of ['http://127.0.0.1/admin', 'http://user:pw@news.example.org/bridge', 'ftp://news.example.org/x', 'http://localhost/x']) {
    it(`REJECTED_UNREACHABLE_SOURCE for unsafe URL ${url}`, async () => {
      const { report, mock } = await run([claim(GOOD_QUOTE, { sourceUrl: url })]);
      assert.equal(report.claims[0]?.verdict, 'REJECTED_UNREACHABLE_SOURCE');
      assert.equal(mock.calls.length, 0);
    });
  }

  it('REJECTED_UNREACHABLE_SOURCE when DNS returns a private address', async () => {
    const { report, mock } = await run([claim(GOOD_QUOTE)], undefined, { lookup: privateLookup });
    assert.equal(report.claims[0]?.verdict, 'REJECTED_UNREACHABLE_SOURCE');
    assert.equal(mock.calls.length, 0);
  });

  it('REJECTED_UNREACHABLE_SOURCE with the error message on HTTP 404', async () => {
    const { report } = await run([claim(GOOD_QUOTE)], { [PAGE]: { status: 404, body: 'gone' } });
    assert.equal(report.claims[0]?.verdict, 'REJECTED_UNREACHABLE_SOURCE');
    assert.match(report.claims[0]!.reason, /HTTP 404/);
  });

  it('REJECTED_UNREACHABLE_SOURCE on a network error after retries', async () => {
    const { report, mock } = await run([claim(GOOD_QUOTE)], { [PAGE]: { error: new TypeError('fetch failed') } });
    assert.equal(report.claims[0]?.verdict, 'REJECTED_UNREACHABLE_SOURCE');
    assert.equal(mock.calls.length, 2);
  });

  it('REJECTED_UNREACHABLE_SOURCE for an unsupported content type', async () => {
    const { report } = await run([claim(GOOD_QUOTE)], {
      [PAGE]: { body: new Uint8Array([1, 2, 3]), headers: { 'content-type': 'application/pdf' } }
    });
    assert.equal(report.claims[0]?.verdict, 'REJECTED_UNREACHABLE_SOURCE');
    assert.match(report.claims[0]!.reason, /unsupported content type/);
  });

  it('REJECTED_QUOTE_NOT_FOUND for a needle shorter than minQuoteLength, without fetching', async () => {
    const { report, mock } = await run([claim('too short')]);
    assert.equal(report.claims[0]?.verdict, 'REJECTED_QUOTE_NOT_FOUND');
    assert.equal(mock.calls.length, 0);
  });

  it('counts normalized characters without spaces against minQuoteLength', async () => {
    const quote = 'a steel cantilever';
    const lenient = await run([claim(quote)], undefined, {}, { minQuoteLength: 15 });
    assert.equal(lenient.report.claims[0]?.verdict, 'VERIFIED');
    const strict = await run([claim(quote)], undefined, {}, { minQuoteLength: 40 });
    assert.equal(strict.report.claims[0]?.verdict, 'REJECTED_QUOTE_NOT_FOUND');
    assert.equal(strict.mock.calls.length, 0);
  });
});

describe('claims without a quote', () => {
  const text = 'The Aurora Bridge is a steel cantilever bridge';

  it('VERIFIED when the claim text itself is on the page', async () => {
    const { report } = await run([{ claim: text, sourceUrl: PAGE }]);
    assert.equal(report.claims[0]?.verdict, 'VERIFIED');
  });

  it('REJECTED_QUOTE_NOT_FOUND in strict mode when the claim text is not on the page', async () => {
    const { report } = await run([{ claim: 'The Aurora Bridge was painted bright green in 1990', sourceUrl: PAGE }]);
    assert.equal(report.claims[0]?.verdict, 'REJECTED_QUOTE_NOT_FOUND');
  });

  it('UNSUPPORTED_CLAIM in lenient mode, with a reason about the missing direct quote', async () => {
    const { report } = await run(
      [{ claim: 'The Aurora Bridge was painted bright green in 1990', sourceUrl: PAGE }],
      undefined,
      {},
      { strictMode: false }
    );
    assert.equal(report.claims[0]?.verdict, 'UNSUPPORTED_CLAIM');
    assert.match(report.claims[0]!.reason, /direct quote/i);
    assert.equal(report.decision, 'WARN');
  });
});

describe('Arabic matching', () => {
  const routes: MockRoutes = { [PAGE]: html(ARABIC) };

  it('verifies a plain quote against a diacritized, tatweel and Indic-digit page', async () => {
    const { report } = await run([claim('\u0627\u0633\u0633\u062A \u0627\u0644\u0645\u0643\u062A\u0628\u0629 \u0627\u0644\u0648\u0637\u0646\u064A\u0629 \u0641\u064A \u0645\u062F\u064A\u0646\u0629 \u0627\u0644\u0627\u0633\u0643\u0646\u062F\u0631\u064A\u0629 \u0633\u0646\u0629 1952')], routes);
    assert.equal(report.claims[0]?.verdict, 'VERIFIED');
  });

  it('folds alef maqsura and hamza forms', async () => {
    const { report } = await run([claim('\u0627\u0644\u0645\u0647\u0646\u062F\u0633 \u0645\u0635\u0637\u0641\u064A \u062D\u0633\u0646 \u0648\u0627\u0641\u062A\u062A\u062D\u062A \u0644\u0644\u062C\u0645\u0647\u0648\u0631')], routes);
    assert.equal(report.claims[0]?.verdict, 'VERIFIED');
  });

  it('rejects a quote with a different number', async () => {
    const { report } = await run([claim('\u0627\u0644\u0645\u0643\u062A\u0628\u0629 \u0627\u0644\u0648\u0637\u0646\u064A\u0629 \u0641\u064A \u0645\u062F\u064A\u0646\u0629 \u0627\u0644\u0627\u0633\u0643\u0646\u062F\u0631\u064A\u0629 \u0633\u0646\u0629 1953')], routes);
    assert.equal(report.claims[0]?.verdict, 'REJECTED_QUOTE_NOT_FOUND');
  });
});

describe('exactArabic', () => {
  const routes: MockRoutes = { [PAGE]: html('<p>جلس الطالب على الكرسي في المدرسة القديمة</p>') };
  const exact = claim('جلس الطَّالب على الكرسي في المدرسة');
  const loose = claim('جلس الطالب علي الكرسي في المدرسه');

  it('is off by default: ى equals ي and ة equals ه', async () => {
    const { report } = await run([exact, loose], routes);
    assert.deepEqual(report.claims.map((c) => c.verdict), ['VERIFIED', 'VERIFIED']);
  });

  it('tells the letters apart when it is on, and still ignores diacritics', async () => {
    const { report } = await run([exact, loose], routes, {}, { exactArabic: true });
    assert.deepEqual(report.claims.map((c) => c.verdict), ['VERIFIED', 'REJECTED_QUOTE_NOT_FOUND']);
  });

  it('does not reuse a cached result of the looser comparison', async () => {
    const cache = new Map<string, { url: string; checkedAt: string }>();
    await run([loose], routes, { cache });
    const { report } = await run([loose], routes, { cache }, { exactArabic: true });
    assert.equal(report.claims[0]?.verdict, 'REJECTED_QUOTE_NOT_FOUND');
  });
});

describe('allowOmissions', () => {
  const filler = (length: number) => 'word '.repeat(length / 5);
  const routes: MockRoutes = {
    [PAGE]: html(
      `<p>The tower was designed by two engineers and it was built by a large team of workers.</p><p>${filler(600)}</p><p>Painters return to it every seven years.</p>`
    )
  };
  const on = { allowOmissions: true };
  const verdictOf = async (quote: string, policy?: Partial<VerificationPolicy>) =>
    (await run([claim(quote)], routes, {}, policy)).report.claims[0]!;

  it('is off by default', async () => {
    assert.equal((await verdictOf('The tower was designed ... by a large team')).verdict, 'REJECTED_QUOTE_NOT_FOUND');
  });

  for (const mark of ['...', '\u2026', '[...]', '[\u2026]', '(...)', '. . .', '....']) {
    it(`accepts ${mark} between two parts and says so`, async () => {
      const result = await verdictOf(`The tower was designed ${mark} by a large team`, on);
      assert.equal(result.verdict, 'VERIFIED');
      assert.match(result.reason, /2 parts.*not checked/);
    });
  }

  it('ignores a mark at the start or the end', async () => {
    const result = await verdictOf('... designed by two engineers ...', on);
    assert.equal(result.verdict, 'VERIFIED');
    assert.match(result.reason, /word for word/);
  });

  it('rejects parts in another order, parts far apart and a part that is not on the page', async () => {
    for (const quote of [
      'by a large team of workers ... The tower was designed',
      'by a large team of workers ... Painters return to it',
      'The tower was designed ... by a small team of robots',
      'The tower was designed by two ... designed by two engineers'
    ]) {
      assert.equal((await verdictOf(quote, on)).verdict, 'REJECTED_QUOTE_NOT_FOUND', quote);
    }
  });

  it('rejects a part that is too short, and a quote that is only a mark', async () => {
    const result = await verdictOf('The tower ... by a large team of workers', on);
    assert.equal(result.verdict, 'REJECTED_QUOTE_NOT_FOUND');
    assert.match(result.reason, /too short/);
    assert.match((await verdictOf('... \u2026 ...', on)).reason, /too short/);
  });

  it('finds a later place when the first one is too far from the next part', async () => {
    const twice = { [PAGE]: html(`<p>a common opening phrase ${filler(600)} a common opening phrase then the real ending here</p>`) };
    const { report } = await run([claim('a common opening phrase ... the real ending here')], twice, {}, on);
    assert.equal(report.claims[0]?.verdict, 'VERIFIED');
  });

  it('does not pass a result found in parts to a check without the option', async () => {
    const cache = new Map<string, { url: string; checkedAt: string }>();
    const quote = 'The tower was designed ... by a large team';
    await run([claim(quote)], routes, { cache }, on);
    assert.equal(cache.size, 1);
    const { report } = await run([claim(quote)], routes, { cache });
    assert.equal(report.claims[0]?.verdict, 'REJECTED_QUOTE_NOT_FOUND');
  });
});

describe('dots that are on the page too', () => {
  const page = html('<p>He waited... No. Then he said "I never saw that man in my life" and left the room.</p>');
  const quote = 'He waited... No. Then he said "I never saw that man';

  it('finds the quote as it stands before it is cut into parts', async () => {
    const cache = new Map<string, { url: string; checkedAt: string }>();
    for (const allowOmissions of [false, true]) {
      const { report } = await run([claim(quote)], { [PAGE]: page }, { cache }, { allowOmissions });
      assert.equal(report.claims[0]?.verdict, 'VERIFIED');
      assert.doesNotMatch(report.claims[0]?.reason ?? '', /parts/);
    }
    assert.equal(cache.size, 1);
  });

  it('says why a quote with a short part is not found', async () => {
    const { report } = await run([claim('Then he said it ... No')], { [PAGE]: page }, {}, { allowOmissions: true });
    assert.equal(report.claims[0]?.verdict, 'REJECTED_QUOTE_NOT_FOUND');
    assert.match(report.claims[0]?.reason ?? '', /A part of the quote is too short to check: 2 characters/);
  });
});

describe('Wikipedia pages', () => {
  const wikiUrl = 'https://en.wikipedia.org/wiki/Aurora_Bridge';
  const wikiRoutes: MockRoutes = {
    'en.wikipedia.org/w/api.php': {
      body: JSON.stringify({
        query: { pages: { '1': { title: 'Aurora Bridge', extract: 'The Aurora Bridge is a steel cantilever bridge. It carries traffic over the ship canal.' } } }
      })
    },
    '/wiki/Aurora_Bridge': html(ENGLISH)
  };

  it('verifies from the API extract with method wikipedia_api', async () => {
    const { report } = await run([claim(GOOD_QUOTE, { sourceUrl: wikiUrl })], wikiRoutes);
    assert.equal(report.claims[0]?.verdict, 'VERIFIED');
    assert.equal(report.claims[0]?.method, 'wikipedia_api');
  });

  it('falls back to the page HTML for infobox text', async () => {
    const { report } = await run([claim('Total length 1,149 metres', { sourceUrl: wikiUrl })], wikiRoutes);
    assert.equal(report.claims[0]?.verdict, 'VERIFIED');
    assert.equal(report.claims[0]?.method, 'html_fallback');
  });

  it('REJECTED_UNREACHABLE_SOURCE for a missing page', async () => {
    const routes: MockRoutes = {
      'en.wikipedia.org/w/api.php': { body: JSON.stringify({ query: { pages: { '-1': { title: 'Nope', missing: '' } } } }) }
    };
    const { report } = await run([claim(GOOD_QUOTE, { sourceUrl: 'https://en.wikipedia.org/wiki/Nope' })], routes);
    assert.equal(report.claims[0]?.verdict, 'REJECTED_UNREACHABLE_SOURCE');
    assert.match(report.claims[0]!.reason, /does not exist|missing|not found/i);
  });
});

describe('changed figures', () => {
  const verdictOf = async (page: string, quote: string) => {
    const { fetchImpl } = mockFetch({ [PAGE]: html(`<html><body><p>${page}</p></body></html>`) });
    const report = await verifyOutput({ text: `It says "${quote}" [1].\n\n[1]: ${PAGE}\n` }, testOptions(fetchImpl));
    return report.claims[0]?.verdict;
  };

  it('are not verified, from the Markdown text to the report', async () => {
    const page = [
      'On May 3 200 protesters marched in the city.',
      'The result was -$5 million this year.',
      'The blast killed [20] people on Monday.',
      'The dish held 10<sup>6</sup> cells in all.',
      'About 1&nbsp;200&nbsp;000 people live there.'
    ].join('</p><p>');
    for (const quote of [
      '3200 protesters marched in the city',
      'The result was $5 million this year',
      'The blast killed [500] people on Monday',
      'The dish held 106 cells in all',
      'About 200,000 people live there'
    ]) {
      assert.equal(await verdictOf(page, quote), 'REJECTED_QUOTE_NOT_FOUND', quote);
    }
    for (const quote of [
      'On May 3 200 protesters marched in the city',
      'The result was \u2212$5 million this year',
      'The blast killed [20] people on Monday',
      'The dish held 10\u2076 cells in all',
      'About 1,200,000 people live there'
    ]) {
      assert.equal(await verdictOf(page, quote), 'VERIFIED', quote);
    }
  });
});

describe('sources that redirect', () => {
  const FINAL = 'https://hoax.example/story';
  const routes: MockRoutes = { [PAGE]: { location: FINAL }, [FINAL]: html(ENGLISH) };
  const verdictOf = async (policy: Partial<VerificationPolicy>, options: VerifyOptions = {}, quote = GOOD_QUOTE) => {
    const { report } = await run([claim(quote)], routes, options, policy);
    return { ...report.claims[0]!, findings: report.policyFindings, decision: report.decision };
  };

  it('names the host that was read', async () => {
    assert.match((await verdictOf({})).reason, /The source redirects to hoax\.example\.$/);
    assert.match((await verdictOf({}, {}, 'a quote that is not on this page')).reason, /redirects to hoax\.example\.$/);
  });

  it('says nothing about a redirect to the same site', async () => {
    const same: MockRoutes = { 'https://example.org/a': { location: 'https://www.example.org/b' }, 'https://www.example.org/b': html(ENGLISH) };
    const { report } = await run([claim(GOOD_QUOTE, { sourceUrl: 'https://example.org/a' })], same);
    assert.equal(report.claims[0]?.verdict, 'VERIFIED');
    assert.doesNotMatch(report.claims[0]?.reason ?? '', /redirect/);
  });

  it('applies the domain lists to the final host', async () => {
    for (const policy of [{ blockedDomains: ['hoax.example'] }, { allowedDomains: ['news.example.org'] }]) {
      const result = await verdictOf(policy);
      assert.equal(result.verdict, 'REJECTED_POLICY_VIOLATION');
      assert.match(result.reason, /redirects\. Source domain "hoax\.example"/);
      assert.deepEqual(result.findings.map((f) => [f.ruleId, f.claimIndex]), [['domain-access', 0]]);
      assert.equal(result.decision, 'BLOCK');
    }
    assert.equal((await verdictOf({ allowedDomains: ['news.example.org', 'hoax.example'] })).verdict, 'VERIFIED');
  });

  it('applies the blocklist, and not the allowlist, when only "www." was added or removed', async () => {
    const bare = 'https://example.org/a';
    const www = 'https://www.example.org/b';
    for (const [from, to] of [[bare, www], [www, bare]] as const) {
      const blocked = new URL(to).hostname;
      const same: MockRoutes = { [from]: { location: to }, [to]: html(ENGLISH) };
      const cache = new Map<string, { url: string; checkedAt: string; finalUrl?: string }>();
      const check = async (policy: Partial<VerificationPolicy>) =>
        (await run([claim(GOOD_QUOTE, { sourceUrl: from })], same, { cache }, policy)).report.claims[0]!;

      assert.equal((await check({ allowedDomains: [new URL(from).hostname] })).verdict, 'VERIFIED');
      const cached = await check({ blockedDomains: [blocked] });
      assert.equal(cached.verdict, 'REJECTED_POLICY_VIOLATION');
      cache.clear();
      const fetched = await check({ blockedDomains: [blocked] });
      assert.equal(fetched.verdict, 'REJECTED_POLICY_VIOLATION');
      assert.match(fetched.reason, /is on the policy blocklist/);
    }
  });

  it('applies them to a cached result too', async () => {
    const cache = new Map<string, { url: string; checkedAt: string; finalUrl?: string }>();
    assert.equal((await verdictOf({}, { cache })).verdict, 'VERIFIED');
    assert.equal((await verdictOf({ blockedDomains: ['hoax.example'] }, { cache })).verdict, 'REJECTED_POLICY_VIOLATION');
    const again = await verdictOf({}, { cache });
    assert.equal(again.method, 'cache');
    assert.match(again.reason, /redirects to hoax\.example/);
  });

  it('leaves them out when the rules were replaced', async () => {
    assert.equal((await verdictOf({ blockedDomains: ['hoax.example'] }, { rules: [] })).verdict, 'VERIFIED');
  });
});

describe('links to one Wikipedia revision', () => {
  it('checks the revision and not the current article', async () => {
    const url = 'https://en.wikipedia.org/w/index.php?title=Dam&oldid=987654';
    const routes: MockRoutes = {
      'api.php': { body: JSON.stringify({ query: { pages: { 1: { extract: 'The dam holds nine hundred million litres.' } } } }), headers: { 'content-type': 'application/json' } },
      'oldid=987654': html('<p>The dam holds two hundred million litres.</p>')
    };
    const { report } = await run(
      [claim('holds nine hundred million litres', { sourceUrl: url }), claim('holds two hundred million litres', { sourceUrl: url })],
      routes
    );
    assert.deepEqual(report.claims.map((c) => c.verdict), ['REJECTED_QUOTE_NOT_FOUND', 'VERIFIED']);
  });
});

describe('caching', () => {
  it('fetches a page once per run when several claims cite it', async () => {
    const { report, mock } = await run([claim(GOOD_QUOTE), claim('Total length 1,149 metres'), claim('opened to traffic in 1932')]);
    assert.equal(report.verifiedClaims, 3);
    assert.equal(mock.calls.length, 1);
  });

  it('stores verified claims under sha256(url + newline + normalized needle) and reuses them', async () => {
    const cache = new Map<string, { url: string; checkedAt: string }>();
    await run([claim(GOOD_QUOTE)], undefined, { cache });
    const key = crypto.createHash('sha256').update(`${PAGE}\n${normalizeForMatch(GOOD_QUOTE)}`).digest('hex');
    assert.ok(cache.has(key), 'cache should hold the sha256 key');
    assert.equal(cache.get(key)?.url, PAGE);

    const second = await run([claim(GOOD_QUOTE)], { [PAGE]: { status: 500 } }, { cache });
    assert.equal(second.report.claims[0]?.verdict, 'VERIFIED');
    assert.equal(second.report.claims[0]?.method, 'cache');
    assert.equal(second.mock.calls.length, 0);
  });

  it('does not use the cache when useCache is false', async () => {
    const cache = new Map<string, { url: string; checkedAt: string }>();
    await run([claim(GOOD_QUOTE)], undefined, { cache });
    const second = await run([claim(GOOD_QUOTE)], { [PAGE]: { status: 404 } }, { cache, useCache: false });
    assert.equal(second.report.claims[0]?.verdict, 'REJECTED_UNREACHABLE_SOURCE');
  });

  it('never caches a rejected claim', async () => {
    const cache = new Map<string, { url: string; checkedAt: string }>();
    await run([claim('The bridge was designed by Ada Quill and opened in 1932')], undefined, { cache });
    assert.equal(cache.size, 0);
  });
});

describe('decision and score', () => {
  it('PASS with score 100 for no input', async () => {
    const report = await verifyOutput({ claims: [] }, testOptions(mockFetch({}).fetchImpl));
    assert.equal(report.decision, 'PASS');
    assert.equal(report.score, 100);
    assert.equal(report.totalClaims, 0);
  });

  it('refuses input without text or claims, for which nothing could be checked', async () => {
    const wrong: unknown[] = ['"A quote" (https://example.com)', undefined, null, {}, { txt: 'x' }, { text: null }, { text: 5 }, { claims: 'x' }];
    for (const input of wrong) {
      await assert.rejects(verifyOutput(input as VerificationInput, testOptions(mockFetch({}).fetchImpl)), TypeError);
    }
  });

  it('WARN when text was given but no claims were found', async () => {
    const report = await verifyOutput({ text: 'Nothing to see here.' }, testOptions(mockFetch({}).fetchImpl));
    assert.equal(report.totalClaims, 0);
    assert.equal(report.decision, 'WARN');
    assert.equal(report.passed, true);
    assert.equal(report.score, 100);
  });

  it('WARN for an unsupported claim next to a verified one', async () => {
    const mock = mockFetch({ [PAGE]: html(ENGLISH) });
    const report = await verifyOutput(
      {
        claims: [claim(GOOD_QUOTE), { claim: 'Only one such bridge exists' }],
        policy: { strictMode: false }
      },
      testOptions(mock.fetchImpl)
    );
    assert.equal(report.decision, 'WARN');
    assert.ok(report.warningCount >= 1);
  });

  it('BLOCK on a policy error even when no claim was rejected', async () => {
    const report = await verifyOutput(
      { text: 'This text mentions forbidden wording.', policy: { bannedPhrases: [{ phrase: 'forbidden wording', reason: 'test' }] } },
      testOptions(mockFetch({}).fetchImpl)
    );
    assert.equal(report.decision, 'BLOCK');
    assert.equal(report.passed, false);
  });

  it('score is the rounded percentage of verified claims', async () => {
    const wrong1 = 'The bridge was designed by Ada Quill and opened in 1932';
    const wrong2 = 'The Aurora Bridge was painted bright green in 1990';
    const oneOfThree = await run([claim(GOOD_QUOTE), claim(wrong1), claim(wrong2)]);
    assert.equal(oneOfThree.report.score, 33);
    assert.equal(oneOfThree.report.verifiedClaims, 1);
    assert.equal(oneOfThree.report.rejectedClaims, 2);
    const twoOfThree = await run([claim(GOOD_QUOTE), claim('Total length 1,149 metres'), claim(wrong1)]);
    assert.equal(twoOfThree.report.score, 67);
    const oneOfTwo = await run([claim(GOOD_QUOTE), claim(wrong1)]);
    assert.equal(oneOfTwo.report.score, 50);
  });

  it('applies no penalty for a policy error on the surrounding text', async () => {
    const mock = mockFetch({ [PAGE]: html(ENGLISH) });
    const report = await verifyOutput(
      {
        text: 'This text mentions forbidden wording.',
        claims: [claim(GOOD_QUOTE)],
        policy: { bannedPhrases: [{ phrase: 'forbidden wording', reason: 'test' }] }
      },
      testOptions(mock.fetchImpl)
    );
    assert.equal(report.decision, 'BLOCK');
    assert.equal(report.verifiedClaims, 1);
    assert.equal(report.score, 100);
  });

  it('has no trustScore field any more', async () => {
    const { report } = await run([claim(GOOD_QUOTE)]);
    assert.equal('trustScore' in report, false);
  });
});

describe('verifying text', () => {
  it('parses Markdown text, finds the quote and verifies it', async () => {
    const mock = mockFetch({ [PAGE]: html(ENGLISH) });
    const text = `The bridge is described as "a steel cantilever bridge" in [the article](${PAGE}).`;
    const report = await verifyOutput({ text }, testOptions(mock.fetchImpl));
    assert.equal(report.totalClaims, 1);
    assert.equal(report.claims[0]?.verdict, 'VERIFIED');
    assert.equal(report.decision, 'PASS');
  });

  it('checks each quoted span of a segment on its own', async () => {
    const mock = mockFetch({ [PAGE]: html(ENGLISH) });
    const text = `It says "a steel cantilever bridge" and "painted bright green in 1990" at [the article](${PAGE}).`;
    const report = await verifyOutput({ text }, testOptions(mock.fetchImpl));
    assert.equal(report.totalClaims, 2);
    assert.deepEqual(report.claims.map((c) => c.verdict), ['VERIFIED', 'REJECTED_QUOTE_NOT_FOUND']);
    assert.equal(mock.calls.length, 1);
  });
});

describe('formatReportMarkdown', () => {
  it('prints the heading, the summary line, claim bullets and policy findings without emoji', async () => {
    const mock = mockFetch({ [PAGE]: html(ENGLISH) });
    const report = await verifyOutput(
      {
        text: 'An unlikely phrase appears in the surrounding text.',
        claims: [claim(GOOD_QUOTE), claim('The bridge was designed by Ada Quill and opened in 1932')],
        policy: { bannedPhrases: [{ phrase: 'unlikely phrase', reason: 'x' }] }
      },
      testOptions(mock.fetchImpl)
    );
    const md = formatReportMarkdown(report);
    assert.ok(md.includes('## sanad: BLOCK'));
    assert.ok(md.includes('Verified 1 of 2 claims (score 50/100).'));
    assert.ok(md.includes('VERIFIED'));
    assert.ok(md.includes('REJECTED_QUOTE_NOT_FOUND'));
    assert.ok(md.includes(PAGE));
    assert.ok(md.includes(report.claims[1]!.reason));
    assert.ok(md.includes('Harlan Voss'));
    assert.ok(md.includes('unlikely phrase'));
    assert.ok(!/\p{Extended_Pictographic}/u.test(md));
  });

  it('prints PASS and WARN headings', async () => {
    const pass = await verifyOutput({ claims: [] }, testOptions(mockFetch({}).fetchImpl));
    assert.ok(formatReportMarkdown(pass).includes('## sanad: PASS'));
    const warn = await verifyOutput({ text: 'Nothing to see here.' }, testOptions(mockFetch({}).fetchImpl));
    assert.ok(formatReportMarkdown(warn).includes('## sanad: WARN'));
  });
});

describe('spaces around a source URL', () => {
  it('do not get a source past the domain lists', async () => {
    for (const space of ['', ' ', '\n', '\u00A0', '\uFEFF', '\u3000', '\u2028', ' \u2009']) {
      for (const sourceUrl of [space + PAGE, PAGE + space, space + PAGE + space]) {
        for (const policy of [{ blockedDomains: ['example.org'] }, { allowedDomains: ['other.example'] }]) {
          const { report, mock } = await run([claim(GOOD_QUOTE, { sourceUrl })], undefined, {}, policy);
          assert.equal(report.claims[0]?.verdict, 'REJECTED_POLICY_VIOLATION', JSON.stringify(sourceUrl));
          assert.equal(mock.calls.length, 0);
        }
        const { report } = await run([claim(GOOD_QUOTE, { sourceUrl })], undefined, {}, { allowedDomains: ['example.org'] });
        assert.equal(report.claims[0]?.verdict, 'VERIFIED', JSON.stringify(sourceUrl));
      }
    }
  });
});

describe('links to sections of one page', () => {
  const sections = ['', '#history', '#:~:text=steel%20cantilever', '#a?b#c'];

  it('read the page once, also when it is dead', async () => {
    const claims = sections.map((s) => claim(GOOD_QUOTE, { sourceUrl: PAGE + s }));
    const live = await run(claims);
    assert.deepEqual(live.report.claims.map((c) => [c.verdict, c.sourceUrl]), claims.map((c) => ['VERIFIED', c.sourceUrl]));
    assert.equal(live.mock.calls.length, 1);
    const dead = await run(claims, { [PAGE]: { status: 503 } });
    assert.deepEqual(new Set(dead.report.claims.map((c) => c.verdict)), new Set(['REJECTED_UNREACHABLE_SOURCE']));
    assert.equal(dead.mock.calls.length, 2);
  });

  it('are different pages for a query string and for an adapter of the caller', async () => {
    const claims = ['?p=1#x', '?p=2#x'].map((s) => claim(GOOD_QUOTE, { sourceUrl: PAGE + s }));
    assert.equal((await run(claims)).mock.calls.length, 2);
    const byFragment = {
      id: 'x', name: 'x', description: 'x', priority: 1,
      canHandle: () => true,
      fetchText: async (url: string) => ({ text: url.endsWith('#history') ? GOOD_QUOTE : 'nothing', method: 'x' })
    };
    const { report } = await run(sections.map((s) => claim(GOOD_QUOTE, { sourceUrl: PAGE + s })), {}, { adapters: [byFragment] });
    assert.deepEqual(report.claims.map((c) => c.verdict === 'VERIFIED'), [false, true, false, false]);
  });

  it('do not hand the page of one adapter to another', async () => {
    const noFragments = {
      id: 'x', name: 'x', description: 'x', priority: 50,
      canHandle: (url: string) => url === PAGE,
      fetchText: async () => ({ text: GOOD_QUOTE, method: 'x' })
    };
    for (const urls of [[`${PAGE}#page=3`, PAGE], [PAGE, `${PAGE}#page=3`]]) {
      const { report } = await run(urls.map((sourceUrl) => claim(GOOD_QUOTE, { sourceUrl })), { [PAGE]: { status: 404 } }, { adapters: [noFragments, ...DEFAULT_SOURCE_ADAPTERS] });
      assert.deepEqual(report.claims.map((c) => c.verdict === 'VERIFIED'), urls.map((url) => url === PAGE));
    }
  });
});
