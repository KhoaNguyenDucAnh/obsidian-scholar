import { describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";

import { ObsidianScholar } from "../src/obsidianScholar";

type Frontmatter = Record<string, unknown>;

function makeFile(path: string): TFile {
	const FileConstructor = TFile as unknown as new (path: string) => TFile;
	return new FileConstructor(path);
}

function makeScholar(options: {
	files: string[];
	frontmatter?: Record<string, Frontmatter>;
	settings?: Record<string, unknown>;
}) {
	const files = options.files.map(makeFile);
	const contents = new Map<string, string>();
	const frontmatter = options.frontmatter ?? {};

	const vault = {
		getFiles: () => files,
		getMarkdownFiles: () =>
			files.filter((file) => file.extension === "md"),
		getAbstractFileByPath: (path: string) =>
			files.find((file) => file.path === path) ?? null,
		adapter: {
			exists: (path: string) =>
				Promise.resolve(files.some((file) => file.path === path)),
		},
		create: (path: string, content: string) => {
			const file = makeFile(path);
			files.push(file);
			contents.set(path, content);
			return Promise.resolve(file);
		},
	};

	const app = {
		vault,
		metadataCache: {
			getFileCache: (file: TFile) => ({
				frontmatter: frontmatter[file.path],
			}),
			getFirstLinkpathDest: (linkpath: string) =>
				files.find(
					(file) =>
						file.path === linkpath || file.name === linkpath
				) ?? null,
		},
		workspace: {
			openLinkText: vi.fn(),
		},
	};

	const scholar = new ObsidianScholar(
		app as never,
		{
			NoteLocation: "Notes",
			templateFileLocation: "",
			pdfDownloadLocation: "PDFs",
			pathSeparator: "",
			noteAddFrontmatterAliases: false,
			noteAddFrontmatterAnnotation: false,
			...options.settings,
		} as never,
		"/"
	);

	return { scholar, files, contents };
}

describe("getOrphanPdfFiles", () => {
	it("does not throw on non-string pdf frontmatter in unrelated notes", () => {
		const { scholar } = makeScholar({
			files: ["Personal.md", "PDFs/new.pdf"],
			frontmatter: {
				"Personal.md": { pdf: true },
			},
		});

		expect(() => scholar.getOrphanPdfFiles()).not.toThrow();
		expect(
			scholar.getOrphanPdfFiles().map((file) => file.path)
		).toEqual(["PDFs/new.pdf"]);
	});

	it("does not treat a shared basename as a PDF reference", () => {
		const { scholar } = makeScholar({
			files: [
				"Notes/A.md",
				"PDFs/one/paper.pdf",
				"PDFs/two/paper.pdf",
			],
			frontmatter: {
				"Notes/A.md": {
					pdf: "[[PDFs/one/paper.pdf]]",
				},
			},
		});

		expect(
			scholar.getOrphanPdfFiles().map((file) => file.path)
		).toEqual(["PDFs/two/paper.pdf"]);
	});

	it("requires a directory boundary for the configured PDF folder", () => {
		const { scholar } = makeScholar({
			files: ["PDFs/a.pdf", "PDFsArchive/b.pdf"],
		});

		expect(
			scholar.getOrphanPdfFiles().map((file) => file.path)
		).toEqual(["PDFs/a.pdf"]);
	});

	it.each([
		{ pdf: "[[PDFs/one/paper.pdf]]" },
		{ pdf: "[[PDFs/one/paper.pdf#page=2|Paper]]" },
		{ "annotation-target": "[[PDFs/one/paper.pdf|Paper]]" },
	])("does not let a note basename hide a different PDF: %j", (properties) => {
		const { scholar } = makeScholar({
			files: ["Notes/paper.md", "PDFs/one/paper.pdf", "PDFs/two/paper.pdf"],
			frontmatter: { "Notes/paper.md": properties },
		});

		expect(scholar.getOrphanPdfFiles().map((file) => file.path))
			.toEqual(["PDFs/two/paper.pdf"]);
	});

	it("keeps basename matching for legacy notes without PDF references", () => {
		const { scholar } = makeScholar({
			files: ["Notes/paper.md", "PDFs/paper.pdf"],
		});
		expect(scholar.getOrphanPdfFiles()).toEqual([]);
	});
});

describe("createNotesForOrphanPdfs", () => {
	it("creates distinct notes when sanitized PDF names collide", async () => {
		const { scholar, contents } = makeScholar({
			files: ["PDFs/a-b.pdf", "PDFs/ab.pdf"],
		});
		vi.spyOn(scholar, "createFileWithTemplate").mockResolvedValue(
			"template"
		);

		const created = await scholar.createNotesForOrphanPdfs();

		expect(created.map((file) => file.path)).toEqual([
			"Notes/ab.md",
			"Notes/ab (2).md",
		]);
		expect([...contents.keys()]).toEqual([
			"Notes/ab.md",
			"Notes/ab (2).md",
		]);
	});

	it("reuses an existing note that already links the PDF", async () => {
		const { scholar, contents } = makeScholar({
			files: ["Notes/ab.md", "PDFs/ab.pdf"],
			frontmatter: {
				"Notes/ab.md": {
					pdf: "[[PDFs/ab.pdf]]",
				},
			},
		});

		const note = await scholar.createNoteForPdf(
			makeFile("PDFs/ab.pdf")
		);

		expect(note.path).toBe("Notes/ab.md");
		expect(contents.size).toBe(0);
	});
});

it("creates the missing same-name PDF note without changing its existing sibling", async () => {
	const { scholar, contents } = makeScholar({
		files: ["Notes/paper.md", "PDFs/one/paper.pdf", "PDFs/two/paper.pdf"],
		frontmatter: { "Notes/paper.md": { pdf: "[[PDFs/one/paper.pdf]]" } },
	});
	vi.spyOn(scholar, "createFileWithTemplate")
		.mockImplementation((paper) => Promise.resolve(`PDF: ${paper.pdfPath}`));

	const created = await scholar.createNotesForOrphanPdfs();

	expect(created.map((file) => file.path)).toEqual(["Notes/paper (2).md"]);
	expect(contents.get("Notes/paper (2).md")).toBe("PDF: PDFs/two/paper.pdf");
	expect(contents.has("Notes/paper.md")).toBe(false);
});
