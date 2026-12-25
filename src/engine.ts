import { createHash } from 'node:crypto';
import {
  DEFAULT_SOURCE_ADAPTERS,
  htmlWebpageSourceAdapter,
  SourceAdapterRegistry,
  wikipediaSourceAdapter
} from './adapters.js';
import { hostOf } from './domains.js';
import {
  containsQuoteParts,
  DEFAULT_RISKY_WORDS,
  findClosestSnippet,
  hasBracketedFigure,
  normalizeForMatch,
  splitAtOmissions,
  type MatchOptions
} from './normalize.js';
import { DEFAULT_USER_AGENT, defaultLookup, isSafeHttpUrl } from './net.js';
import { codeSpan, oneLine } from './output.js';
import { parseMarkdownClaims } from './parser.js';
import { DEFAULT_POLICY_RULES, domainAccessPolicyRule } from './rules.js';
import type {
  ClaimInput,
  ClaimVerdict,
  ClaimVerificationResult,
  OverallDecision,
  SourceAdapter,
  VerificationInput,
  VerificationPolicy,
  SourceFetchContext,
  VerificationReport,
  VerifyOptions
} from './types.js';

export const DEFAULT_POLICY: VerificationPolicy = {
  strictMode: true,
  requireCitationsForNumbers: true,
  minQuoteLength: 12,
  allowedDomains: [],
  blockedDomains: [],
  bannedPhrases: [],
  riskyWords: [...DEFAULT_RISKY_WORDS],
  exactArabic: false,
  allowOmissions: false
};

/** Longest text, in normalized characters, that an omission mark in a quote may stand for. */
export const MAX_OMISSION_LENGTH = 500;

export function resolvePolicy(partial?: Partial<VerificationPolicy>): VerificationPolicy {
  return {
    strictMode: partial?.strictMode ?? DEFAULT_POLICY.strictMode,
    requireCitationsForNumbers:
      partial?.requireCitationsForNumbers ?? DEFAULT_POLICY.requireCitationsForNumbers,
    minQuoteLength: partial?.minQuoteLength ?? DEFAULT_POLICY.minQuoteLength,
    allowedDomains: [...(partial?.allowedDomains ?? DEFAULT_POLICY.allowedDomains)],
    blockedDomains: [...(partial?.blockedDomains ?? DEFAULT_POLICY.blockedDomains)],
    bannedPhrases: [...(partial?.bannedPhrases ?? DEFAULT_POLICY.bannedPhrases)],
    riskyWords: [...(partial?.riskyWords ?? DEFAULT_POLICY.riskyWords)],
    exactArabic: partial?.exactArabic ?? DEFAULT_POLICY.exactArabic,
    allowOmissions: partial?.allowOmissions ?? DEFAULT_POLICY.allowOmissions
  };
}

interface PageText {
  text: string;
  normalized: string;
  /** The same with numbers in brackets kept, for quotes that have one. */
  withFigures?: string;
}

interface LoadedPage {
  main: PageText;
  method: string;
  finalUrl?: string;
  loadFallback?: () => Promise<PageText>;
}

interface Redirect {
  finalUrl: string;
  host: string;
  /** Only "www." was added or removed. */
  sameSite: boolean;
}

/** Where a source was read from, when it redirected to another host. */
function redirectOf(sourceUrl: string, finalUrl: string | undefined): Redirect | undefined {
  const cited = hostOf(sourceUrl);
  const host = finalUrl === undefined ? null : hostOf(finalUrl);
  if (finalUrl === undefined || !host || host === cited) return undefined;
  const bare = (name: string) => name.replace(/^www\./, '');
  return { finalUrl, host, sameSite: cited !== null && bare(host) === bare(cited) };
}

