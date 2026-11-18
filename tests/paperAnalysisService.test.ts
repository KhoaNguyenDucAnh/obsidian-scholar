import { beforeEach, describe, expect, it, vi } from "vitest";
import { FileSystemAdapter, TFile } from "obsidian";
import type { App } from "obsidian";
import type * as Obsidian from "obsidian";
import { PaperAnalysisService, replaceAnalysisBlock } from "../src/paperAnalysisService";
import { runPaperAnalysis } from "../src/paperAnalysis";
import { DEFAULT_SETTINGS } from "../src/settingsTab";

vi.mock("../src/paperAnalysis", () => ({ runPaperAnalysis: vi.fn() }));
// JSON objects are valid YAML; these fixtures exercise service behavior, not Obsidian's YAML parser.
vi.mock("obsidian", async (original) => ({
	...await original<typeof Obsidian>(),
	parseYaml: (text: string): unknown => JSON.parse(text),
}));

const START = "<!-- scholar:paper-analysis:start -->";
const END = "<!-- scholar:paper-analysis:end -->";
const result = {
	motivation: "Problem and importance [S1].",
	mainIdea: "Contribution [S1].",
	technicalApproach: "Architecture and training [S1].",
	evaluation: "Claims versus evidence [S1].",
	relationships: "No comparison sources supplied.",
};

function fixture() {
	const makeFile = (path: string) => new (TFile as unknown as new (path: string) => TFile)(path);
	const target = makeFile("Notes/Paper.md");
	const earlier = makeFile("Notes/Earlier.md");
	const pdf = makeFile("PDFs/Paper.pdf");
	const earlierPdf = makeFile("PDFs/Earlier.pdf");
	const unlinked = makeFile("Notes/Unlinked.md");
	const files = [target, earlier, pdf, earlierPdf, unlinked];
	const note = (title: string, pdfPath: string, body: string) => `---\n${JSON.stringify({ title, pdf: `[[${pdfPath}]]`, year: title === "Paper" ? 2025 : 2020 })}\n---\n${body}`;
	const contents = new Map([
		[target.path, note("Paper", pdf.path, "My reading notes.\n")],
		[earlier.path, note("Earlier", earlierPdf.path, "Earlier notes.\n")],
		[unlinked.path, note("Unlinked", pdf.path, "Not selected or linked.\n")],
	]);
	const adapter = Object.assign(new FileSystemAdapter(), { getBasePath: () => "/vault" });
	const app = {
		vault: {
			adapter,
			getAbstractFileByPath: (path: string) => files.find((file) => file.path === path) ?? null,
			read: (file: TFile) => Promise.resolve(contents.get(file.path) ?? ""),
			process: (file: TFile, update: (content: string) => string) => {
				contents.set(file.path, update(contents.get(file.path) ?? ""));
				return Promise.resolve(contents.get(file.path));
			},
		},
		metadataCache: {
			getFirstLinkpathDest: (path: string) => files.find((file) => file.path === path || file.path.replace(/\.md$/, "") === path || file.basename === path) ?? null,
		},
	};
	const settings = { ...DEFAULT_SETTINGS, NoteLocation: "Notes", analyzeOnAdd: true };
	const service = new PaperAnalysisService(app as unknown as App, settings);
	return { service, target, earlier, contents, settings };
}

beforeEach(() => {
	vi.mocked(runPaperAnalysis).mockReset();
	vi.mocked(runPaperAnalysis).mockResolvedValue(result);
});

