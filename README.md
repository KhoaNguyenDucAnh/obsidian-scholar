# Obsidian Scholar

## Usage  

### Streamlined Library Management

#### Add Paper from External Link
Upon seeing a paper on the web (Slack, Twitter, etc.), you can add the paper to your local library: running this tool can download the paper PDF, and create the corresponding paper note with paper metadata.

https://github.com/user-attachments/assets/792f4612-5bbf-4885-9e04-24ece50e6729


#### Search and Retrieval
You can quickly search and retrieve the papers in your library, as well as optionally query and find papers from SemanticScholar directly if they are not in your library.

https://github.com/user-attachments/assets/55470ce5-5081-4bcd-b033-a762bacd8c2d

1. When you select between papers, you can hit `Tab` to show and hide the paper abstract. 
2. If you want to use SemanticScholar to search the paper, you can hit `shift + enter` 

### Enhanced Paper Reading 

#### Check Paper Reference
Obsidian Scholar allows you checking the details of the referred papers without leaving the tool. 

https://github.com/user-attachments/assets/95f6749c-dd54-4c98-a2d3-18ae5e08fe05


#### Copy Paper BibTex

https://github.com/user-attachments/assets/10668d77-e681-4c68-9147-38a83a30cfa5


#### Google-Scholar PDF reader like popover and library management 

https://github.com/user-attachments/assets/4b4681d8-6f8e-4e8f-b16a-7e8e8c21934e

When you have a paper PDF it can display the citation information directly in-place. It allows for checking the paper in the obsidian scholar ecosystem. 

