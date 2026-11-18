import type {
	App,
	FileSystemAdapter,
	WorkspaceLeaf,
} from "obsidian";
import {
	Notice,
	TFile,
	requestUrl,
	Platform,
	parseYaml,
	stringifyYaml,
} from "obsidian";
import type { ObsidianScholarPluginSettings } from "./settingsTab";
import {
	FILE_ALREADY_EXISTS,
	NOTE_FRONTMATTER_DEFAULT,
	NOTE_FRONTMATTER_ALIASES,
	NOTE_FRONTMATTER_ANNOTATION,
} from "./constants";
import { getDate, splitBibtex, formatTimeString, parseBibString } from "./utility";
import type { StructuredPaperData, PaperLibraryCheckResult, PaperLibrarySearchParams} from "./paperData";
import { getOpenReviewForumUrl } from "./paperData";
import { exec } from "child_process";

export class ObsidianScholar {
	settings: ObsidianScholarPluginSettings;
	app: App;
	pathSep: string;
	onPaperCreated?: (file: TFile) => void;

	private notifyPaperCreated(file: TFile): void {
		try {
			this.onPaperCreated?.(file);
		} catch (error) {
			console.error("Paper saved, but analysis could not be queued:", error);
			new Notice("Paper saved, but analysis could not be queued.");
		}
	}

	constructor(
		app: App,
		settings: ObsidianScholarPluginSettings,
		pathSep: string
	) {
		this.app = app;
		this.settings = settings;
		this.pathSep =
			settings.pathSeparator !== ""
				? (this.pathSep = settings.pathSeparator)
				: pathSep
				? pathSep
				: "/";
	}

	constructFileName(paperData: StructuredPaperData): string {
		// TODO: Allow configuring this
		return paperData.title.replace(/[^a-zA-Z0-9 ]/g, "");
	}

	getPaperDataFromLocalFile(file: TFile): StructuredPaperData {
		const fileCache = this.app.metadataCache.getFileCache(file);
		// Obsidian types frontmatter as any; treat it as unvalidated data.
		const frontmatter = fileCache?.frontmatter as
			| Record<string, unknown>
			| undefined;

		// We need to convert the link format to a regular pdf path
		const rawPdfPath = frontmatter?.pdf;
		let pdfPath = typeof rawPdfPath === "string" ? rawPdfPath : "";
		const matchedPdfPath = pdfPath.match(/\[\[(.*?)\]\]/);
		if (matchedPdfPath) {
			pdfPath = matchedPdfPath[1];
		} else {
			pdfPath = "";
		}

		let authors: string[] = [];
		const rawAuthors = frontmatter?.authors;
		if (Array.isArray(rawAuthors)) {
			authors = rawAuthors.filter(
				(author): author is string => typeof author === "string"
			);
		} else if (typeof rawAuthors === "string") {
			authors = rawAuthors.split(",");
		}

		let tags: string[] = [];
		const rawTags = frontmatter?.tags;
		if (Array.isArray(rawTags)) {
			tags = rawTags.filter(
				(tag): tag is string => typeof tag === "string"
			);
		} else if (typeof rawTags === "string") {
			tags = rawTags.split(",");
		}

		const rawTitle = frontmatter?.title;
		const title =
			typeof rawTitle === "string" ? rawTitle : file.basename;

		const paperData = {
			title: title,
			authors: authors,
			abstract: frontmatter?.abstract ?? null,
			url: frontmatter?.url ?? null,
			openreview: frontmatter?.openreview ?? null,
			venue: frontmatter?.venue ?? null,
			publicationDate: frontmatter?.year ?? null,
			tags: tags,
			pdfPath: pdfPath,
			citekey: frontmatter?.citekey ?? null,
			bibtex: frontmatter?.bibtex ?? null,
		};
		// Existing runtime data keeps nulls for absent frontmatter values.
		return paperData as unknown as StructuredPaperData;
	}

	async detachAllUnpinnedLeaves() {
		// Get all unpinned leaves first to avoid modifying collection while iterating
		const leavesToDetach: WorkspaceLeaf[] = [];
		this.app.workspace.iterateRootLeaves((leaf) => {
			const state: unknown = leaf.getViewState().state;
			if (
				typeof state === "object" &&
				state !== null &&
				"pinned" in state &&
				state.pinned
			) {
				return;
			}
			leavesToDetach.push(leaf);
		});

		// Detach leaves sequentially to avoid state conflicts
		for (const leaf of leavesToDetach) {
			try {
				leaf.detach();
				// Small delay to let workspace settle
				await new Promise(resolve => setTimeout(resolve, 10));
			} catch (error) {
				console.log("Error detaching leaf:", error);
			}
		}
	}

