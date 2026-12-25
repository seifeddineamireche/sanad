# Contributing to sanad

Thank you for helping. sanad is small on purpose: a deterministic check that quotes appear on the pages they cite. Please keep it that way: no LLM calls, no runtime dependencies, no network access in tests.

## Setup

You need Node.js 20 or later.

```sh
git clone https://github.com/seifeddineamireche/sanad.git
cd sanad
npm ci
npm run typecheck
npm test
npm run build
```

- `npm test` compiles `src` and `tests` into `dist-tests/` with `tsc` and runs `dist-tests/tests/*.test.js` with `node:test`.
- Tests run from the repository root. Fixtures live in `tests/fixtures/`.
- The code is TypeScript in strict mode, ESM with NodeNext, so relative imports end in `.js`.

## Tests first

Write the failing test before the change, or at least with it. Cover the error paths too, not only the success case.

- No test may touch the network. Pass a stub `fetchImpl`, a stub `lookup` (for example `async () => ['93.184.216.34']`) and `retryBaseDelayMs: 1`.
- Use `node:test` and `node:assert/strict`.
- A bug fix needs a test that fails without it.

## Adding a source adapter

An adapter turns a URL into text.

1. Create it with `defineSourceAdapter` in `src/adapters.ts`, or in a new file that `src/index.ts` re-exports.
2. Give it a unique `id` and a `priority`. Adapters with a higher priority are tried first.
3. `canHandle(url)` must be a cheap, pure check.
4. `fetchText(url, ctx)` must fetch with `fetchWithRetry` or `safeFetch` and the `ctx` it receives. Never call `fetch` directly: that skips the private-address checks, size cap and redirect checks.
5. Return `{ text, method, finalUrl }`, where `text` is plain text: pass HTML through `htmlToPlainText`. `finalUrl` is the `url` of the response; without it the domain lists are not applied to the host that a source redirects to. Leave it out only when the text comes from an API and not from the cited page. Add `fallbackText` if a second way to read the page exists.
6. Add it to `DEFAULT_SOURCE_ADAPTERS` only if it is generally useful; otherwise document how to pass it through `VerifyOptions.adapters`.
7. Write tests with stubbed fetches, including a failing response.

## Adding a policy rule

A rule inspects the claims and the policy and returns findings.

1. Create it with `definePolicyRule` in `src/rules.ts`.
2. `evaluate(input, policy)` returns `PolicyFinding[]`. An `error` finding blocks the claim; a `warning` finding makes the decision WARN.
3. Add it to `DEFAULT_POLICY_RULES` only if it should run for everyone. A new default rule changes results for existing users, so say so in the CHANGELOG.
4. Test the rule with and without findings, and with an empty policy.

## Before opening a pull request

- `npm run typecheck` and `npm test` pass.
- `dependencies` in `package.json` is still empty.
- You added an entry to `CHANGELOG.md` for user-visible changes.
- Commits carry your own name and email. Describe what changed and why.

By contributing you agree that your work is released under the MIT license.
