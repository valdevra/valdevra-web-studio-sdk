## Summary

<!-- Describe what this pull request changes and why. -->

## Related Issue

<!-- Closes #123 -->

## Type of Change

- [ ] Bug fix (non-breaking)
- [ ] New feature (non-breaking)
- [ ] Breaking change (documented in `docs/migration-guide.md` and `CHANGELOG.md`)
- [ ] VWS Documentation update
- [ ] Refactor, CI, or tooling improvement

## Checklist

- [ ] Strict downward package DAG preserved (no circular dependencies)
- [ ] Web-only guarantee preserved (no unintended `node:*` or bare Node builtin imports)
- [ ] New or updated unit/regression tests cover the change
- [ ] `npm run check` passes locally (build packages, validate DAG/exports, SDK tests, lint, workbench build)
- [ ] `VWS Documentation` / package `README.md` / `CHANGELOG.md` updated where relevant