	getAllLocalPaperData(): Promise<StructuredPaperData[]> {
		return Promise.resolve(
			this.app.vault
				.getMarkdownFiles()
				.filter((file) =>
					file.path.startsWith(this.settings.NoteLocation)
				)
				.map((file) => {
					return this.getPaperDataFromLocalFile(file);
				})
		);
	}

	private normalizeSearchString(str: string): string {
		return str.toLowerCase().trim().replace(/[^\w\s]/g, '').replace(/\s+/g, ' ');
	}

	public fuzzyTitleMatch(paperTitle: string, searchTitle: string): boolean {
		const normalizedPaperTitle = this.normalizeSearchString(paperTitle);
		const normalizedSearchTitle = this.normalizeSearchString(searchTitle);
		
		// Exact match
		if (normalizedPaperTitle === normalizedSearchTitle) {
			return true;
		}
		
		// Partial match - search title contained in paper title
		if (normalizedPaperTitle.includes(normalizedSearchTitle)) {
			return true;
		}
		
		// Split into words and check if most words match
		const paperWords = normalizedPaperTitle.split(' ');
		const searchWords = normalizedSearchTitle.split(' ');
		
		// For longer searches, require at least 70% of words to match
		const matchingWords = searchWords.filter(word => 
			paperWords.some(pWord => pWord.includes(word))
		);
		return matchingWords.length / searchWords.length >= 0.85;
	}

	private fuzzyAuthorMatch(paperAuthors: string[], searchAuthors: string): boolean {
		const normalizedSearchAuthors = this.normalizeSearchString(searchAuthors);
		const searchAuthorWords = normalizedSearchAuthors.split(' ');
		
		return paperAuthors.some(author => {
			const normalizedAuthor = this.normalizeSearchString(author);
			return searchAuthorWords.some(searchWord => 
				normalizedAuthor.includes(searchWord) && searchWord.length > 2
			);
		});
	}

	isPaperInLibrary(
		searchParams: PaperLibrarySearchParams
	): Promise<PaperLibraryCheckResult> {
		// Input validation - at least one parameter must be provided
		const { citekey, bibstring } = searchParams;
		let { url, title } = searchParams;
		if (!url && !title && !citekey && !bibstring) {
			throw new Error("At least one search parameter (url, title, or citekey) must be provided");
		}

		// Parse bibstring if provided to extract additional search parameters
		if (bibstring) {
			const parsedBib = parseBibString(bibstring);
			// Use parsed values if original parameters weren't provided
			if (!url && parsedBib.arxivUrl) {
				url = parsedBib.arxivUrl;
			}
			if (!url && parsedBib.url) {
				url = parsedBib.url;
			}
			if (!title && parsedBib.title) {
				title = parsedBib.title;
			}
		}

		const allPapersWithFiles = this.app.vault
			.getMarkdownFiles()
			.filter((file) => this.isFileInNoteLocation(file))
			.map((file) => ({
				paperData: this.getPaperDataFromLocalFile(file),
				file: file,
			}));

		// 1. Search by URL first (most reliable)
		if (url) {
			const forumUrl = getOpenReviewForumUrl(url.trim());
			const normalizedUrl = forumUrl ? "" : url.toLowerCase().trim();

			for (const { paperData, file } of allPapersWithFiles) {
				if (paperData.url) {
					const matches = forumUrl
						? getOpenReviewForumUrl(paperData.url.trim()) === forumUrl
						: paperData.url.toLowerCase().trim() === normalizedUrl;
					if (matches) {
						return Promise.resolve({
							isInLibrary: true,
							filePath: file.path,
							paperData: paperData
						});
					}
				}
			}
		}

		// 2. Search by citekey (also quite reliable)
		if (citekey) {
			const normalizedCitekey = citekey.toLowerCase().trim();
			for (const { paperData, file } of allPapersWithFiles) {
				if (paperData.citekey && paperData.citekey.toLowerCase().trim() === normalizedCitekey) {
					return Promise.resolve({
						isInLibrary: true,
						filePath: file.path,
						paperData: paperData
					});
				}
			}
		}

		// 3. Fuzzy search by title
		if (title) {
			for (const { paperData, file } of allPapersWithFiles) {
				if (paperData.title && this.fuzzyTitleMatch(paperData.title, title)) {
					return Promise.resolve({
						isInLibrary: true,
						filePath: file.path,
						paperData: paperData
					});
				}
			}
		}

		// 4. Fuzzy search by authors
		// 
		// if (authors) {
		// 	for (const { paperData, file } of allPapersWithFiles) {
		// 		if (paperData.authors && paperData.authors.length > 0 && 
		// 			this.fuzzyAuthorMatch(paperData.authors, authors)) {
		// 			return {
		// 				isInLibrary: true,
		// 				filePath: file.path,
		// 				paperData: paperData
		// 			};
		// 		}
		// 	}
		// }

		return Promise.resolve({ isInLibrary: false });
	}

