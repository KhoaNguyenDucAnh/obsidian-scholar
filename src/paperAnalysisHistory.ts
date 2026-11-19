import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import { dirname } from "path";

export type AnalysisRunStatus = "queued" | "running" | "cancelling" | "completed" | "failed" | "timed-out" | "cancelled" | "interrupted";
export interface AnalysisLogEvent { time: number; message: string }
export interface AnalysisRun {
	id: string;
	notePath: string;
	title: string;
	automatic: boolean;
	status: AnalysisRunStatus;
	stage: string;
	createdAt: number;
	startedAt?: number;
	finishedAt?: number;
	events: readonly AnalysisLogEvent[];
}

type FinishStatus = "completed" | "failed" | "timed-out" | "cancelled";
const TERMINAL_LIMIT = 100;
const EVENT_LIMIT = 50;
const FILE_LIMIT = 8 * 1024 * 1024;
const INPUT_RUN_LIMIT = 10000;
const STATUS_LABELS: Record<AnalysisRunStatus, string> = {
	queued: "Queued", running: "Running", cancelling: "Cancelling…", completed: "Completed",
	failed: "Failed", "timed-out": "Timed out", cancelled: "Cancelled", interrupted: "Interrupted",
};
const RECOVERY_MESSAGE = "Interrupted by a restart. Analysis was not automatically resumed.";
const SAVE_WARNING = "Paper analysis history could not be saved. Analysis can continue, but recent history may be lost on restart.";

class InvalidHistoryError extends Error {}

function active(run: AnalysisRun): boolean {
	return run.status === "queued" || run.status === "running" || run.status === "cancelling";
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validText(value: unknown, limit: number): value is string {
	if (typeof value !== "string" || value.length > limit) return false;
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code < 32 || code === 127) return false;
	}
	return true;
}

function text(value: string, limit: number): string {
	const end = Math.min(value.length, limit);
	let start = 0;
	let result = "";
	for (let index = 0; index < end; index++) {
		const code = value.charCodeAt(index);
		if (code < 32 || code === 127) {
			result += value.slice(start, index) + " ";
			start = index + 1;
		}
	}
	return result + value.slice(start, end);
}

function timestamp(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
}

function snapshot(run: AnalysisRun): AnalysisRun {
	for (const event of run.events) Object.freeze(event);
	Object.freeze(run.events);
	return Object.freeze(run);
}

// Reconstruct every persisted object explicitly; unrecognized fields are never retained.
function parseRun(value: unknown): AnalysisRun {
	if (!record(value) || !validText(value.id, 128) || !value.id || !validText(value.notePath, 4096) || !value.notePath ||
		!validText(value.title, 1024) || typeof value.automatic !== "boolean" || typeof value.status !== "string" ||
		!Object.prototype.hasOwnProperty.call(STATUS_LABELS, value.status) || !validText(value.stage, 512) ||
		!timestamp(value.createdAt) || (value.startedAt !== undefined && !timestamp(value.startedAt)) ||
		(value.finishedAt !== undefined && !timestamp(value.finishedAt)) || !Array.isArray(value.events) || value.events.length > EVENT_LIMIT) {
		throw new InvalidHistoryError("Invalid history record");
	}
	const events: AnalysisLogEvent[] = value.events.map((event: unknown) => {
		if (!record(event) || !timestamp(event.time) || !validText(event.message, 512)) throw new InvalidHistoryError("Invalid history event");
		return { time: event.time, message: event.message };
	});
	const status = value.status as AnalysisRunStatus;
	const run: AnalysisRun = {
		id: value.id, notePath: value.notePath, title: value.title, automatic: value.automatic,
		status, stage: value.stage, createdAt: value.createdAt, events,
	};
	if (value.startedAt !== undefined) run.startedAt = value.startedAt;
	if (value.finishedAt !== undefined) run.finishedAt = value.finishedAt;
	if ((run.startedAt !== undefined && run.startedAt < run.createdAt) ||
		(run.finishedAt !== undefined && run.finishedAt < (run.startedAt ?? run.createdAt)) ||
		(active(run) && run.finishedAt !== undefined) || (!active(run) && run.finishedAt === undefined)) {
		throw new InvalidHistoryError("Invalid history timestamps");
	}
	return run;
}

export class PaperAnalysisHistory {
	private records: readonly AnalysisRun[] = Object.freeze([]);
	private readonly listeners = new Set<() => void>();
	private loading?: Promise<void>;
	private writing?: Promise<void>;
	private revision = 0;
	private attemptedRevision = 0;
	private saveBlocked = false;
	private loadWarning?: string;
	private saveWarning?: string;