/** What the report says about a redirect. One to the same site is not worth a word. */
function redirectNote(redirect: Redirect | undefined): string {
  return redirect && !redirect.sameSite ? ` The source redirects to ${redirect.host}.` : '';
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Without this, a caller in JavaScript who passes the text itself gets PASS and nothing is checked. */
function assertInput(input: unknown): void {
  const { text, claims } = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  if ((text ?? undefined) === undefined && (claims ?? undefined) === undefined) {
    throw new TypeError('verifyOutput needs an object with "text" or "claims"');
  }
  if ((text ?? undefined) !== undefined && typeof text !== 'string') throw new TypeError('"text" must be a string');
  if ((claims ?? undefined) !== undefined && !Array.isArray(claims)) throw new TypeError('"claims" must be an array');
}

export async function verifyOutput(
  input: VerificationInput,
  options: VerifyOptions = {}
): Promise<VerificationReport> {
  assertInput(input);
  const startedAt = Date.now();
  const policy = resolvePolicy(input.policy);
  const matchOptions: MatchOptions = { exactArabic: policy.exactArabic };
  const toPageText = (text: string): PageText => {
    const plain = String(text ?? '');
    return { text: plain, normalized: normalizeForMatch(plain, matchOptions) };
  };
  const allowPrivateHosts = options.allowPrivateHosts ?? false;
  const fetchCtx: SourceFetchContext = {
    fetchImpl: options.fetchImpl ?? fetch,
    timeoutMs: options.timeoutMs ?? 15_000,
    maxRetries: options.maxRetries ?? 3,
    retryBaseDelayMs: options.retryBaseDelayMs ?? 500,
    maxResponseBytes: options.maxResponseBytes ?? 5_000_000,
    maxRedirects: options.maxRedirects ?? 5,
    userAgent: options.userAgent ?? DEFAULT_USER_AGENT,
    allowPrivateHosts,
    lookup: options.lookup ?? defaultLookup
  };
  const useCache = options.useCache ?? true;
  const cache = options.cache;

  const adapterRegistry = new SourceAdapterRegistry(options.adapters ?? DEFAULT_SOURCE_ADAPTERS);
  const rules = options.rules ?? DEFAULT_POLICY_RULES;

  const hasText = typeof input.text === 'string' && input.text.trim().length > 0;
  const claims: ClaimInput[] =
    Array.isArray(input.claims) && input.claims.length > 0
      ? input.claims
      : hasText
        ? parseMarkdownClaims(input.text ?? '', policy.riskyWords)
        : [];

  const policyFindings = rules.flatMap((rule) => rule.evaluate({ text: input.text, claims }, policy));

  // One fetch per page per run. Failed fetches are kept too, so a dead URL cited by
  // several claims is not retried for each of them.
  const pageMemo = new Map<string, Promise<LoadedPage>>();

  const fetchPage = async (url: string, adapter: SourceAdapter | undefined): Promise<LoadedPage> => {
    if (!adapter) {
      throw new Error(`no source adapter handles ${url}`);
    }
    const fetched = await adapter.fetchText(url, fetchCtx);
    const page: LoadedPage = { main: toPageText(fetched.text), method: fetched.method, finalUrl: fetched.finalUrl };
    const fallbackText = fetched.fallbackText;
    if (fallbackText) {
      let pending: Promise<PageText> | undefined;
      page.loadFallback = () => (pending ??= fallbackText().then(toPageText));
    }
    return page;
  };

  const loadPage = (url: string): Promise<LoadedPage> => {
    const adapter = adapterRegistry.resolve(url);
    // "#section" and "#:~:text=..." are not sent to the server, so such links are one page. An adapter
    // of the caller may read them, and its pages stay apart from those of the built-in adapters: hence "#".
    const isBuiltIn = adapter === htmlWebpageSourceAdapter || adapter === wikipediaSourceAdapter;
    const key = isBuiltIn ? `#${url.replace(/#.*/s, '')}` : url;
    let pending = pageMemo.get(key);
    if (!pending) {
      pending = fetchPage(url, adapter);
      pageMemo.set(key, pending);
    }
    return pending;
  };

  // The domain lists also hold for the host that a source redirects to, because that is the page the
  // evidence comes from. A caller who replaced the rules without this one has turned it off.
  const domainRule = rules.find((rule) => rule.id === domainAccessPolicyRule.id);
  const redirectError = (item: ClaimInput, index: number, redirect: Redirect): string | undefined => {
    // The cited host has passed the allowlist, and "www." does not make it another site. A blocked
    // "www." host stays blocked.
    const lists = redirect.sameSite ? { ...policy, allowedDomains: [] } : policy;
    const findings = domainRule?.evaluate({ claims: [{ ...item, sourceUrl: redirect.finalUrl }] }, lists) ?? [];
    const finding = findings.find((f) => f.claimIndex === 0 && f.severity === 'error');
    if (!finding) return undefined;
    const message = `The cited URL redirects. ${finding.message}`;
    policyFindings.push({ ...finding, claimIndex: index, message });
    return message;
  };

  const checkClaim = async (item: ClaimInput, index: number): Promise<ClaimVerificationResult> => {
    const t0 = Date.now();
    const claim = String(item.claim ?? '');
    const sourceUrl = String(item.sourceUrl ?? '').trim();
    const quote = String(item.quote ?? '').trim();
    const hasQuote = quote.length > 0;
    const subject = hasQuote ? 'Quote' : 'Claim text';

    const result = (
      verdict: ClaimVerdict,
      reason: string,
      extra: { method?: string; closestSnippet?: string } = {}
    ): ClaimVerificationResult => {
      const out: ClaimVerificationResult = {
        index,
        claim,
        quote,
        sourceUrl,
        verdict,
        reason,
        latencyMs: Date.now() - t0
      };
      if (extra.method) out.method = extra.method;
      if (extra.closestSnippet) out.closestSnippet = extra.closestSnippet;
      return out;
    };

    // uncited-claims errors are reported as REJECTED_NO_SOURCE below, not as policy violations.
    const policyError = policyFindings.find(
      (f) => f.claimIndex === index && f.severity === 'error' && f.ruleId !== 'uncited-claims'
    );
    if (policyError) {
      return result('REJECTED_POLICY_VIOLATION', policyError.message);
    }

    if (!sourceUrl) {
      const uncitedError = policyFindings.find(
        (f) => f.claimIndex === index && f.severity === 'error' && f.ruleId === 'uncited-claims'
      );
      return result(
        policy.strictMode || uncitedError ? 'REJECTED_NO_SOURCE' : 'UNSUPPORTED_CLAIM',
        uncitedError?.message ?? 'Claim has no source URL.'
      );
    }

    if (!isSafeHttpUrl(sourceUrl, allowPrivateHosts)) {
      return result(
        'REJECTED_UNREACHABLE_SOURCE',
        allowPrivateHosts
          ? `Source URL "${sourceUrl}" is not an http(s) URL without credentials.`
          : `Source URL "${sourceUrl}" is not an http(s) URL on a public host without credentials.`
      );
    }

    const needle = hasQuote ? quote : claim;
    // "[500]" in a quote may be a figure, so it is compared and not removed like a citation marker.
    const bracketedFigures = hasBracketedFigure(needle);
    const needleOptions: MatchOptions = { ...matchOptions, bracketedFigures };
    const lengthOf = (normalized: string) => normalized.replace(/[ _]/g, '').length;
    const whole = normalizeForMatch(needle, needleOptions);
    if (lengthOf(whole) < policy.minQuoteLength) {
      return result(
        'REJECTED_QUOTE_NOT_FOUND',
        `${subject} is too short to check: ${lengthOf(whole)} characters after normalization, the minimum is ${policy.minQuoteLength}.`
      );
    }
    const cutParts = hasQuote && policy.allowOmissions ? splitAtOmissions(needle) : [];
    const parts = cutParts.map((part) => normalizeForMatch(part, needleOptions));
    // Each part has to be long enough on its own: a few common words can be found on any page.
    const shortestPart = Math.min(...parts.map(lengthOf));
    // The dots can be on the page too, so the whole quote is looked for before its parts.
    const forms = [[whole]];
    if (parts.length > 0 && shortestPart >= policy.minQuoteLength) forms.push(parts);

    const mode = (policy.exactArabic ? '\nexactArabic' : '') + (bracketedFigures ? '\nbracketedFigures' : '');
    const cacheKeyOf = (form: string[]) =>
      createHash('sha256').update(`${sourceUrl}\n${form.join('\n...\n')}${mode}`).digest('hex');
    const cached = useCache ? forms.map((form) => cache?.get(cacheKeyOf(form))).find(Boolean) : undefined;
    if (cached) {
      const redirect = redirectOf(sourceUrl, cached.finalUrl);
      const error = redirect && redirectError(item, index, redirect);
      if (error) return result('REJECTED_POLICY_VIOLATION', error);
      return result(
        'VERIFIED',
        `${subject} matched an earlier verified result in the cache.${redirectNote(redirect)}`,
        { method: 'cache' }
      );
    }

    const formOn = (page: PageText): string[] | undefined => {
      const normalized = bracketedFigures
        ? (page.withFigures ??= normalizeForMatch(page.text, needleOptions))
        : page.normalized;
      return forms.find((form) => containsQuoteParts(normalized, form, MAX_OMISSION_LENGTH));
    };

    try {
      const page = await loadPage(sourceUrl);
      const redirect = redirectOf(sourceUrl, page.finalUrl);
      const error = redirect && redirectError(item, index, redirect);
      if (error) return result('REJECTED_POLICY_VIOLATION', error, { method: page.method });
      const redirected = redirectNote(redirect);
      let searched = page.main;
      let method = page.method;
      let form = formOn(page.main);
      if (!form && page.loadFallback) {
        searched = await page.loadFallback();
        method = 'html_fallback';
        form = formOn(searched);
      }

      if (form) {
        cache?.set(cacheKeyOf(form), {
          url: sourceUrl,
          checkedAt: new Date().toISOString(),
          ...(redirect ? { finalUrl: redirect.finalUrl } : {})
        });
        const where = method === 'html_fallback' ? 'in the full HTML of the page' : `on the page (${method})`;
        const how = form.length > 1
          ? `found in ${form.length} parts, in order, ${where}. The text left out between them was not checked.`
          : `found word for word ${where}.`;
        return result('VERIFIED', `${subject} ${how}${redirected}`, { method });
      }

      const closestSnippet = findClosestSnippet(searched.text, needle);
      if (hasQuote) {
        let reason = `Quote is not on ${sourceUrl} word for word.`;
        if (parts.length > 1 && forms.length > 1) {
          reason = `The ${parts.length} parts of the quote are not all on ${sourceUrl} word for word, in order and close together.`;
        } else if (parts.length > 1) {
          reason += ` A part of the quote is too short to check: ${shortestPart} characters after normalization, the minimum is ${policy.minQuoteLength}.`;
        }
        return result('REJECTED_QUOTE_NOT_FOUND', reason + redirected, { method: page.method, closestSnippet });
      }
      return result(
        policy.strictMode ? 'REJECTED_QUOTE_NOT_FOUND' : 'UNSUPPORTED_CLAIM',
        `Claim has no direct quote, and its text is not on ${sourceUrl} word for word.${redirected}`,
        { method: page.method, closestSnippet }
      );
    } catch (err) {
      return result('REJECTED_UNREACHABLE_SOURCE', `Could not fetch ${sourceUrl}: ${errorMessage(err)}`);
    }
  };

  const claimResults: ClaimVerificationResult[] = [];
  for (const [index, item] of claims.entries()) {
    claimResults.push(await checkClaim(item, index));
  }

  const totalClaims = claimResults.length;
  const verifiedClaims = claimResults.filter((c) => c.verdict === 'VERIFIED').length;
  const rejectedClaims = claimResults.filter((c) => c.verdict.startsWith('REJECTED_')).length;
  const unsupportedClaims = claimResults.filter((c) => c.verdict === 'UNSUPPORTED_CLAIM').length;
  const policyErrors = policyFindings.filter((f) => f.severity === 'error').length;
  const policyWarnings = policyFindings.filter((f) => f.severity === 'warning').length;
  const warningCount = policyWarnings + unsupportedClaims;

  let decision: OverallDecision = 'PASS';
  if (rejectedClaims > 0 || policyErrors > 0) {
    decision = 'BLOCK';
  } else if (warningCount > 0 || (totalClaims === 0 && hasText)) {
    decision = 'WARN';
  }

  const score = totalClaims === 0 ? 100 : Math.round((100 * verifiedClaims) / totalClaims);

  return {
    decision,
    passed: decision !== 'BLOCK',
    score,
    totalClaims,
    verifiedClaims,
    rejectedClaims,
    warningCount,
    claims: claimResults,
    policyFindings,
    durationMs: Date.now() - startedAt,
    checkedAt: new Date().toISOString()
  };
}

export function formatReportMarkdown(report: VerificationReport): string {
  const lines: string[] = [
    `## sanad: ${report.decision}`,
    '',
    `Verified ${report.verifiedClaims} of ${report.totalClaims} claims (score ${report.score}/100).`
  ];

  if (report.claims.length > 0) {
    lines.push('', '### Claims', '');
    for (const c of report.claims) {
      lines.push(`- \`${c.verdict}\` ${oneLine(c.claim) || '(empty claim)'}`);
      if (c.quote) lines.push(`  - Quote: "${oneLine(c.quote)}"`);
      if (c.sourceUrl) lines.push(`  - Source: ${oneLine(c.sourceUrl)}`);
      lines.push(`  - Reason: ${oneLine(c.reason)}`);
      if (c.closestSnippet) {
        lines.push(`  - Closest text on the page: ${codeSpan(c.closestSnippet)}`);
      }
    }
  }

  if (report.policyFindings.length > 0) {
    lines.push('', '### Policy findings', '');
    for (const f of report.policyFindings) {
      const where = f.claimIndex === undefined ? '' : ` (claim ${f.claimIndex + 1})`;
      lines.push(`- \`${f.severity}\` ${f.ruleId}${where}: ${oneLine(f.message)}`);
    }
  }

  return lines.join('\n');
}
