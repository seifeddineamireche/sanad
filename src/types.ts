export type ClaimVerdict =
  | 'VERIFIED'
  | 'REJECTED_QUOTE_NOT_FOUND'
  | 'REJECTED_UNREACHABLE_SOURCE'
  | 'REJECTED_NO_SOURCE'
  | 'REJECTED_POLICY_VIOLATION'
  | 'UNSUPPORTED_CLAIM';

export type OverallDecision = 'PASS' | 'BLOCK' | 'WARN';

export interface ClaimInput {
  id?: string;
  claim: string;
  sourceUrl?: string;
  quote?: string;
}

export interface BannedPhraseRule {
  phrase: string;
  reason: string;
}

export interface VerificationPolicy {
  strictMode: boolean;
  requireCitationsForNumbers: boolean;
  minQuoteLength: number;
  allowedDomains: string[];
  blockedDomains: string[];
  bannedPhrases: BannedPhraseRule[];
  riskyWords: string[];
  /** Tell ى from ي and ة from ه when a quote is compared with a page. Default false. */
  exactArabic?: boolean;
  /**
   * Accept a quote with omission marks ("first part ... second part") when each part is on the
   * page word for word, in order and close together. Default false.
   */
  allowOmissions?: boolean;
}

export interface VerificationInput {
  text?: string;
  claims?: ClaimInput[];
  policy?: Partial<VerificationPolicy>;
}

export interface PolicyFinding {
  ruleId: string;
  severity: 'error' | 'warning';
  message: string;
  claimIndex?: number;
}

export interface ClaimVerificationResult {
  index: number;
  claim: string;
  /** The quote given for the claim, or an empty string when the claim has none. */
  quote: string;
  sourceUrl: string;
  verdict: ClaimVerdict;
  method?: string;
  reason: string;
  closestSnippet?: string;
  latencyMs: number;
}

export interface VerificationReport {
  decision: OverallDecision;
  passed: boolean;
  /** Math.round(100 * verifiedClaims / totalClaims), or 100 when there are no claims. */
  score: number;
  totalClaims: number;
  verifiedClaims: number;
  rejectedClaims: number;
  warningCount: number;
  claims: ClaimVerificationResult[];
  policyFindings: PolicyFinding[];
  durationMs: number;
  checkedAt: string;
}

export interface SourceFetchContext {
  fetchImpl: typeof fetch;
  timeoutMs: number;
  maxRetries: number;
  retryBaseDelayMs: number;
  maxResponseBytes: number;
  maxRedirects: number;
  userAgent: string;
  allowPrivateHosts: boolean;
  lookup: HostLookup;
}

export interface SourceFetchResult {
  /** Plain text that a reader sees, not HTML. For an HTML page use htmlToPlainText. */
  text: string;
  method: string;
  /**
   * The URL that the text came from, after redirects. When its host is not the cited one, the report
   * names it and the domain lists of the policy are applied to it too.
   */
  finalUrl?: string;
  fallbackText?: () => Promise<string>;
}

export interface SourceAdapter {
  id: string;
  name: string;
  description: string;
  priority: number;
  canHandle(url: string): boolean;
  fetchText(url: string, ctx: SourceFetchContext): Promise<SourceFetchResult>;
}

export interface PolicyRule {
  id: string;
  name: string;
  description: string;
  evaluate(input: { text?: string; claims: ClaimInput[] }, policy: VerificationPolicy): PolicyFinding[];
}

/** Resolves a host name to every IP address it points to (IPv4 and IPv6). */
export type HostLookup = (hostname: string) => Promise<string[]>;

export interface VerifyOptions {
  /** fetch implementation. Default: the global fetch. */
  fetchImpl?: typeof fetch;
  /** Allow sources on private, loopback and link-local addresses. Default false. */
  allowPrivateHosts?: boolean;
  /** Timeout of each HTTP request, in milliseconds. Default 15000. */
  timeoutMs?: number;
  /** Attempts per request, counting the first one. Default 3. */
  maxRetries?: number;
  /** Base delay between attempts, in milliseconds; attempt n waits n times this. Default 500. */
  retryBaseDelayMs?: number;
  /** Largest response body accepted, in bytes. Default 5000000. */
  maxResponseBytes?: number;
  /** Redirects followed per request. Every hop is checked like the first URL. Default 5. */
  maxRedirects?: number;
  /** User-Agent header. Default DEFAULT_USER_AGENT. */
  userAgent?: string;
  /** Host name resolver used for the private-address check. Default: node:dns lookup with all: true. */
  lookup?: HostLookup;
  adapters?: SourceAdapter[];
  rules?: PolicyRule[];
  /**
   * Verified results kept across runs. The key is the sha256 hex of
   * `sourceUrl + '\n' + normalizeForMatch(needle)`. With `exactArabic` the text ends in
   * `'\nexactArabic'`, so that a result of the looser comparison is not reused, and for a quote with
   * a number in brackets it ends in `'\nbracketedFigures'`. A quote checked
   * in parts because of `allowOmissions` has its normalized parts joined by `'\n...\n'`.
   * `finalUrl` is set when the source redirected to another host.
   */
  cache?: Map<string, { url: string; checkedAt: string; finalUrl?: string }>;
  /** Read hits from `cache`. Default true. Verified results are written to `cache` either way. */
  useCache?: boolean;
}

export function defineSourceAdapter(adapter: SourceAdapter): SourceAdapter {
  return adapter;
}

export function definePolicyRule(rule: PolicyRule): PolicyRule {
  return rule;
}
