# Changelog

## Unreleased

### Added

- A native **Paper analysis** right-sidebar view and **Scholar: Open paper analysis** command, replacing the progress notice. Manual runs reveal it; automatic runs do not steal focus.
- Current stages, PDF counts, queued papers, expandable timestamped logs, reduced-motion support, and cancel-all, open-note, copy-log, and clear-completed-history actions.
- Versioned `analysis-history.json`, separate from settings, retaining 100 finished runs and 50 events per run without pruning active jobs. Unfinished runs become Interrupted after restart and are never automatically resumed. Logs exclude source text, model output, credentials, and raw OMP stderr.

### Fixed

- Closing or reopening the sidebar does not affect running jobs. Cancellation, failure, timeout, and completion remain distinct outcomes; stale events cannot overwrite later progress. Routine progress/success/cancellation popups are removed, with brief failure alerts only when the pane is hidden.
- Paper analysis accepts OMP's open-ended PDF continuation markers (`Use :496- to continue`), so readable multi-page papers are no longer rejected as unsupported extraction output.
- Analysis history reports controlled validation reasons (invalid JSON, missing fields, or missing source citations) without retaining model answers or raw provider diagnostics.

## 1.6.0

### Added

- Desktop paper analysis through an installed, authenticated [Oh My Pi](https://omp.sh) CLI. Run **Scholar: Analyze paper with Oh My Pi** on a library note with a local PDF and optionally select comparison papers.
- Generated sections covering motivation, main idea, technical approach, evaluation, and relationships between papers, with source references and Obsidian inline LaTeX (`$...$`) instructions for mathematical expressions.
- Opt-in analysis of newly created paper notes, a serial job queue, cancellation, timeouts, executable/model settings, and confirmation before replacing an existing analysis block.
- OpenReview forum/PDF URL imports, API v2/v1 metadata support, the `{{openreview}}` template variable, and **Scholar: Backfill OpenReview URLs**.
- **Scholar: Create Notes for PDFs without Notes**, including distinct note names when PDF filenames collide.
- Regression tests for paper metadata, local PDF notes, analysis subprocess behavior, and bounded note updates.

### Fixed

- OpenReview backfill parses YAML values correctly, including inline comments and multiline values, and updates notes atomically without changing their bodies.
- Note-folder matching respects directory boundaries; backfill does not write into sibling folders with a shared prefix.
- Explicit PDF links take precedence over legacy note-basename matching, so one paper note cannot hide an unrelated same-name PDF. PDF link aliases and page references are normalized before resolution.
- OpenReview imports without a supplied PDF URL create metadata-only notes rather than attempting a nonexistent download.
- Explicit publication dates and years take precedence over creation/modification timestamps, including in generated BibTeX.
- Library matching preserves case-sensitive OpenReview IDs across forum and PDF URLs.

### Requirements and upgrade notes

- Requires **Obsidian 1.4.11 or newer**. The minimum version is raised from 0.15.0 for the atomic vault-update API used by the new note operations.
- The plugin remains available on desktop and mobile; Oh My Pi analysis is desktop-only and requires a separately installed/authenticated `omp` executable.
- Install `main.js`, `manifest.json`, and `styles.css` from this release into `.obsidian/plugins/scholar/`. Close Obsidian before replacing the files, keep `data.json`, and restart afterward.
- Automatic analysis is disabled by default. Analysis sends extracted paper text to your configured model provider, consumes quota, and may incur charges. It exposes no model tools through Scholar, but its local process is not an OS sandbox.
- Existing analysis blocks are not rewritten automatically. Regenerate and confirm replacement to apply the new inline-LaTeX instructions; verify model output and claims against the source papers.
- Back up your vault before bulk note operations. Backfill preserves note bodies, but updated YAML is reserialized and its formatting/comments may change; already canonical notes are left untouched.
- Scanned PDFs, missing text, and extraction/context limits can prevent analysis. OCR and image-based figure analysis are not included.
