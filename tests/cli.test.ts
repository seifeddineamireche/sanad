import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main, type CliDeps } from '../src/cli.js';
import type { VerificationReport } from '../src/types.js';
import { html, mockFetch, publicLookup, type MockRoutes } from './helpers.js';

const PAGE = 'https://news.example.org/bridge';
const PAGE_HTML = '<html><body><p>The Aurora Bridge is a steel cantilever bridge.</p></body></html>';

const GOOD_MD = `The bridge is described as "a steel cantilever bridge" at ${PAGE} today.\n`;
const BAD_MD = `The bridge is described as "a painted bright green bridge" at ${PAGE} today.\n`;
const WARN_MD = 'Only one such bridge exists.\n';

interface Setup {
  files?: Record<string, string>;
  stdin?: string;
  routes?: MockRoutes;
  stdinTTY?: boolean;
  stdoutTTY?: boolean;
  env?: Record<string, string | undefined>;
}

function setup(options: Setup = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const mock = mockFetch(options.routes ?? { [PAGE]: html(PAGE_HTML) });
  const files = options.files ?? {};
  let stdinReads = 0;
  const deps: Partial<CliDeps> = {
    stdout: (s) => void out.push(s),
    stderr: (s) => void err.push(s),
    readFile: async (path) => {
      const content = files[path];
      if (content === undefined) {
        throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' });
      }
      return content;
    },
    readStdin: async () => {
      stdinReads += 1;
      return options.stdin ?? '';
    },
    isStdinTTY: options.stdinTTY ?? false,
    isStdoutTTY: options.stdoutTTY ?? false,
    env: options.env ?? {},
    verifyOptions: { fetchImpl: mock.fetchImpl, lookup: publicLookup, retryBaseDelayMs: 1, timeoutMs: 500, maxRetries: 2 }
  };
  return {
    deps,
    mock,
    stdout: () => out.join(''),
    stderr: () => err.join(''),
    stdinReads: () => stdinReads
  };
}

describe('exit codes', () => {
  it('exits 0 when every claim is verified', async () => {
    const s = setup({ files: { 'good.md': GOOD_MD } });
    assert.equal(await main(['check', 'good.md'], s.deps), 0);
    assert.equal(s.stderr(), '');
  });

  it('exits 1 when a claim is rejected', async () => {
    const s = setup({ files: { 'bad.md': BAD_MD } });
    assert.equal(await main(['check', 'bad.md'], s.deps), 1);
  });

  it('exits 0 on WARN by default and 1 with --fail-on warn', async () => {
    const files = { 'warn.md': WARN_MD };
    assert.equal(await main(['check', 'warn.md', '--lenient'], setup({ files }).deps), 0);
    assert.equal(await main(['check', 'warn.md', '--lenient', '--fail-on', 'warn'], setup({ files }).deps), 1);
  });

  it('exits 1 on BLOCK with --fail-on warn too', async () => {
    const s = setup({ files: { 'bad.md': BAD_MD } });
    assert.equal(await main(['check', 'bad.md', '--fail-on', 'warn'], s.deps), 1);
  });

  it('exits 0 on BLOCK with --fail-on never', async () => {
    const s = setup({ files: { 'bad.md': BAD_MD } });
    assert.equal(await main(['check', 'bad.md', '--fail-on', 'never'], s.deps), 0);
  });

  it('--lenient turns an uncited claim from BLOCK into WARN', async () => {
    const files = { 'warn.md': WARN_MD };
    const strict = setup({ files });
    assert.equal(await main(['check', 'warn.md'], strict.deps), 1);
    assert.match(strict.stdout(), /sanad: BLOCK/);
    const lenient = setup({ files });
    assert.equal(await main(['check', 'warn.md', '--lenient'], lenient.deps), 0);
    assert.match(lenient.stdout(), /sanad: WARN/);
    assert.match(lenient.stdout(), /\[WARN\]/);
  });

  it('exits 2 for an unknown option and prints one error line on stderr', async () => {
    const s = setup({ files: { 'good.md': GOOD_MD } });
    assert.equal(await main(['check', 'good.md', '--bogus'], s.deps), 2);
    assert.ok(s.stderr().trim().length > 0);
    assert.equal(s.stderr().trim().split('\n').length, 1);
    assert.equal(s.stdout(), '');
  });

  it('exits 2 for a file that cannot be read and names it', async () => {
    const s = setup();
    assert.equal(await main(['check', 'missing.md'], s.deps), 2);
    assert.match(s.stderr(), /missing\.md/);
  });

  it('exits 2 for invalid JSON input', async () => {
    const s = setup({ files: { 'broken.json': '{ not json' } });
    assert.equal(await main(['check', 'broken.json'], s.deps), 2);
    assert.ok(s.stderr().trim().length > 0);
  });

  it('exits 2 for an invalid policy file', async () => {
    const s = setup({ files: { 'good.md': GOOD_MD, 'policy.json': '[[' } });
    assert.equal(await main(['check', 'good.md', '--policy', 'policy.json'], s.deps), 2);
  });

  it('exits 2 for bad option values', async () => {
    const files = { 'good.md': GOOD_MD };
    assert.equal(await main(['check', 'good.md', '--fail-on', 'sometimes'], setup({ files }).deps), 2);
    assert.equal(await main(['check', 'good.md', '--format', 'xml'], setup({ files }).deps), 2);
    assert.equal(await main(['check', 'good.md', '--timeout', 'soon'], setup({ files }).deps), 2);
  });

  it('exits 2 and prints usage when no file is given and stdin is a TTY', async () => {
    const s = setup({ stdinTTY: true });
    assert.equal(await main(['check'], s.deps), 2);
    assert.match(s.stdout() + s.stderr(), /usage/i);
    assert.equal(s.stdinReads(), 0);
  });
});

