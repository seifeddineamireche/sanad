import { hostOf, isInDomain, parseDomainEntry } from './domains.js';
import { extractNumbers, extractRiskyWords, foldPhrase } from './normalize.js';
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

    const phrases = policy.bannedPhrases.map((rule) => ({ rule, folded: foldPhrase(rule.phrase) }));
    const reported = new Set<string>();
    for (const item of corpusItems) {
      const lower = item.text.toLowerCase();
      const folded = foldPhrase(item.text, true);
      for (const { rule, folded: foldedNeedle } of phrases) {
        const needle = rule.phrase.trim().toLowerCase();
        if (!needle) continue;
        if (lower.includes(needle) || (foldedNeedle && folded.includes(foldedNeedle))) {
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
    // An entry that cannot be read protects nothing, so it is reported and not skipped.
    const readList = (name: 'allowedDomains' | 'blockedDomains'): string[] => {
      const domains: string[] = [];
      for (const entry of policy[name]) {
        if (!entry.trim()) continue;
        const domain = parseDomainEntry(entry);
        if (domain) {
          domains.push(domain);
        } else {
          findings.push({
            ruleId: 'domain-access',
            severity: 'error',
            message: `"${entry}" in ${name} is not a domain name.`
          });
        }
      }
      return domains;
    };
    const allowed = readList('allowedDomains');
    const blocked = readList('blockedDomains');
    // A list with only empty entries allows nothing. It does not turn the allowlist off.
    const hasAllowlist = policy.allowedDomains.length > 0;

    if (!hasAllowlist && blocked.length === 0) return findings;

    input.claims.forEach((claim, idx) => {
      if (!claim.sourceUrl) return;
      const host = hostOf(claim.sourceUrl);
      if (!host) return;

      if (blocked.some((b) => isInDomain(host, b))) {
        findings.push({
          ruleId: 'domain-access',
          severity: 'error',
          claimIndex: idx,
          message: `Source domain "${host}" is on the policy blocklist.`
        });
      }

      if (hasAllowlist && !allowed.some((a) => isInDomain(host, a))) {
        findings.push({
          ruleId: 'domain-access',
          severity: 'error',
          claimIndex: idx,
          message: `Source domain "${host}" is not in the policy allowlist (${policy.allowedDomains.join(', ')}).`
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
