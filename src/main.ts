import type {
	App} from "obsidian";
import {
	SuggestModal,
	Modal,
	Notice,
	Plugin,
	TFile,
	Setting,
	Platform,
	FileSystemAdapter,
	normalizePath,
} from "obsidian";
import type {
	StructuredPaperData} from "./paperData";
import {
	fetchArxivPaperDataFromUrl,
	fetchOpenReviewPaperDataFromUrl,
	fetchSemanticScholarPaperDataFromUrl,
	getPaperUrlSource,
	searchSemanticScholar,
	fetchSemanticScholarPaperReferences,
} from "./paperData";
import {
	COMMAND_PAPER_NOTE_NAME,
	COMMAND_PAPER_NOTE_ID,
	COMMAND_SEARCH_PAPER,
	COMMAND_SEARCH_PAPER_NAME,
	COMMAND_PAPER_MODAL_TITLE,
	COMMAND_PAPER_MODAL_DESC,
	COMMAND_PAPER_MODAL_PLACEHOLDERS,
	COMMAND_SEARCH_PAPER_REFERENCES,
	COMMAND_SEARCH_PAPER_REFERENCES_NAME,
	COMMAND_COPY_PAPER_BIBTEX,
	COMMAND_COPY_PAPER_BIBTEX_NAME,
	COMMAND_REMOVE_PAPER,
	COMMAND_REMOVE_PAPER_NAME,
	COMMAND_OPEN_PDF_IN_SYSTEM_APP,
	COMMAND_OPEN_PDF_IN_SYSTEM_APP_NAME,
	COMMAND_ADD_PAPER_PDF,
	COMMAND_ADD_PAPER_PDF_NAME,
	COMMAND_CREATE_NOTES_FROM_PDFS,
	COMMAND_CREATE_NOTES_FROM_PDFS_NAME,
	COMMAND_BACKFILL_OPENREVIEW_URLS,
	COMMAND_BACKFILL_OPENREVIEW_URLS_NAME,
	NOTICE_RETRIEVING_ARXIV,
	NOTICE_RETRIEVING_OPENREVIEW,
	NOTICE_RETRIEVING_S2,
	NOTICE_SEARCH_BIBTEX_NOT_FOUND,
	NOTICE_SEARCH_BIBTEX_ERROR,
	NOTICE_SEARCH_BIBTEX_COPIED,
	NOTICE_NO_ORPHAN_PDFS,
	NOTICE_CHECKING_PDFS,
	NOTICE_BACKFILLING_OPENREVIEW,
	NOTICE_NO_OPENREVIEW_NOTES,
	NOTICE_PAPER_NOTE_DOWNLOAD_ERROR,
	NOTICE_DOWNLOADING_S2,
} from "./constants";
import { isValidUrl, getSystemPathSeparator } from "./utility";
import type {
	ObsidianScholarPluginSettings} from "./settingsTab";
import {
	ObsidianScholarSettingTab,
	DEFAULT_SETTINGS,
} from "./settingsTab";
import { ObsidianScholar } from "./obsidianScholar";
import { ObsidianScholarApi } from "./obsidianScholarApi";
import type { PaperAnalysisService } from "./paperAnalysisService";
import type { PaperAnalysisHistory } from "./paperAnalysisHistory";

// Main Plugin Entry Point
export default class ObsidianScholarPlugin extends Plugin {
	settings: ObsidianScholarPluginSettings;
	obsidianScholar: ObsidianScholar;
	paperAnalysisService?: PaperAnalysisService;
	private paperAnalysisHistory?: PaperAnalysisHistory;

	get api(): ReturnType<typeof ObsidianScholarApi.GetApi> {
		return ObsidianScholarApi.GetApi(this.app, this, this.obsidianScholar, paperSearchModal);
	}

