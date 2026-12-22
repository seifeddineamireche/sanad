## Summary

<!-- What does this change, and which issue does it close (for example Closes #5)? -->

## Type of change

- [ ] Source adapter
- [ ] Policy rule
- [ ] Matching or parsing (normalize, parser, engine)
- [ ] Network safety (net)
- [ ] CLI
- [ ] Documentation or tests only

## Checklist

- [ ] Tests were written first or alongside, and cover the new behaviour and its error paths
- [ ] `npm run typecheck` passes
- [ ] `npm test` passes
- [ ] No runtime dependency was added (`dependencies` stays empty)
- [ ] No test uses the network: `fetchImpl` and `lookup` are stubbed
- [ ] README or CHANGELOG updated if behaviour changed
