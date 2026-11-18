import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { TFile, parseYaml } from "obsidian";

import { ObsidianScholar } from "../src/obsidianScholar";
import { parseOpenReviewPaperData } from "../src/paperData";

beforeAll(() => {
	vi.stubGlobal("window", {
		moment: () => ({
			add: () => ({
				format: () => "2026-11-17",
			}),
		}),
	});
});

afterAll(() => {
	vi.unstubAllGlobals();
});

function makeFile(path: string): TFile {
	const FileConstructor = TFile as unknown as new (path: string) => TFile;
	return new FileConstructor(path);
}

function readFrontmatter(content: string): Record<string, unknown> {
	const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
	if (!match) return {};
	const value: unknown = parseYaml(match[1]);
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("Expected YAML properties");
	}
	return value as Record<string, unknown>;
}

function makeScholar(
	files: Record<string, string>,
	settings: Record<string, unknown> = {}
) {
	const fileObjects = Object.keys(files).map(makeFile);
	const contents = new Map(Object.entries(files));

	const vault = {
		getFiles: () => fileObjects,
		getMarkdownFiles: () =>
			fileObjects.filter((file) => file.extension === "md"),
		getAbstractFileByPath: (path: string) =>
			fileObjects.find((file) => file.path === path) ?? null,
		read: (file: TFile) => Promise.resolve(contents.get(file.path) ?? ""),
		cachedRead: (file: TFile) =>
			Promise.resolve(contents.get(file.path) ?? ""),
		modify: (file: TFile, content: string) => {
			contents.set(file.path, content);
			return Promise.resolve();
		},
		process: (file: TFile, update: (content: string) => string) => {
			const content = update(contents.get(file.path) ?? "");
			contents.set(file.path, content);
			return Promise.resolve(content);
		},
		adapter: {
			exists: (path: string) =>
				Promise.resolve(
					fileObjects.some((file) => file.path === path)
				),
		},
		create: (path: string, content: string) => {
			const file = makeFile(path);
			fileObjects.push(file);
			contents.set(path, content);
			return Promise.resolve(file);
		},
	};

	const app = {
		vault,
		metadataCache: {
			getFileCache: (file: TFile) => ({
				frontmatter: readFrontmatter(contents.get(file.path) ?? ""),
			}),
		},
		workspace: {
			openLinkText: () => Promise.resolve(),
		},
	};

	const scholar = new ObsidianScholar(
		app as never,
		{
			NoteLocation: "Notes",
			templateFileLocation: "Templates/paper.md",
			pdfDownloadLocation: "PDFs",
			pathSeparator: "/",
			noteAddFrontmatterAliases: false,
			noteAddFrontmatterAnnotation: false,
			...settings,
		} as never,
		"/"
	);

	return { scholar, contents };
}

describe("{{openreview}} template variable", () => {
	it("renders the canonical forum URL for OpenReview papers", async () => {
		const { scholar } = makeScholar({
			"Templates/paper.md": '---\nopenreview: "{{openreview}}"\n---\n',
		});

		const result = await scholar.createFileWithTemplate({
			title: "Paper",
			authors: [],
			abstract: "",
			url: "https://openreview.net/pdf?id=AbC123xYz",
			venue: "",
			publicationDate: "",
			tags: [],
		});

		expect(result).toContain(
			'openreview: "https://openreview.net/forum?id=AbC123xYz"'
		);
	});

	it("renders an empty string for non-OpenReview papers", async () => {
		const { scholar } = makeScholar({
			"Templates/paper.md": '---\nopenreview: "{{openreview}}"\n---\n',
		});

		const result = await scholar.createFileWithTemplate({
			title: "Paper",
			authors: [],
			abstract: "",
			url: "https://arxiv.org/abs/1234.5678",
			venue: "",
			publicationDate: "",
			tags: [],
		});

		expect(result).toContain('openreview: ""');
	});
});