	constructor(private readonly filePath: string) {}

	get runs(): readonly AnalysisRun[] { return this.records; }
	get warning(): string | undefined {
		return [this.loadWarning, this.saveWarning].filter(Boolean).join(" ") || undefined;
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => { this.listeners.delete(listener); };
	}

	load(): Promise<void> {
		this.loading ??= this.readHistory();
		return this.loading;
	}

	add(notePath: string, title: string, automatic: boolean): string {
		const id = randomUUID();
		const now = Date.now();
		const run = snapshot({
			id, notePath: text(notePath, 4096), title: text(title, 1024), automatic,
			status: "queued", stage: "Queued", createdAt: now, events: [{ time: now, message: "Queued" }],
		});
		const records = [...this.records];
		const index = records.findIndex((entry) => entry.createdAt > now);
		records.splice(index === -1 ? records.length : index, 0, run);
		this.records = Object.freeze(records);
		this.changed();
		return id;
	}

	start(id: string): void {
		this.update(id, (run) => run.status === "queued" ? this.event({ ...run, status: "running", startedAt: Math.max(Date.now(), run.createdAt), stage: "Preparing papers…" }, "Preparing papers…") : undefined);
	}

	setTitle(id: string, title: string): void {
		const next = text(title, 1024);
		this.update(id, (run) => active(run) && run.title !== next ? { ...run, title: next } : undefined);
	}

	stage(id: string, stage: string): void {
		const next = text(stage, 512);
		this.update(id, (run) => run.status === "running" && run.stage !== next ? this.event({ ...run, stage: next }, next) : undefined);
	}

	cancelling(id: string): void {
		this.update(id, (run) => (run.status === "queued" || run.status === "running")
			? this.event({ ...run, status: "cancelling", stage: "Cancelling…" }, "Cancellation requested.") : undefined);
	}

	finish(id: string, status: FinishStatus, detail?: string): void {
		this.update(id, (run) => {
			if (!active(run)) return undefined;
			const stage = STATUS_LABELS[status];
			const message = detail ? `${stage}: ${text(detail, 480)}` : stage;
			return this.event({ ...run, status, stage, finishedAt: Math.max(Date.now(), run.startedAt ?? run.createdAt) }, message);
		});
	}

	clearCompleted(): void {
		const remaining = this.records.filter(active);
		if (remaining.length === this.records.length) return;
		this.records = Object.freeze(remaining);
		this.changed();
	}

	logText(id: string): string {
		const run = this.records.find((entry) => entry.id === id);
		if (!run) return "";
		const lines = [
			`Paper analysis: ${run.title}`, `Note: ${run.notePath}`, `Origin: ${run.automatic ? "Automatic" : "Manual"}`,
			`Status: ${STATUS_LABELS[run.status]}`, `Created: ${new Date(run.createdAt).toISOString()}`,
		];
		if (run.startedAt !== undefined) lines.push(`Started: ${new Date(run.startedAt).toISOString()}`);
		if (run.finishedAt !== undefined) lines.push(`Finished: ${new Date(run.finishedAt).toISOString()}`);
		lines.push("", ...run.events.map((event) => `[${new Date(event.time).toISOString()}] ${event.message}`));
		return lines.join("\n");
	}

	async flush(): Promise<void> {
		await this.load();
		do {
			this.scheduleWrite();
			await this.writing;
		} while (this.attemptedRevision < this.revision);
	}

	private event(run: AnalysisRun, message: string): AnalysisRun {
		return { ...run, events: [...run.events.slice(-(EVENT_LIMIT - 1)), { time: Date.now(), message }] };
	}

	private update(id: string, change: (run: AnalysisRun) => AnalysisRun | undefined): void {
		const index = this.records.findIndex((run) => run.id === id);
		if (index === -1) return;
		const next = change(this.records[index]);
		if (!next) return;
		const records = [...this.records];
		records[index] = snapshot(next);
		this.records = active(next) ? Object.freeze(records) : this.retain(records);
		this.changed();
	}

	private retain(records: readonly AnalysisRun[]): readonly AnalysisRun[] {
		let remaining = TERMINAL_LIMIT;
		const retained: AnalysisRun[] = [];
		for (let index = records.length - 1; index >= 0; index--) {
			const run = records[index];
			if (active(run)) retained.push(run);
			else if (remaining > 0) { retained.push(run); remaining--; }
		}
		return Object.freeze(retained.reverse());
	}

