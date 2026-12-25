import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePolicy } from '../src/engine.js';
import { extractNumbers } from '../src/normalize.js';
import { bannedPhrasesPolicyRule, domainAccessPolicyRule } from '../src/rules.js';

function domainFindings(url: string, policy: { allowedDomains?: string[]; blockedDomains?: string[] }) {
  return domainAccessPolicyRule.evaluate({ claims: [{ claim: 'x', sourceUrl: url }] }, resolvePolicy(policy));
}

function hasPhrase(text: string, phrase: string): boolean {
  const policy = resolvePolicy({ bannedPhrases: [{ phrase, reason: 'test' }] });
  return bannedPhrasesPolicyRule.evaluate({ text, claims: [] }, policy).length > 0;
}

describe('domain lists', () => {
  const ARABIC = '\u0645\u0648\u0642\u0639.\u0645\u0635\u0631';
  const spellings = ['bad.example', 'BAD.example', ' bad.example ', '*.bad.example', '.bad.example', 'bad.example.', 'https://bad.example', 'http://bad.example/', 'bad.example:8080'];

  for (const entry of spellings) {
    it(`reads the entry ${JSON.stringify(entry)}`, () => {
      for (const url of ['https://bad.example/x', 'https://bad.example./x', 'https://www.bad.example/x', 'https://bad.example:444/x']) {
        assert.equal(domainFindings(url, { blockedDomains: [entry] }).length, 1, url);
        assert.equal(domainFindings(url, { allowedDomains: [entry] }).length, 0, url);
      }
      assert.equal(domainFindings('https://notbad.example/x', { blockedDomains: [entry] }).length, 0);
      assert.equal(domainFindings('https://notbad.example/x', { allowedDomains: [entry] }).length, 1);
    });
  }

  it('compares names outside ASCII with and without punycode', () => {
    const punycode = new URL(`https://${ARABIC}/`).hostname;
    for (const entry of [ARABIC, punycode, `*.${ARABIC}`]) {
      for (const host of [ARABIC, punycode]) {
        assert.equal(domainFindings(`https://${host}/x`, { blockedDomains: [entry] }).length, 1);
        assert.equal(domainFindings(`https://${host}/x`, { allowedDomains: [entry] }).length, 0);
      }
    }
  });

  it('shows the allowlist as it was written', () => {
    assert.match(domainFindings('https://a.example/', { allowedDomains: [ARABIC] })[0]?.message ?? '', new RegExp(ARABIC));
  });

  it('reports an entry that is not a domain', () => {
    for (const entry of ['bad example', 'bad.example/team', '*', 'b*d.example', 'ftp://bad.example', '::1', 'me@bad.example']) {
      for (const list of ['allowedDomains', 'blockedDomains'] as const) {
        const findings = domainFindings('https://a.example/x', { [list]: ['a.example', entry] });
        const general = findings.filter((f) => f.claimIndex === undefined);
        assert.equal(general.length, 1, entry);
        assert.equal(general[0]?.severity, 'error');
        assert.ok(general[0]?.message.includes(entry) && general[0].message.includes(list), general[0]?.message);
      }
    }
  });

  it('does not turn the allowlist off when its only entry is empty', () => {
    assert.equal(domainFindings('https://a.example/x', { allowedDomains: [''] }).length, 1);
    assert.equal(domainFindings('https://a.example/x', { allowedDomains: ['', 'a.example'] }).length, 0);
    assert.equal(domainFindings('https://a.example/x', { blockedDomains: [''] }).length, 0);
  });
});