describe("bounded analysis updates", () => {
	it("replaces only the confirmed block and rejects damaged or changed markers", () => {
		const previous = `${START}\nold\n${END}`;
		const next = `${START}\nnew\n${END}`;
		const content = `---\ntitle: Paper\n---\nMy notes\n${previous}\nMore notes`;
		expect(replaceAnalysisBlock(content, next, previous)).toBe(content.replace(previous, next));
		expect(() => replaceAnalysisBlock(content, next)).toThrow("changed");
		expect(() => replaceAnalysisBlock(content, next, "stale")).toThrow("changed");
		expect(() => replaceAnalysisBlock(`${START}\nbroken`, next)).toThrow("incomplete");
		expect(() => replaceAnalysisBlock(`${previous}\n${previous}`, next, previous)).toThrow("duplicated");
	});

	it("preserves frontmatter, user notes and edits made while the model runs", async () => {
		const { service, target, earlier, contents } = fixture();
		const original = contents.get(target.path) ?? "";
		vi.mocked(runPaperAnalysis).mockImplementationOnce(() => {
			contents.set(target.path, original + "Concurrent user addition.\n");
			return Promise.resolve({ ...result, relationships: "Changes the earlier method [S1] [S2]." });
		});
		await service.analyze(target, [earlier], false);
		const updated = contents.get(target.path) ?? "";
		expect(updated.startsWith(original + "Concurrent user addition.\n")).toBe(true);
		for (const heading of ["Motivation", "Main idea", "Technical approach", "Evaluation", "Relationship between papers"]) expect(updated).toContain(`### ${heading}`);
		expect(updated).toContain("[[Notes/Earlier]]");
		expect(updated).toContain("[[PDFs/Paper.pdf]]");
		await expect(service.analyze(target, [], false)).rejects.toThrow("confirm regeneration");
		await service.analyze(target, [], true);
		expect((contents.get(target.path)?.match(/<!-- scholar:paper-analysis:start -->/g) ?? [])).toHaveLength(1);
	});

	it("leaves the note unchanged on provider failure or conflicting metadata edits", async () => {
		const { service, target, contents } = fixture();
		const original = contents.get(target.path) ?? "";
		vi.mocked(runPaperAnalysis).mockRejectedValueOnce(new Error("Not authenticated"));
		await expect(service.analyze(target, [], false)).rejects.toThrow("Not authenticated");
		expect(contents.get(target.path)).toBe(original);
		vi.mocked(runPaperAnalysis).mockImplementationOnce(() => {
			contents.set(target.path, original.replace('"year":2025', '"year":2026'));
			return Promise.resolve(result);
		});
		await expect(service.analyze(target, [], false)).rejects.toThrow("metadata changed");
		expect(contents.get(target.path)).not.toContain(START);
	});

	it("cancels running and queued jobs without starting the queued model request", async () => {
		const { service, target, earlier, contents } = fixture();
		vi.mocked(runPaperAnalysis).mockImplementation((_sources, _settings, signal) => new Promise((_resolve, reject) => {
			signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
		}));
		const running = service.analyze(target, [], false);
		await vi.waitFor(() => expect(runPaperAnalysis).toHaveBeenCalledTimes(1));
		await expect(service.analyze(target, [], false)).rejects.toThrow("already queued");
		const queued = service.analyze(earlier, [], false);
		service.cancel();
		const settled = await Promise.allSettled([running, queued]);
		expect(settled.map((item) => item.status)).toEqual(["rejected", "rejected"]);
		expect(runPaperAnalysis).toHaveBeenCalledTimes(1);
		expect(contents.get(target.path)).not.toContain(START);
		expect(contents.get(earlier.path)).not.toContain(START);
	});

	it("automatic analysis uses explicitly linked paper PDFs, not the whole library", async () => {
		const { service, target, contents } = fixture();
		contents.set(target.path, (contents.get(target.path) ?? "") + "Compare [[Notes/Earlier]].\n");
		vi.mocked(runPaperAnalysis).mockImplementation((sources) => {
			expect(sources.map((source) => source.notePath)).toEqual(["Notes/Paper.md", "Notes/Earlier.md"]);
			return Promise.resolve(result);
		});
		service.automatic(target);
		await vi.waitFor(() => expect(contents.get(target.path)).toContain("### Relationship between papers"));
		service.dispose();
	});
});