	async onload() {
		// console.log("Loading ObsidianScholar Plugin.");
		await this.loadSettings();

		this.obsidianScholar = new ObsidianScholar(
			this.app,
			this.settings,
			getSystemPathSeparator()
		);

		if (Platform.isDesktop && this.app.vault.adapter instanceof FileSystemAdapter) {
			// Node-backed analysis and history are unavailable on mobile/non-local vaults.
			const { PaperAnalysisService } = await import("./paperAnalysisService");
			const { PaperAnalysisHistory } = await import("./paperAnalysisHistory");
			const { PaperAnalysisView, PAPER_ANALYSIS_VIEW_TYPE } = await import("./paperAnalysisView");
			const pluginDir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
			const history = new PaperAnalysisHistory(`${this.app.vault.adapter.getBasePath()}/${pluginDir}/analysis-history.json`);
			await history.load();
			this.paperAnalysisHistory = history;
			const openAnalysis = async () => {
				let leaf = this.app.workspace.getLeavesOfType(PAPER_ANALYSIS_VIEW_TYPE)[0];
				if (!leaf) {
					leaf = this.app.workspace.getRightLeaf(false);
					if (!leaf) throw new Error("The right sidebar is unavailable.");
					await leaf.setViewState({ type: PAPER_ANALYSIS_VIEW_TYPE, active: true });
				}
				this.app.workspace.revealLeaf(leaf);
			};
			const showAnalysis = () => {
				void openAnalysis().catch(() => new Notice("Could not open the Paper analysis sidebar."));
			};
			const analysisService = new PaperAnalysisService(this.app, this.settings, history, {
				open: showAnalysis,
				isVisible: () => this.app.workspace.getLeavesOfType(PAPER_ANALYSIS_VIEW_TYPE).some((leaf) => {
					const rect = leaf.view.containerEl.getBoundingClientRect();
					return leaf.view.containerEl.isConnected && rect.width > 0 && rect.height > 0;
				}),
			});
			this.paperAnalysisService = analysisService;
			this.registerView(PAPER_ANALYSIS_VIEW_TYPE, (leaf) => new PaperAnalysisView(leaf, history, () => analysisService.cancel()));
			this.obsidianScholar.onPaperCreated = (file) => analysisService.automatic(file);
			this.addCommand({
				id: "open-paper-analysis",
				name: "Open paper analysis",
				callback: showAnalysis,
			});

			this.addCommand({
				id: "analyze-paper-with-oh-my-pi",
				name: "Analyze paper with Oh My Pi",
				checkCallback: (checking: boolean) => {
					const file = this.app.workspace.getActiveFile();
					if (!file || !isAnalysisPaper(this.app, this.settings, this.obsidianScholar, file)) {
						return false;
					}
					if (!checking) {
						new PaperAnalysisModal(
							this.app,
							this.settings,
							this.obsidianScholar,
							analysisService,
							file
						).open();
					}
					return true;
				},
			});
			this.addCommand({
				id: "cancel-paper-analysis",
				name: "Cancel paper analysis",
				callback: () => analysisService.cancel(),
			});
		}

		this.addCommand({
			id: COMMAND_PAPER_NOTE_ID,
			name: COMMAND_PAPER_NOTE_NAME,
			callback: () => {
				new createNoteFromUrlModal(
					this.app,
					this.settings,
					this.obsidianScholar
				).open();
			},
		});

		this.addCommand({
			id: COMMAND_SEARCH_PAPER,
			name: COMMAND_SEARCH_PAPER_NAME,
			callback: () => {
				new paperSearchModal(
					this.app,
					this.settings,
					this.obsidianScholar
				).open();
			},
		});

		this.addCommand({
			id: COMMAND_COPY_PAPER_BIBTEX,
			name: COMMAND_COPY_PAPER_BIBTEX_NAME,
			checkCallback: (checking: boolean) => {
				const currentFile = this.app.workspace.getActiveFile();

				if (
					!this.settings.saveBibTex ||
					!currentFile ||
					currentFile.extension !== "md" ||
					!this.obsidianScholar.isFileInNoteLocation(currentFile)
				) {
					// console.log("not valid path");
					return false;
				} else {
					if (!checking) {
						// console.log("copying bibtex");
						void this.obsidianScholar
							.getPaperBibtex(currentFile)
							.then((bibtex) => {
								// console.log("got bibtex");
								if (!bibtex) {
									new Notice(NOTICE_SEARCH_BIBTEX_NOT_FOUND);
									return false;
								}
								void navigator.clipboard.writeText(bibtex);
								new Notice(NOTICE_SEARCH_BIBTEX_COPIED);
							})
							.catch((err) => {
								console.log(err);
								new Notice(NOTICE_SEARCH_BIBTEX_ERROR);
							});
					}
					return true;
				}
			},
		});

		this.addCommand({
			id: COMMAND_SEARCH_PAPER_REFERENCES,
			name: COMMAND_SEARCH_PAPER_REFERENCES_NAME,
			checkCallback: (checking: boolean) => {
				const currentFile = this.app.workspace.getActiveFile();

				if (
					!currentFile ||
					currentFile.extension !== "md" ||
					!this.obsidianScholar.isFileInNoteLocation(currentFile)
				) {
					// console.log("not valid path");
					return false;
				} else {
					if (!checking) {
						const paperData =
							this.obsidianScholar.getPaperDataFromLocalFile(
								currentFile
							);

						if (paperData && paperData.url) {
							void fetchSemanticScholarPaperReferences(
								paperData.url
							).then((references) => {
								new paperReferenceSearchModal(
									this.app,
									this.settings,
									this.obsidianScholar,
									references.map((reference, index) => {
										return {
											paper: reference,
											paperIndex: index,
											resultType: "semanticscholar",
											s2Url: reference.url,
										};
									}),
									"Check References for " + paperData.title
								).open();
							});
						}
					}
					return true;
				}
			},
		});

		this.addCommand({
			id: COMMAND_REMOVE_PAPER,
			name: COMMAND_REMOVE_PAPER_NAME,
			callback: () => {
				const currentFile = this.app.workspace.getActiveFile();

				new paperRemoveModal(
					this.app,
					this.settings,
					this.obsidianScholar,
					currentFile
				).open();
			},
		});

		this.addCommand({
			id: COMMAND_OPEN_PDF_IN_SYSTEM_APP,
			name: COMMAND_OPEN_PDF_IN_SYSTEM_APP_NAME,
			checkCallback: (checking: boolean) => {
				const currentFile = this.app.workspace.getActiveFile();

				if (!currentFile || !Platform.isMacOS) {
					return false;
				} else {
					if (!checking) {
						void this.obsidianScholar.openPdfWithSystemViewer(
							currentFile
						);
					}
					return true;
				}
			},
		});

		this.addCommand({
			id: COMMAND_ADD_PAPER_PDF,
			name: COMMAND_ADD_PAPER_PDF_NAME,
			callback: () => {
				new addPaperPdfModal(
					this.app,
					this.settings,
					this.obsidianScholar
				).open();
			},
		});

		this.addCommand({
			id: COMMAND_CREATE_NOTES_FROM_PDFS,
			name: COMMAND_CREATE_NOTES_FROM_PDFS_NAME,
			callback: async () => {
				new Notice(NOTICE_CHECKING_PDFS);
				const orphanPdfs = this.obsidianScholar.getOrphanPdfFiles();
				if (orphanPdfs.length === 0) {
					new Notice(NOTICE_NO_ORPHAN_PDFS);
					return;
				}
				const createdFiles =
					await this.obsidianScholar.createNotesForOrphanPdfs();
				if (createdFiles.length > 0) {
					new Notice(
						`Created ${createdFiles.length} note${
							createdFiles.length > 1 ? "s" : ""
						} for PDF${createdFiles.length > 1 ? "s" : ""} without notes.`
					);
				}
			},
		});

		this.addCommand({
			id: COMMAND_BACKFILL_OPENREVIEW_URLS,
			name: COMMAND_BACKFILL_OPENREVIEW_URLS_NAME,
			callback: async () => {
				new Notice(NOTICE_BACKFILLING_OPENREVIEW);
				const result =
					await this.obsidianScholar.backfillOpenReviewUrls();
				if (result.updated === 0) {
					new Notice(NOTICE_NO_OPENREVIEW_NOTES);
					return;
				}
				new Notice(
					`Updated OpenReview URLs in ${result.updated} note${
						result.updated > 1 ? "s" : ""
					}.`
				);
			},
		});

		this.addSettingTab(new ObsidianScholarSettingTab(this.app, this));

		// We want to be able to view bibtex files in obsidian
		this.registerExtensions(["bib"], "markdown");
		this.registerExtensions(["tex"], "markdown");

		this.addRibbonIcon('library-big', 'Open Scholar Library', () => {
			new paperSearchModal(
				this.app,
				this.settings,
				this.obsidianScholar
			).open();
		});

		this.addRibbonIcon('book-plus', 'Add to Scholar Library', () => {
			new createNoteFromUrlModal(
				this.app,
				this.settings,
				this.obsidianScholar
			).open();
		});
	}

	onunload() {
		this.paperAnalysisService?.dispose();
		void this.paperAnalysisHistory?.flush();
	}

