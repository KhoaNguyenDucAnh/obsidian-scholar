import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { PaperAnalysisHistory } from "../src/paperAnalysisHistory";
import type { AnalysisRun, AnalysisRunStatus } from "../src/paperAnalysisHistory";

const NOW = Date.UTC(2026, 0, 2, 3, 4, 5);
let directory: string;
let filePath: string;
let histories: PaperAnalysisHistory[];

beforeEach(async () => {
	directory = await fs.mkdtemp(join(tmpdir(), "scholar-analysis-history-"));
	filePath = join(directory, "history.json");
	histories = [];
	vi.spyOn(Date, "now").mockReturnValue(NOW);
});

afterEach(async () => {
	await Promise.all(histories.map((history) => history.flush()));
	vi.restoreAllMocks();
	await fs.rm(directory, { recursive: true, force: true });
});

async function open(path = filePath): Promise<PaperAnalysisHistory> {
	const history = new PaperAnalysisHistory(path);
	histories.push(history);
	await history.load();
	return history;
}

function savedRun(index: number, status: AnalysisRunStatus = "completed"): AnalysisRun {
	return {
		id: `run-${index}`, notePath: `Notes/Paper ${index}.md`, title: `Paper ${index}`, automatic: false,
		status, stage: status, createdAt: index, events: [{ time: index, message: "Queued" }],
		...(status === "completed" ? { finishedAt: index + 1 } : {}),
	};
}

