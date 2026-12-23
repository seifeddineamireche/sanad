import { readFile as fsReadFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { verifyOutput, formatReportMarkdown } from './engine.js';
import type {
  ClaimVerificationResult,
  VerificationInput,
  VerificationPolicy,
  VerificationReport,
  VerifyOptions
} from './types.js';

export interface CliDeps {
  stdout(s: string): void;
  stderr(s: string): void;
  readFile(path: string): Promise<string>;
  readStdin(): Promise<string>;
  isStdinTTY: boolean;
  isStdoutTTY: boolean;
  env: Record<string, string | undefined>;
  verifyOptions: VerifyOptions;
}

export const HELP_TEXT = `sanad - check that quotes really appear on the pages they cite

Usage:
  sanad check [files...] [options]
  sanad --help | -h
  sanad --version | -v

With no files, or with "-", sanad reads stdin.
Files ending in .json are read as { "text", "claims", "policy" }.
Any other file is read as Markdown or plain text.

Options:
  --format <text|markdown|json>   Output format (default: text)
  --fail-on <block|warn|never>    When to exit 1 (default: block)
  --policy <file.json>            Partial policy as JSON; flags override it
  --allow-domain <domain>         Allow only this domain (repeatable)
  --block-domain <domain>         Block this domain (repeatable)
  --lenient                       Do not reject claims that have no source
  --exact-arabic                  Tell ى from ي and ة from ه in quotes
  --allow-omissions               Accept "..." inside a quote; check each part
  --timeout <ms>                  Timeout of each HTTP request
  --allow-private-hosts           Allow private and loopback addresses
  -q, --quiet                     Print only the summary line (text format)
  -h, --help                      Show this help
  -v, --version                   Show the version

Exit codes:
  0  success
  1  failed by --fail-on
  2  usage or input error
`;

class UsageError extends Error {}

const FORMATS = ['text', 'markdown', 'json'] as const;
type Format = (typeof FORMATS)[number];
const FAIL_ONS = ['block', 'warn', 'never'] as const;
type FailOn = (typeof FAIL_ONS)[number];

function defaultDeps(): CliDeps {
  return {
    stdout: (s) => {
      process.stdout.write(s);
    },
    stderr: (s) => {
      process.stderr.write(s);
    },
    readFile: (path) => fsReadFile(path, 'utf8'),
    readStdin: async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
      }
      return Buffer.concat(chunks).toString('utf8');
    },
    isStdinTTY: Boolean(process.stdin.isTTY),
    isStdoutTTY: Boolean(process.stdout.isTTY),
    env: process.env,
    verifyOptions: {}
  };
}

function resolveDeps(partial?: Partial<CliDeps>): CliDeps {
  const base = defaultDeps();
  if (!partial) return base;
  return {
    stdout: partial.stdout ?? base.stdout,
    stderr: partial.stderr ?? base.stderr,
    readFile: partial.readFile ?? base.readFile,
    readStdin: partial.readStdin ?? base.readStdin,
    isStdinTTY: partial.isStdinTTY ?? base.isStdinTTY,
    isStdoutTTY: partial.isStdoutTTY ?? base.isStdoutTTY,
    env: partial.env ?? base.env,
    verifyOptions: partial.verifyOptions ?? base.verifyOptions
  };
}

async function readVersion(): Promise<string> {
  // dist/cli.js sits next to ../package.json; dist-tests/src/cli.js is one level deeper.
  for (const rel of ['../package.json', '../../package.json']) {
    try {
      const raw = await fsReadFile(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed) && typeof parsed.version === 'string') return parsed.version;
    } catch {
      // try the next location
    }
  }
  return 'unknown';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function oneLine(message: string): string {
  return message.replace(/\s+/g, ' ').trim();
}

function parseJson(raw: string, label: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new UsageError(`invalid JSON in ${label}: ${oneLine((err as Error).message)}`);
  }
}