	async loadSettings() {
		const data: unknown = await this.loadData();
		this.settings = Object.assign(
			{},
			DEFAULT_SETTINGS,
			typeof data === "object" && data !== null ? data : {}
		);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

function isAnalysisPaper(
	app: App,
	settings: ObsidianScholarPluginSettings,
	scholar: ObsidianScholar,
	file: TFile
): boolean {
	if (file.extension !== "md") return false;
	const folder = normalizePath(settings.NoteLocation).replace(/^\/+|\/+$/g, "");
	if (folder && !file.path.startsWith(`${folder}/`)) return false;
	const pdfLink = scholar.getPaperDataFromLocalFile(file).pdfPath;
	if (!pdfLink) return false;
	const linkpath = pdfLink.split("|")[0].split("#")[0];
	const pdf = app.metadataCache.getFirstLinkpathDest(linkpath, file.path);
	return pdf instanceof TFile && pdf.extension.toLowerCase() === "pdf";
}

class PaperAnalysisModal extends Modal {
	private selected = new Map<string, TFile>();
	private submitting = false;

	constructor(
		app: App,
		private settings: ObsidianScholarPluginSettings,
		private scholar: ObsidianScholar,
		private service: PaperAnalysisService,
		private file: TFile
	) {
		super(app);
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.createEl("h2", { text: "Analyze paper with Oh My Pi" });
		contentEl.createEl("p", { text: `Target: ${this.file.basename}` });
		contentEl.createEl("p", {
			text: "Selected PDFs and paper metadata are sent to your configured model provider through Oh My Pi. Provider charges may apply. Choose other library papers for comparison, or leave the selection empty to analyze only this paper.",
		});
		const candidates = this.app.vault.getMarkdownFiles()
			.filter((file) => file.path !== this.file.path &&
				isAnalysisPaper(this.app, this.settings, this.scholar, file))
			.map((file) => ({
				file,
				title: this.scholar.getPaperDataFromLocalFile(file).title,
			}))
			.sort((a, b) => a.title.localeCompare(b.title));
		const selectedCount = contentEl.createEl("p");
		const searchSetting = new Setting(contentEl)
			.setName("Comparison papers")
			.setDesc("Search by title or note path. At most 40 matches are shown; selections are kept when filtering.");
		const resultsCount = contentEl.createEl("p");
		const results = contentEl.createDiv();
		const updateCount = () => {
			selectedCount.setText(`${this.selected.size} comparison papers selected. Leave empty to analyze only this paper.`);
		};
		const renderResults = (query: string) => {
			results.empty();
			const search = query.trim().toLowerCase();
			let matching = 0;
			for (const candidate of candidates) {
				if (search && !`${candidate.title} ${candidate.file.path}`.toLowerCase().includes(search)) {
					continue;
				}
				matching++;
				if (matching > 40) continue;
				new Setting(results)
					.setName(candidate.title)
					.setDesc(candidate.file.path)
					.addToggle((toggle) =>
						toggle
							.setValue(this.selected.has(candidate.file.path))
							.onChange((value) => {
								if (value) this.selected.set(candidate.file.path, candidate.file);
								else this.selected.delete(candidate.file.path);
								updateCount();
							})
					);
			}
			resultsCount.setText(`${Math.min(matching, 40)} of ${matching} matching papers shown.`);
		};
		searchSetting.addSearch((search) =>
			search
				.setPlaceholder("Filter comparison papers")
				.onChange(renderResults)
		);
		updateCount();
		renderResults("");
		new Setting(contentEl)
			.addButton((button) =>
				button.setButtonText("Cancel").onClick(() => this.close())
			)
			.addButton((button) =>
				button.setButtonText("Analyze").setCta().onClick(() => {
					if (this.submitting) return;
					this.submitting = true;
					button.setDisabled(true);
					this.close();
					void this.submit();
				})
			);
	}

	private async submit() {
		const comparisons = Array.from(this.selected.values());
		let content: string;
		try {
			content = await this.app.vault.read(this.file);
		} catch (error) {
			new Notice(`Cannot read paper note: ${error instanceof Error ? error.message : String(error)}`);
			return;
		}
		if (content.includes("<!-- scholar:paper-analysis:start -->") ||
			content.includes("<!-- scholar:paper-analysis:end -->")) {
			new ConfirmPaperAnalysisModal(this.app, this.service, this.file, comparisons).open();
			return;
		}
		// The service records admitted failures and alerts only when the sidebar is hidden.
		await this.service.analyze(this.file, comparisons, false).catch(() => undefined);
	}

	onClose() {
		this.contentEl.empty();
	}
}

class ConfirmPaperAnalysisModal extends Modal {
	private submitting = false;

	constructor(
		app: App,
		private service: PaperAnalysisService,
		private file: TFile,
		private comparisons: TFile[]
	) {
		super(app);
	}

	onOpen() {
		this.contentEl.createEl("h2", { text: "Replace existing paper analysis?" });
		this.contentEl.createEl("p", {
			text: `${this.file.basename} already contains an analysis marker. Regenerating will overwrite the entire marked analysis block, including any edits inside it. Text outside the block is preserved.`,
		});
		new Setting(this.contentEl)
			.addButton((button) =>
				button.setButtonText("Cancel").onClick(() => this.close())
			)
			.addButton((button) =>
				button.setButtonText("Overwrite analysis").setWarning().onClick(() => {
					if (this.submitting) return;
					this.submitting = true;
					button.setDisabled(true);
					this.close();
					void this.service.analyze(this.file, this.comparisons, true).catch(() => undefined);
				})
			);
	}

	onClose() {
		this.contentEl.empty();
	}
}

type KeyListener = (event: KeyboardEvent) => void;

interface PaperSearchModelResult {
	paper: StructuredPaperData;
	resultType: "local" | "semanticscholar";
	paperIndex: number;
	localFilePath?: string;
	s2Url?: string;
	isFirstS2Result?: boolean;
}

// The Paper Search Modal
class paperSearchModal extends SuggestModal<PaperSearchModelResult> {
	private settings: ObsidianScholarPluginSettings;
	private obsidianScholar: ObsidianScholar;
	private keyListener: KeyListener;
	private lastSearchResults: PaperSearchModelResult[] = [];
	private localPaperData: PaperSearchModelResult[] = [];
	private initialQuery?: string;

	constructor(
		app: App,
		settings: ObsidianScholarPluginSettings,
		obsidianScholar: ObsidianScholar,
		initialQuery?: string
	) {
		super(app);
		this.settings = settings;
		this.obsidianScholar = obsidianScholar;

		// Adding the instructions
		const instructions = [
			["↑↓", "to navigate"],
			["↵", "to open"],
			["shift ↵", "to search semanticscholar"],
			["⇥ (tab)", "to expand search result"],
			["esc", "to dismiss"],
		];

		const modalInstructionsHTML = this.modalEl.createEl("div", {
			cls: "prompt-instructions",
		});
		for (const instruction of instructions) {
			const modalInstructionHTML = modalInstructionsHTML.createDiv({
				cls: "prompt-instruction",
			});
			modalInstructionHTML.createSpan({
				cls: "prompt-instruction-command",
				text: instruction[0],
			});
			modalInstructionHTML.createSpan({ text: instruction[1] });
		}

		this.setPlaceholder("Enter paper Name");

		this.localPaperData = this.app.vault
			.getMarkdownFiles()
			.filter((file) => file.path.startsWith(this.settings.NoteLocation))
			.map((file, index) => {
				return {
					paper: this.obsidianScholar.getPaperDataFromLocalFile(file),
					resultType: "local",
					localFilePath: file.path,
					paperIndex: index,
				};
			}); // We need to store the filepath as well

		// Store the initial query for later use
		if (initialQuery) {
			this.initialQuery = initialQuery;
		}
	}

	searchLocalPapers(query: string): PaperSearchModelResult[] {
		// console.log("Searching local papers");
		const results = this.localPaperData.filter((paper) => {
			return (
				paper.paper.title.toLowerCase().contains(query.toLowerCase()) ||
				paper.paper.authors
					.map((author) => author.toLowerCase())
					.some((author) => author.contains(query.toLowerCase()))
			);
		});
		return results;
	}

	async searchSemanticScholar(query: string) {
		let searchResult: StructuredPaperData[] = [];
		try {
			searchResult = await searchSemanticScholar(
				query,
				this.settings.s2apikey
			);
		} catch (error) {
			new Notice("Errors when downloading papers from Semanticscholar");
			console.error(error);
		}

		this.lastSearchResults = searchResult.map((paper, index) => {
			return {
				paper: paper,
				paperIndex: index + this.localPaperData.length,
				resultType: "semanticscholar",
				s2Url: paper.url,
				isFirstS2Result: index === 0,
			};
		});
		// Obsidian exposes updateSuggestions at runtime but omits it from the public type.
		const modal = this as unknown as { updateSuggestions(): void };
		modal.updateSuggestions();
	}

	onOpen(): void {
		// Inspired by https://github.com/solderneer/obsidian-ai-tools/blob/313a9b9353001a88f731fde86beb80cc76412ebc/src/main.ts#L319
		this.keyListener = (event: KeyboardEvent) => {
			if (event.repeat) return;

			if (event.shiftKey && event.key === "Enter") {
				// console.log("Searching on Semantic Scholar");

				const inputEl = document.querySelector(
					".prompt-input"
				) as HTMLInputElement;

				const query = inputEl.value;
				void this.searchSemanticScholar(query);
			}

			if (event.shiftKey && event.key === "Tab") {
				const selectedItem = document.querySelector(
					".suggestion-item.is-selected"
				);
				if (selectedItem) {
					selectedItem.classList.toggle("is-added");
				}
			}

			if (!event.shiftKey && event.key === "Tab") {
				// console.log("Tab pressed");
				const abstractHTML = document.querySelector(
					".suggestion-item.is-selected > .paper-search-result-abstract"
				);
				if (abstractHTML) {
					abstractHTML.classList.toggle("is-show");
				}
			}
		};
		document.addEventListener("keydown", this.keyListener);
		super.onOpen();

		// Set initial query if provided
		if (this.initialQuery) {
			const inputEl = document.querySelector(
				".prompt-input"
			) as HTMLInputElement;
			if (inputEl) {
				inputEl.value = this.initialQuery;
				// Only trigger search if nothing is in the library
				// In this case, we will try to compare the title with the library and if it is not found, we will search for it on Semantic Scholar
				const title = this.initialQuery;
				// We cannot use fuzzyTitleMatch directly on an array; instead, check if any local paper matches the title
				const foundInLibrary = this.localPaperData.some(item =>
					this.obsidianScholar.fuzzyTitleMatch(item.paper.title, title)
				);
				if (!foundInLibrary) {
					void this.searchSemanticScholar(this.initialQuery);
				}
			}
		}
	}

	getSuggestions(query: string): PaperSearchModelResult[] {
		if (query.trim() === "") {
			return this.localPaperData;
		}

		let result: PaperSearchModelResult[] = [];

		const localResults = this.searchLocalPapers(query);
		result = result.concat(localResults);

		result = result.concat(this.lastSearchResults);
		return result;
	}

	renderSuggestion(searchResult: PaperSearchModelResult, el: HTMLElement) {
		if (searchResult.resultType === "semanticscholar") {
			if (searchResult.isFirstS2Result) {
				el.createEl("div", {
					text: "SemanticScholar Search Results",
					cls: "paper-search-result-heading",
				});

				// const leadingPromptHTML = document.createEl("div", {
				// 	text: "SemanticScholar Search Results",
				// 	cls: "s2-result-heading",
				// });

				// this.resultContainerEl.appendChild(leadingPromptHTML);
			}
		}

		el.createEl("div", {
			text: searchResult.paper.title,
			cls: "paper-search-result-title",
			attr: {
				"data-paper-id": searchResult.paperIndex,
			},
		});
		el.createEl("div", {
			text: searchResult.paper.authors.join(", "),
			cls: "paper-search-result-authors",
		});
		el.createEl("div", {
			text: searchResult.paper.abstract,
			cls: "paper-search-result-abstract",
		});
	}

	onChooseSuggestion(
		searchResult: PaperSearchModelResult,
		evt: MouseEvent | KeyboardEvent
	) {
		const allSelectedPaperIds: number[] = [];

		this.resultContainerEl.querySelectorAll(".is-added").forEach((el) => {
			const titleEl = el.querySelector(".paper-search-result-title");
			if (titleEl) {
				const paperId = (titleEl ).getAttribute(
					"data-paper-id"
				);
				if (paperId) {
					allSelectedPaperIds.push(parseInt(paperId));
				}
			}
		});

		console.log(allSelectedPaperIds);

		if (allSelectedPaperIds.length > 0) {
			const papersToDownload = this.lastSearchResults.filter(
				(searchResult) => {
					return allSelectedPaperIds.includes(
						searchResult.paperIndex
					);
				}
			);
			console.log(papersToDownload);
			papersToDownload.forEach((searchResult, index) => {
				new Notice(
					"Downloading paper " +
						(index + 1) +
						" of " +
						papersToDownload.length
				);
				void this.obsidianScholar.downloadAndSavePaperNotePDF(
					searchResult.paper
				);
			});
		} else {
			if (searchResult.resultType === "local") {
				const localFilePath = searchResult.localFilePath;
				if (localFilePath) {
					void this.obsidianScholar.openPaper(
						localFilePath,
						searchResult.paper
					);
				} else {
					new Notice("Local file path not found");
				}
			} else {
				const s2Url = searchResult.s2Url;
				if (s2Url) {
					new Notice(NOTICE_DOWNLOADING_S2);
					void this.obsidianScholar.downloadAndSavePaperNotePDF(
						searchResult.paper
					);
				} else {
					new Notice("S2 URL not found");
				}
			}
		}
	}

	onNoSuggestion() {
		this.resultContainerEl.empty();
	}

	onClose(): void {
		document.removeEventListener("keydown", this.keyListener);
	}
}

// The Paper Reference Search Modal
class paperReferenceSearchModal extends SuggestModal<PaperSearchModelResult> {
	private settings: ObsidianScholarPluginSettings;
	private obsidianScholar: ObsidianScholar;
	private keyListener: KeyListener;
	private currentSearchResults: PaperSearchModelResult[];

	constructor(
		app: App,
		settings: ObsidianScholarPluginSettings,
		obsidianScholar: ObsidianScholar,
		currentPapers: PaperSearchModelResult[],
		headline: string
	) {
		super(app);
		this.settings = settings;
		this.obsidianScholar = obsidianScholar;
		this.currentSearchResults = currentPapers;

		// Adding the instructions
		const instructions = [
			["↑↓", "to navigate"],
			["↵", "to open"],
			["⇥ (tab)", "to expand search result"],
			["⇧ ⇥", "to add paper to selection"],
			["esc", "to dismiss"],
		];

		const modalInstructionsHTML = this.modalEl.createEl("div", {
			cls: "prompt-instructions",
		});
		for (const instruction of instructions) {
			const modalInstructionHTML = modalInstructionsHTML.createDiv({
				cls: "prompt-instruction",
			});
			modalInstructionHTML.createSpan({
				cls: "prompt-instruction-command",
				text: instruction[0],
			});
			modalInstructionHTML.createSpan({ text: instruction[1] });
		}

		this.setPlaceholder(headline);
	}

	onOpen(): void {
		// Inspired by https://github.com/solderneer/obsidian-ai-tools/blob/313a9b9353001a88f731fde86beb80cc76412ebc/src/main.ts#L319
		this.keyListener = (event: KeyboardEvent) => {
			if (event.repeat) return;

			if (event.shiftKey && event.key === "Tab") {
				const selectedItem = document.querySelector(
					".suggestion-item.is-selected"
				);
				if (selectedItem) {
					selectedItem.classList.toggle("is-added");
				}
			}

			if (!event.shiftKey && event.key === "Tab") {
				// console.log("Tab pressed");
				const abstractHTML = document.querySelector(
					".suggestion-item.is-selected > .paper-search-result-abstract"
				);
				if (abstractHTML) {
					abstractHTML.classList.toggle("is-show");
				}
			}
		};
		document.addEventListener("keydown", this.keyListener);

		super.onOpen();
	}

	getSuggestions(query: string): PaperSearchModelResult[] {
		if (query.trim() === "") {
			return this.currentSearchResults;
		} else {
			const results = this.currentSearchResults.filter((searchResult) => {
				return (
					searchResult.paper.title
						.toLowerCase()
						.contains(query.toLowerCase()) ||
					searchResult.paper.authors
						.map((author) => author.toLowerCase())
						.some((author) => author.contains(query.toLowerCase()))
				);
			});
			return results;
		}
	}

	renderSuggestion(searchResult: PaperSearchModelResult, el: HTMLElement) {
		el.createEl("div", {
			text: searchResult.paper.title,
			cls: "paper-search-result-title",
			attr: { "data-paper-id": searchResult.paperIndex },
		});
		el.createEl("div", {
			text: searchResult.paper.authors.join(", "),
			cls: "paper-search-result-authors",
		});
		el.createEl("div", {
			text: searchResult.paper.abstract,
			cls: "paper-search-result-abstract",
		});
	}

	onChooseSuggestion(
		searchResult: PaperSearchModelResult,
		evt: MouseEvent | KeyboardEvent
	) {
		const allSelectedPaperIds: number[] = [];

		this.resultContainerEl.querySelectorAll(".is-added").forEach((el) => {
			if (el.firstChild) {
				const paperId = (el.firstChild as Element).getAttribute(
					"data-paper-id"
				);
				if (paperId) {
					allSelectedPaperIds.push(parseInt(paperId));
				}
			}
		});

		// console.log(allSelectedPaperIds);

		if (allSelectedPaperIds.length > 0) {
			const papersToDownload = this.currentSearchResults.filter(
				(searchResult) => {
					return allSelectedPaperIds.includes(
						searchResult.paperIndex
					);
				}
			);
			// console.log(papersToDownload);
			papersToDownload.forEach((searchResult, index) => {
				new Notice(
					"Downloading paper " +
						(index + 1) +
						" of " +
						papersToDownload.length
				);
				void this.obsidianScholar.downloadAndSavePaperNotePDF(
					searchResult.paper
				);
			});
		} else {
			void this.obsidianScholar.downloadAndSavePaperNotePDF(
				searchResult.paper
			);
		}
	}

	onNoSuggestion() {
		this.resultContainerEl.empty();
	}

	onClose(): void {
		document.removeEventListener("keydown", this.keyListener);
	}
}

// The Paper Search Modal
class paperRemoveModal extends SuggestModal<PaperSearchModelResult> {
	private settings: ObsidianScholarPluginSettings;
	private obsidianScholar: ObsidianScholar;
	private keyListener: KeyListener;
	private currentFile: TFile | null;
	private localPaperData: PaperSearchModelResult[] = [];

	constructor(
		app: App,
		settings: ObsidianScholarPluginSettings,
		obsidianScholar: ObsidianScholar,
		currentFile: TFile | null
	) {
		super(app);
		this.settings = settings;
		this.obsidianScholar = obsidianScholar;
		this.currentFile = currentFile;

		// Adding the instructions
		const instructions = [
			["↑↓", "to navigate"],
			["↵", "to open"],
			["⇥ (tab)", "to expand search result"],
			["⇧ ⇥", "to add paper to selection"],
			["esc", "to dismiss"],
		];

		const modalInstructionsHTML = this.modalEl.createEl("div", {
			cls: "prompt-instructions",
		});
		for (const instruction of instructions) {
			const modalInstructionHTML = modalInstructionsHTML.createDiv({
				cls: "prompt-instruction",
			});
			modalInstructionHTML.createSpan({
				cls: "prompt-instruction-command",
				text: instruction[0],
			});
			modalInstructionHTML.createSpan({ text: instruction[1] });
		}

		this.setPlaceholder("Type paper to remove");

		this.localPaperData = this.app.vault
			.getMarkdownFiles()
			.filter((file) => file.path.startsWith(this.settings.NoteLocation))
			.map((file, index) => {
				return {
					paper: this.obsidianScholar.getPaperDataFromLocalFile(file),
					resultType: "local",
					localFilePath: file.path,
					paperIndex: index,
				};
			}); // We need to store the filepath as well

		// Reorder the localPaperData to make sure we have the current file at the top
		if (currentFile != null) {
			if (
				this.localPaperData.some(
					(paper) => paper.localFilePath === currentFile.path
				)
			) {
				const currentPaper = this.localPaperData.find(
					(paper) => paper.localFilePath === currentFile.path
				);
				if (currentPaper === undefined) {
					throw new Error(
						"Current paper not found in local paper data"
					);
				}
				this.localPaperData = [
					currentPaper,
					...this.localPaperData.filter(
						(paper) => paper.localFilePath !== currentFile.path
					),
				];
			}
		}
	}

	searchLocalPapers(query: string): PaperSearchModelResult[] {
		// console.log("Searching local papers");
		const results = this.localPaperData.filter((paper) => {
			return (
				paper.paper.title.toLowerCase().contains(query.toLowerCase()) ||
				paper.paper.authors
					.map((author) => author.toLowerCase())
					.some((author) => author.contains(query.toLowerCase()))
			);
		});
		return results;
	}

	onOpen(): void {
		// Inspired by https://github.com/solderneer/obsidian-ai-tools/blob/313a9b9353001a88f731fde86beb80cc76412ebc/src/main.ts#L319
		this.keyListener = (event: KeyboardEvent) => {
			if (event.repeat) return;

			if (event.shiftKey && event.key === "Tab") {
				const selectedItem = document.querySelector(
					".suggestion-item.is-selected"
				);
				if (selectedItem) {
					selectedItem.classList.toggle("is-added");
				}
			}

			if (!event.shiftKey && event.key === "Tab") {
				// console.log("Tab pressed");
				const abstractHTML = document.querySelector(
					".suggestion-item.is-selected > .paper-search-result-abstract"
				);
				if (abstractHTML) {
					abstractHTML.classList.toggle("is-show");
				}
			}
		};
		document.addEventListener("keydown", this.keyListener);
		super.onOpen();
	}

	getSuggestions(query: string): PaperSearchModelResult[] {
		if (query.trim() === "") {
			return this.localPaperData;
		}

		let result: PaperSearchModelResult[] = [];

		const localResults = this.searchLocalPapers(query);
		result = result.concat(localResults);

		return result;
	}

	renderSuggestion(searchResult: PaperSearchModelResult, el: HTMLElement) {
		el.createEl("div", {
			text: searchResult.paper.title,
			cls: "paper-search-result-title",
			attr: {
				"data-paper-id": searchResult.paperIndex,
			},
		});
		el.createEl("div", {
			text: searchResult.paper.authors.join(", "),
			cls: "paper-search-result-authors",
		});
		el.createEl("div", {
			text: searchResult.paper.abstract,
			cls: "paper-search-result-abstract",
		});
	}

	onChooseSuggestion(
		searchResult: PaperSearchModelResult,
		evt: MouseEvent | KeyboardEvent
	) {
		const allSelectedPaperIds: number[] = [];

		this.resultContainerEl.querySelectorAll(".is-added").forEach((el) => {
			if (el.firstChild) {
				const paperId = (el.firstChild as Element).getAttribute(
					"data-paper-id"
				);
				if (paperId) {
					allSelectedPaperIds.push(parseInt(paperId));
				}
			}
		});

		// console.log(allSelectedPaperIds);

		if (allSelectedPaperIds.length > 0) {
			const papersToRemove = this.localPaperData.filter((searchResult) => {
				return allSelectedPaperIds.includes(searchResult.paperIndex);
			});
			// console.log(papersToDownload);
			new confirmDeleteModal(
				this.app,
				this.settings,
				this.obsidianScholar,
				papersToRemove
					.map((paper) => paper.localFilePath)
					.filter(
						(path: string | undefined): path is string =>
							path !== undefined
					)
			).open();
		} else {
			const localFilePath = searchResult.localFilePath;
			if (localFilePath) {
				new Notice("Removing papers from library");
				// this.obsidianScholar.openPaper(
				// 	localFilePath,
				// 	searchResult.paper
				// );
				// this.close();
				new confirmDeleteModal(
					this.app,
					this.settings,
					this.obsidianScholar,
					[localFilePath]
				).open();
			} else {
				new Notice("Local file path not found");
			}
		}
	}

	onNoSuggestion() {
		this.resultContainerEl.empty();
	}

	onClose(): void {
		document.removeEventListener("keydown", this.keyListener);
	}
}

class confirmDeleteModal extends Modal {
	private settings: ObsidianScholarPluginSettings;
	private obsidianScholar: ObsidianScholar;
	private paperPaths: string[];

	constructor(
		app: App,
		settings: ObsidianScholarPluginSettings,
		obsidianScholar: ObsidianScholar,
		paperPaths: string[]
	) {
		super(app);
		this.settings = settings;
		this.obsidianScholar = obsidianScholar;
		this.paperPaths = paperPaths;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.createEl("h1", {
			text: "Are you sure to remove the following papers?",
		});
		const paperList = contentEl.createEl("ul");
		this.paperPaths.forEach((paperPath) => {
			paperList.createEl("li", { text: paperPath });
		});

		new Setting(contentEl)
			.addButton((btn) =>
				btn.setButtonText("No").onClick(() => {
					this.close();
					// console.log("Not Confirm");
				})
			)
			.addButton((btn) =>
				btn
					.setButtonText("Yes")
					.setWarning()
					.onClick(() => {
						this.close();
						// console.log("Confirm");
						void this.obsidianScholar.removePaperFromPath(
							this.paperPaths
						);
					})
			);
	}

	onClose() {
		const { contentEl } = this;
		contentEl.empty();
	}
}

// The Paper Download Modal
class createNoteFromUrlModal extends Modal {
	settings: ObsidianScholarPluginSettings;
	obsidianScholar: ObsidianScholar;

	constructor(
		app: App,
		settings: ObsidianScholarPluginSettings,
		obsidianScholar: ObsidianScholar
	) {
		super(app);
		this.settings = settings;
		this.obsidianScholar = obsidianScholar;
	}

	addInputElementToModal<T extends keyof HTMLElementTagNameMap>(
		type: T
	): HTMLElementTagNameMap[T] {
		const { contentEl } = this;
		return contentEl.createEl(type);
	}

	addPropertyToElement(
		element: HTMLElement,
		property: string,
		value: string
	): void {
		element.setAttribute(property, value);
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.createEl("h4", {
			text: COMMAND_PAPER_MODAL_TITLE,
			cls: "add-paper-title",
		});

		// randomly choose a placeholder
		const placeholder =
			COMMAND_PAPER_MODAL_PLACEHOLDERS[
				Math.floor(
					Math.random() * COMMAND_PAPER_MODAL_PLACEHOLDERS.length
				)
			];
		const input = this.addInputElementToModal("input");
		this.addPropertyToElement(input, "type", "search");
		this.addPropertyToElement(input, "placeholder", placeholder);
		this.addPropertyToElement(input, "minLength", "1");
		this.addPropertyToElement(input, "style", "width: 95%;");

		contentEl.createEl("p", {
			text: COMMAND_PAPER_MODAL_DESC,
			cls: "add-paper-description",
		});

		let running = false;
		contentEl.addEventListener("keydown", (event) => {
			if (event.key !== "Enter") return;

			//get the URL from the input field
			const url = input.value.trim();

			//check if the URL is valid
			if (!isValidUrl(url)) {
				new Notice("Invalid URL");
				return;
			}

			if (!running) {
				// Avoid multiple requests
				running = true;
				// console.log("HTTP request: " + url);
				void this.fetchPaperDataAndCreateNoteFromUrl(url);
			}
		});
	}

	onClose() {
		const { contentEl } = this;
		contentEl.empty();
	}

	fetchPaperDataAndCreateNoteFromUrl(url: string): void {
		let paperFetchFunction: (
			url: string
		) => Promise<StructuredPaperData>;

		const source = getPaperUrlSource(url);
		if (source === "arxiv") {
			new Notice(NOTICE_RETRIEVING_ARXIV);
			paperFetchFunction = fetchArxivPaperDataFromUrl;
		} else if (source === "openreview") {
			new Notice(NOTICE_RETRIEVING_OPENREVIEW);
			paperFetchFunction = fetchOpenReviewPaperDataFromUrl;
		} else {
			new Notice(NOTICE_RETRIEVING_S2);
			paperFetchFunction = (url: string) =>
				fetchSemanticScholarPaperDataFromUrl(
					url,
					this.settings.s2apikey
				);
		}
		void paperFetchFunction(url)
			.then((paperData: StructuredPaperData) => {
				void this.obsidianScholar.downloadAndSavePaperNotePDF(paperData);
			})
			.catch((error: unknown) => {
				new Notice(NOTICE_PAPER_NOTE_DOWNLOAD_ERROR);
				console.log(error);
			})
			.finally(() => {
				this.close();
			});
	}
}

// The Add Paper PDF Modal
class addPaperPdfModal extends SuggestModal<PaperSearchModelResult> {
	private settings: ObsidianScholarPluginSettings;
	private obsidianScholar: ObsidianScholar;
	private localPaperData: PaperSearchModelResult[] = [];

	constructor(
		app: App,
		settings: ObsidianScholarPluginSettings,
		obsidianScholar: ObsidianScholar
	) {
		super(app);
		this.settings = settings;
		this.obsidianScholar = obsidianScholar;

		// Adding the instructions
		const instructions = [
			["↑↓", "to navigate"],
			["↵", "to select paper"],
			["esc", "to dismiss"],
		];

		const modalInstructionsHTML = this.modalEl.createEl("div", {
			cls: "prompt-instructions",
		});
		for (const instruction of instructions) {
			const modalInstructionHTML = modalInstructionsHTML.createDiv({
				cls: "prompt-instruction",
			});
			modalInstructionHTML.createSpan({
				cls: "prompt-instruction-command",
				text: instruction[0],
			});
			modalInstructionHTML.createSpan({ text: instruction[1] });
		}

		this.setPlaceholder("Select paper to add PDF to");

		// Get local papers and prioritize current file
		this.localPaperData = this.app.vault
			.getMarkdownFiles()
			.filter((file) => file.path.startsWith(this.settings.NoteLocation))
			.map((file, index) => {
				return {
					paper: this.obsidianScholar.getPaperDataFromLocalFile(file),
					resultType: "local",
					localFilePath: file.path,
					paperIndex: index,
				};
			});

		// Move current file to top if it's a paper note
		const currentFile = this.app.workspace.getActiveFile();
		if (currentFile && this.obsidianScholar.isFileInNoteLocation(currentFile)) {
			const currentFileIndex = this.localPaperData.findIndex(
				(item) => item.localFilePath === currentFile.path
			);
			if (currentFileIndex > -1) {
				const currentPaper = this.localPaperData.splice(currentFileIndex, 1)[0];
				this.localPaperData.unshift(currentPaper);
			}
		}
	}

	getSuggestions(query: string): PaperSearchModelResult[] {
		if (query.length === 0) {
			return this.localPaperData.slice(0, 10);
		}

		return this.localPaperData.filter((item) => {
			const title = item.paper.title.toLowerCase();
			const authors = item.paper.authors.join(" ").toLowerCase();
			const searchTerm = query.toLowerCase();
			return title.includes(searchTerm) || authors.includes(searchTerm);
		}).slice(0, 10);
	}

	renderSuggestion(paper: PaperSearchModelResult, el: HTMLElement) {
		const paperData = paper.paper;
		
		el.createEl("div", { text: paperData.title, cls: "paper-title" });
		
		if (paperData.authors.length > 0) {
			el.createEl("div", { 
				text: paperData.authors.join(", "), 
				cls: "paper-authors" 
			});
		}
		
		if (paperData.venue) {
			el.createEl("div", { text: paperData.venue, cls: "paper-venue" });
		}
	}

	onChooseSuggestion(paper: PaperSearchModelResult, evt: MouseEvent | KeyboardEvent) {
		new pdfPathInputModal(
			this.app,
			this.settings,
			this.obsidianScholar,
			paper.localFilePath!
		).open();
	}
}

// The PDF Input Modal
class pdfPathInputModal extends SuggestModal<string> {
	private settings: ObsidianScholarPluginSettings;
	private obsidianScholar: ObsidianScholar;
	private notePath: string;
	private existingPdfPath: string | null = null;
	private paperTitle: string;

	constructor(
		app: App,
		settings: ObsidianScholarPluginSettings,
		obsidianScholar: ObsidianScholar,
		notePath: string
	) {
		super(app);
		this.settings = settings;
		this.obsidianScholar = obsidianScholar;
		this.notePath = notePath;

		// Get existing PDF path if any
		const noteFile = this.app.vault.getAbstractFileByPath(notePath);
		if (noteFile && noteFile instanceof TFile) {
			const paperData = this.obsidianScholar.getPaperDataFromLocalFile(noteFile);
			this.existingPdfPath = paperData.pdfPath || null;
			this.paperTitle = paperData.title;
		} else {
			this.paperTitle = "Unknown Paper";
		}

		// Adding the instructions
		const instructions = [
			["↑↓", "to navigate"],
			["↵", "to select/add PDF"],
			["esc", "to dismiss"],
		];

		const modalInstructionsHTML = this.modalEl.createEl("div", {
			cls: "prompt-instructions",
		});
		for (const instruction of instructions) {
			const modalInstructionHTML = modalInstructionsHTML.createDiv({
				cls: "prompt-instruction",
			});
			modalInstructionHTML.createSpan({
				cls: "prompt-instruction-command",
				text: instruction[0],
			});
			modalInstructionHTML.createSpan({ text: instruction[1] });
		}

		// Set placeholder based on existing PDF and platform
		if (this.existingPdfPath) {
			if (Platform.isDesktop) {
				this.setPlaceholder("Enter PDF URL or path (current PDF shown in suggestions)");
			} else {
				this.setPlaceholder("Enter PDF URL (local files not supported on mobile)");
			}
		} else {
			if (Platform.isDesktop) {
				this.setPlaceholder("Enter PDF URL or local file path");
			} else {
				this.setPlaceholder("Enter PDF URL (local files not supported on mobile)");
			}
		}

		// Add description
		const descEl = this.modalEl.createEl("div", {
			cls: "add-paper-pdf-description",
		});
		
		if (this.existingPdfPath) {
			const behaviorText = this.settings.overridePdfs 
				? "The existing PDF will be replaced." 
				: "The existing PDF will be backed up with a timestamp.";
			const platformNote = Platform.isDesktop 
				? "" 
				: " Note: Local file copying is only available on desktop.";
			descEl.setText(`Adding PDF to "${this.paperTitle}". ${behaviorText}${platformNote}`);
		} else {
			const platformNote = Platform.isDesktop 
				? "Enter a URL to download or local path to copy." 
				: "Enter a URL to download. Local files are not supported on mobile.";
			descEl.setText(`Adding PDF to "${this.paperTitle}". ${platformNote}`);
		}
	}

	getSuggestions(query: string): string[] {
		const suggestions: string[] = [];
		
		// Add existing PDF path as first suggestion if it exists
		if (this.existingPdfPath) {
			suggestions.push(this.existingPdfPath);
		}

		// If query is empty, return just the existing path
		if (!query.trim()) {
			return suggestions;
		}

		// Add the current query as a suggestion (for custom paths/URLs)
		if (query.trim() && !suggestions.includes(query.trim())) {
			suggestions.push(query.trim());
		}

		// Add some common URL patterns if query looks like start of URL
		if (query.startsWith("http")) {
			const commonDomains = [
				"https://arxiv.org/pdf/",
				"https://www.semanticscholar.org/",
				"https://aclanthology.org/",
				"https://openreview.net/pdf?id=",
			];
			
			for (const domain of commonDomains) {
				if (domain.startsWith(query) && !suggestions.includes(domain)) {
					suggestions.push(domain);
				}
			}
		}

		// Only add local path suggestions on desktop platforms
		if (Platform.isDesktop) {
			// Add local file path suggestions if query looks like a local path
			if (query.startsWith("/") || query.startsWith("./") || query.startsWith("~/")) {
				const commonPaths = [
					"~/Downloads/",
					"~/Documents/",
					"~/Desktop/",
				];
				
				for (const path of commonPaths) {
					if (path.startsWith(query) && !suggestions.includes(path)) {
						suggestions.push(path);
					}
				}
			}

			// Add Windows drive letter suggestions
			if (query.match(/^[A-Za-z]:/) && Platform.isWin) {
				const commonWinPaths = [
					"C:\\Users\\",
					"C:\\Downloads\\",
					"D:\\",
				];
				
				for (const path of commonWinPaths) {
					if (path.toLowerCase().startsWith(query.toLowerCase()) && !suggestions.includes(path)) {
						suggestions.push(path);
					}
				}
			}
		}

		return suggestions.slice(0, 5); // Limit to 5 suggestions
	}

	renderSuggestion(pdfPath: string, el: HTMLElement) {
		const containerEl = el.createDiv({ cls: "pdf-path-suggestion" });
		
		// Check if this is the existing PDF path
		const isExisting = pdfPath === this.existingPdfPath;
		
		if (isExisting) {
			containerEl.createDiv({ 
				text: pdfPath, 
				cls: "pdf-path-existing" 
			});
			const behaviorText = this.settings.overridePdfs 
				? "Current PDF (will be replaced)" 
				: "Current PDF (will be backed up)";
			containerEl.createDiv({ 
				text: behaviorText, 
				cls: "pdf-path-label" 
			});
		} else {
			containerEl.createDiv({ 
				text: pdfPath, 
				cls: "pdf-path-new" 
			});
			
			// Add label based on path type and platform
			let label = "";
			const isLocalPath = pdfPath.startsWith("/") || pdfPath.startsWith("./") || pdfPath.startsWith("~/") || pdfPath.match(/^[A-Za-z]:/);
			
			if (pdfPath.startsWith("http")) {
				label = "Download from URL";
			} else if (isLocalPath) {
				if (Platform.isDesktop) {
					label = "Copy from local path";
				} else {
					label = "Local path (not supported on mobile)";
				}
			} else {
				label = "Add as path";
			}
			
			// If there's an existing PDF, mention what will happen (only on desktop for local paths)
			if (this.existingPdfPath) {
				if (isLocalPath && !Platform.isDesktop) {
					// Don't mention replace/backup for local paths on mobile since they won't work
					label = "Local path (not supported on mobile)";
				} else {
					const action = this.settings.overridePdfs ? "replace" : "backup";
					label += ` (will ${action} existing)`;
				}
			}
			
			containerEl.createDiv({ 
				text: label, 
				cls: "pdf-path-label" 
			});
		}
	}

	async onChooseSuggestion(pdfPath: string, evt: MouseEvent | KeyboardEvent) {
		if (!pdfPath.trim()) {
			new Notice("Please enter a PDF URL or local path.");
			return;
		}

		// Check if user is trying to use a local path on mobile
		const isLocalPath = pdfPath.startsWith("/") || pdfPath.startsWith("./") || pdfPath.startsWith("~/") || pdfPath.match(/^[A-Za-z]:/);
		if (isLocalPath && !Platform.isDesktop) {
			new Notice("Local file copying is only available on desktop platforms. Please use a URL instead.");
			return;
		}

		try {
			await this.obsidianScholar.addPdfToPaper(this.notePath, pdfPath.trim());
			this.close();
		} catch (error) {
			// Error is already handled in addPdfToPaper
		}
	}
}
