import type { App} from "obsidian";
import { TFolder, Notice, Platform, PluginSettingTab, Setting } from "obsidian";

import {
	SETTING_GENERAL_HEADER,
	SETTING_NOTE_FOLDER_NAME,
	SETTING_NOTE_FOLDER_DESC,
	SETTING_NOTE_FOLDER_DEFAULT,
	SETTING_TEMPLATE_NAME,
	SETTING_TEMPLATE_DESC,
	SETTING_PDF_DOWNLOAD_NAME,
	SETTING_PDF_DOWNLOAD_DESC,
	SETTING_PDF_DOWNLOAD_FOLDER_DEFAULT,
	SETTING_IS_OPEN_PDF_WITH_NOTE_NAME,
	SETTING_IS_OPEN_PDF_WITH_NOTE_DESC,
	SETTING_IS_ADD_TO_BIB_FILE_NAME,
	SETTING_IS_ADD_TO_BIB_FILE_DESC,
	SETTING_ADD_TO_BIB_FILE_NAME,
	SETTING_ADD_TO_BIB_FILE_DESC,
	SETTING_SYS_SEP,
	SETTING_SYS_SEP_DESC,
	SETTING_NOTE_HEADER,
	SETTING_FRONTMATTER_ADD_ALIASES_NAME,
	SETTING_FRONTMATTER_ADD_ALIASES_DESC,
	SETTING_FRONTMATTER_ADD_ANNOTATION_NAME,
	SETTING_FRONTMATTER_ADD_ANNOTATION_DESC,
	SETTING_S2API_NAME,
	SETTING_S2API_DESC,
	SETTING_PDF_OVERRIDE_NAME,
	SETTING_PDF_OVERRIDE_DESC,
	SETTING_OPEN_PDF_AFTER_UPDATE_NAME,
	SETTING_OPEN_PDF_AFTER_UPDATE_DESC,
	NOTICE_NOT_BIB_FILE,
	NOTICE_NO_BIB_FILE_SELECTED,
} from "./constants";

import type ObsidianScholarPlugin from "./main";

// Settings
export interface ObsidianScholarPluginSettings {
	NoteLocation: string;
	fileNaming: string;
	templateFileLocation: string;
	pdfDownloadLocation: string;
	openPdfAfterDownload: boolean;
	saveBibTex: boolean;
	bibTexFileLocation: string;
	noteAddFrontmatterAliases: boolean;
	noteAddFrontmatterAnnotation: boolean;
	s2apikey: string;
	pathSeparator: string;
	overridePdfs: boolean;
	openPdfAfterUpdate: boolean;
	ompExecutable: string;
	ompModel: string;
	analysisTimeoutSeconds: number;
	analyzeOnAdd: boolean;
}

export const DEFAULT_SETTINGS: ObsidianScholarPluginSettings = {
	NoteLocation: "",
	fileNaming: "",
	templateFileLocation: "",
	pdfDownloadLocation: "",
	openPdfAfterDownload: false,
	saveBibTex: false,
	bibTexFileLocation: "",
	noteAddFrontmatterAliases: false,
	noteAddFrontmatterAnnotation: false,
	s2apikey: "",
	pathSeparator: "",
	overridePdfs: false,
	openPdfAfterUpdate: false,
	ompExecutable: "omp",
	ompModel: "",
	analysisTimeoutSeconds: 180,
	analyzeOnAdd: false,
};

// Settings Tab
export class ObsidianScholarSettingTab extends PluginSettingTab {
	plugin: ObsidianScholarPlugin;

