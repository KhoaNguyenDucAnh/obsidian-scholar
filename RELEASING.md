# Releasing Scholar

Releases for this fork are published at <https://github.com/KhoaNguyenDucAnh/obsidian-scholar/releases>.

## Prepare

1. Choose a semantic version: patch for fixes, minor for backward-compatible features, major for breaking changes.
2. Set the same version in `package.json`, both root-package version fields in `package-lock.json`, and the root `manifest.json`.
3. Add that version to `versions.json`, mapped to the root manifest's `minAppVersion`. Raise the minimum when newly required Obsidian APIs demand it; leave historical entries unchanged.
4. Add the release's changes, requirements, and upgrade notes to `CHANGELOG.md`. Update README installation or configuration instructions when behavior changes.
5. Keep local development manifests out of the release. In particular, `build/manifest.json` may use the separate `custom-scholar` development identity; the published manifest must come from the repository root and use `scholar`.

## Verify

Use a supported Node.js/npm environment, with development dependencies installed:

```sh
npm ci --ignore-scripts
npm run lint
npm test -- --run
npm run build
```

The production build produces `build/main.js` and `build/styles.css`. Release assets are exactly:

- `build/main.js`, uploaded as `main.js`;
- root `manifest.json`, uploaded as `manifest.json`;
- `build/styles.css`, uploaded as `styles.css`.

Confirm that the root manifest version matches the package version, the minimum version matches `versions.json`, and all three assets are nonempty. A ZIP is not required by Obsidian's updater.

For changed desktop UI or model integration, smoke-test the actual plugin in an isolated vault. Keep automatic analysis off until explicitly testing it, and account for provider costs. Regression tests cover the known parser, timeout/cancellation, and note-preservation paths.

## Publish

1. Commit the intended source, tests, version metadata, and documentation together. Do not include unrelated local work or generated build files. When using omp, use its selective `commit` API to preserve unrelated staged changes.
2. Push the release commit to `origin/main`. Ensure the chosen plain semantic-version tag does not already exist; Obsidian tags must match the manifest version without a `v` prefix.
3. Set `VERSION` to the package version and `RELEASE_COMMIT` to the verified release commit SHA. Prepare a notes file containing only the matching changelog section, then run `gh release create` with the three assets, that exact target commit, and the notes file. GitHub creates the version tag on the selected commit.
4. Verify the published release is not a draft/prerelease, its tag points at the intended commit, and its three downloadable assets match the local files. Fetch the new tag locally if needed.

Do not overwrite a published version or reuse its tag for different code. Fix an incorrect release with a new patch version. Never upload an entire vault, credentials, user settings, or the development manifest.
