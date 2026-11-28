import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { FileSystemAdapter, TFile } from "obsidian";
import type { App } from "obsidian";
import type * as Obsidian from "obsidian";
import { PaperAnalysisService, replaceAnalysisBlock } from "../src/paperAnalysisService";
import { PaperAnalysisHistory } from "../src/paperAnalysisHistory";
import { parsePaperAnalysis, runPaperAnalysis } from "../src/paperAnalysis";
import { DEFAULT_SETTINGS } from "../src/settingsTab";
import type { PaperAnalysisProgress, PaperAnalysisResult } from "../src/paperAnalysis";
import type * as PaperAnalysis from "../src/paperAnalysis";

const ui = vi.hoisted(() => ({ notifications: [] as string[] }));
const fixtures: { root: string; history: PaperAnalysisHistory; service: PaperAnalysisService }[] = [];

vi.mock("../src/paperAnalysis", async (original) => ({
	...await original<typeof PaperAnalysis>(),
	runPaperAnalysis: vi.fn(),
}));
// JSON objects are valid YAML; these fixtures exercise service behavior, not Obsidian's YAML parser.
vi.mock("obsidian", async (original) => ({
	...await original<typeof Obsidian>(),
	parseYaml: (text: string): unknown => JSON.parse(text),
	Notice: class {
		constructor(message: string) { ui.notifications.push(message); }
	},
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

async function fixture() {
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
	const root = await mkdtemp(join(tmpdir(), "scholar-service-"));
	const historyPath = join(root, "analysis-history.json");
	const history = new PaperAnalysisHistory(historyPath);
	await history.load();
	const pane = { visible: true };
	const service = new PaperAnalysisService(app as unknown as App, settings, history, {
		open: () => { pane.visible = true; },
		isVisible: () => pane.visible,
	});
	fixtures.push({ root, history, service });
	return { service, target, earlier, contents, settings, app, history, historyPath, pane };
}

beforeEach(() => {
	ui.notifications.length = 0;
	vi.mocked(runPaperAnalysis).mockReset();
	vi.mocked(runPaperAnalysis).mockResolvedValue(result);
});

afterEach(async () => {
	for (const { root, history, service } of fixtures.splice(0)) {
		service.dispose();
		await history.flush();
		await rm(root, { recursive: true, force: true });
	}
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
		const { service, target, earlier, contents } = await fixture();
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

	it("renders scoped footnotes and replaces only the generated block on regeneration", async () => {
		const { service, target, earlier, contents } = await fixture();
		const original = (contents.get(target.path) ?? "") + "\nMy footnote [^1].\n\n[^1]: My own reference.\n";
		contents.set(target.path, original);
		vi.mocked(runPaperAnalysis).mockImplementationOnce(() => {
			contents.set(target.path, original + "Concurrent user addition.\n");
			return Promise.resolve({
				...result,
				motivation: "Repeated [S1] and [S1]; adjacent [S1][S2].",
				technicalApproach: "Inline math $q(x_t\\mid x_0)$ [S1].",
				relationships: "Changes the earlier method [S1][S2].",
			});
		});
		await service.analyze(target, [earlier], false);
		const updated = contents.get(target.path) ?? "";
		expect(updated.startsWith(original + "Concurrent user addition.\n")).toBe(true);
		for (const heading of ["Motivation", "Main idea", "Technical approach", "Evaluation", "Relationship between papers"]) expect(updated).toContain(`### ${heading}`);
		expect(updated).toContain("Repeated [^scholar-analysis-S1] and [^scholar-analysis-S1]; adjacent [^scholar-analysis-S1][^scholar-analysis-S2].");
		expect(updated).toContain("Inline math $q(x_t\\mid x_0)$ [^scholar-analysis-S1].");
		expect(updated).toContain("[^scholar-analysis-S1]: [[Notes/Paper]] — [[PDFs/Paper.pdf]]");
		expect(updated).toContain("[^scholar-analysis-S2]: [[Notes/Earlier]] — [[PDFs/Earlier.pdf]]");
		expect((updated.match(/^\[\^scholar-analysis-S1\]:/gm) ?? [])).toHaveLength(1);
		expect((updated.match(/^\[\^scholar-analysis-S2\]:/gm) ?? [])).toHaveLength(1);
		expect(updated).not.toMatch(/\[S[12]\]/);
		expect(updated).not.toContain("### Sources");
		await expect(service.analyze(target, [], false)).rejects.toThrow("confirm regeneration");
		await service.analyze(target, [], true);
		const regenerated = contents.get(target.path) ?? "";
		expect(regenerated.startsWith(original + "Concurrent user addition.\n")).toBe(true);
		expect(regenerated).toContain("[^1]: My own reference.");
		expect(regenerated).toContain("My footnote [^1].");
		expect(regenerated).toContain("No comparison sources supplied.");
		expect(regenerated).toContain("[^scholar-analysis-S1]: [[Notes/Paper]] — [[PDFs/Paper.pdf]]");
		expect(regenerated).not.toContain("[^scholar-analysis-S2]");
		expect(regenerated).not.toContain("Repeated [^scholar-analysis-S1]");
		expect((regenerated.match(/^\[\^scholar-analysis-S1\]:/gm) ?? [])).toHaveLength(1);
		expect((regenerated.match(/<!-- scholar:paper-analysis:start -->/g) ?? [])).toHaveLength(1);
	});

	it("leaves the note unchanged on provider failure or conflicting metadata edits", async () => {
		const { service, target, contents } = await fixture();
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
		const { service, target, earlier, contents } = await fixture();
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
		const { service, target, contents } = await fixture();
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

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
	return { promise, resolve, reject };
}

describe("analysis sidebar history lifecycle", () => {
	it("keeps real stages and completion history after the atomic note commit", async () => {
		const { service, target, earlier, app, contents, history } = await fixture();
		const model = deferred<PaperAnalysisResult>();
		const writing = deferred<string | undefined>();
		const process = app.vault.process;
		app.vault.process = (file, update) => process(file, update).then(() => writing.promise);
		let report: ((progress: PaperAnalysisProgress) => void) | undefined;
		vi.mocked(runPaperAnalysis).mockImplementation((_sources, _settings, _signal, progress) => {
			report = progress;
			progress?.({ stage: "extracting", current: 1, total: 2 });
			return model.promise;
		});

		const pending = service.analyze(target, [earlier], false);
		expect(history.runs[0]).toMatchObject({ title: "Paper", status: "queued" });
		await vi.waitFor(() => expect(history.runs[0].stage).toBe("Extracting PDF 1 of 2"));
		report?.({ stage: "extracting", current: 2, total: 2 });
		expect(history.runs[0].stage).toBe("Extracting PDF 2 of 2");
		report?.({ stage: "generating" });
		expect(history.runs[0].stage).toBe("Generating analysis…");
		report?.({ stage: "validating" });
		model.resolve(result);
		await vi.waitFor(() => expect(history.runs[0].stage).toBe("Saving note…"));
		expect(history.runs[0].status).toBe("running");
		writing.resolve(contents.get(target.path));
		await pending;

		const run = history.runs[0];
		expect(run.status).toBe("completed");
		for (const stage of ["Preparing papers…", "Extracting PDF 1 of 2", "Extracting PDF 2 of 2", "Generating analysis…", "Validating answer…", "Saving note…"]) {
			expect(run.events.some((event) => event.message.includes(stage))).toBe(true);
		}
		expect(contents.get(target.path)).toContain(START);
		expect(ui.notifications).toEqual([]);
		const log = history.logText(run.id);
		report?.({ stage: "generating" });
		expect(history.logText(run.id)).toBe(log);
	});

	it("advances the queue after a failure without accepting stale callbacks", async () => {
		const { service, target, earlier, contents, history } = await fixture();
		const first = deferred<PaperAnalysisResult>();
		const second = deferred<PaperAnalysisResult>();
		let staleReport: ((progress: PaperAnalysisProgress) => void) | undefined;
		vi.mocked(runPaperAnalysis)
			.mockImplementationOnce((_sources, _settings, _signal, progress) => {
				staleReport = progress;
				progress?.({ stage: "generating" });
				return first.promise;
			})
			.mockImplementationOnce((_sources, _settings, _signal, progress) => {
				progress?.({ stage: "extracting", current: 1, total: 1 });
				return second.promise;
			});
		const running = service.analyze(target, [], false);
		const queued = service.analyze(earlier, [], false);
		const settled = Promise.allSettled([running, queued]);
		await vi.waitFor(() => expect(history.runs[0].stage).toBe("Generating analysis…"));
		expect(history.runs[1].status).toBe("queued");
		first.reject(new Error("Provider unavailable"));
		await vi.waitFor(() => expect(history.runs[1]).toMatchObject({
			title: "Earlier", status: "running", stage: "Extracting PDF 1 of 1",
		}));
		const failedLog = history.logText(history.runs[0].id);
		staleReport?.({ stage: "validating" });
		expect(history.logText(history.runs[0].id)).toBe(failedLog);
		expect(history.runs[1].stage).toBe("Extracting PDF 1 of 1");
		second.resolve(result);
		expect((await settled).map((item) => item.status)).toEqual(["rejected", "fulfilled"]);
		expect(history.runs.map((run) => run.status)).toEqual(["failed", "completed"]);
		expect(contents.get(target.path)).not.toContain(START);
		expect(contents.get(earlier.path)).toContain(START);
	});

	it("immediately marks all jobs cancelling, then retains their distinct outcomes without popups", async () => {
		const { service, target, earlier, contents, history } = await fixture();
		const model = deferred<PaperAnalysisResult>();
		let report: ((progress: PaperAnalysisProgress) => void) | undefined;
		vi.mocked(runPaperAnalysis).mockImplementation((_sources, _settings, signal, progress) => {
			report = progress;
			progress?.({ stage: "generating" });
			signal.addEventListener("abort", () => model.reject(new Error("cancelled")), { once: true });
			return model.promise;
		});
		const running = service.analyze(target, [], false);
		const queued = service.analyze(earlier, [], false);
		const settled = Promise.allSettled([running, queued]);
		await vi.waitFor(() => expect(history.runs[0].stage).toBe("Generating analysis…"));
		service.cancel();
		expect(history.runs.map((run) => run.status)).toEqual(["cancelling", "cancelling"]);
		report?.({ stage: "validating" });
		expect(history.runs[0].stage).toBe("Cancelling…");
		expect(await settled).toMatchObject([
			{ status: "rejected", reason: { name: "AbortError" } },
			{ status: "rejected", reason: { name: "AbortError" } },
		]);
		expect(history.runs.map((run) => run.status)).toEqual(["cancelled", "cancelled"]);
		expect(runPaperAnalysis).toHaveBeenCalledTimes(1);
		expect(ui.notifications).toEqual([]);
		expect(contents.get(target.path)).not.toContain(START);
		expect(contents.get(earlier.path)).not.toContain(START);
	});

	it.each(["Error", "TimeoutError"])("persists a safe %s outcome and alerts only with the pane hidden", async (name) => {
		const { service, target, contents, history, historyPath, pane } = await fixture();
		const error = new Error("SECRET_TOKEN raw provider stderr and paper text");
		error.name = name;
		vi.mocked(runPaperAnalysis).mockImplementationOnce((_sources, _settings, _signal, progress) => {
			progress?.({ stage: "generating" });
			pane.visible = false;
			return Promise.reject(error);
		});
		await expect(service.analyze(target, [], false)).rejects.toBe(error);
		expect(history.runs[0].status).toBe(name === "TimeoutError" ? "timed-out" : "failed");
		expect(history.logText(history.runs[0].id)).toContain("configuration");
		await history.flush();
		expect(await readFile(historyPath, "utf8")).not.toContain(error.message);
		expect(ui.notifications).toHaveLength(1);
		expect(ui.notifications[0]).toContain("Open Paper analysis");
		expect(ui.notifications[0]).not.toContain("SECRET_TOKEN");
		expect(contents.get(target.path)).not.toContain(START);
	});

	it.each([
		["non-JSON answer", "SECRET_TOKEN model text", /without fences or prose/],
		["missing fields", { motivation: "SECRET_TOKEN" }, /five nonempty string fields/],
		["missing citation", { ...result, motivation: "SECRET_TOKEN", relationships: "No comparison papers were supplied." }, /motivation is missing its \[S1\] citation/],
	] as const)("persists the specific safe rejection for %s without retaining model text", async (_label, answer, diagnostic) => {
		const { service, target, contents, history, historyPath } = await fixture();
		const original = contents.get(target.path);
		const message = {
			role: "assistant", stopReason: "stop",
			content: [{ type: "text", text: typeof answer === "string" ? answer : JSON.stringify(answer) }],
		};
		const output = [
			{ type: "message_end", message },
			{ type: "agent_end", messages: [message] },
		].map(event => JSON.stringify(event)).join("\n");
		vi.mocked(runPaperAnalysis).mockImplementationOnce((_sources, _settings, _signal, progress) => {
			progress?.({ stage: "validating" });
			return Promise.resolve(parsePaperAnalysis(output, ["S1"]));
		});
		await expect(service.analyze(target, [], false)).rejects.toThrow(diagnostic);
		expect(history.runs[0].status).toBe("failed");
		expect(history.logText(history.runs[0].id)).toMatch(diagnostic);
		await history.flush();
		expect(await readFile(historyPath, "utf8")).not.toContain("SECRET_TOKEN");
		expect(contents.get(target.path)).toBe(original);
	});

	it("records preparation failure without running the model or disturbing the note", async () => {
		const { service, target, contents, history } = await fixture();
		const original = '---\n{"pdf":"[[PDFs/Missing.pdf]]"}\n---\nMy notes\n';
		contents.set(target.path, original);
		await expect(service.analyze(target, [], false)).rejects.toThrow("Cannot resolve");
		expect(history.runs[0].status).toBe("failed");
		expect(history.logText(history.runs[0].id)).toContain("PDF links");
		expect(runPaperAnalysis).not.toHaveBeenCalled();
		expect(contents.get(target.path)).toBe(original);
		expect(ui.notifications).toEqual([]);
	});

	it("stops on disposal and suppresses late progress, note writes, and notifications", async () => {
		const { service, target, contents, history } = await fixture();
		const model = deferred<PaperAnalysisResult>();
		let report: ((progress: PaperAnalysisProgress) => void) | undefined;
		vi.mocked(runPaperAnalysis).mockImplementation((_sources, _settings, _signal, progress) => {
			report = progress;
			progress?.({ stage: "generating" });
			return model.promise;
		});
		const running = service.analyze(target, [], false);
		const settled = expect(running).rejects.toMatchObject({ name: "AbortError" });
		await vi.waitFor(() => expect(runPaperAnalysis).toHaveBeenCalledTimes(1));
		service.dispose();
		expect(history.runs[0].status).toBe("cancelling");
		report?.({ stage: "validating" });
		model.resolve(result);
		await settled;
		expect(history.runs[0].status).toBe("cancelled");
		expect(history.logText(history.runs[0].id)).not.toContain("Validating answer");
		expect(ui.notifications).toEqual([]);
		expect(contents.get(target.path)).not.toContain(START);
	});

	it("keeps automatic jobs observable and cancellable without opening the pane", async () => {
		const { service, target, earlier, history, pane } = await fixture();
		pane.visible = false;
		const model = deferred<PaperAnalysisResult>();
		vi.mocked(runPaperAnalysis).mockImplementation((_sources, _settings, signal, progress) => {
			progress?.({ stage: "generating" });
			signal.addEventListener("abort", () => model.reject(new Error("cancelled")), { once: true });
			return model.promise;
		});
		service.automatic(target);
		service.automatic(earlier);
		await vi.waitFor(() => expect(history.runs.map((run) => run.status)).toEqual(["running", "queued"]));
		expect(pane.visible).toBe(false);
		expect(history.runs.map((run) => run.automatic)).toEqual([true, true]);
		service.cancel();
		await vi.waitFor(() => expect(history.runs.map((run) => run.status)).toEqual(["cancelled", "cancelled"]));
		expect(ui.notifications).toEqual([]);
	});

	it("reports completion, not cancellation, when the atomic write already committed", async () => {
		const { service, target, app, contents, history } = await fixture();
		const writing = deferred<string | undefined>();
		const process = app.vault.process;
		app.vault.process = (file, update) => process(file, update).then(() => writing.promise);
		const running = service.analyze(target, [], false);
		await vi.waitFor(() => expect(history.runs[0].stage).toBe("Saving note…"));
		expect(contents.get(target.path)).toContain(START);
		service.cancel();
		writing.resolve(contents.get(target.path));
		await running;
		expect(history.runs[0].status).toBe("completed");
		expect(ui.notifications).toEqual([]);
	});
});