describe("paper analysis history", () => {
	it("treats a missing file normally and roundtrips terminal runs with copyable metadata", async () => {
		const history = await open(join(directory, "new-directory", "history.json"));
		expect(history.runs).toEqual([]);
		expect(history.warning).toBeUndefined();
		const id = history.add("Notes/Paper.md", "Paper", true);
		history.start(id);
		history.stage(id, "Writing analysis…");
		history.setTitle(id, "Final title");
		history.finish(id, "completed", "Analysis added to the note.");
		await history.flush();
		const restarted = await open(join(directory, "new-directory", "history.json"));
		expect(restarted.runs).toEqual(history.runs);
		expect(restarted.warning).toBeUndefined();
		const log = restarted.logText(id);
		expect(log).toContain("Paper analysis: Final title\nNote: Notes/Paper.md\nOrigin: Automatic\nStatus: Completed");
		expect(log).toContain("Created: 2026-01-02T03:04:05.000Z");
		expect(log).toContain("Started: 2026-01-02T03:04:05.000Z");
		expect(log).toContain("Finished: 2026-01-02T03:04:05.000Z");
		expect(log).toContain("[2026-01-02T03:04:05.000Z] Completed: Analysis added to the note.");
		expect(restarted.logText("missing")).toBe("");
	});

	it("recovers every active status as interrupted and persists recovery without resumption", async () => {
		const history = await open();
		const queued = history.add("Queued.md", "Queued", false);
		const running = history.add("Running.md", "Running", false);
		history.start(running);
		const cancelling = history.add("Cancelling.md", "Cancelling", true);
		history.start(cancelling);
		history.cancelling(cancelling);
		await history.flush();
		const restarted = await open();
		expect(restarted.runs.map((run) => run.id)).toEqual([queued, running, cancelling]);
		for (const run of restarted.runs) {
			expect(run.status).toBe("interrupted");
			expect(run.stage).toBe("Interrupted");
			expect(run.finishedAt).toBe(NOW);
			expect(run.events[run.events.length - 1]).toEqual({ time: NOW, message: "Interrupted by a restart. Analysis was not automatically resumed." });
		}
		await restarted.flush();
		const again = await open();
		expect(again.runs).toEqual(restarted.runs);
		const interrupted = again.runs[0];
		again.start(interrupted.id);
		again.stage(interrupted.id, "Stale stage");
		again.setTitle(interrupted.id, "Stale title");
		again.cancelling(interrupted.id);
		again.finish(interrupted.id, "completed");
		expect(again.runs[0]).toBe(interrupted);
	});

	it("keeps the newest 100 terminal runs without evicting active jobs", async () => {
		const history = await open();
		const queued = history.add("Queued.md", "Queued", false);
		const running = history.add("Running.md", "Running", false);
		history.start(running);
		const cancelling = history.add("Cancelling.md", "Cancelling", false);
		history.cancelling(cancelling);
		const completed: string[] = [];
		for (let index = 0; index < 105; index++) {
			const id = history.add(`${index}.md`, `Paper ${index}`, false);
			completed.push(id);
			history.finish(id, "completed");
		}
		expect(history.runs).toHaveLength(103);
		expect(history.runs.slice(0, 3).map((run) => run.id)).toEqual([queued, running, cancelling]);
		expect(history.runs.slice(3).map((run) => run.id)).toEqual(completed.slice(5));
		history.clearCompleted();
		expect(history.runs.map((run) => run.id)).toEqual([queued, running, cancelling]);
		await history.flush();
	});

	it("sorts oldest first and applies terminal retention after restart recovery", async () => {
		const runs = Array.from({ length: 108 }, (_, index) => savedRun(index, index < 105 ? "completed" : "queued"));
		await fs.writeFile(filePath, JSON.stringify({ version: 1, runs: runs.reverse() }));
		const history = await open();
		expect(history.runs).toHaveLength(100);
		expect(history.runs[0].id).toBe("run-8");
		expect(history.runs[99].id).toBe("run-107");
		expect(history.runs.slice(-3).every((run) => run.status === "interrupted")).toBe(true);
		await history.flush();
		expect((await open()).runs).toEqual(history.runs);
	});

	it("bounds events to the latest 50 and ignores duplicate or stale stages", async () => {
		const history = await open();
		const id = history.add("Paper.md", "Paper", false);
		history.stage(id, "Not running yet");
		expect(history.runs[0].events).toHaveLength(1);
		history.start(id);
		const initial = history.runs[0];
		for (let index = 0; index < 70; index++) history.stage(id, `Stage ${index}`);
		history.stage(id, "Stage 69");
		expect(initial.events).toHaveLength(2);
		expect(history.runs[0].events).toHaveLength(50);
		expect(history.runs[0].events[0].message).toBe("Stage 20");
		history.cancelling(id);
		history.stage(id, "Too late");
		expect(history.runs[0].status).toBe("cancelling");
		expect(history.runs[0].stage).toBe("Cancelling…");
		expect(history.runs[0].events[49].message).toBe("Cancellation requested.");
		history.finish(id, "completed");
		expect(history.runs[0].status).toBe("completed");
		expect(history.runs[0].events).toHaveLength(50);
		await history.flush();
		expect((await open()).runs[0].events).toEqual(history.runs[0].events);
	});

	it.each(["completed", "failed", "timed-out", "cancelled"] as const)("ignores all stale updates to %s runs", async (status) => {
		const history = await open();
		const id = history.add("Paper.md", "Original title", false);
		history.start(id);
		history.finish(id, status, "Controlled explanation.");
		const terminal = history.runs[0];
		const listener = vi.fn();
		history.subscribe(listener);
		history.start(id);
		history.setTitle(id, "Wrong title");
		history.stage(id, "Wrong stage");
		history.cancelling(id);
		history.finish(id, "completed", "Wrong detail");
		expect(history.runs[0]).toBe(terminal);
		expect(listener).not.toHaveBeenCalled();
		expect(history.logText(id)).not.toContain("Wrong");
	});

	it("notifies synchronously, does not immediately subscribe, and unsubscribes cleanly", async () => {
		const history = await open();
		const observations: string[] = [];
		const unsubscribe = history.subscribe(() => { observations.push(history.runs[0]?.status ?? "empty"); });
		expect(observations).toEqual([]);
		const id = history.add("Paper.md", "Paper", false);
		expect(observations).toEqual(["queued"]);
		history.start(id);
		expect(observations).toEqual(["queued", "running"]);
		unsubscribe();
		unsubscribe();
		history.finish(id, "cancelled");
		history.clearCompleted();
		await history.flush();
		expect(observations).toEqual(["queued", "running"]);
	});

	it("strips unrecognized fields from saved data and copied logs", async () => {
		const run = { ...savedRun(0), prompt: "private prompt", answer: "private answer", credentials: "private token", events: [{ time: 0, message: "Completed", stderr: "private stderr" }] };
		await fs.writeFile(filePath, JSON.stringify({ version: 1, runs: [run], source: "private source" }));
		const history = await open();
		await history.flush();
		expect(history.runs[0]).toEqual({ ...savedRun(0), events: [{ time: 0, message: "Completed" }] });
		const persisted = await fs.readFile(filePath, "utf8");
		expect(persisted).not.toContain("private");
		expect(history.logText("run-0")).not.toContain("private");
		expect(history.logText("run-0")).not.toContain("run-0");
	});

	it.each([
		["malformed JSON", "{ private source"],
		["unsupported version", JSON.stringify({ version: 2, runs: [] })],
		["invalid status", JSON.stringify({ version: 1, runs: [{ ...savedRun(0), status: "__proto__" }] })],
		["invalid timestamps", JSON.stringify({ version: 1, runs: [{ ...savedRun(0), finishedAt: -1 }] })],
		["oversized metadata", JSON.stringify({ version: 1, runs: [{ ...savedRun(0), title: "x".repeat(1025) }] })],
		["oversized events", JSON.stringify({ version: 1, runs: [{ ...savedRun(0), events: Array(51).fill({ time: 0, message: "Stage" }) }] })],
		["duplicate IDs", JSON.stringify({ version: 1, runs: [savedRun(0), savedRun(0)] })],
	])("preserves a backup before replacing %s", async (_label, source) => {
		await fs.writeFile(filePath, source);
		const history = await open();
		expect(history.runs).toEqual([]);
		expect(history.warning).toContain("backup was preserved");
		expect(history.warning).not.toContain("private source");
		const backups = (await fs.readdir(directory)).filter((name) => name.startsWith("history.json.backup-"));
		expect(backups).toHaveLength(1);
		expect(await fs.readFile(join(directory, backups[0]), "utf8")).toBe(source);
		const id = history.add("Fresh.md", "Fresh", false);
		history.finish(id, "completed");
		await history.flush();
		expect((await open()).runs.map((run) => run.id)).toEqual([id]);
	});

	it("does not replace invalid history when its backup cannot be created", async () => {
		const path = join(directory, "h".repeat(250));
		const source = "{ private original";
		await fs.writeFile(path, source);
		const history = await open(path);
		expect(history.warning).toContain("could not be backed up");
		expect(history.warning).not.toContain("ENAMETOOLONG");
		expect(history.warning).not.toContain("private original");
		const id = history.add("Paper.md", "Paper", false);
		history.finish(id, "completed");
		await history.flush();
		expect(history.runs[0].status).toBe("completed");
		expect(await fs.readFile(path, "utf8")).toBe(source);
	});

	it("guards oversized history files before reading and preserves the original", async () => {
		await fs.writeFile(filePath, "");
		await fs.truncate(filePath, 8 * 1024 * 1024 + 1);
		const history = await open();
		expect(history.runs).toEqual([]);
		expect(history.warning).toContain("backup was preserved");
		const backup = (await fs.readdir(directory)).find((name) => name.startsWith("history.json.backup-"));
		expect(backup).toBeDefined();
		expect((await fs.stat(join(directory, backup!))).size).toBe(8 * 1024 * 1024 + 1);
	});

	it("reports disk read errors without leaking exception text or overwriting unreadable storage", async () => {
		const storage = join(directory, "unreadable-history");
		await fs.mkdir(storage);
		await fs.writeFile(join(storage, "marker"), "original");
		const history = await open(storage);
		expect(history.warning).toContain("could not be read");
		expect(history.warning).not.toContain(storage);
		expect(history.warning).not.toContain("EISDIR");
		const id = history.add("Paper.md", "Paper", false);
		history.finish(id, "completed");
		await history.flush();
		expect(history.runs[0].status).toBe("completed");
		expect(await fs.readFile(join(storage, "marker"), "utf8")).toBe("original");
	});

	it("reports write failures without rejecting analysis and can save a later mutation", async () => {
		const storage = join(directory, "storage");
		const history = await open(join(storage, "history.json"));
		const id = history.add("Paper.md", "Paper", false);
		history.start(id);
		await history.flush();
		await fs.rename(storage, `${storage}.saved`);
		await fs.writeFile(storage, "private failure context");
		const listener = vi.fn();
		history.subscribe(listener);
		history.stage(id, "Generating analysis…");
		await expect(history.flush()).resolves.toBeUndefined();
		expect(history.warning).toContain("could not be saved");
		expect(history.warning).not.toContain("ENOTDIR");
		expect(history.warning).not.toContain(storage);
		expect(history.logText(id)).not.toContain("private failure context");
		expect(listener.mock.calls.length).toBeGreaterThanOrEqual(2);
		await fs.unlink(storage);
		await fs.rename(`${storage}.saved`, storage);
		history.finish(id, "completed");
		await history.flush();
		expect(history.warning).toBeUndefined();
		expect((await open(join(storage, "history.json"))).runs[0].status).toBe("completed");
	});

	it("keeps metadata from forging separate lines in copied and persisted logs", async () => {
		const history = await open();
		const id = history.add("Notes/Paper.md", "Paper\nStatus: Failed\u0000\u007f", false);
		history.finish(id, "completed");
		const log = history.logText(id);
		expect(log.split("\n").filter((line) => line.startsWith("Status:"))).toEqual(["Status: Completed"]);
		expect(log).toContain("Paper analysis: Paper Status: Failed  ");
		await history.flush();
		const restored = await open();
		expect(restored.warning).toBeUndefined();
		expect(restored.logText(id)).toBe(log);
	});

	it("serializes pending writes and flush includes newer mutations and clear", async () => {
		const history = await open();
		const rename = fs.rename;
		let release!: () => void;
		let entered!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		const pending = new Promise<void>((resolve) => { entered = resolve; });
		let held = false;
		vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
			if (String(to) === filePath && !held) {
				held = true;
				entered();
				await gate;
			}
			return rename(from, to);
		});
		const first = history.add("First.md", "First", false);
		const flushing = history.flush();
		await pending;
		try {
			history.start(first);
			history.finish(first, "completed");
			history.clearCompleted();
			const second = history.add("Second.md", "Second", true);
			history.start(second);
			history.stage(second, "Generating analysis…");
			history.finish(second, "failed", "Provider did not complete analysis.");
		} finally {
			release();
		}
		await flushing;
		const restarted = await open();
		expect(restarted.runs).toEqual(history.runs);
		expect(restarted.runs).toHaveLength(1);
		expect(restarted.runs[0].notePath).toBe("Second.md");
		expect(restarted.runs[0].status).toBe("failed");
		expect((await fs.readdir(directory)).filter((name) => name.includes(".tmp-"))).toEqual([]);
	});
});