	isFileInNoteLocation(file: TFile | string): boolean {
		const path = (typeof file === "string" ? file : file.path).replace(/\\/g, "/");
		const folder = this.settings.NoteLocation
			.replace(/\\/g, "/")
			.replace(/\/+$/, "");
		return folder === "" || path.startsWith(folder + "/");
	}

	async extractPaperBibtexFromFile(
		citekey: string
	): Promise<string | undefined> {
		if (
			!this.settings.saveBibTex ||
			this.settings.bibTexFileLocation === ""
		) {
			return undefined;
		}

		const bibtextFile = this.app.vault.getAbstractFileByPath(
			this.settings.bibTexFileLocation
		);
		if (bibtextFile == null || !(bibtextFile instanceof TFile)) {
			new Notice("BibTex file not found.");
			return;
		}

		const bibtexText = await this.app.vault.adapter.read(
			this.settings.bibTexFileLocation
		);
		const bibtexEntries = splitBibtex(bibtexText);
		if (!bibtexEntries) {
			new Notice("BibTex file is empty.");
			return;
		}

		for (const entry of bibtexEntries) {
			if (entry.includes(citekey)) {
				return entry;
			}
		}
		return;
	}

	async getPaperBibtex(file: TFile | string): Promise<string | undefined> {
		if (typeof file === "string") {
			file = this.app.vault.getAbstractFileByPath(file) as TFile;
		}

		const paperData = this.getPaperDataFromLocalFile(file);
		if (paperData.bibtex && paperData.bibtex !== "") {
			return paperData.bibtex;
		}
		if (paperData.citekey && paperData.citekey !== "") {
			return await this.extractPaperBibtexFromFile(paperData.citekey);
		}
	}