describe("backfillOpenReviewUrls", () => {
	it("overwrites existing openreview values from the note URL", async () => {
		const originalBody = "\n\n# Body\n";
		const { scholar, contents } = makeScholar({
			"Notes/openreview.md":
				'---\ntitle: "Paper"\nurl: "https://openreview.net/forum?id=ForumId"\nopenreview: "https://openreview.net/forum?id=WrongId"\n---' +
				originalBody,
			"Notes/other.md":
				'---\ntitle: "Other"\nurl: "https://arxiv.org/abs/1234.5678"\n---\n\n# Other\n',
		});

		const result = await scholar.backfillOpenReviewUrls();

		expect(result).toEqual({ updated: 1, skipped: 1 });
		const updated = contents.get("Notes/openreview.md") ?? "";
		expect(readFrontmatter(updated).openreview).toBe(
			"https://openreview.net/forum?id=ForumId"
		);
		expect(updated.endsWith(originalBody)).toBe(true);
		expect(contents.get("Notes/other.md")).toBe(
			'---\ntitle: "Other"\nurl: "https://arxiv.org/abs/1234.5678"\n---\n\n# Other\n'
		);
	});

	it("adds openreview when missing and leaves note bodies intact", async () => {
		const originalBody = "\n\n# Notes\n";
		const { scholar, contents } = makeScholar({
			"Notes/openreview.md":
				'---\ntitle: "Paper"\nurl: "https://openreview.net/forum?id=ForumId"\n---' +
				originalBody,
		});

		const result = await scholar.backfillOpenReviewUrls();

		expect(result).toEqual({ updated: 1, skipped: 0 });
		const updated = contents.get("Notes/openreview.md") ?? "";
		expect(readFrontmatter(updated).openreview).toBe(
			"https://openreview.net/forum?id=ForumId"
		);
		expect(updated.endsWith(originalBody)).toBe(true);
	});

	it.each([
		'url: "https://openreview.net/forum?id=AbC123" # source\nopenreview: ""',
		'url: |-\n  https://openreview.net/pdf?id=AbC123',
		'url: https://openreview.net/forum?id=AbC123\nopenreview: |-\n  https://openreview.net/pdf?id=WrongId',
		'url: &source https://openreview.net/pdf?id=AbC123\nopenreview: *source',
	])("updates YAML properties without damaging the body: %s", async (yaml) => {
		const body = "\r\n\r\n# User notes\r\n---\r\nKeep $x_i$ intact.\r\n";
		const { scholar, contents } = makeScholar({
			"Notes/paper.md": `---\r\n${yaml.replace(/\n/g, "\r\n")}\r\ncustom: [one, two]\r\n---${body}`,
		});

		expect(await scholar.backfillOpenReviewUrls()).toEqual({ updated: 1, skipped: 0 });
		const updated = contents.get("Notes/paper.md") ?? "";
		expect(readFrontmatter(updated)).toMatchObject({
			openreview: "https://openreview.net/forum?id=AbC123",
			custom: ["one", "two"],
		});
		expect(updated.endsWith(body)).toBe(true);
		expect(await scholar.backfillOpenReviewUrls()).toEqual({ updated: 0, skipped: 1 });
		expect(contents.get("Notes/paper.md")).toBe(updated);
	});

	it.each(["Notes", "Notes/", "Notes\\"])(
		"leaves sibling directories untouched with folder %s",
		async (NoteLocation) => {
			const outside = "---\nurl: https://openreview.net/forum?id=Outside\n---\nPrivate notes\n";
			const { scholar, contents } = makeScholar({
				"Notes/paper.md": "---\nurl: https://openreview.net/forum?id=Inside\n---\n",
				"NotesArchive/paper.md": outside,
			}, { NoteLocation });

			expect(await scholar.backfillOpenReviewUrls()).toEqual({ updated: 1, skipped: 0 });
			expect(readFrontmatter(contents.get("Notes/paper.md") ?? "").openreview)
				.toBe("https://openreview.net/forum?id=Inside");
			expect(contents.get("NotesArchive/paper.md")).toBe(outside);
		}
	);

	it("leaves semantically canonical frontmatter byte-for-byte unchanged", async () => {
		const original = "---\nurl: https://openreview.net/pdf?id=AbC123\nopenreview: https://openreview.net/forum?id=AbC123 # keep this comment\n---\nNotes\n";
		const { scholar, contents } = makeScholar({ "Notes/paper.md": original });
		expect(await scholar.backfillOpenReviewUrls()).toEqual({ updated: 0, skipped: 1 });
		expect(contents.get("Notes/paper.md")).toBe(original);
	});
});

describe("OpenReview library matching", () => {
	it.each([
		["https://openreview.net/pdf?id=AbC123", true],
		["https://OPENREVIEW.NET/pdf?id=AbC123", true],
		["https://openreview.net/pdf?id=abc123", false],
		["https://openreview.net/forum?id=abc123", false],
	] as const)("matches %s with case-sensitive IDs", async (url, expected) => {
		const { scholar } = makeScholar({
			"Notes/paper.md": "---\nurl: https://openreview.net/forum?id=AbC123\n---\n",
		});
		const result = await scholar.isPaperInLibrary({ url });
		expect(result.isInLibrary).toBe(expected);
		if (expected) expect(result.filePath).toBe("Notes/paper.md");
	});
});

describe("OpenReview metadata-only imports", () => {
	it("creates a usable note when the PDF field is absent", async () => {
		const { scholar, contents } = makeScholar({
			"Templates/paper.md": '---\ntitle: "{{title}}"\nurl: "{{url}}"\npdf: "{{pdf}}"\n---\n{{abstract}}\n',
		}, { saveBibTex: false });
		const paper = parseOpenReviewPaperData({
			content: {
				title: { value: "Metadata Only" },
				abstract: { value: "The paper abstract." },
				authors: { value: ["A Researcher"] },
			},
		}, "AbC123");

		await scholar.downloadAndSavePaperNotePDF(paper);

		const note = contents.get("Notes/Metadata Only.md") ?? "";
		expect(readFrontmatter(note)).toMatchObject({
			title: "Metadata Only",
			url: "https://openreview.net/forum?id=AbC123",
			pdf: "",
		});
		expect(note.endsWith("The paper abstract.\n")).toBe(true);
	});
});