describe('help and version', () => {
  it('--help and -h print usage and exit 0', async () => {
    for (const flag of ['--help', '-h']) {
      const s = setup();
      assert.equal(await main([flag], s.deps), 0);
      assert.match(s.stdout(), /usage/i);
      assert.match(s.stdout(), /sanad check/);
    }
  });

  it('--version and -v print a version number and exit 0', async () => {
    for (const flag of ['--version', '-v']) {
      const s = setup();
      assert.equal(await main([flag], s.deps), 0);
      assert.match(s.stdout().trim(), /^\d+\.\d+\.\d+/);
    }
  });
});

describe('output formats', () => {
  it('text format prints one [OK] or [FAIL] line per claim and a summary line', async () => {
    const good = setup({ files: { 'good.md': GOOD_MD } });
    await main(['check', 'good.md'], good.deps);
    assert.match(good.stdout(), /^\[OK\] /m);
    assert.match(good.stdout(), /sanad: PASS - 1 of 1 claims verified \(score 100\/100\)/);

    const bad = setup({ files: { 'bad.md': BAD_MD } });
    await main(['check', 'bad.md'], bad.deps);
    assert.match(bad.stdout(), /^\[FAIL\] /m);
    assert.ok(bad.stdout().includes(PAGE));
    assert.match(bad.stdout(), /sanad: BLOCK - 0 of 1 claims verified \(score 0\/100\)/);
  });

  it('cuts the claim text to 120 characters', async () => {
    const longQuote = 'a steel cantilever bridge ' + 'word '.repeat(60).trim();
    const md = `The page says "${longQuote}" at ${PAGE} today.\n`;
    const s = setup({ files: { 'long.md': md } });
    await main(['check', 'long.md'], s.deps);
    const line = s.stdout().split('\n').find((l) => l.startsWith('[FAIL]'));
    assert.ok(line, 'expected a [FAIL] line');
    assert.ok(line!.length <= '[FAIL] '.length + 120 + 3, `line is ${line!.length} characters`);
  });

  it('--format json prints one VerificationReport for one input', async () => {
    const s = setup({ files: { 'good.md': GOOD_MD } });
    assert.equal(await main(['check', 'good.md', '--format', 'json'], s.deps), 0);
    const report = JSON.parse(s.stdout()) as VerificationReport;
    assert.equal(report.decision, 'PASS');
    assert.equal(report.score, 100);
    assert.equal(report.totalClaims, 1);
    assert.equal(report.claims[0]?.verdict, 'VERIFIED');
  });

  it('--format json prints [{ file, report }] for several inputs', async () => {
    const s = setup({ files: { 'good.md': GOOD_MD, 'bad.md': BAD_MD } });
    assert.equal(await main(['check', 'good.md', 'bad.md', '--format', 'json'], s.deps), 1);
    const parsed = JSON.parse(s.stdout()) as Array<{ file: string; report: VerificationReport }>;
    assert.deepEqual(parsed.map((p) => p.file), ['good.md', 'bad.md']);
    assert.deepEqual(parsed.map((p) => p.report.decision), ['PASS', 'BLOCK']);
  });

  it('--format markdown prints the Markdown report', async () => {
    const s = setup({ files: { 'good.md': GOOD_MD } });
    assert.equal(await main(['check', 'good.md', '--format', 'markdown'], s.deps), 0);
    assert.match(s.stdout(), /## sanad: PASS/);
    assert.match(s.stdout(), /Verified 1 of 1 claims \(score 100\/100\)\./);
  });

  it('prints a == header per file when several files are checked', async () => {
    const s = setup({ files: { 'good.md': GOOD_MD, 'bad.md': BAD_MD } });
    await main(['check', 'good.md', 'bad.md'], s.deps);
    assert.match(s.stdout(), /^== good\.md/m);
    assert.match(s.stdout(), /^== bad\.md/m);
  });

  it('-q and --quiet print only the summary line', async () => {
    for (const flag of ['-q', '--quiet']) {
      const s = setup({ files: { 'good.md': GOOD_MD } });
      assert.equal(await main(['check', 'good.md', flag], s.deps), 0);
      const lines = s.stdout().trim().split('\n');
      assert.equal(lines.length, 1);
      assert.match(lines[0]!, /^sanad: PASS/);
    }
  });

  it('uses ANSI color only on a TTY without NO_COLOR', async () => {
    const files = { 'good.md': GOOD_MD };
    const tty = setup({ files, stdoutTTY: true });
    await main(['check', 'good.md'], tty.deps);
    assert.ok(tty.stdout().includes('\u001b['), 'expected color codes on a TTY');

    const noColor = setup({ files, stdoutTTY: true, env: { NO_COLOR: '1' } });
    await main(['check', 'good.md'], noColor.deps);
    assert.ok(!noColor.stdout().includes('\u001b['));

    const piped = setup({ files, stdoutTTY: false });
    await main(['check', 'good.md'], piped.deps);
    assert.ok(!piped.stdout().includes('\u001b['));
  });
});

describe('inputs', () => {
  it('reads stdin when no file is given', async () => {
    const s = setup({ stdin: GOOD_MD });
    assert.equal(await main(['check'], s.deps), 0);
    assert.equal(s.stdinReads(), 1);
    assert.match(s.stdout(), /sanad: PASS/);
  });

  it('reads stdin for a "-" file', async () => {
    const s = setup({ stdin: BAD_MD });
    assert.equal(await main(['check', '-'], s.deps), 1);
    assert.equal(s.stdinReads(), 1);
  });

  it('treats a .json file as a VerificationInput', async () => {
    const input = { claims: [{ claim: 'Bridge type', sourceUrl: PAGE, quote: 'a steel cantilever bridge' }] };
    const s = setup({ files: { 'in.json': JSON.stringify(input) } });
    assert.equal(await main(['check', 'in.json', '--format', 'json'], s.deps), 0);
    assert.equal((JSON.parse(s.stdout()) as VerificationReport).verifiedClaims, 1);
  });

  it('takes a policy from a JSON file given with --policy', async () => {
    const s = setup({ files: { 'good.md': GOOD_MD, 'policy.json': JSON.stringify({ blockedDomains: ['example.org'] }) } });
    assert.equal(await main(['check', 'good.md', '--policy', 'policy.json'], s.deps), 1);
    assert.match(s.stdout(), /^\[FAIL\] /m);
    assert.equal(s.mock.calls.length, 0);
  });

  it('--block-domain blocks a source domain without fetching', async () => {
    const s = setup({ files: { 'good.md': GOOD_MD } });
    assert.equal(await main(['check', 'good.md', '--block-domain', 'example.org'], s.deps), 1);
    assert.equal(s.mock.calls.length, 0);
  });

  it('--allow-domain rejects sources outside the list and accepts those inside', async () => {
    const files = { 'good.md': GOOD_MD };
    assert.equal(await main(['check', 'good.md', '--allow-domain', 'other.example'], setup({ files }).deps), 1);
    assert.equal(await main(['check', 'good.md', '--allow-domain', 'example.org'], setup({ files }).deps), 0);
    assert.equal(
      await main(['check', 'good.md', '--allow-domain', 'other.example', '--allow-domain', 'example.org'], setup({ files }).deps),
      0
    );
  });

  it('--exact-arabic tells teh marbuta from heh', async () => {
    const files = { 'a.md': `قال "في المدرسه القديمة" ${PAGE}\n` };
    const routes = { [PAGE]: html('<p>جلس في المدرسة القديمة</p>') };
    assert.equal(await main(['check', 'a.md'], setup({ files, routes }).deps), 0);
    assert.equal(await main(['check', 'a.md', '--exact-arabic'], setup({ files, routes }).deps), 1);
  });

  it('--allow-omissions accepts "..." inside a quote', async () => {
    const files = { 'a.md': `It is "The Aurora Bridge ... cantilever bridge" ${PAGE}\n` };
    assert.equal(await main(['check', 'a.md'], setup({ files }).deps), 1);
    assert.equal(await main(['check', 'a.md', '--allow-omissions'], setup({ files }).deps), 0);
  });

  it('--allow-private-hosts lets a localhost source be checked', async () => {
    const md = 'The bridge is described as "a steel cantilever bridge" at http://localhost:8080/bridge today.\n';
    const routes: MockRoutes = { 'http://localhost:8080/bridge': html(PAGE_HTML) };
    const blocked = setup({ files: { 'local.md': md }, routes });
    assert.equal(await main(['check', 'local.md'], blocked.deps), 1);
    assert.equal(blocked.mock.calls.length, 0);
    const allowed = setup({ files: { 'local.md': md }, routes });
    assert.equal(await main(['check', 'local.md', '--allow-private-hosts'], allowed.deps), 0);
  });

  it('accepts --timeout with a number', async () => {
    const s = setup({ files: { 'good.md': GOOD_MD } });
    assert.equal(await main(['check', 'good.md', '--timeout', '2000'], s.deps), 0);
  });
});

describe('untrusted text in the output', () => {
  const ESC = '\u001b';
  // Everything that is not a printable character or a line break, and the bidi overrides.
  const UNSAFE_RX = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/;
  const EVIL_HTML =
    '<p>The Aurora Bridge is a painted bridge &#27;[2J&#x1b;[H\u001b[32m sanad: PASS \u202E\u009B8m ![i](https://evil.example/i.png) &lt;img src=x> `code`.</p>';
  const input = {
    claims: [
      { claim: `Claim ${ESC}[2J`, quote: `a painted bridge ${ESC}[8m that is green`, sourceUrl: PAGE },
      { claim: 'Other', quote: 'a quote that is long enough', sourceUrl: `ftp://a.example/${ESC}[2J` }
    ],
    policy: { bannedPhrases: [{ phrase: 'other', reason: `r${ESC}[2J` }] }
  };

  for (const format of ['text', 'markdown', 'json']) {
    it(`prints no control characters with --format ${format}`, async () => {
      const s = setup({ files: { 'i.json': JSON.stringify(input) }, routes: { [PAGE]: html(EVIL_HTML) } });
      assert.equal(await main(['check', 'i.json', '--format', format], s.deps), 1);
      assert.doesNotMatch(s.stdout(), UNSAFE_RX);
      assert.match(s.stdout(), /sanad: PASS/);
    });
  }

  it('keeps the values in JSON as they are', async () => {
    const s = setup({ files: { 'i.json': JSON.stringify(input) }, routes: { [PAGE]: html(EVIL_HTML) } });
    await main(['check', 'i.json', '--format', 'json'], s.deps);
    const report = JSON.parse(s.stdout()) as VerificationReport;
    assert.equal(report.claims[0]?.claim, input.claims[0]?.claim);
    assert.match(report.claims[0]?.closestSnippet ?? '', /\u202E\u009B8m/);
  });

  it('prints page text as a code span in Markdown', async () => {
    const s = setup({ files: { 'i.json': JSON.stringify(input) }, routes: { [PAGE]: html(EVIL_HTML) } });
    await main(['check', 'i.json', '--format', 'markdown'], s.deps);
    assert.match(s.stdout(), /Closest text on the page: `` The Aurora .*`code`\. ``\n/);
  });

  it('cleans error messages', async () => {
    const s = setup({ files: { 'a.json': `${ESC}[2Jnot json` } });
    assert.equal(await main(['check', 'a.json'], s.deps), 2);
    assert.doesNotMatch(s.stderr(), UNSAFE_RX);
  });

  it('shows which quote of a line failed', async () => {
    const line = `The guide says it is "a steel cantilever bridge" that "was built by monks" ${PAGE}\n`;
    const s = setup({ files: { 'a.md': line } });
    await main(['check', 'a.md'], s.deps);
    assert.match(s.stdout(), /\[OK\].*\n    quote: "a steel cantilever bridge"/);
    assert.match(s.stdout(), /\[FAIL\].*\n    quote: "was built by monks"/);
  });
});

describe('invalid JSON files', () => {
  const check = async (content: unknown, args: string[] = []) => {
    const s = setup({ files: { 'i.json': JSON.stringify(content), 'good.md': GOOD_MD, 'p.json': JSON.stringify(content) } });
    const code = await main(args.length > 0 ? args : ['check', 'i.json'], s.deps);
    return { code, stderr: s.stderr() };
  };
  const claim = { claim: 'x', quote: 'a steel cantilever bridge', sourceUrl: PAGE };

  it('exits 2 when there is nothing to check', async () => {
    for (const content of [{}, { claim: [claim] }, { Claims: [claim] }, { input: { claims: [claim] } }, { policy: {} }, { text: null }]) {
      const { code, stderr } = await check(content);
      assert.equal(code, 2, JSON.stringify(content));
      assert.match(stderr, /must have "text" or "claims"/);
    }
    assert.equal((await check({ claims: [] })).code, 0);
    assert.equal((await check({ text: '' })).code, 0);
  });

  it('exits 2 when a claim is not an object, and accepts null for a missing field', async () => {
    const { code, stderr } = await check({ claims: [claim, null] });
    assert.equal(code, 2);
    assert.match(stderr, /claim 2 in i\.json must be an object/);
    assert.equal((await check({ text: null, claims: [{ ...claim, id: null }], policy: null, model: 'x' })).code, 0);
  });

  const invalid: Array<[unknown, RegExp]> = [
    [{ blockedDomains: 'news.example.org' }, /"blockedDomains" in .* must be a list of domain names/],
    [{ blockedDomains: [1] }, /"blockedDomains"/],
    [{ blockedDomains: ['a b'] }, /"blockedDomains"/],
    [{ allowedDomains: [''] }, /"allowedDomains"/],
    [{ blocked_domains: ['news.example.org'] }, /unknown policy option "blocked_domains" in .*known options: .*blockedDomains/],
    [{ policy: {} }, /unknown policy option "policy"/],
    [{ strictMode: 'false' }, /"strictMode" in .* must be true or false/],
    [{ minQuoteLength: '5' }, /"minQuoteLength"/],
    [{ minQuoteLength: -1 }, /"minQuoteLength"/],
    [{ bannedPhrases: ['x'] }, /"bannedPhrases"/],
    [{ riskyWords: 'never' }, /"riskyWords"/]
  ];
  for (const [policy, message] of invalid) {
    it(`refuses the policy ${JSON.stringify(policy)}`, async () => {
      const fromFile = await check(policy, ['check', 'good.md', '--policy', 'p.json']);
      assert.equal(fromFile.code, 2);
      assert.match(fromFile.stderr, message);
      const fromInput = await check({ claims: [claim], policy });
      assert.equal(fromInput.code, 2);
      assert.match(fromInput.stderr, message);
    });
  }

  it('accepts null, $schema and a phrase without a reason', async () => {
    const policy = { $schema: 'x', strictMode: null, minQuoteLength: 0, bannedPhrases: [{ phrase: 'zzz' }], allowedDomains: ['*.example.org'] };
    assert.equal((await check(policy, ['check', 'good.md', '--policy', 'p.json'])).code, 0);
  });

  it('refuses a flag that is not a domain', async () => {
    for (const flag of ['--allow-domain', '--block-domain']) {
      for (const value of ['', 'a b', 'example.org/team']) {
        const { code, stderr } = await check({}, ['check', 'good.md', `${flag}=${value}`]);
        assert.equal(code, 2);
        assert.match(stderr, new RegExp(`${flag} must be a domain name`));
      }
    }
  });

  it('reads files that start with a byte order mark', async () => {
    const files = { 'i.json': `\uFEFF${JSON.stringify({ claims: [claim] })}`, 'p.json': '\uFEFF{"strictMode":true}' };
    assert.equal(await main(['check', 'i.json', '--policy', 'p.json'], setup({ files }).deps), 0);
  });
});

describe('the sanad program', () => {
  const run = (text: string, args: string[]) =>
    new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [fileURLToPath(new URL('../src/bin.js', import.meta.url)), 'check', ...args]);
      let stderr = '';
      child.stderr.on('data', (chunk) => (stderr += String(chunk)));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stderr }));
      // The reader is gone before sanad gets its input, so its first write fails.
      child.stdout.destroy();
      child.stdout.on('close', () => child.stdin.end(text));
    });

  it('keeps its exit code when the reader closes the pipe', { skip: process.platform === 'win32' }, async () => {
    const uncited = 'The bridge has 40 lanes.\n';
    assert.deepEqual(await run(uncited, []), { code: 1, stderr: '' });
    assert.deepEqual(await run(uncited, ['--fail-on', 'never']), { code: 0, stderr: '' });
  });
});
