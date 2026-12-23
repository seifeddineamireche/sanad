import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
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