describe('banned phrases', () => {
  const found: Array<[string, string]> = [
    ['It is a MIRACLE cure.', 'miracle cure'],
    ['It is a miracle\ncure.', 'miracle cure'],
    ['> a miracle\n> cure', 'miracle cure'],
    ['It is a **miracle** cure.', 'miracle cure'],
    ['It is a _miracle_ `cure`.', 'miracle cure'],
    ['It is a miracle\u00A0 cure.', 'miracle  cure'],
    ['It is a mira\u00ADcle cure.', 'miracle cure'],
    ['It can\u2019t fail.', "can't fail"],
    ["It can't fail.", 'can\u2019t fail'],
    ['There are miracle cures.', 'miracle cure'],
    ['It is guaranteed.', 'guarantee'],
    ['\u0647\u0630\u0627 \u0634\u0650\u0641\u064E\u0627\u0621 \u062A\u064E\u0627\u0645\u0651', '\u0634\u0641\u0627\u0621 \u062A\u0627\u0645'],
    ['\u0627\u0641\u0636\u0644 \u062F\u0648\u0627\u0621', '\u0623\u0641\u0636\u0644 \u062F\u0648\u0627\u0621'],
    ['\u5B83\u6CBB\u6108\u764C\u75C7\u4E86', '\u6CBB\u6108\u764C\u75C7'],
    ['We use C++ here.', 'C++'],
    ['set my_var_name here', 'my_var_name'],
    ['the **5*** hotel', '5*']
  ];
  const absent: Array<[string, string]> = [
    ['Vitamin C helps.', 'C++'],
    ['There is 1 bridge.', '$1'],
    ['There are 5 hotels.', '5*'],
    ['A miracle. Cure it.', 'miracle cure'],
    ['Nothing to see here.', '\u200B'],
    ['Nothing to see here.', '  ']
  ];
  for (const [text, phrase] of found) it(`finds ${JSON.stringify(phrase)} in ${JSON.stringify(text)}`, () => assert.equal(hasPhrase(text, phrase), true));
  for (const [text, phrase] of absent) it(`does not find ${JSON.stringify(phrase)} in ${JSON.stringify(text)}`, () => assert.equal(hasPhrase(text, phrase), false));

  it('reads long texts quickly', () => {
    for (const unit of ['*', '_a', '> ', '` ', '\n>', '\u064E']) {
      const started = performance.now();
      hasPhrase(unit.repeat(200_000 / unit.length), 'miracle cure');
      assert.ok(performance.now() - started < 3000, unit);
    }
  });
});

describe('numbers with something attached', () => {
  const cases: Array<[string, string[]]> = [
    ['Revenue rose to $50bn in May', ['50']],
    ['It weighs 5kg and grew 40x', ['5', '40']],
    ['1.2m users and 1.25million visits', ['1.2', '1.25']],
    ['In the 1990s at 50km/h with 8GB', ['1990', '50', '8']],
    ['It costs $5K for 10K users', ['5', '10']],
    ['50% of them', ['50%']],
    ['\u0665\u0660\u0643\u0645', ['50']],
    ['The 1st, 2nd, 3rd and 20th century', []],
    ['Le 1er \u00E9tage du 19e si\u00E8cle, la 12\u00E8me fois', []],
    ['A 3D printer, a 4K screen, 5G and 2FA', []],
    ['Use 1Password or B2B at commit 3f2a9bc', []]
  ];
  for (const [text, expected] of cases) it(JSON.stringify(text), () => assert.deepEqual(extractNumbers(text), expected));

  it('reads long texts quickly', () => {
    for (const unit of ['1', '1a', 'a1', '1,', '1.', '$', '1 ']) {
      const started = performance.now();
      extractNumbers(unit.repeat(200_000 / unit.length));
      extractNumbers(`${unit.repeat(200_000 / unit.length)}st`);
      assert.ok(performance.now() - started < 3000, unit);
    }
  });
});

describe('entries that hold more than one domain', () => {
  const entries = ['a.example,bad.example', 'a.example;bad.example', "'bad.example'", '"bad.example"', 'bad.example,', '$DOMAIN', '(bad.example)',
    'a.example\nbad.example', 'a.example\tbad.example', '\u201Cbad.example\u201D', '\u00ABbad.example\u00BB', 'a.example\u060Cbad.example', 'a.example\uFF0Cbad.example', 'bad..example'];
  for (const entry of entries) {
    it(`refuses ${JSON.stringify(entry)}`, () => {
      const findings = domainFindings('https://bad.example/x', { blockedDomains: [entry] });
      assert.deepEqual(findings.map((f) => [f.severity, f.claimIndex]), [['error', undefined]]);
    });
  }
  it('keeps names that are valid', () => {
    for (const entry of ['ru', 'a_b.example', '_x.example', '-a.example', 'a--b.example', '1.2.3.4', '[2606:4700::1]', 'https://[2606:4700::1]:8443/', '\u05E6\u05D4\u05F4\u05DC.example', 'l\u00B7l.example', 'example\u3002com', '\u2665.example']) {
      assert.deepEqual(domainFindings('https://ok.test/x', { blockedDomains: [entry] }), [], entry);
      const host = new URL(entry.startsWith('https') ? entry : `http://${entry}`).hostname;
      assert.equal(domainFindings(`https://${host}/x`, { blockedDomains: [entry] }).length, 1, entry);
    }
  });
});