	cleanStringForFrontmatter(str: string): string {
		return str
			.replace("\n", " ")
			.replace(/\\[^bfnrtv0'"\\]/g, "")
			.replace(/"/g, '\\"');
	}

	// prettier-ignore
	async createFileWithTemplate(
		paperData: StructuredPaperData,
	) {
		let template = "";
		const templateFile = this.app.vault.getAbstractFileByPath(this.settings.templateFileLocation);
		if (templateFile != null && templateFile instanceof TFile) {
			template = await this.app.vault.cachedRead(templateFile );
		} else {
			template = "---\n";
			template += NOTE_FRONTMATTER_DEFAULT;
			if (this.settings.noteAddFrontmatterAliases) {
				template += "\n" + NOTE_FRONTMATTER_ALIASES;
			}
			if (this.settings.noteAddFrontmatterAnnotation) {
				template += "\n" + NOTE_FRONTMATTER_ANNOTATION;
			}
			template += "\n---\n\n";
			// console.log(template);
		}

		/* eslint-disable */
		// Replace for time information
		template = template.replace(/{{date}}/g, getDate({ format: "YYYY-MM-DD" }));
		template = template.replace(/{{time}}/g, getDate({ format: "HH:mm" }));
		template = template.replace(/{{date:(.*?)}}/g, (_, format) => getDate({ format }));
		template = template.replace(/{{time:(.*?)}}/g, (_, format) => getDate({ format }));

		// Replace for paper metadata
		template = template.replace(/{{title}}/g, this.cleanStringForFrontmatter(paperData.title));
		template = template.replace(/{{authors}}/g, this.cleanStringForFrontmatter(paperData.authors.join(", ")));
		template = template.replace(/{{abstract}}/g, this.cleanStringForFrontmatter(paperData.abstract));
		template = template.replace(/{{url}}/g, paperData.url ? this.cleanStringForFrontmatter(paperData.url) : "");
		const openReviewUrl =
			getOpenReviewForumUrl(paperData.openreview) ||
			getOpenReviewForumUrl(paperData.url);
		template = template.replace(/{{openreview}}/g, openReviewUrl ? this.cleanStringForFrontmatter(openReviewUrl) : "");
		template = template.replace(/{{venue}}/g, paperData.venue ? this.cleanStringForFrontmatter(paperData.venue) : "");
		template = template.replace(/{{tags}}/g, (paperData?.tags && this.cleanStringForFrontmatter(paperData.tags.join(", "))) ?? "");

		let publicationDate = paperData.publicationDate ? this.cleanStringForFrontmatter(paperData.publicationDate) : null;
		template = template.replace(/{{publicationDate}}/g, publicationDate ? formatTimeString(publicationDate): "");
		template = template.replace(/{{publicationDate:(.*?)}}/g, (_, format) => publicationDate ? formatTimeString(publicationDate, format): "");

		// Replace for pdf file
		template = template.replace(/{{pdf}}/g, paperData.pdfPath ? `[[${paperData.pdfPath}]]` : "");
		if (paperData.citekey) {
			// we perhaps should keep the citekey in the template when the the bibtex is not available
			template = template.replace(/{{citekey}}/g, paperData.citekey);
		}
		/* eslint-enable */
		return template;
	}

	async createFileFromPaperData(
		paperData: StructuredPaperData,
		pathToFile: string
	) {
		const template = await this.createFileWithTemplate(paperData);

		// When we want to open the pdf, we'd better close all the windows
		// in the current workspace
		if (this.settings.openPdfAfterDownload && paperData.pdfPath) {
			await this.detachAllUnpinnedLeaves();
		}

		//notification if the file already exists
		if (await this.app.vault.adapter.exists(pathToFile)) {
			new Notice(FILE_ALREADY_EXISTS);
			void this.app.workspace.openLinkText(pathToFile, pathToFile);
		} else {
			const file = await this.app.vault.create(pathToFile, template);
			this.notifyPaperCreated(file);
			void this.app.workspace.openLinkText(pathToFile, pathToFile);
		}
		if (this.settings.openPdfAfterDownload) {
			const leaf = this.app.workspace.getLeaf("split", "vertical");
			if (paperData.pdfPath) {
				void leaf.openFile(
					this.app.vault.getAbstractFileByPath(
						paperData.pdfPath
					) as TFile
				);
			}
		}
	}

	async openPaper(pathToFile: string, paperData: StructuredPaperData, shouldOpenPdf?: boolean) {
		// Use the provided parameter or fall back to the existing setting
		const openPdf = shouldOpenPdf !== undefined ? shouldOpenPdf : this.settings.openPdfAfterDownload;
		
		// Only detach leaves if the setting is enabled for downloads, not for updates	
		if (shouldOpenPdf === undefined && this.settings.openPdfAfterDownload) {
			await this.detachAllUnpinnedLeaves();
		}
		
		void this.app.workspace.openLinkText(pathToFile, pathToFile);
		
		if (openPdf && paperData.pdfPath) {

			// Open the note file first
			const noteFile = this.app.vault.getAbstractFileByPath(pathToFile);
			if (noteFile && noteFile instanceof TFile) {

				// Wait for the workspace to settle
				await new Promise(resolve => setTimeout(resolve, 150));
				
				// Now try to open the PDF in a split
				try {
					const pdfFile = this.app.vault.getAbstractFileByPath(paperData.pdfPath);
					if (pdfFile && pdfFile instanceof TFile) {
						// Create split from the note leaf
						const pdfLeaf = this.app.workspace.getLeaf("split", "vertical");
						await pdfLeaf.openFile(pdfFile);
					}
				} catch (error) {
					console.log("Could not open PDF in split, opening in same pane:", error);
					// Fallback: just open the PDF in the current leaf if split fails
					const pdfFile = this.app.vault.getAbstractFileByPath(paperData.pdfPath);
					if (pdfFile && pdfFile instanceof TFile) {
						const fallbackLeaf = this.app.workspace.getLeaf(true);
						await fallbackLeaf.openFile(pdfFile);
					}
				}
			}
		}
	}

	async downloadPdf(
		pdfUrl: string | undefined | null,
		filename: string
	): Promise<string> {
		// Check if pdfUrl is undefined or null
		if (!pdfUrl) {
			throw "pdfUrl is undefined or null";
		}

		const pdfDownloadFolder = this.settings.pdfDownloadLocation;
		const pdfSavePath =
			pdfDownloadFolder + this.pathSep + filename + ".pdf";

		// Check if the pdf already exists
		if (await this.app.vault.adapter.exists(pdfSavePath)) {
			return pdfSavePath;
		}

		const arrayBuffer = await requestUrl({
			url: pdfUrl,
			method: "GET",
		}).arrayBuffer;
		await this.app.vault.createBinary(pdfSavePath, arrayBuffer);
		return pdfSavePath;
	}

	openPdfWithSystemViewer(currentFile: TFile): Promise<void> {
		if (!Platform.isMacOS) {
			new Notice("This feature is only available on macOS.");
			return Promise.resolve();
		}

		let pdfPath = "";
		if (
			currentFile.extension == "md" &&
			this.isFileInNoteLocation(currentFile)
		) {
			const paperData = this.getPaperDataFromLocalFile(currentFile);
			if (paperData.pdfPath) {
				pdfPath = paperData.pdfPath;
			}
		} else if (currentFile.extension == "pdf") {
			pdfPath = currentFile.path;
		} else {
			new Notice("The current file is not a pdf or a note.");
			return Promise.resolve();
		}

		if (pdfPath === "" || !pdfPath) {
			// handle cases where the pdf path is not found
			new Notice("No pdf path found.");
			return Promise.resolve();
		}

		const absolutePath = (
			this.app.vault.adapter as FileSystemAdapter
		).getFullPath(pdfPath);

		exec(`open "${absolutePath}"`, (error, stdout, stderr) => {
			if (error) {
				console.error("exec error:", error);
				return;
			}
			// console.log(`stdout: ${stdout}`);
			// console.error(`stderr: ${stderr}`);
		});
		return Promise.resolve();
	}

	async saveBibTex(bibtex: string) {
		if (this.settings.saveBibTex === false) {
			return;
		}

		const bibTexPath = this.settings.bibTexFileLocation;
		if (bibTexPath === "") {
			new Notice("BibTex location is not set in the settings.");
			return;
		}

		const bibtexText = "";
		if (await this.app.vault.adapter.exists(bibTexPath)) {
			const bibtexText = await this.app.vault.adapter.read(bibTexPath);
			if (bibtexText.includes(bibtex)) {
				new Notice("BibTex entry already exists.");
				return;
			}
		}

		const bibtextFile = this.app.vault.getAbstractFileByPath(bibTexPath);
		if (bibtextFile == null || !(bibtextFile instanceof TFile)) {
			new Notice("BibTex file not found.");
			return;
		}
		this.app.vault
			.append(bibtextFile , bibtex + "\n\n" + bibtexText)
			.then(() => {
				new Notice("BibTex entry saved.");
			})
			.catch((error) => {
				new Notice("Error: " + error);
			});
	}

	async downloadAndSavePaperNotePDF(paperData: StructuredPaperData) {
		const paperFilename = this.constructFileName(paperData);

		if (!paperData.pdfUrl) {
			new Notice(
				"No pdf url found. You might need to find the PDF manually."
			);
		} else {
			// console.log("Downloading pdf...");
			paperData.pdfPath = await this.downloadPdf(
				paperData.pdfUrl,
				paperFilename
			);
		}

		const pathToFile =
			this.settings.NoteLocation + this.pathSep + paperFilename + ".md";

		// console.log("Creating note...");
		await this.createFileFromPaperData(paperData, pathToFile);

		// console.log("Saving bibtex...");
		paperData?.bibtex && (await this.saveBibTex(paperData.bibtex));
	}

	async removePaperFromPath(pathsToFile: string[]) {
		const citeKeysToRemove: string[] = [];
		for (const pathToFile of pathsToFile) {
			if (await this.app.vault.adapter.exists(pathToFile)) {
				// Step 1: Find the note file
				const noteFile = this.app.vault.getAbstractFileByPath(pathToFile);
				if (noteFile == null || !(noteFile instanceof TFile)) {
					new Notice("Note file not found.");
					return;
				}

				const paperData = this.getPaperDataFromLocalFile(noteFile);
				// Step 2: Add the citekeys to the list of citekeys to remove
				if (paperData.citekey) {
					citeKeysToRemove.push(paperData.citekey);
				}

				// Step 3: Find the pdf file and remove it
				if (paperData.pdfPath) {
					const pdfFile = this.app.vault.getAbstractFileByPath(
						paperData.pdfPath
					);
					if (pdfFile == null || !(pdfFile instanceof TFile)) {
						new Notice("PDF file not found.");
						return;
					}
					await this.app.vault.delete(pdfFile);
				}

				// Step 4: Finally remove the note file
				await this.app.vault.delete(noteFile);
				new Notice(
					"Paper " + paperData.title + "removed from the library."
				);
			} else {
				new Notice("File" + pathToFile + "not found.");
			}
		}

		// We have to batch the citekey removal request because we can't read and
		// write to the same file at the same time
		if (this.settings.bibTexFileLocation) {
			const bibTexPath = this.settings.bibTexFileLocation;
			const bibtextFile = this.app.vault.getAbstractFileByPath(bibTexPath);
			if (bibtextFile == null || !(bibtextFile instanceof TFile)) {
				new Notice("BibTex file not found.");
				return;
			}

			const bibtexText = await this.app.vault.adapter.read(
				this.settings.bibTexFileLocation
			);

			let bibtexEntries = splitBibtex(bibtexText);
			if (!bibtexEntries) {
				new Notice("BibTex file is empty.");
				return;
			}

			bibtexEntries = bibtexEntries.filter(
				(entry) =>
					!citeKeysToRemove.some((citekey) => entry.includes(citekey))
			);
			// console.log(bibtexEntries);
			const newBibtexText = bibtexEntries.join("\n\n");
			await this.app.vault.adapter.write(
				this.settings.bibTexFileLocation,
				newBibtexText
			);
		}
	}

	async copyLocalPdfToLibrary(
		localPdfPath: string,
		targetFilename: string
	): Promise<string> {
		try {
			// Check if running on desktop platform
			if (!Platform.isDesktop) {
				throw "Local file copying is only available on desktop platforms. Please use URL downloads on mobile.";
			}

			// Import Node.js modules only on desktop platforms
			const { promises: fs } = await import("fs");
			const path = await import("path");
			const os = await import("os");

			const pdfDownloadFolder = this.settings.pdfDownloadLocation;
			const pdfSavePath =
				pdfDownloadFolder + this.pathSep + targetFilename + ".pdf";

			// Check if the destination already exists
			if (await this.app.vault.adapter.exists(pdfSavePath)) {
				return pdfSavePath;
			}

			let sourceBinary: ArrayBuffer;

			// Check if the path is absolute (external to vault) or relative (within vault)
			const isAbsolutePath =
				localPdfPath.startsWith("/") ||
				localPdfPath.startsWith("\\") ||
				localPdfPath.match(/^[A-Za-z]:/); // Windows drive letters

			// Expand tilde (~) for home directory
			let expandedPath = localPdfPath;
			if (localPdfPath.startsWith("~/")) {
				expandedPath = path.join(
					os.homedir(),
					localPdfPath.slice(2)
				);
			}

			if (isAbsolutePath || expandedPath !== localPdfPath) {
				// Handle external file path
				try {
					await fs.access(expandedPath); // Check if file exists
					const fileBuffer = await fs.readFile(expandedPath);
					sourceBinary = fileBuffer.buffer.slice(
						fileBuffer.byteOffset,
						fileBuffer.byteOffset + fileBuffer.byteLength
					);
				} catch {
					throw "Source PDF file not found or cannot be accessed: " + expandedPath;
				}
			} else {
				// Handle vault file path
				if (!(await this.app.vault.adapter.exists(localPdfPath))) {
					throw "Source PDF file not found in vault: " + localPdfPath;
				}
				sourceBinary =
					await this.app.vault.adapter.readBinary(localPdfPath);
			}

			// Create the destination file in the vault
			await this.app.vault.createBinary(pdfSavePath, sourceBinary);

			return pdfSavePath;
		} catch (error) {
			if (typeof error === "string") {
				throw error;
			}
			throw "Failed to copy PDF: " + String(error);
		}
	}

	async updateNotePdfPath(notePath: string, pdfPath: string): Promise<void> {
		try {
			const noteFile = this.app.vault.getAbstractFileByPath(notePath);
			if (noteFile == null || !(noteFile instanceof TFile)) {
				throw new Error("Note file not found.");
			}

			// Get the current content
			const content = await this.app.vault.read(noteFile);
			
			// Parse frontmatter
			const frontmatterMatch = content.match(/^---\n([\s\S]*?)\n---/);
			if (!frontmatterMatch) {
				throw new Error("No frontmatter found in note.");
			}

			const frontmatterContent = frontmatterMatch[1];
			const bodyContent = content.slice(frontmatterMatch[0].length);

			// Split frontmatter into lines for more precise handling
			const frontmatterLines = frontmatterContent.split('\n');
			const pdfLinkFormat = `[[${pdfPath}]]`;
			let pdfLineFound = false;

			// Look for existing pdf line and replace it
			for (let i = 0; i < frontmatterLines.length; i++) {
				if (frontmatterLines[i].match(/^pdf:\s*/)) {
					frontmatterLines[i] = `pdf: "${pdfLinkFormat}"`;
					pdfLineFound = true;
					break;
				}
			}

			// If no pdf line found, add it
			if (!pdfLineFound) {
				frontmatterLines.push(`pdf: "${pdfLinkFormat}"`);
			}

			// Reconstruct frontmatter
			const newFrontmatterContent = frontmatterLines.join('\n');

			// Reconstruct the file content
			const newContent = `---\n${newFrontmatterContent}\n---${bodyContent}`;
			
			// Write the updated content
			await this.app.vault.modify(noteFile, newContent);
			
			new Notice("PDF path updated successfully.");
		} catch (error) {
			new Notice("Failed to update note: " + error);
			throw error;
		}
	}

	async addPdfToPaper(notePath: string, pdfSource: string): Promise<void> {
		try {
			const noteFile = this.app.vault.getAbstractFileByPath(notePath);
			if (noteFile == null || !(noteFile instanceof TFile)) {
				throw new Error("Note file not found.");
			}

			const paperData = this.getPaperDataFromLocalFile(noteFile);
			const paperFilename = this.constructFileName(paperData);
			let pdfPath: string;

			// Handle existing PDF if there is one
			if (paperData.pdfPath) {
				if (this.settings.overridePdfs) {
					// Remove existing PDF
					await this.removeExistingPdf(paperData.pdfPath);
				} else {
					// Create backup of existing PDF
					await this.createPdfBackup(paperData.pdfPath);
					await this.removeExistingPdf(paperData.pdfPath);
				}
			}

			// Check if it's a URL or local path
			if (pdfSource.startsWith("http://") || pdfSource.startsWith("https://")) {
				// Download from URL
				pdfPath = await this.downloadPdf(pdfSource, paperFilename);
			} else {
				// Copy from local path
				pdfPath = await this.copyLocalPdfToLibrary(pdfSource, paperFilename);
			}

			// Update the note's frontmatter
			await this.updateNotePdfPath(notePath, pdfPath);

			// Get updated paper data with new PDF path
			const updatedPaperData = this.getPaperDataFromLocalFile(noteFile);
			
			// Use the openPaper function to handle opening the note and PDF
			if (this.settings.openPdfAfterUpdate) {
				await this.openPaper(notePath, updatedPaperData, true);
			}
			
		} catch (error) {
			new Notice("Failed to add PDF to paper: " + error);
			throw error;
		}
	}

	async createPdfBackup(existingPdfPath: string): Promise<void> {
		try {
			// Check if the existing PDF file exists
			if (!await this.app.vault.adapter.exists(existingPdfPath)) {
				// If the file doesn't exist, no need to create backup
				return;
			}

			// Generate backup filename with timestamp
			const now = new Date();
			const timestamp = now.getFullYear().toString() + '.' +
				(now.getMonth() + 1).toString().padStart(2, '0') + '.' +
				now.getDate().toString().padStart(2, '0') + '.' +
				now.getHours().toString().padStart(2, '0') + '.' +
				now.getMinutes().toString().padStart(2, '0');

			// Extract filename without extension
			const pathParts = existingPdfPath.split(this.pathSep);
			const fileName = pathParts[pathParts.length - 1];
			const fileNameWithoutExt = fileName.replace(/\.pdf$/i, '');
			const directory = pathParts.slice(0, -1).join(this.pathSep);
			
			const backupFileName = `${fileNameWithoutExt}.backup.${timestamp}.pdf`;
			const backupPath = directory + this.pathSep + backupFileName;

			// Read the existing PDF
			const existingPdfData = await this.app.vault.adapter.readBinary(existingPdfPath);
			
			// Create the backup
			await this.app.vault.createBinary(backupPath, existingPdfData);
			
			new Notice(`PDF backup created: ${backupFileName}`);
		} catch (error) {
			new Notice("Failed to create PDF backup: " + error);
			throw error;
		}
	}

	async removeExistingPdf(existingPdfPath: string): Promise<void> {
		try {
			// Check if the existing PDF file exists
			if (!await this.app.vault.adapter.exists(existingPdfPath)) {
				// If the file doesn't exist, no need to remove
				return;
			}

			const existingPdfFile = this.app.vault.getAbstractFileByPath(existingPdfPath);
			if (existingPdfFile && existingPdfFile instanceof TFile) {
				await this.app.vault.delete(existingPdfFile);
				new Notice("Existing PDF removed.");
			}
		} catch (error) {
			new Notice("Failed to remove existing PDF: " + error);
			throw error;
		}
	}

	getOrphanPdfFiles(): TFile[] {
		const referencedPdfPaths = new Set<string>();
		const noteBasenames = new Set<string>();

		const addPdfReference = (linkPath: string, sourcePath: string) => {
			const normalizedLinkPath = linkPath
				.replace(/\\/g, "/")
				.split("|")[0]
				.split("#")[0]
				.trim();
			if (!normalizedLinkPath) {
				return;
			}
			const resolved = this.app.metadataCache.getFirstLinkpathDest(
				normalizedLinkPath,
				sourcePath
			);
			if (resolved) {
				referencedPdfPaths.add(resolved.path.toLowerCase());
				return;
			}
			// Only trust unresolved references that name an explicit path.
			if (normalizedLinkPath.includes("/")) {
				referencedPdfPaths.add(normalizedLinkPath.toLowerCase());
			}
		};

		const markdownFiles = this.app.vault.getMarkdownFiles();
		for (const mdFile of markdownFiles) {
			const paperData = this.getPaperDataFromLocalFile(mdFile);
			if (paperData.pdfPath) {
				addPdfReference(paperData.pdfPath, mdFile.path);
			}

			const cache = this.app.metadataCache.getFileCache(mdFile);
			const annotTarget = cache?.frontmatter?.[
				"annotation-target"
			] as unknown; // Obsidian types frontmatter as any.
			if (annotTarget && typeof annotTarget === "string") {
				const cleaned = annotTarget
					.replace(/^\[\[/, "")
					.replace(/\]\]$/, "")
					.split("#")[0]
					.trim();
				addPdfReference(cleaned, mdFile.path);
			}
			if (
				this.isFileInNoteLocation(mdFile) &&
				!paperData.pdfPath &&
				!(typeof annotTarget === "string" && annotTarget.trim())
			) {
				noteBasenames.add(mdFile.basename.toLowerCase());
			}
		}

		const configuredPdfFolder = (this.settings.pdfDownloadLocation || "")
			.replace(/\\/g, "/")
			.replace(/\/+$/, "");

		const pdfFiles = this.app.vault
			.getFiles()
			.filter((file) => file.extension && file.extension.toLowerCase() === "pdf")
			.filter((file) => {
				if (file.name.includes(".backup.")) {
					return false;
				}
				if (configuredPdfFolder) {
					const normalizedPath = file.path.replace(/\\/g, "/");
					return (
						normalizedPath === configuredPdfFolder ||
						normalizedPath.startsWith(configuredPdfFolder + "/")
					);
				}
				return true;
			});

		return pdfFiles.filter((pdfFile) => {
			if (referencedPdfPaths.has(pdfFile.path.toLowerCase())) {
				return false;
			}

			if (noteBasenames.has(pdfFile.basename.toLowerCase())) {
				return false;
			}

			return true;
		});
	}

	private getAvailableNotePath(basePath: string, pdfPath: string): string {
		const normalizedPdfPath = pdfPath.toLowerCase();
		for (let suffix = 1; suffix < 1000; suffix++) {
			const candidate =
				suffix === 1
					? basePath
					: basePath.replace(/\.md$/, ` (${suffix}).md`);
			const existing = this.app.vault.getAbstractFileByPath(candidate);
			if (!existing) {
				return candidate;
			}
			if (existing instanceof TFile) {
				const existingData = this.getPaperDataFromLocalFile(existing);
				if (
					existingData.pdfPath &&
					existingData.pdfPath.toLowerCase() === normalizedPdfPath
				) {
					return candidate;
				}
			}
		}
		throw new Error(`Unable to find an available note path for ${pdfPath}`);
	}

	async createNoteForPdf(pdfFile: TFile): Promise<TFile> {
		const parsedBib = parseBibString(pdfFile.basename);
		const url = parsedBib.arxivUrl || parsedBib.url || "";

		const paperData: StructuredPaperData = {
			title: pdfFile.basename,
			authors: [],
			abstract: "",
			url: url,
			venue: "",
			publicationDate: "",
			tags: [],
			pdfPath: pdfFile.path,
			citekey: null,
			bibtex: "",
		};

		const sanitizedTitle = this.constructFileName(paperData).trim();
		const noteFilename =
			sanitizedTitle.length > 0
				? sanitizedTitle
				: pdfFile.basename.replace(/[/\\:*?"<>|]/g, "_");

		const basePath =
			(this.settings.NoteLocation && this.settings.NoteLocation !== ""
				? this.settings.NoteLocation + this.pathSep
				: "") +
			noteFilename +
			".md";
		const pathToFile = this.getAvailableNotePath(basePath, pdfFile.path);

		if (await this.app.vault.adapter.exists(pathToFile)) {
			return this.app.vault.getAbstractFileByPath(pathToFile) as TFile;
		}

		const template = await this.createFileWithTemplate(paperData);
		const file = await this.app.vault.create(pathToFile, template);
		this.notifyPaperCreated(file);
		return file;
	}

	async createNotesForOrphanPdfs(): Promise<TFile[]> {
		const orphanPdfs = this.getOrphanPdfFiles();
		if (orphanPdfs.length === 0) {
			return [];
		}

		const createdFiles: TFile[] = [];
		for (const pdfFile of orphanPdfs) {
			try {
				const noteFile = await this.createNoteForPdf(pdfFile);
				createdFiles.push(noteFile);
			} catch (error) {
				console.error(`Error creating note for PDF ${pdfFile.path}:`, error);
			}
		}

		if (createdFiles.length === 1) {
			void this.app.workspace.openLinkText(
				createdFiles[0].path,
				createdFiles[0].path
			);
		}

		return createdFiles;
	}

	async backfillOpenReviewUrls(): Promise<{ updated: number; skipped: number }> {
		let updated = 0;
		let skipped = 0;

		const markdownFiles = this.app.vault
			.getMarkdownFiles()
			.filter((file) => this.isFileInNoteLocation(file));

		for (const file of markdownFiles) {
			await this.app.vault.process(file, (content) => {
				const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/);
				if (!match) {
					skipped++;
					return content;
				}
				const frontmatter: unknown = parseYaml(match[1]);
				if (!frontmatter || typeof frontmatter !== "object" || Array.isArray(frontmatter)) {
					skipped++;
					return content;
				}
				const properties = frontmatter as Record<string, unknown>;
				const forumUrl =
					getOpenReviewForumUrl(typeof properties.url === "string" ? properties.url.trim() : "") ||
					getOpenReviewForumUrl(typeof properties.openreview === "string" ? properties.openreview.trim() : "");
				if (!forumUrl || properties.openreview === forumUrl) {
					skipped++;
					return content;
				}
				properties.openreview = forumUrl;
				const yaml = stringifyYaml(properties).replace(/\r?\n$/, "");
				updated++;
				return `---\n${yaml}\n---${content.slice(match[0].length)}`;
			});
		}

		return { updated, skipped };
	}
}

