# Deferred lint debt

Recorded 2026-11-16 after fixing the six review findings. Repo-wide lint is
pre-existing red and was deferred by request; it is not caused by the current
changes.

## Baseline

- Commit: `c63ab1e`
- `npm run lint` at baseline: **308 problems (297 errors, 11 warnings)**
- `npm run lint` after the fixes: **290 problems (279 errors, 11 warnings)**
- New/changed code is lint-clean; the remaining errors are pre-existing.

## Main categories

- `@typescript-eslint/no-unsafe-*` and `no-explicit-any`: `any`-typed
  Semantic Scholar JSON, Obsidian frontmatter, DOM helpers, and modal input.
- `prefer-const`: many `let` bindings in `src/main.ts`,
  `src/obsidianScholar.ts`, `src/settingsTab.ts`, and `src/utility.ts`.
- `@typescript-eslint/no-floating-promises`: unawaited workspace/open calls.
- `@typescript-eslint/require-await`: async methods without `await`.
- `@typescript-eslint/ban-types`: `Function` used as a callback type in
  `src/main.ts` and `src/obsidianScholarApi.ts`.
- `no-var` and `no-useless-escape` in `src/utility.ts`.

## Suggested order

1. Run `npx eslint --fix` for mechanical `prefer-const` and escape fixes.
2. Replace `Function` callback types with explicit signatures.
3. Type the Semantic Scholar JSON boundary in `src/paperData.ts`.
4. Type Obsidian frontmatter reads and handle floating promises explicitly.
5. Re-run `npm run lint` after each file to keep the diff reviewable.

## Reproduce

```bash
npm run lint
```