function toInput(parsed: unknown, label: string): VerificationInput {
  if (!isRecord(parsed)) throw new UsageError(`${label} must contain a JSON object`);
  const input: VerificationInput = {};
  if (parsed.text !== undefined) {
    if (typeof parsed.text !== 'string') throw new UsageError(`"text" in ${label} must be a string`);
    input.text = parsed.text;
  }
  if (parsed.claims !== undefined) {
    if (!Array.isArray(parsed.claims)) throw new UsageError(`"claims" in ${label} must be an array`);
    input.claims = parsed.claims as VerificationInput['claims'];
  }
  if (parsed.policy !== undefined) {
    if (!isRecord(parsed.policy)) throw new UsageError(`"policy" in ${label} must be an object`);
    input.policy = parsed.policy as Partial<VerificationPolicy>;
  }
  return input;
}

function parsePositiveInt(raw: string, flag: string): number {
  if (!/^\d+$/.test(raw) || Number(raw) <= 0) {
    throw new UsageError(`${flag} must be a positive integer, got "${raw}"`);
  }
  return Number(raw);
}

function pick<T extends string>(raw: string, allowed: readonly T[], flag: string): T {
  const found = allowed.find((a) => a === raw);
  if (found === undefined) {
    throw new UsageError(`${flag} must be one of ${allowed.join(', ')}, got "${raw}"`);
  }
  return found;
}

interface Painter {
  green(s: string): string;
  red(s: string): string;
  yellow(s: string): string;
  dim(s: string): string;
  bold(s: string): string;
}

function makePainter(enabled: boolean): Painter {
  const wrap = (code: number) => (s: string) => (enabled ? `\u001b[${code}m${s}\u001b[0m` : s);
  return { green: wrap(32), red: wrap(31), yellow: wrap(33), dim: wrap(2), bold: wrap(1) };
}