> [!Note]
> This is used in conjunction with the amazing PDF Reader plugin tool [Obsidian PDF++](https://github.com/RyotaUshio/obsidian-pdf-plus). Right now I am trying to add the PR into their repo (track the status [here](https://github.com/RyotaUshio/obsidian-pdf-plus/pull/463)); for now you can install the plugin on your own https://github.com/lolipopshock/obsidian-pdf-plus/tree/add-scholar-support. 

##### Note-taking with Obsidian PDF++

https://github.com/user-attachments/assets/06f3f2e7-9a33-45c3-bb82-afd7f8ed36fb

By enabling auto-paste in Obsidian PDF++, the note will be automatically synced to the corresponding scholar note file for a paper PDF.

### OpenReview and local PDF notes

OpenReview IDs are case-sensitive, including when matching forum and PDF URLs to existing notes. Explicit publication dates or years take precedence over note creation/modification timestamps. When OpenReview metadata has no PDF URL, Scholar saves a metadata-only note instead of attempting a download.

**Scholar: Backfill OpenReview URLs** only updates notes inside the configured note folder. It reads YAML values, sets the canonical `openreview` URL from `url` (or an existing OpenReview value), and leaves the note body unchanged. Updated frontmatter is reserialized, so its formatting and comments may change; already canonical notes are untouched.

**Scholar: Create Notes for PDFs without Notes** uses explicit PDF references before legacy filename matching. A note linked to one PDF does not hide another PDF with the same basename; colliding note names receive a numeric suffix.

### Paper analysis with Oh My Pi (desktop)

Install and authenticate [Oh My Pi](https://omp.sh), then configure **Settings → Scholar → Paper analysis with Oh My Pi**. Set the absolute executable path if Obsidian cannot find `omp` through `PATH`. An empty model override uses OMP's configured model and credentials.

Open a paper note with a local PDF in its `pdf` frontmatter and run **Scholar: Analyze paper with Oh My Pi**. Select comparison papers, or leave the selection empty. Analysis answers five questions: motivation, main idea, technical approach, evaluation, and relationships between the supplied papers. Source IDs link back to the paper notes and PDFs. Extracted text can omit figures, equations, or tables; verify generated claims against the original papers.

Scholar extracts PDFs using `omp read`, sends their text to your configured model provider, and validates the generated answer before writing it. This consumes provider quota and may incur charges. The analysis process has no model tools, extensions, rules, or vault-edit permissions exposed by Scholar; it still runs as a local process under your OS account, not an OS sandbox.

The generated section is bounded by `<!-- scholar:paper-analysis:start -->` and `<!-- scholar:paper-analysis:end -->`. Regeneration requires confirmation and replaces only that section. Keep these markers intact. Frontmatter and writing outside the block are preserved, including additions made while generation runs.

**Analyze newly added papers** is disabled by default. When enabled, successfully created Scholar notes are queued serially; returning an existing note does not trigger generation. Automatic comparisons come only from explicit wikilinks to library paper notes with local PDFs, not the whole vault. Automatic analysis never replaces an existing block, and failures do not undo the saved paper.

**Paper analysis** lives in the right sidebar. Manual analysis opens it; automatic jobs never open it or steal focus. Use **Scholar: Open paper analysis** to reopen it at any time. Closing the pane does not cancel work. It shows the active paper, real processing stages, PDF `i of n`, queued papers, and expandable timestamped run logs. Generation uses an indeterminate spinner, with reduced-motion support—not a percentage or ETA.

The sidebar offers **Open note**, **Copy log**, and **Clear completed history**. History is stored separately from settings in the plugin folder (`.obsidian/plugins/scholar/analysis-history.json` by default): the latest 100 finished runs and up to 50 events per run, plus all active jobs. Restarted sessions mark unfinished runs **Interrupted**; they never automatically resume paid model calls. Clearing history keeps active jobs. Logs contain paper titles/paths, timestamps, origin, status, and controlled diagnostic hints—not paper text, prompts, model answers, credentials, or raw OMP stderr. Plugin-folder files may sync with your vault; copied logs also share this metadata.

History read/write failures appear as warnings in the pane. Invalid or unsupported history is preserved as an `analysis-history.json.backup-*` file before a fresh history is started; if preservation fails, the original is left untouched.

Use **Cancel all analyses** in the sidebar or **Scholar: Cancel paper analysis** to stop running and queued jobs. “Cancelling…” remains visible while processes stop; final outcomes stay in history. Routine progress, completion, and cancellation do not create popups; failures show a brief alert only when the pane is hidden. The timeout covers extraction and generation. Missing authentication, unreadable/scanned PDFs, incomplete extraction, excessive context, or invalid model output produces an error without adding a partial block. OCR and image-based figure analysis are not included.

## Installation 

Requires Obsidian **1.4.11 or newer**. See the [changelog](CHANGELOG.md) for release notes and [release checklist](RELEASING.md) for maintainer instructions.

### Install from Obsidian Plugin Library 

This plugin is released on the Obsidian Plugin Library. You can install it directly from the Obsidian app [by searching `Scholar` in the community plugins](https://obsidian.md/plugins?search=scholar). 

The community plugin listing installs upstream Scholar. To install this fork's release, follow the manual instructions below.

### Manual Installation 

1. Open the `.obsidian/plugins` folder in your vault
2. Create a folder called `scholar` 
3. Download the three files `manifest.json`, `styles.css`, and `main.js` from [this fork's latest release](https://github.com/KhoaNguyenDucAnh/obsidian-scholar/releases/latest), and put the files in the `.obsidian/plugins/scholar` folder you just created.
4. Open Obsidian and in `settings > community plugins`, find `Scholar` and enable the plugin. Be sure to change the `Scholar` settings properly before use. 

To update an existing installation, close Obsidian and replace only those three files. Keep `data.json` to preserve settings, then restart Obsidian. Back up your vault before running bulk note commands.

## Documentation

### Settings 

![Settings](.github/demo/settings.png)

- **Adding an SemanticScholar API Key**
  Sometimes you might experience rate limiting when querying papers from SemanticScholar. To avoid this, you can add your own SemanticScholar API key in the settings. You can obtain the API Key [here](https://www.semanticscholar.org/product/api#api-key).

## Motivation and Acknowledgement 

The goal of *Obsidian Scholar* is to create a smooth experience that spans from paper reading, note taking, and reflection and synthesis. 
The construction is based on two powerful ideas. 
- **[Annotated Bibliography](https://owl.purdue.edu/owl/general_writing/common_writing_assignments/annotated_bibliographies/annotated_bibliography_samples.html)** that takes short notes for papers and summarizes the key points in your personal bibliography.
- **[Zettlekasten](https://zettelkasten.de/)** note taking system that aims to take atomic and short notes and link them together. 

In *Obsidian Scholar*, we treat each paper as an individual note---we make it painless to ingest the paper PDF and create the note file---and the Obsidian app makes it easy to link paper notes and helps you to reflect and synthesize the knowledge. 

The development of the tools are inspired by many predecessors that are implemented in EMACS. 
- [citar](https://github.com/emacs-citar/citar): A reference manager work in EMACS. 
- [elfeed](https://github.com/skeeto/elfeed): A RSS reader in EMACS.
- [elfeed-score](https://github.com/sp1ff/elfeed-score): A RSS reader with scoring function in EMACS.

Also thanks the following people for their excellent blogposts and tutorials illustrating their paper reading workflow:
- [Managing a research workflow (bibliographies, note-taking, and arXiv)](https://emacsconf.org/2021/talks/research/) by [Ahmed Khaled](https://www.akhaled.org)
- [Managing ArXiv RSS Feeds in Emacs](https://cundy.me/post/elfeed/) by [Chris Cundy](https://cundy.me)

Some of the code is based on a previous project called [paper-note-filer](https://github.com/chauff/paper-note-filler) by [Claudia Hauff](https://chauff.github.io). 


## API Documentation

The Scholar plugin exposes a JavaScript API that can be used by other plugins or through Obsidian URIs. Access the API through `this.app.plugins.plugins.scholar.api`.

### Available Methods

#### `createPaperNoteFromUrl(url: string)`
Creates a paper note from a URL. Supports ArXiv and SemanticScholar URLs.

**Parameters:**
- `url` (string): The URL of the paper to create a note from

**Returns:** `Promise<void>`

**Example:**
```javascript
await this.app.plugins.plugins.scholar.api.createPaperNoteFromUrl("https://arxiv.org/abs/1706.03762");
```

#### `isPaperInLibrary(searchParams: PaperLibrarySearchParams)`
Checks if a paper exists in your library and returns detailed information about it.

**Parameters:**
- `searchParams` (object): Search parameters with the following optional fields:
  - `url?: string` - Paper URL
  - `title?: string` - Paper title
  - `citekey?: string` - BibTeX cite key
  - `bibstring?: string` - BibTeX string

**Returns:** `Promise<PaperLibraryCheckResult>`
- `isInLibrary: boolean` - Whether the paper exists in your library
- `filePath?: string` - Path to the paper note file (if found)
- `paperData?: StructuredPaperData` - Complete paper metadata (if found)

**Example:**
```javascript
// Search by title
const result = await this.app.plugins.plugins.scholar.api.isPaperInLibrary({
    title: "Attention Is All You Need"
});

// Search by URL
const result = await this.app.plugins.plugins.scholar.api.isPaperInLibrary({
    url: "https://arxiv.org/abs/1706.03762"
});

// Search by citekey
const result = await this.app.plugins.plugins.scholar.api.isPaperInLibrary({
    citekey: "vaswani2017attention"
});
```

#### `openPaper(searchParams: OpenPaperParams)`
Opens the paper search modal with pre-filled query or creates a paper note directly from URL.

**Parameters:**
- `searchParams` (object): Search parameters with the following optional fields:
  - `title?: string` - Paper title to search for
  - `bibstring?: string` - BibTeX string to parse
  - `url?: string` - Paper URL to create note from directly

**Returns:** `Promise<void>`

**Example:**
```javascript
// Open search modal with title
await this.app.plugins.plugins.scholar.api.openPaper({
    title: "attention is all you need"
});

// Create paper note from URL
await this.app.plugins.plugins.scholar.api.openPaper({
    url: "https://arxiv.org/abs/1706.03762"
});

// Parse BibTeX and open appropriate action
await this.app.plugins.plugins.scholar.api.openPaper({
    bibstring: "Tom B Brown, Benjamin Mann, Nick Ryder, Melanie Subbiah, Jared Kaplan, Prafulla Dhariwal, Arvind Neelakantan, Pranav Shyam, Girish Sastry, Amanda Askell, et al. 2020. Language models"
});
```

### Quick Testing with Obsidian URIs

You can test the API directly through Obsidian URIs. Copy and paste these URLs into your browser (while Obsidian is running) to test the functionality:

**Test if a paper is in your library by title:**
```
obsidian://adv-uri?eval=this.app.plugins.plugins.scholar.api.isPaperInLibrary%28%7Btitle%3A%22attention%20transformer%22%7D%29.then%28result%20%3D%3E%20console.log%28result%29%29
```

**Test if a paper is in your library by URL:**
```
obsidian://adv-uri?eval=this.app.plugins.plugins.scholar.api.isPaperInLibrary%28%7Burl%3A%22https%3A%2F%2Farxiv.org%2Fabs%2F1706.03762%22%7D%29.then%28result%20%3D%3E%20console.log%28result%29%29
```

**Create a paper note from ArXiv URL:**
```
obsidian://adv-uri?eval=this.app.plugins.plugins.scholar.api.createPaperNoteFromUrl%28%22https%3A%2F%2Farxiv.org%2Fabs%2F1706.03762%22%29.then%28%28%29%20%3D%3E%20console.log%28%22Paper%20created%22%29%29
```

**Open search modal with pre-filled title:**
```
obsidian://adv-uri?eval=this.app.plugins.plugins.scholar.api.openPaper%28%7Btitle%3A%22attention%20is%20all%20you%20need%22%7D%29.then%28%28%29%20%3D%3E%20console.log%28%22Modal%20opened%22%29%29
```

**Test with BibTeX string:**
```
obsidian://adv-uri?eval=this.app.plugins.plugins.scholar.api.openPaper%28%7Bbibstring%3A%22Tom%20B%20Brown%2C%20Benjamin%20Mann%2C%20Nick%20Ryder%2C%20Melanie%20Subbiah%2C%20Jared%20Kaplan%2C%20Prafulla%20Dhariwal%2C%20Arvind%20Neelakantan%2C%20Pranav%20Shyam%2C%20Girish%20Sastry%2C%20Amanda%20Askell%2C%20et%20al.%202020.%20Language%20models%22%7D%29.then%28%28%29%20%3D%3E%20console.log%28%22Action%20completed%22%29%29
```

> **Note:** The URI examples above require the [Advanced URI plugin](https://github.com/Vinzent03/obsidian-advanced-uri) to be installed and enabled. 