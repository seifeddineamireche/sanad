import { extractDomain, extractNumbers, extractRiskyWords } from './normalize.js';
import {
  definePolicyRule,
  type ClaimInput,
  type PolicyFinding,
  type PolicyRule,
  type VerificationPolicy
} from './types.js';

export const bannedPhrasesPolicyRule = definePolicyRule({
  id: 'banned-phrases',
  name: 'Banned Phrases Policy',
  description: 'Blocks known disproven myths or prohibited phrases anywhere in the output or claims.',
  evaluate(input: { text?: string; claims: ClaimInput[] }, policy: VerificationPolicy): PolicyFinding[] {
    const findings: PolicyFinding[] = [];
    if (policy.bannedPhrases.length === 0) return findings;

    const corpusItems: Array<{ text: string; claimIndex?: number }> = [];
    if (input.text) corpusItems.push({ text: input.text });
    input.claims.forEach((c, idx) => {
      corpusItems.push({ text: `${c.claim} ${c.quote ?? ''}`, claimIndex: idx });
    });

    const reported = new Set<string>();
    for (const item of corpusItems) {
      const lower = item.text.toLowerCase();
      for (const rule of policy.bannedPhrases) {
        const needle = rule.phrase.trim().toLowerCase();
        if (!needle) continue;
        if (lower.includes(needle)) {
          const dedupeKey = `${needle}:${item.claimIndex ?? 'global'}`;
          if (reported.has(dedupeKey)) continue;
          reported.add(dedupeKey);
          findings.push({
            ruleId: 'banned-phrases',
            severity: 'error',
            claimIndex: item.claimIndex,
            message: `Contains banned phrase "${rule.phrase}". ${rule.reason || ''}`.trim()
          });
        }
      }
    }

    return findings;
  }
});

export const domainAccessPolicyRule = definePolicyRule({
  id: 'domain-access',
  name: 'Source Domain Allowlist & Blocklist',
  description: 'Enforces approved source domains and blocks untrusted domains on every cited URL.',
  evaluate(input: { text?: string; claims: ClaimInput[] }, policy: VerificationPolicy): PolicyFinding[] {
    const findings: PolicyFinding[] = [];
    const allowed = policy.allowedDomains.map((d) => d.trim().toLowerCase()).filter(Boolean);
    const blocked = policy.blockedDomains.map((d) => d.trim().toLowerCase()).filter(Boolean);

    if (allowed.length === 0 && blocked.length === 0) return findings;

    const matchesDomain = (host: string, pattern: string) =>
      host === pattern || host.endsWith(`.${pattern}`);

    input.claims.forEach((claim, idx) => {
      if (!claim.sourceUrl) return;
      const host = extractDomain(claim.sourceUrl);
      if (!host) return;

      if (blocked.some((b) => matchesDomain(host, b))) {
        findings.push({
          ruleId: 'domain-access',
          severity: 'error',
          claimIndex: idx,
          message: `Source domain "${host}" is on the policy blocklist.`
        });
      }

      if (allowed.length > 0 && !allowed.some((a) => matchesDomain(host, a))) {
        findings.push({
          ruleId: 'domain-access',
          severity: 'error',
          claimIndex: idx,
          message: `Source domain "${host}" is not in the policy allowlist (${allowed.join(', ')}).`
        });
      }
    });

    return findings;
  }
});

export const uncitedNumericAndAbsoluteRule = definePolicyRule({
  id: 'uncited-claims',
  name: 'Uncited Numbers & Absolute Claims',
  description: 'Flags numeric claims or absolute words that lack a source URL.',
  evaluate(input: { text?: string; claims: ClaimInput[] }, policy: VerificationPolicy): PolicyFinding[] {
    const findings: PolicyFinding[] = [];
    input.claims.forEach((claim, idx) => {
      if (claim.sourceUrl) return;
      const nums = extractNumbers(claim.claim);
      const risky = extractRiskyWords(claim.claim, policy.riskyWords);
      if (policy.requireCitationsForNumbers && nums.length > 0) {
        findings.push({
          ruleId: 'uncited-claims',
          severity: policy.strictMode ? 'error' : 'warning',
          claimIndex: idx,
          message: `Claim uses uncited number(s) (${nums.join(', ')}) without a source URL.`
        });
      } else if (risky.length > 0) {
        findings.push({
          ruleId: 'uncited-claims',
          severity: 'warning',
          claimIndex: idx,
          message: `Claim uses absolute wording (${risky.join(', ')}) without a source URL.`
        });
      }
    });
    return findings;
  }
});

export const DEFAULT_POLICY_RULES: PolicyRule[] = [
  bannedPhrasesPolicyRule,
  domainAccessPolicyRule,
  uncitedNumericAndAbsoluteRule
];