function cut(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 3)}...`;
}

function summaryLine(report: VerificationReport): string {
  return `sanad: ${report.decision} - ${report.verifiedClaims} of ${report.totalClaims} claims verified (score ${report.score}/100)`;
}

function claimTag(c: ClaimVerificationResult, p: Painter): string {
  if (c.verdict === 'VERIFIED') return p.green('[OK]');
  if (c.verdict === 'UNSUPPORTED_CLAIM') return p.yellow('[WARN]');
  return p.red('[FAIL]');
}

function formatText(report: VerificationReport, quiet: boolean, p: Painter): string {
  const summary = summaryLine(report);
  const coloredSummary =
    report.decision === 'PASS'
      ? p.green(summary)
      : report.decision === 'WARN'
        ? p.yellow(summary)
        : p.red(summary);
  if (quiet) return `${coloredSummary}\n`;

  const lines: string[] = [];
  for (const c of report.claims) {
    lines.push(`${claimTag(c, p)} ${cut(c.claim, 120)}`);
    if (c.sourceUrl) lines.push(`    source: ${c.sourceUrl}`);
    lines.push(`    ${c.verdict}: ${c.reason}`);
    if (c.closestSnippet) lines.push(`    closest text: "${cut(c.closestSnippet, 200)}"`);
  }
  for (const f of report.policyFindings) {
    const tag = f.severity === 'error' ? p.red('[FAIL]') : p.yellow('[WARN]');
    lines.push(`${tag} policy ${f.ruleId}: ${f.message}`);
  }
  if (lines.length > 0) lines.push('');
  lines.push(coloredSummary);
  return `${lines.join('\n')}\n`;
}

function shouldFail(report: VerificationReport, failOn: FailOn): boolean {
  if (failOn === 'never') return false;
  if (failOn === 'warn') return report.decision !== 'PASS';
  return report.decision === 'BLOCK';
}

export async function main(argv: string[], depsIn?: Partial<CliDeps>): Promise<number> {
  const deps = resolveDeps(depsIn);
  try {
    return await run(argv, deps);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    deps.stderr(`sanad: error: ${oneLine(message)}\n`);
    return 2;
  }
}

async function run(argv: string[], deps: CliDeps): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        format: { type: 'string' },
        'fail-on': { type: 'string' },
        policy: { type: 'string' },
        'allow-domain': { type: 'string', multiple: true },
        'block-domain': { type: 'string', multiple: true },
        lenient: { type: 'boolean' },
        'exact-arabic': { type: 'boolean' },
        'allow-omissions': { type: 'boolean' },
        timeout: { type: 'string' },
        'allow-private-hosts': { type: 'boolean' },
        quiet: { type: 'boolean', short: 'q' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' }
      }
    });
  } catch (err) {
    throw new UsageError(`${(err as Error).message} (try sanad --help)`);
  }

  const { values, positionals } = parsed;

  if (values.help) {
    deps.stdout(HELP_TEXT);
    return 0;
  }
  if (values.version) {
    deps.stdout(`${await readVersion()}\n`);
    return 0;
  }

  const command = positionals[0];
  if (command === undefined) {
    deps.stderr(HELP_TEXT);
    return 2;
  }
  if (command !== 'check') {
    throw new UsageError(`unknown command "${command}" (try sanad --help)`);
  }
  const files = positionals.slice(1);

  const format: Format = values.format === undefined ? 'text' : pick(values.format, FORMATS, '--format');
  const failOn: FailOn =
    values['fail-on'] === undefined ? 'block' : pick(values['fail-on'], FAIL_ONS, '--fail-on');
  const timeoutMs =
    values.timeout === undefined ? undefined : parsePositiveInt(values.timeout, '--timeout');

  let filePolicy: Partial<VerificationPolicy> = {};
  if (values.policy !== undefined) {
    let raw: string;
    try {
      raw = await deps.readFile(values.policy);
    } catch (err) {
      throw new UsageError(`cannot read policy file ${values.policy}: ${oneLine((err as Error).message)}`);
    }
    const policyJson = parseJson(raw, values.policy);
    if (!isRecord(policyJson)) throw new UsageError(`${values.policy} must contain a JSON object`);
    filePolicy = policyJson as Partial<VerificationPolicy>;
  }

  const flagPolicy: Partial<VerificationPolicy> = {};
  if (values.lenient) flagPolicy.strictMode = false;
  if (values['exact-arabic']) flagPolicy.exactArabic = true;
  if (values['allow-omissions']) flagPolicy.allowOmissions = true;
  const allow = values['allow-domain'];
  if (allow && allow.length > 0) flagPolicy.allowedDomains = allow;
  const block = values['block-domain'];
  if (block && block.length > 0) flagPolicy.blockedDomains = block;

  const verifyOptions: VerifyOptions = { ...deps.verifyOptions };
  if (timeoutMs !== undefined) verifyOptions.timeoutMs = timeoutMs;
  if (values['allow-private-hosts']) verifyOptions.allowPrivateHosts = true;

  const useStdin = files.length === 0;
  if (useStdin && deps.isStdinTTY) {
    deps.stderr(HELP_TEXT);
    return 2;
  }
  const targets = useStdin ? ['-'] : files;

  const results: Array<{ file: string; report: VerificationReport }> = [];
  for (const file of targets) {
    let input: VerificationInput;
    if (file === '-') {
      input = { text: await deps.readStdin() };
    } else {
      let raw: string;
      try {
        raw = await deps.readFile(file);
      } catch (err) {
        throw new UsageError(`cannot read ${file}: ${oneLine((err as Error).message)}`);
      }
      input = file.toLowerCase().endsWith('.json')
        ? toInput(parseJson(raw, file), file)
        : { text: raw };
    }
    input.policy = { ...input.policy, ...filePolicy, ...flagPolicy };
    results.push({ file, report: await verifyOutput(input, verifyOptions) });
  }

  const painter = makePainter(deps.isStdoutTTY && !deps.env.NO_COLOR);
  const multiple = results.length > 1;

  if (format === 'json') {
    const payload = multiple ? results : results[0]?.report;
    deps.stdout(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    const parts = results.map(({ file, report }) => {
      const header = multiple ? `${painter.bold(`== ${file}`)}\n` : '';
      const body = format === 'markdown' ? `${formatReportMarkdown(report)}\n` : formatText(report, Boolean(values.quiet), painter);
      return header + body;
    });
    deps.stdout(parts.join('\n'));
  }

  return results.some(({ report }) => shouldFail(report, failOn)) ? 1 : 0;
}