	private notify(): void {
		for (const listener of this.listeners) listener();
	}

	private changed(): void {
		this.revision++;
		this.notify();
		this.scheduleWrite();
	}

	private async readHistory(): Promise<void> {
		let saved: AnalysisRun[] = [];
		let needsSave = false;
		try {
			const handle = await fs.open(this.filePath, "r");
			let source: string;
			try {
				const stat = await handle.stat();
				if (stat.size > FILE_LIMIT) throw new InvalidHistoryError("History too large");
				// The extra byte detects growth without allocating an unbounded read buffer.
				const buffer = Buffer.alloc(stat.size + 1);
				let length = 0;
				while (length < buffer.length) {
					const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
					if (bytesRead === 0) break;
					length += bytesRead;
				}
				if (length === buffer.length) throw new InvalidHistoryError("History changed while reading");
				source = buffer.toString("utf8", 0, length);
			} finally {
				await handle.close();
			}
			const data: unknown = JSON.parse(source);
			if (!record(data) || data.version !== 1 || !Array.isArray(data.runs) || data.runs.length > INPUT_RUN_LIMIT) throw new InvalidHistoryError("Invalid history file");
			const ids = new Set<string>();
			saved = data.runs.map((value: unknown) => {
				const run = parseRun(value);
				if (ids.has(run.id)) throw new InvalidHistoryError("Duplicate history record");
				ids.add(run.id);
				if (active(run)) {
					return snapshot(this.event({ ...run, status: "interrupted", stage: "Interrupted", finishedAt: Math.max(Date.now(), run.startedAt ?? run.createdAt) }, RECOVERY_MESSAGE));
				}
				return snapshot(run);
			});
			// Also rewrite validated files to strip unknown fields and enforce retention on disk.
			needsSave = true;
		} catch (error: unknown) {
			if (record(error) && error.code === "ENOENT") return;
			if (error instanceof SyntaxError || error instanceof InvalidHistoryError) {
				try {
					await fs.rename(this.filePath, `${this.filePath}.backup-${randomUUID()}`);
					this.loadWarning = "Saved paper analysis history was invalid or unsupported. A backup was preserved and a new history was started.";
					needsSave = true;
				} catch {
					this.saveBlocked = true;
					this.loadWarning = "Saved paper analysis history could not be backed up. Existing history was left untouched; analysis can continue without saving history.";
				}
			} else {
				this.saveBlocked = true;
				this.loadWarning = "Saved paper analysis history could not be read. Existing history was left untouched; analysis can continue without saving history.";
			}
			saved = [];
		}
		this.records = this.retain([...saved, ...this.records].sort((a, b) => a.createdAt - b.createdAt));
		if (needsSave) this.revision++;
		this.notify();
		if (needsSave) this.scheduleWrite();
	}

	private scheduleWrite(): void {
		if (this.writing || this.attemptedRevision >= this.revision) return;
		this.writing = Promise.resolve().then(async () => {
			await this.load();
			while (this.attemptedRevision < this.revision) {
				const revision = this.revision;
				if (!this.saveBlocked) {
					try {
						await this.writeHistory();
						if (this.saveWarning) { this.saveWarning = undefined; this.notify(); }
					} catch {
						if (!this.saveWarning) { this.saveWarning = SAVE_WARNING; this.notify(); }
					}
				}
				this.attemptedRevision = revision;
			}
		}).finally(() => {
			this.writing = undefined;
			this.scheduleWrite();
		});
	}

	private async writeHistory(): Promise<void> {
		const data = JSON.stringify({ version: 1, runs: this.records.map((run) => ({
			id: run.id, notePath: run.notePath, title: run.title, automatic: run.automatic, status: run.status,
			stage: run.stage, createdAt: run.createdAt, startedAt: run.startedAt, finishedAt: run.finishedAt,
			events: run.events.map((event) => ({ time: event.time, message: event.message })),
		})) });
		await fs.mkdir(dirname(this.filePath), { recursive: true });
		const temporary = `${this.filePath}.tmp-${randomUUID()}`;
		try {
			await fs.writeFile(temporary, data, { encoding: "utf8", mode: 0o600, flag: "wx" });
			await fs.rename(temporary, this.filePath);
		} finally {
			await fs.unlink(temporary).catch(() => undefined);
		}
	}
}