	constructor(app: App, plugin: ObsidianScholarPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;

		containerEl.empty();

		containerEl.createEl("h2", { text: SETTING_GENERAL_HEADER });

		const folders = this.app.vault
			.getAllLoadedFiles()
			.filter((f) => f instanceof TFolder && f.path !== "/")
			.map((f) => f.path);

		const folderOptions: Record<string, string> = {};
		folders.forEach((record) => {
			folderOptions[record] = record;
		});
		folderOptions[""] = SETTING_NOTE_FOLDER_DEFAULT;

		// let namingOptions: Record<string, string> = {};
		// NAMING_TYPES.forEach((record) => {
		// 	namingOptions[record] = record;
		// });

		const pdfDownloadFolderOptions: Record<string, string> = {};
		folders.forEach((record) => {
			pdfDownloadFolderOptions[record] = record;
		});
		pdfDownloadFolderOptions[""] = SETTING_PDF_DOWNLOAD_FOLDER_DEFAULT;

		const allFiles = this.app.vault.getAllLoadedFiles().map((f) => f.path);
		const bibTexSaveOption: Record<string, string> = {};

		allFiles.forEach((record) => {
			bibTexSaveOption[record] = record;
		});
		bibTexSaveOption[""] = "";

		new Setting(containerEl)
			.setName(SETTING_NOTE_FOLDER_NAME)
			.setDesc(SETTING_NOTE_FOLDER_DESC)
			/* create dropdown menu with all folders currently in the vault */
			.addDropdown((dropdown) =>
				dropdown
					.addOptions(folderOptions)
					.setValue(this.plugin.settings.NoteLocation)
					.onChange(async (value) => {
						this.plugin.settings.NoteLocation = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(SETTING_PDF_DOWNLOAD_NAME)
			.setDesc(SETTING_PDF_DOWNLOAD_DESC)
			.addDropdown((dropdown) =>
				dropdown
					.addOptions(pdfDownloadFolderOptions)
					.setValue(this.plugin.settings.pdfDownloadLocation)
					.onChange(async (value) => {
						this.plugin.settings.pdfDownloadLocation = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(SETTING_PDF_OVERRIDE_NAME)
			.setDesc(SETTING_PDF_OVERRIDE_DESC)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.overridePdfs)
					.onChange(async (value) => {
						this.plugin.settings.overridePdfs = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(SETTING_OPEN_PDF_AFTER_UPDATE_NAME)
			.setDesc(SETTING_OPEN_PDF_AFTER_UPDATE_DESC)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.openPdfAfterUpdate)
					.onChange(async (value) => {
						this.plugin.settings.openPdfAfterUpdate = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(SETTING_IS_OPEN_PDF_WITH_NOTE_NAME)
			.setDesc(SETTING_IS_OPEN_PDF_WITH_NOTE_DESC)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.openPdfAfterDownload)
					.onChange(async (openPdfAfterDownload) => {
						this.plugin.settings.openPdfAfterDownload =
							openPdfAfterDownload;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(SETTING_IS_ADD_TO_BIB_FILE_NAME)
			.setDesc(SETTING_IS_ADD_TO_BIB_FILE_DESC)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.saveBibTex)
					.onChange((saveBibTex) => {
						if (saveBibTex) {
							// Show command and another setting
							new Setting(containerEl)
								.setName(SETTING_ADD_TO_BIB_FILE_NAME)
								.setDesc(SETTING_ADD_TO_BIB_FILE_DESC)
								.addDropdown((dropdown) =>
									dropdown
										.addOptions(bibTexSaveOption)
										.setValue(
											this.plugin.settings
												.bibTexFileLocation
										)
										.onChange(async (value) => {
											// make sure the file is a .bib file
											if (!value.endsWith(".bib")) {
												new Notice(NOTICE_NOT_BIB_FILE);
											}
											if (
												value === "" ||
												value === undefined ||
												value === null
											) {
												new Notice(
													NOTICE_NO_BIB_FILE_SELECTED
												);
												return;
											}
											this.plugin.settings.bibTexFileLocation =
												value;
											this.plugin.settings.saveBibTex =
												saveBibTex;
											await this.plugin.saveSettings();
										})
								);
						} else {
							// Hide command and another setting
							this.plugin.settings.saveBibTex = saveBibTex;
							containerEl.removeChild(containerEl.lastChild!);
						}
					})
			);

		if (this.plugin.settings.saveBibTex) {
			new Setting(containerEl)
				.setName(SETTING_ADD_TO_BIB_FILE_NAME)
				.setDesc(SETTING_ADD_TO_BIB_FILE_DESC)
				.addDropdown((dropdown) =>
					dropdown
						.addOptions(bibTexSaveOption)
						.setValue(this.plugin.settings.bibTexFileLocation)
						.onChange(async (value) => {
							// make sure the file is a .bib file
							if (!value.endsWith(".bib")) {
								new Notice(NOTICE_NOT_BIB_FILE);
							}
							this.plugin.settings.bibTexFileLocation = value;
							await this.plugin.saveSettings();
						})
				);
		}

		new Setting(containerEl)
			.setName(SETTING_SYS_SEP)
			.setDesc(SETTING_SYS_SEP_DESC)
			.addText((text) =>
				text
					.setPlaceholder("System path separator")
					.setValue(this.plugin.settings.pathSeparator)
					.onChange(async (value) => {
						this.plugin.settings.pathSeparator = value;
						await this.plugin.saveSettings();
					})
			);

		containerEl.createEl("h2", { text: SETTING_NOTE_HEADER });

		new Setting(containerEl)
			.setName(SETTING_FRONTMATTER_ADD_ALIASES_NAME)
			.setDesc(SETTING_FRONTMATTER_ADD_ALIASES_DESC)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.noteAddFrontmatterAliases)
					.onChange(async (value) => {
						this.plugin.settings.noteAddFrontmatterAliases = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(SETTING_FRONTMATTER_ADD_ANNOTATION_NAME)
			.setDesc(SETTING_FRONTMATTER_ADD_ANNOTATION_DESC)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.noteAddFrontmatterAnnotation)
					.onChange(async (value) => {
						this.plugin.settings.noteAddFrontmatterAnnotation =
							value;
						await this.plugin.saveSettings();
					})
			);

		const files = this.app.vault.getMarkdownFiles().map((file) => file.path);
		const templateOptions: Record<string, string> = {};
		files.forEach((record) => {
			templateOptions[record] = record;
		});
		templateOptions[""] = "(none)";

		new Setting(containerEl)
			.setName(SETTING_TEMPLATE_NAME)
			.setDesc(SETTING_TEMPLATE_DESC)
			.addDropdown((dropdown) =>
				dropdown
					.addOptions(templateOptions)
					.setValue(this.plugin.settings.templateFileLocation)
					.onChange(async (value) => {
						this.plugin.settings.templateFileLocation = value;
						await this.plugin.saveSettings();
					})
			);
		new Setting(containerEl)
			.setName(SETTING_S2API_NAME)
			.setDesc(SETTING_S2API_DESC)
			.addText((text) =>
				text
					.setPlaceholder("API key")
					.setValue(this.plugin.settings.s2apikey || "")
					.onChange(async (value) => {
						// Check if it is a valid API key
						if (!value || value.length !== 40) {
							new Notice("Please enter a valid API key");
							return;
						}
						this.plugin.settings.s2apikey = value;
						await this.plugin.saveSettings();
					})
			);

		if (Platform.isDesktop) {
			containerEl.createEl("h2", { text: "Paper analysis with Oh My Pi" });
			containerEl.createEl("p", {
				text: "Desktop only. Analysis runs your locally installed Oh My Pi CLI and sends the selected PDFs and paper metadata to its configured model provider. Provider charges may apply. The model cannot edit notes; Scholar writes only the marked analysis block.",
			});

			new Setting(containerEl)
				.setName("Oh My Pi executable")
				.setDesc("Use omp from PATH, or an absolute executable path if Obsidian does not inherit your shell PATH. Do not include arguments or shell quotes.")
				.addText((text) =>
					text
						.setPlaceholder("omp")
						.setValue(this.plugin.settings.ompExecutable)
						.onChange(async (value) => {
							this.plugin.settings.ompExecutable = value.trim() || "omp";
							await this.plugin.saveSettings();
						})
				);

			new Setting(containerEl)
				.setName("Model override")
				.setDesc("Optional Oh My Pi model identifier. Leave empty to use your CLI's configured model and credentials.")
				.addText((text) =>
					text
						.setPlaceholder("Use CLI default")
						.setValue(this.plugin.settings.ompModel)
						.onChange(async (value) => {
							this.plugin.settings.ompModel = value.trim();
							await this.plugin.saveSettings();
						})
				);

			new Setting(containerEl)
				.setName("Analysis timeout (seconds)")
				.setDesc("A whole number from 1 to 1800. Invalid values are not saved.")
				.addText((text) => {
					text
						.setValue(String(this.plugin.settings.analysisTimeoutSeconds))
						.onChange(async (value) => {
							const timeout = Number(value);
							const valid = /^\d+$/.test(value) && Number.isInteger(timeout) &&
								timeout >= 1 && timeout <= 1800;
							text.inputEl.setCustomValidity(valid ? "" : "Enter a whole number from 1 to 1800.");
							text.inputEl.setAttribute("aria-invalid", String(!valid));
							if (!valid) return;
							this.plugin.settings.analysisTimeoutSeconds = timeout;
							await this.plugin.saveSettings();
						});
					text.inputEl.type = "number";
					text.inputEl.min = "1";
					text.inputEl.max = "1800";
					text.inputEl.step = "1";
				});

			new Setting(containerEl)
				.setName("Analyze newly added papers")
				.setDesc("Opt in to automatic analysis after a paper note is created. Uses explicitly linked paper notes with local PDFs for comparisons and never overwrites existing analysis. May send PDFs to your provider and incur charges.")
				.addToggle((toggle) =>
					toggle
						.setValue(this.plugin.settings.analyzeOnAdd)
						.onChange(async (value) => {
							this.plugin.settings.analyzeOnAdd = value;
							await this.plugin.saveSettings();
						})
				);
		}
	}
}
